import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MODEL_NAME = 'gemini-4-hydrogen';

interface OpenAiFallbackConfig {
  endpointUrl: string;
  secret: string;
  model: string;
}

function hasGeminiKey(): boolean {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.trim().length > 0);
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add a valid GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getOpenAiFallbackConfig(): OpenAiFallbackConfig | null {
  const baseUrl = (process.env.AI_BASE_URL || '').trim();
  const secret = (process.env.AI_SECRET || '').trim();
  const model = (process.env.AI_MODEL || '').trim();

  if (!baseUrl || !model) {
    return null;
  }

  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const endpointUrl = normalizedBase.endsWith('/chat/completions')
    ? normalizedBase
    : `${normalizedBase}/chat/completions`;

  return { endpointUrl, secret, model };
}

function stripDataUrlPrefix(base64OrDataUrl: string): { data: string; mimeType?: string } {
  const match = base64OrDataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { data: base64OrDataUrl };
}

function parseJsonResponse(rawText: string): any {
  let cleaned = (rawText || '{}').trim();
  // Strip markdown ```json ... ``` wrappers if returned by an OpenAI-compatible provider
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  return JSON.parse(cleaned);
}

async function callOpenAiCompatibleJson<T>(params: {
  config: OpenAiFallbackConfig;
  systemInstruction: string;
  prompt: string;
  schemaHint: string;
  imageDataUrl?: string;
}): Promise<T> {
  const { config, systemInstruction, prompt, schemaHint, imageDataUrl } = params;

  const userContent: any = imageDataUrl
    ? [
        {
          type: 'text',
          text: `${prompt}\n\nRespond strictly with valid JSON matching this schema:\n${schemaHint}`,
        },
        {
          type: 'image_url',
          image_url: { url: imageDataUrl },
        },
      ]
    : `${prompt}\n\nRespond strictly with valid JSON matching this schema:\n${schemaHint}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.secret) {
    headers['Authorization'] = `Bearer ${config.secret}`;
  }

  const makeRequest = async (useJsonResponseFormat: boolean) => {
    const body: Record<string, any> = {
      model: config.model,
      messages: [
        {
          role: 'system',
          content: `${systemInstruction} Output only raw valid JSON without markdown fences or commentary.`,
        },
        {
          role: 'user',
          content: userContent,
        },
      ],
    };
    if (useJsonResponseFormat) {
      body.response_format = { type: 'json_object' };
    }

    return fetch(config.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  };

  let response = await makeRequest(true);

  // Some OpenAI-compatible servers reject response_format: json_object; retry without it
  if (response.status === 400 && !response.ok) {
    const errText = await response.text();
    if (errText.toLowerCase().includes('response_format')) {
      response = await makeRequest(false);
    } else {
      throw new Error(`OpenAI-compatible fallback error (${response.status}): ${errText}`);
    }
  }

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenAI-compatible fallback error (${response.status}): ${errText.slice(0, 260)}`);
  }

  const rawBody = await response.text();
  const trimmedBody = rawBody.trim();
  if (!trimmedBody) {
    throw new Error(`OpenAI-compatible fallback returned an empty body (${response.status})`);
  }
  if (trimmedBody.startsWith('<')) {
    throw new Error(
      `OpenAI-compatible upstream returned HTML instead of JSON (${response.status}): ${trimmedBody.slice(0, 140)}`
    );
  }

  let data: any;
  try {
    data = JSON.parse(trimmedBody);
  } catch (parseErr) {
    throw new Error(
      `OpenAI-compatible upstream returned invalid JSON (${response.status}): ${
        parseErr instanceof Error ? parseErr.message : String(parseErr)
      }`
    );
  }

  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('OpenAI-compatible fallback returned an empty message content');
  }

  return parseJsonResponse(content) as T;
}

let geminiQuotaCooldownUntil = 0;

function inspectQuotaError(err: unknown): { isDailyQuota: boolean; retryAfterMs: number } {
  const msg = err instanceof Error ? err.message : String(err);
  const isDaily =
    msg.includes('GenerateRequestsPerDay') ||
    msg.includes('PerDay') ||
    msg.includes('free_tier_requests');

  let retryAfterMs = 0;
  const retryDelayMatch = msg.match(/"retryDelay"\s*:\s*"(\d+)s"/);
  if (retryDelayMatch) {
    retryAfterMs = Number(retryDelayMatch[1]) * 1000;
  } else {
    const pleaseRetryMatch = msg.match(/Please retry in\s+(?:(\d+)m)?([\d.]+)s/i);
    if (pleaseRetryMatch) {
      const mins = Number(pleaseRetryMatch[1] || 0);
      const secs = Number(pleaseRetryMatch[2] || 0);
      retryAfterMs = Math.round((mins * 60 + secs) * 1000);
    }
  }

  const isDailyQuota = isDaily || retryAfterMs > 15_000;
  const boundedCooldown = isDailyQuota
    ? Math.max(60_000, Math.min(60 * 60 * 1000, retryAfterMs || 15 * 60 * 1000))
    : 0;

  return { isDailyQuota, retryAfterMs: boundedCooldown };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const quotaInfo = inspectQuotaError(err);
      if (quotaInfo.isDailyQuota) {
        throw err;
      }
      const isTransient = msg.includes('429') || msg.includes('503') || msg.includes('RESOURCE_EXHAUSTED');
      if (!isTransient || attempt === maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 750 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function runWithAiFallback<T>(params: {
  geminiCall: () => Promise<T>;
  openAiCall: (config: OpenAiFallbackConfig) => Promise<T>;
}): Promise<{ result: T; provider: 'gemini' | 'openai-compatible' }> {
  const fallbackConfig = getOpenAiFallbackConfig();
  const now = Date.now();

  if (hasGeminiKey() && (now >= geminiQuotaCooldownUntil || !fallbackConfig)) {
    try {
      const result = await withRetry(params.geminiCall);
      return { result, provider: 'gemini' };
    } catch (geminiErr) {
      if (fallbackConfig) {
        const quotaInfo = inspectQuotaError(geminiErr);
        if (quotaInfo.isDailyQuota) {
          geminiQuotaCooldownUntil = Date.now() + quotaInfo.retryAfterMs;
          console.log(
            `[TraceLens AI] Gemini free-tier daily quota reached; routing requests to fallback (${fallbackConfig.model}) for ${Math.round(
              quotaInfo.retryAfterMs / 60000
            )}m.`
          );
        } else {
          console.log(
            `[TraceLens AI] Gemini call unavailable; using fallback (${fallbackConfig.model}).`
          );
        }
        const result = await withRetry(() => params.openAiCall(fallbackConfig));
        return { result, provider: 'openai-compatible' };
      }
      throw geminiErr;
    }
  }

  if (fallbackConfig) {
    const result = await withRetry(() => params.openAiCall(fallbackConfig));
    return { result, provider: 'openai-compatible' };
  }

  throw new Error(
    'Neither GEMINI_API_KEY nor OpenAI-compatible fallback (AI_BASE_URL + AI_MODEL) is configured.'
  );
}

function extractErrorDetails(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (
    rawMessage.includes('GEMINI_API_KEY is not configured') ||
    rawMessage.includes('Neither GEMINI_API_KEY nor OpenAI-compatible fallback')
  ) {
    return { status: 400, message: rawMessage };
  }
  if (rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('403') || rawMessage.includes('(401)')) {
    return {
      status: 403,
      message: 'AI API authentication failed. Please check GEMINI_API_KEY in Settings > Secrets or AI_SECRET.',
    };
  }
  if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
    return {
      status: 429,
      message:
        'AI API quota exceeded (Free Tier limit reached). Wait briefly or select a billing-enabled Gemini API key in Settings > Secrets.',
    };
  }
  return { status: 500, message: rawMessage || 'Unexpected AI API error' };
}

const COMPONENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    designator: {
      type: Type.STRING,
      description: 'Silkscreen designator such as U1, R1, C2, J1, D1, Y1, SW1.',
    },
    partNumber: {
      type: Type.STRING,
      description: 'Identified manufacturer part number or component value (e.g. CP2102N-A02-GQFN28, AMS1117-3.3, 10k 0603, 100nF 0603).',
    },
    package: {
      type: Type.STRING,
      description: 'Standard footprint package (e.g. QFN-28, SOT-223, SOIC-8, 0603, 0805, USB-C-16P, ESP32-WROOM-32).',
    },
    topMarking: {
      type: Type.STRING,
      description: 'Exact characters/markings visible on top of the component package.',
    },
    datasheetSummary: {
      type: Type.STRING,
      description: 'Concise 1-2 sentence technical description of component function and key electrical ratings.',
    },
    category: {
      type: Type.STRING,
      description: 'One of: ic, resistor, capacitor, inductor, diode, led, connector, crystal, switch, transistor, other.',
    },
    confidence: {
      type: Type.NUMBER,
      description: 'Confidence score between 0.0 and 1.0.',
    },
    box_2d: {
      type: Type.ARRAY,
      items: { type: Type.INTEGER },
      description: 'Normalized bounding box [ymin, xmin, ymax, xmax] scaled 0 to 1000.',
    },
    pins: {
      type: Type.ARRAY,
      description: 'Ordered pinout definitions for this component.',
      items: {
        type: Type.OBJECT,
        properties: {
          pinNumber: {
            type: Type.STRING,
            description: 'Pin number or pad designator (e.g. "1", "2", "A1", "GND").',
          },
          pinName: {
            type: Type.STRING,
            description: 'Functional signal name (e.g. VCC, GND, TXD, RXD, D+, D-, EN, IO0, 1, 2).',
          },
          pinType: {
            type: Type.STRING,
            description: 'One of: power_in, power_out, input, output, bidirectional, passive, nc.',
          },
        },
        required: ['pinNumber', 'pinName', 'pinType'],
      },
    },
  },
  required: [
    'designator',
    'partNumber',
    'package',
    'topMarking',
    'datasheetSummary',
    'category',
    'confidence',
    'box_2d',
    'pins',
  ],
};

const COMPONENT_SCHEMA_HINT = `{
  "designator": "string (e.g. U1, R1, C2)",
  "partNumber": "string",
  "package": "string (e.g. QFN-28, SOT-223, 0603)",
  "topMarking": "string",
  "datasheetSummary": "string",
  "category": "ic | resistor | capacitor | inductor | diode | led | connector | crystal | switch | transistor | other",
  "confidence": "number (0.0 to 1.0)",
  "box_2d": "[ymin, xmin, ymax, xmax] integers 0..1000",
  "pins": [{ "pinNumber": "string", "pinName": "string", "pinType": "power_in | power_out | input | output | bidirectional | passive | nc" }]
}`;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const fallback = getOpenAiFallbackConfig();
    res.json({
      ok: true,
      primaryProvider: hasGeminiKey() ? 'gemini' : null,
      model: MODEL_NAME,
      fallbackConfigured: Boolean(fallback),
      fallbackModel: fallback?.model || null,
    });
  });

  // 1. Full-Board Component Detection
  app.post('/api/ai/detect-components', async (req: Request, res: Response) => {
    try {
      const {
        imageBase64,
        mimeType,
        side = 'top',
        tileLabel = 'FULL_BOARD',
        padHints = [],
        proposalHints = [],
      } = req.body ?? {};
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({ error: 'imageBase64 is required' });
        return;
      }

      const parsed = stripDataUrlPrefix(imageBase64);
      const resolvedMime = parsed.mimeType || mimeType || 'image/png';
      const dataUrl = `data:${resolvedMime};base64,${parsed.data}`;

      const padHintText =
        Array.isArray(padHints) && padHints.length > 0
          ? `\nCV-detected physical copper pad centers [x, y] in 0..1000 framed image coordinates: ${JSON.stringify(
              padHints.slice(0, 75)
            )}`
          : '';

      const proposalHintText =
        Array.isArray(proposalHints) && proposalHints.length > 0
          ? `\nCV-detected multi-pad & silkscreen courtyard footprint anchors (box_2d in 0..1000 framed image coordinates — use these as high-precision spatial anchors when they align with a component): ${JSON.stringify(
              proposalHints.slice(0, 40)
            )}`
          : '';

      const systemInstruction =
        'Always return exact, tightly aligned PCB component bounding boxes in 0..1000 coordinates of the full submitted image, exact silkscreen designators, and accurate pinouts. Never invent nonexistent parts or skip visible passives/headers.';
      const prompt = `You are a senior hardware reverse-engineering specialist analyzing the ${side.toUpperCase()} side of a PCB (view: ${tileLabel}).
The submitted image places the PCB inside a dark 28px external coordinate ruler border (ruler marks 200, 400, 600, 800 correspond to hairlines across the PCB). Faint dashed cyan rectangles mark CV-detected pad clusters and silkscreen courtyards.
Report every box_2d [ymin, xmin, ymax, xmax] in 0..1000 normalized coordinates of the ENTIRE submitted image (the same coordinate space as proposalHints and padHints).
${
  side === 'bottom'
    ? 'CRITICAL BOTTOM-SIDE RULE: Only report components if physical SMD packages or component silkscreen outlines are actually present on this bottom view. If this view only shows bare copper traces and solder pads of top-side through-hole parts with NO bottom silkscreen or bottom SMD bodies, return components: [].'
    : 'Exhaustively detect EVERY visible component or bare silkscreen component footprint in this view: every resistor (R1..R13, R10_2, etc.), capacitor (C1..C7), diode/LED (D*, LED*), header/connector (P1..P11, J1, J2, JW1), IC/sensor (U1, U2, S1, S4, SW*), crystal (Y*), buzzer/piezo. Check the left, middle, top edge, bottom edge, AND right edge thoroughly.'
}
For EACH detected component/footprint in this view:
1. Read its EXACT nearby silkscreen designator (e.g. R1..R13, C1..C7, D1, D2, P1..P11, J1, J2, JW1, U1, U2, S1, S4). Do NOT misread S1 ("TILT SENSOR") as D102 or hallucinate designators not printed on the board.
2. Read any SMD markings or silkscreen labels/values (e.g. "LM34", "TILT SENSOR", "PHOTO RESISTOR", "PIEZO", "QTI", "LED", "6V", "5V", "10k").
3. Determine the exact footprint package (e.g. Axial-0.4, Ceramic-Disc, Electrolytic, DO-41, LED-5mm, TO-92, DIP-8, SOIC-8, QFN-28, 0603, HDR-1x2, HDR-1x3, HDR-1x4).
4. Set box_2d [ymin, xmin, ymax, xmax] (integers 0..1000 of the full submitted image) tightly framing ONLY the component outline and its pads. Align tightly with matching CV anchor boxes where appropriate, and keep each part separate from neighbors.
5. Include pins array with accurate pinNumber, pinName, pinType (keep datasheetSummary concise, 1 sentence).${proposalHintText}${padHintText}`;

      const { result } = await runWithAiFallback({
        geminiCall: async () => {
          const ai = getAiClient();
          const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: resolvedMime,
                    data: parsed.data,
                  },
                },
                { text: prompt },
              ],
            },
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  boardSummary: {
                    type: Type.STRING,
                    description: 'Brief 1-sentence engineering summary of what this PCB appears to be.',
                  },
                  components: {
                    type: Type.ARRAY,
                    items: COMPONENT_SCHEMA,
                  },
                },
                required: ['boardSummary', 'components'],
              },
            },
          });
          return parseJsonResponse(response.text ?? '{}');
        },
        openAiCall: async (fallbackConfig) =>
          callOpenAiCompatibleJson({
            config: fallbackConfig,
            systemInstruction,
            prompt,
            imageDataUrl: dataUrl,
            schemaHint: `{\n  "boardSummary": "string",\n  "components": [${COMPONENT_SCHEMA_HINT}]\n}`,
          }),
      });

      res.json(result);
    } catch (err) {
      const { status, message } = extractErrorDetails(err);
      res.status(status).json({ error: message });
    }
  });

  // 1b. CV-Anchored Contact Sheet Component Identification
  app.post('/api/ai/identify-proposals', async (req: Request, res: Response) => {
    try {
      const { sheetBase64, mimeType, side = 'top', items = [] } = req.body ?? {};
      if (!sheetBase64 || typeof sheetBase64 !== 'string' || !Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'sheetBase64 and non-empty items array are required' });
        return;
      }

      const parsed = stripDataUrlPrefix(sheetBase64);
      const resolvedMime = parsed.mimeType || mimeType || 'image/png';
      const dataUrl = `data:${resolvedMime};base64,${parsed.data}`;

      const itemListText = JSON.stringify(items);

      const systemInstruction =
        'You are a senior PCB reverse-engineering specialist reading zoomed-in component footprints from a numbered Contact Sheet. Always identify the exact silkscreen designator, value/marking, package, and electrical pins for every numbered tile. NEVER output "Unknown Part".';
      const prompt = `Inspect this numbered Contact Sheet from the ${side.toUpperCase()} side of a PCB.
Each tile has 3 bands: a top badge (#<proposalId>), a main zoomed footprint image inside a dashed cyan box (with cyan dots on its copper pads and surrounding silkscreen), and a narrow bottom "180deg" strip showing the surrounding silkscreen rotated 180° so upside-down designators (like P11, P9, P7, P5, P4, P3) appear upright and directly legible.

Panels to identify:
${itemListText}

Rules for EACH panel #<proposalId>:
1. Identify ONLY the component inside the dashed cyan box in tile #<proposalId>.
2. Read the EXACT printed silkscreen designator right next to the cyan box (check BOTH the main tile AND the bottom "180deg" upright strip — e.g., R1..R20, C1..C10, D1..D4, P1..P11, J1..J4, JW1, U1..U4, S1..S4, W1..W2). Never misread upside-down "P5" as "Sd", "P3" as "Ed", or "P7" as "Ld" — always decode standard PCB designators P/J/R/C/D/U/S/W using the "180deg" strip when upside-down.
3. Read any nearby printed labels/values (e.g., "LM34", "TILT SENSOR", "PHOTO RESISTOR", "PIEZO", "QTI", "LED", "6V", "5V", "AI+", "AI-", "AGND").
4. Set a concrete descriptive partNumber (NEVER "Unknown Part" — e.g., "Axial Through-Hole Resistor", "Ceramic Disc Capacitor", "LM34 Temperature Sensor", "Tilt Ball Switch", "CdS Photoresistor", "Piezo Buzzer Footprint", "5mm LED", "3-Pin Sensor Header", "8-Pin DIP IC").
5. Set standard package (Axial-0.4, Ceramic-Disc, DO-41, LED-5mm, TO-92, DIP-8, HDR-1x2, HDR-1x3, HDR-1x4, SW-TILT, LDR-5mm, etc.) and pins array matching the tile's padCount.
6. Set skip: true ONLY if the dashed cyan box is clearly NOT a component (e.g., stray board edge, mounting hole with no label, or completely blank/noise).`;

      const proposalItemSchema = {
        type: Type.OBJECT,
        properties: {
          proposalId: { type: Type.INTEGER },
          skip: { type: Type.BOOLEAN },
          designator: { type: Type.STRING },
          partNumber: { type: Type.STRING },
          package: { type: Type.STRING },
          topMarking: { type: Type.STRING },
          datasheetSummary: { type: Type.STRING },
          category: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          pins: COMPONENT_SCHEMA.properties.pins,
        },
        required: [
          'proposalId',
          'skip',
          'designator',
          'partNumber',
          'package',
          'topMarking',
          'datasheetSummary',
          'category',
          'confidence',
          'pins',
        ],
      };

      const { result } = await runWithAiFallback({
        geminiCall: async () => {
          const ai = getAiClient();
          const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: resolvedMime,
                    data: parsed.data,
                  },
                },
                { text: prompt },
              ],
            },
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  results: {
                    type: Type.ARRAY,
                    items: proposalItemSchema,
                  },
                },
                required: ['results'],
              },
            },
          });
          return parseJsonResponse(response.text ?? '{}');
        },
        openAiCall: async (fallbackConfig) =>
          callOpenAiCompatibleJson({
            config: fallbackConfig,
            systemInstruction,
            prompt,
            imageDataUrl: dataUrl,
            schemaHint: `{\n  "results": [{\n    "proposalId": "integer",\n    "skip": "boolean",\n    "designator": "string",\n    "partNumber": "string (never Unknown Part)",\n    "package": "string",\n    "topMarking": "string",\n    "datasheetSummary": "string",\n    "category": "ic | resistor | capacitor | inductor | diode | led | connector | crystal | switch | transistor | other",\n    "confidence": "number (0..1)",\n    "pins": [{ "pinNumber": "string", "pinName": "string", "pinType": "power_in | power_out | input | output | bidirectional | passive | nc" }]\n  }]\n}`,
          }),
      });

      res.json(result);
    } catch (err) {
      const { status, message } = extractErrorDetails(err);
      res.status(status).json({ error: message });
    }
  });

  // 2. Cropped Region Component Identification
  app.post('/api/ai/identify-region', async (req: Request, res: Response) => {
    try {
      const { croppedImageBase64, mimeType, side = 'top', contextNote = '' } = req.body ?? {};
      if (!croppedImageBase64 || typeof croppedImageBase64 !== 'string') {
        res.status(400).json({ error: 'croppedImageBase64 is required' });
        return;
      }

      const parsed = stripDataUrlPrefix(croppedImageBase64);
      const resolvedMime = parsed.mimeType || mimeType || 'image/png';
      const dataUrl = `data:${resolvedMime};base64,${parsed.data}`;

      const systemInstruction =
        'You are a hardware reverse-engineering specialist identifying an individual PCB component from a cropped photo.';
      const prompt = `Inspect this cropped region from the ${side.toUpperCase()} side of a PCB.${
        contextNote ? ` Engineer note: ${contextNote}.` : ''
      }
Identify the primary component in this crop:
- Read its top package marking and nearby silkscreen designator.
- Identify the exact part number (or SMD passive code value like 4.7k Ohm / 100nF), package footprint, and summarize its datasheet function.
- Enumerate all pins with accurate pinNumber, pinName, and pinType.
- Set box_2d to [50, 50, 950, 950] or tightly around the component inside this crop.`;

      const { result } = await runWithAiFallback({
        geminiCall: async () => {
          const ai = getAiClient();
          const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: resolvedMime,
                    data: parsed.data,
                  },
                },
                { text: prompt },
              ],
            },
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: COMPONENT_SCHEMA,
            },
          });
          return parseJsonResponse(response.text ?? '{}');
        },
        openAiCall: async (fallbackConfig) =>
          callOpenAiCompatibleJson({
            config: fallbackConfig,
            systemInstruction,
            prompt,
            imageDataUrl: dataUrl,
            schemaHint: COMPONENT_SCHEMA_HINT,
          }),
      });

      res.json(result);
    } catch (err) {
      const { status, message } = extractErrorDetails(err);
      res.status(status).json({ error: message });
    }
  });

  // 3. AI Circuit & Netlist Auditor
  app.post('/api/ai/audit-netlist', async (req: Request, res: Response) => {
    try {
      const { components, nets, traces, vias } = req.body ?? {};
      if (!Array.isArray(components) || !Array.isArray(nets)) {
        res.status(400).json({ error: 'components and nets arrays are required' });
        return;
      }

      const netConnections = nets.map((net: { id: string; name: string }) => {
        const connectedPins: string[] = [];
        for (const comp of components) {
          for (const pin of comp.pins ?? []) {
            if (pin.netId === net.id) {
              connectedPins.push(
                `${comp.designator}.${pin.pinNumber} (${pin.pinName}, ${pin.pinType}, ${comp.partNumber})`
              );
            }
          }
        }
        const traceCount = Array.isArray(traces)
          ? traces.filter((t: { netId: string }) => t.netId === net.id).length
          : 0;
        const viaCount = Array.isArray(vias)
          ? vias.filter((v: { netId: string }) => v.netId === net.id).length
          : 0;
        return {
          netId: net.id,
          currentName: net.name,
          connectedPins,
          traceCount,
          viaCount,
        };
      });

      const unassignedCriticalPins = components.flatMap((comp: any) =>
        (comp.pins ?? [])
          .filter((p: any) => !p.netId && p.pinType !== 'nc')
          .map((p: any) => `${comp.designator}.${p.pinNumber} (${p.pinName}, ${p.pinType})`)
      );

      const systemInstruction =
        'You are an experienced PCB electrical rule checker and schematic reverse-engineering auditor. Be concise, concrete, and accurate.';
      const prompt = `Perform an Electrical Rule Check (ERC) and reverse-engineering signal-naming audit on this reconstructed PCB netlist.

Components:
${JSON.stringify(
  components.map((c: any) => ({
    id: c.id,
    designator: c.designator,
    partNumber: c.partNumber,
    package: c.package,
    category: c.category,
  })),
  null,
  2
)}

Reconstructed Nets & Pin Connections:
${JSON.stringify(netConnections, null, 2)}

Unconnected Non-NC Pins (sample):
${JSON.stringify(unassignedCriticalPins.slice(0, 40))}

Tasks:
1. For any generic net name (like NET_001, NET_005, UNNAMED_2) or imprecise net name, suggest a meaningful schematic net name (e.g. UART_TX, I2C_SDA, VBUS_5V, VCC_3V3, USB_DP, ESP_EN) based on the connected IC pins.
2. Flag reverse-engineering mistakes, shorts, floating critical pins (RESET/EN/BOOT/VCC/GND), missing pull-ups/decoupling, or power-rail anomalies. Reference exact component designators and pin numbers.`;

      const { result: parsed } = await runWithAiFallback({
        geminiCall: async () => {
          const ai = getAiClient();
          const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: prompt,
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  summary: {
                    type: Type.STRING,
                    description: 'Concise overall ERC & reverse-engineering health summary.',
                  },
                  netSuggestions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        netId: { type: Type.STRING },
                        currentName: { type: Type.STRING },
                        suggestedName: { type: Type.STRING },
                        reason: { type: Type.STRING },
                      },
                      required: ['netId', 'currentName', 'suggestedName', 'reason'],
                    },
                  },
                  findings: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        severity: {
                          type: Type.STRING,
                          description: 'One of: error, warning, info',
                        },
                        title: { type: Type.STRING },
                        description: { type: Type.STRING },
                        affectedNetId: { type: Type.STRING },
                        affectedComponentId: { type: Type.STRING },
                      },
                      required: ['severity', 'title', 'description'],
                    },
                  },
                },
                required: ['summary', 'netSuggestions', 'findings'],
              },
            },
          });
          return parseJsonResponse(response.text ?? '{}');
        },
        openAiCall: async (fallbackConfig) =>
          callOpenAiCompatibleJson({
            config: fallbackConfig,
            systemInstruction,
            prompt,
            schemaHint: `{
  "summary": "string",
  "netSuggestions": [{ "netId": "string", "currentName": "string", "suggestedName": "string", "reason": "string" }],
  "findings": [{ "severity": "error | warning | info", "title": "string", "description": "string", "affectedNetId": "string (optional)", "affectedComponentId": "string (optional)" }]
}`,
          }),
      });

      res.json({
        timestamp: new Date().toISOString(),
        summary: parsed.summary || 'Audit complete.',
        netSuggestions: Array.isArray(parsed.netSuggestions) ? parsed.netSuggestions : [],
        findings: Array.isArray(parsed.findings)
          ? parsed.findings.map((f: any, i: number) => ({
              id: `audit_${Date.now()}_${i}`,
              severity: f.severity === 'error' || f.severity === 'warning' ? f.severity : 'info',
              title: f.title,
              description: f.description,
              affectedNetId: f.affectedNetId || undefined,
              affectedComponentId: f.affectedComponentId || undefined,
            }))
          : [],
      });
    } catch (err) {
      const { status, message } = extractErrorDetails(err);
      res.status(status).json({ error: message });
    }
  });

  // Never let unknown /api/* routes or Express body-parser errors fall through to HTML SPA responses
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found' });
  });

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      const status = typeof err?.status === 'number' ? err.status : 500;
      const message = err?.message || 'Unexpected API server error';
      res.status(status).json({ error: message });
      return;
    }
    next(err);
  });

  // Vite middleware in development, static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TraceLens AI workstation server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
