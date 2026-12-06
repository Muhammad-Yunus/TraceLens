import { Mask, close, fromMask, getRois } from 'image-js';
import {
  BoardSide,
  ComponentCategory,
  DetectedComponent,
  ImageEnhancementSettings,
  PinDefinition,
  PinElectricalType,
  Point2D,
} from '../../types/pcb';
import { isComponentThroughHolePackage } from '../componentGeometry';
import { cleanPcbPolyline, simplifyPolyline } from './geometry';
import { analyzePcbFeatureBuffers, CvPadFeature, PcbFeatureBuffers } from './padsAndHoles';

export interface CvComponentProposal {
  id: number;
  bbox: { x: number; y: number; width: number; height: number };
  pads: CvPadFeature[];
  kind: 'header' | 'courtyard' | 'ic' | 'discrete';
}

export interface ContactSheetItemMeta {
  proposalId: number;
  kind: CvComponentProposal['kind'];
  padCount: number;
  gridRow: number;
  gridCol: number;
}

export interface ProposalContactSheetBatch {
  sheetBase64: string;
  mimeType: 'image/jpeg';
  items: ContactSheetItemMeta[];
}

/**
 * Client-side ImageData copper trace enhancement filter.
 */
export function applyCopperEnhancement(
  sourceCanvas: HTMLCanvasElement,
  settings: ImageEnhancementSettings
): HTMLCanvasElement {
  if (!settings.enabled) return sourceCanvas;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const sCtx = sourceCanvas.getContext('2d');
  const dCtx = out.getContext('2d');
  if (!sCtx || !dCtx) return sourceCanvas;

  const src = sCtx.getImageData(0, 0, w, h);
  const dst = dCtx.createImageData(w, h);
  const s = src.data;
  const d = dst.data;

  const contrastFactor = settings.contrast;
  const brightnessOffset = (settings.brightness - 1) * 80;

  if (settings.mode === 'green_isolate') {
    for (let i = 0; i < s.length; i += 4) {
      const r = s[i];
      const g = s[i + 1];
      const b = s[i + 2];
      const diff = (g * 1.45 - r * 0.45 - b * 0.55) * contrastFactor + brightnessOffset;
      const v = Math.max(0, Math.min(255, diff + 60));
      d[i] = Math.round(v * 0.25);
      d[i + 1] = Math.round(Math.min(255, v * 1.15));
      d[i + 2] = Math.round(v * 0.72);
      d[i + 3] = s[i + 3];
    }
    dCtx.putImageData(dst, 0, 0);
    return out;
  }

  if (settings.mode === 'sobel_edge') {
    const gray = new Float32Array(w * h);
    for (let i = 0, p = 0; i < s.length; i += 4, p++) {
      gray[p] = 0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2];
    }

    const edgeBoost = settings.edgeStrength * 1.35;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const gx =
          -gray[idx - w - 1] +
          gray[idx - w + 1] -
          2 * gray[idx - 1] +
          2 * gray[idx + 1] -
          gray[idx + w - 1] +
          gray[idx + w + 1];
        const gy =
          -gray[idx - w - 1] -
          2 * gray[idx - w] -
          gray[idx - w + 1] +
          gray[idx + w - 1] +
          2 * gray[idx + w] +
          gray[idx + w + 1];

        const mag = Math.min(255, Math.sqrt(gx * gx + gy * gy) * edgeBoost);
        const px = idx * 4;
        d[px] = Math.min(255, Math.round(s[px] * 0.28 + mag * 0.12));
        d[px + 1] = Math.min(255, Math.round(s[px + 1] * 0.28 + mag * 0.92));
        d[px + 2] = Math.min(255, Math.round(s[px + 2] * 0.28 + mag * 1.0));
        d[px + 3] = s[px + 3];
      }
    }
    dCtx.putImageData(dst, 0, 0);
    return out;
  }

  const hist = new Uint32Array(256);
  for (let i = 0; i < s.length; i += 16) {
    const lum = Math.round(0.25 * s[i] + 0.6 * s[i + 1] + 0.15 * s[i + 2]);
    hist[Math.max(0, Math.min(255, lum))]++;
  }
  const totalSamples = s.length / 16;
  let lowBound = 0;
  let highBound = 255;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= totalSamples * 0.03) {
      lowBound = i;
      break;
    }
  }
  acc = 0;
  for (let i = 255; i >= 0; i--) {
    acc += hist[i];
    if (acc >= totalSamples * 0.03) {
      highBound = i;
      break;
    }
  }
  const span = Math.max(20, highBound - lowBound);

  for (let i = 0; i < s.length; i += 4) {
    const r = s[i];
    const g = s[i + 1];
    const b = s[i + 2];
    const stretch = (v: number) =>
      Math.max(
        0,
        Math.min(
          255,
          (((v - lowBound) / span) * 255 - 128) * contrastFactor + 128 + brightnessOffset
        )
      );

    const sr = stretch(r);
    const sg = stretch(g);
    const sb = stretch(b);

    const copperRidge = Math.max(0, sg - sb * 0.65);
    d[i] = Math.min(255, Math.round(sr * 0.78 + copperRidge * 0.25));
    d[i + 1] = Math.min(255, Math.round(sg * 0.92 + copperRidge * 0.35));
    d[i + 2] = Math.min(255, Math.round(sb * 0.85));
    d[i + 3] = s[i + 3];
  }

  dCtx.putImageData(dst, 0, 0);
  return out;
}

/**
 * Client-side Auto-Trace Assist:
 * Samples seed pixel color/luminance at (startX, startY) and performs a ridge-following
 * BFS flood-path heuristic along connected copper pixels, returning a simplified vector trace polyline.
 */
export function autoTraceCopperPath(
  canvas: HTMLCanvasElement,
  startX: number,
  startY: number,
  maxSteps = 6000
): Point2D[] {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const sx = Math.round(Math.max(0, Math.min(w - 1, startX)));
  const sy = Math.round(Math.max(0, Math.min(h - 1, startY)));

  const imgData = ctx.getImageData(0, 0, w, h).data;
  const idx0 = (sy * w + sx) * 4;
  const r0 = imgData[idx0];
  const g0 = imgData[idx0 + 1];
  const b0 = imgData[idx0 + 2];
  const lum0 = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;

  const colorThreshold = 38;
  const lumThreshold = 30;

  const isSimilar = (x: number, y: number): boolean => {
    const idx = (y * w + x) * 4;
    const r = imgData[idx];
    const g = imgData[idx + 1];
    const b = imgData[idx + 2];
    const dr = r - r0;
    const dg = g - g0;
    const db = b - b0;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return dist <= colorThreshold && Math.abs(lum - lum0) <= lumThreshold;
  };

  const visited = new Uint8Array(w * h);
  const parent = new Int32Array(w * h).fill(-1);

  const queue: number[] = [];
  const startFlat = sy * w + sx;
  visited[startFlat] = 1;
  queue.push(startFlat);

  let farthestFlat = startFlat;
  let maxEuclidean = 0;

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];

  let head = 0;
  while (head < queue.length && queue.length < maxSteps) {
    const curr = queue[head++];
    const cx = curr % w;
    const cy = (curr - cx) / w;

    for (let d = 0; d < dirs.length; d++) {
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
      const nFlat = ny * w + nx;
      if (visited[nFlat]) continue;
      if (!isSimilar(nx, ny)) continue;

      visited[nFlat] = 1;
      parent[nFlat] = curr;
      const euc = Math.hypot(nx - sx, ny - sy);
      if (euc > maxEuclidean) {
        maxEuclidean = euc;
        farthestFlat = nFlat;
      }
      queue.push(nFlat);
    }
  }

  if (maxEuclidean < 8) {
    return [{ x: sx, y: sy }];
  }

  let oppositeFlat = startFlat;
  let maxOppScore = 0;
  const fx = farthestFlat % w;
  const fy = (farthestFlat - fx) / w;
  const vx = fx - sx;
  const vy = fy - sy;

  for (let i = 0; i < queue.length; i++) {
    const q = queue[i];
    const qx = q % w;
    const qy = (q - qx) / w;
    const dot = (qx - sx) * vx + (qy - sy) * vy;
    if (dot < 0) {
      const d = Math.hypot(qx - sx, qy - sy);
      if (d > maxOppScore) {
        maxOppScore = d;
        oppositeFlat = q;
      }
    }
  }

  const traceBack = (endFlat: number): Point2D[] => {
    const pts: Point2D[] = [];
    let cur = endFlat;
    let safety = 0;
    while (cur !== -1 && safety < 4000) {
      const px = cur % w;
      const py = (cur - px) / w;
      pts.push({ x: px, y: py });
      if (cur === startFlat) break;
      cur = parent[cur];
      safety++;
    }
    return pts;
  };

  const armA = traceBack(oppositeFlat);
  const armB = traceBack(farthestFlat).reverse();

  const combined = maxOppScore > 12 ? [...armA, ...armB.slice(1)] : armB;

  return cleanPcbPolyline(combined, 2.6);
}

/**
 * Finds secondary open/tinned annular drill pad candidates (lum < 68, exc < 48) with bright
 * circular rings (>= 10/12 rays) that are NOT already in primary padCentroids.
 * Only promoted when geometrically confirmed by a silkscreen component bridge or header row
 * so silkscreen text ('O', '0', '©') and marker squares are never falsely turned into pads.
 */
function findSecondaryAnnularPadCandidates(
  buf: PcbFeatureBuffers,
  existingPads: Array<{ idx: number; x: number; y: number; r: number }>
): Array<{ x: number; y: number; r: number; area: number; isSilkRing: boolean }> {
  const { w, h, lum, maskExcess, isInterior, silkMask, padMask } = buf;
  const totalPx = w * h;
  const candHole = new Uint8Array(totalPx);
  for (let p = 0; p < totalPx; p++) {
    if (!isInterior[p]) continue;
    if ((lum[p] < 80 && maskExcess[p] < 26) || (lum[p] < 64 && maskExcess[p] < 48)) {
      candHole[p] = 1;
    }
  }

  const rois = getRois(fromMask(new Mask(w, h, { data: candHole }), { allowCorners: true }), {
    minSurface: 8,
    maxSurface: 1600,
  });

  const out: Array<{ x: number; y: number; r: number; area: number; isSilkRing: boolean }> = [];
  for (const r of rois) {
    if (
      r.origin.column < 8 ||
      r.origin.row < 8 ||
      r.origin.column + r.width > w - 8 ||
      r.origin.row + r.height > h - 8
    ) {
      continue;
    }
    const ar = r.width / Math.max(1, r.height);
    const fill = r.surface / Math.max(1, r.width * r.height);
    if (ar < 0.6 || ar > 1.65 || fill < 0.4 || r.width > 42 || r.height > 42) continue;

    const cx = r.origin.column + r.width / 2;
    const cy = r.origin.row + r.height / 2;

    // Skip if already represented by a primary pad
    let nearPrimary = false;
    for (const p of existingPads) {
      if (Math.hypot(p.x - cx, p.y - cy) <= Math.max(13, p.r + 4)) {
        nearPrimary = true;
        break;
      }
    }
    if (nearPrimary) continue;

    const boreR = Math.max(2.5, Math.min(r.width, r.height) * 0.5);
    let rayHits = 0;
    let silkHits = 0;
    let metalHits = 0;
    const hitRadii: number[] = [];
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let firstBrightR = -1;
      let hitP = -1;
      for (let rad = Math.max(1, boreR - 1); rad <= boreR + 8; rad += 0.75) {
        const nx = Math.round(cx + ca * rad);
        const ny = Math.round(cy + sa * rad);
        if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
        const p = ny * w + nx;
        if (lum[p] > 120 && maskExcess[p] < 24) {
          firstBrightR = rad;
          hitP = p;
          break;
        }
      }
      if (firstBrightR > 0 && hitP !== -1) {
        rayHits++;
        hitRadii.push(firstBrightR);
        if (padMask[hitP]) metalHits++;
        else if (silkMask[hitP]) silkHits++;
      }
    }
    if (rayHits < 10) continue;
    const isSilkRing = silkHits > rayHits * 0.45 && metalHits < 4;
    const meanR = hitRadii.reduce((a, b) => a + b, 0) / hitRadii.length;
    const maxDev = Math.max(...hitRadii.map((v) => Math.abs(v - meanR)));
    if (maxDev > 3.2) continue;

    let minL = 255;
    for (let y = r.origin.row; y < r.origin.row + r.height; y++) {
      for (let x = r.origin.column; x < r.origin.column + r.width; x++) {
        minL = Math.min(minL, lum[y * w + x]);
      }
    }
    if (minL > 74) continue;

    const padR = Math.max(6.5, meanR + 3.2);
    out.push({ x: cx, y: cy, r: padR, area: Math.round(Math.PI * padR * padR), isSilkRing });
  }
  return out;
}

/**
 * Silkscreen-Topology-First component footprint extractor working directly on PcbFeatureBuffers
 * (usable both from Browser Canvas at 1350px and headless Node verification).
 *
 * Execution Order:
 * 1) Dual-Row IC outlines straddling/flanking rectangular silkscreen bodies (DIP/SOIC, e.g. U1, Tilt Sensor)
 * 2) Topologically Enclosed Silkscreen Courtyards via 4-ray boundary enclosure (Headers, Terminals, TO-92, Photoresistor)
 * 3) 2-Pin Silkscreen-Bridged Discretes (Resistors, Diodes, Capacitors) + Open-Pad Completion BEFORE any bare row clustering
 * 4) Remaining bare un-boxed linear headers (>= 3 uniform colinear pads, incl. midpoint open-pad bridging e.g. JW1)
 */
export function extractCvComponentProposalsFromBuffers(
  buf: PcbFeatureBuffers,
  boardWidth: number,
  boardHeight: number,
  side: BoardSide = 'top'
): { pads: CvPadFeature[]; proposals: CvComponentProposal[] } {
  const { w, h, scaleX, scaleY, lum, silkMask, isInterior, padCentroids, padLabels } = buf;
  const longDim = Math.max(w, h);
  const ls = longDim / 1350;

  const toCanonicalPad = (p: {
    x: number;
    y: number;
    r: number;
    area: number;
    hasDrill?: boolean;
  }): CvPadFeature => ({
    x: p.x * scaleX,
    y: p.y * scaleY,
    r: p.r * scaleX,
    area: p.area,
    hasDrill: p.hasDrill,
  });

  const marginPx = Math.round(8 * ls);
  const filteredPrimary = padCentroids.filter(
    (p) => p.x > marginPx && p.x < w - marginPx && p.y > marginPx && p.y < h - marginPx
  );

  // Bottom sides with bare solder pads + copper traces and no silkscreen should not hallucinate duplicate Top parts
  let silkPx = 0;
  let interiorPx = 0;
  for (let p = 0; p < w * h; p++) {
    if (isInterior[p]) {
      interiorPx++;
      if (silkMask[p]) silkPx++;
    }
  }
  if (side === 'bottom' && silkPx / Math.max(1, interiorPx) < 0.018) {
    return { pads: filteredPrimary.map(toCanonicalPad), proposals: [] };
  }

  interface WorkPad {
    idx: number;
    x: number;
    y: number;
    r: number;
    area: number;
    hasDrill: boolean;
    isSecondary: boolean;
    isSilkRing: boolean;
  }

  // Merge tiny split ring crescents straddling the same dark drill bore (e.g. C1 left pad)
  const rawPrim = filteredPrimary.map((p) => ({ ...p }));
  const mergedPrimFlag = new Uint8Array(rawPrim.length);
  const workPads: WorkPad[] = [];
  for (let i = 0; i < rawPrim.length; i++) {
    if (mergedPrimFlag[i]) continue;
    mergedPrimFlag[i] = 1;
    let accX = rawPrim[i].x * rawPrim[i].area;
    let accY = rawPrim[i].y * rawPrim[i].area;
    let accArea = rawPrim[i].area;
    let maxR = rawPrim[i].r;
    let hasDrill = Boolean(rawPrim[i].hasDrill);
    if (rawPrim[i].r <= 7.8 * ls) {
      for (let j = i + 1; j < rawPrim.length; j++) {
        if (mergedPrimFlag[j] || rawPrim[j].r > 7.8 * ls) continue;
        const d = Math.hypot(rawPrim[j].x - rawPrim[i].x, rawPrim[j].y - rawPrim[i].y);
        if (d <= 16.5 * ls) {
          const mx = Math.round((rawPrim[i].x + rawPrim[j].x) * 0.5);
          const my = Math.round((rawPrim[i].y + rawPrim[j].y) * 0.5);
          if (mx >= 1 && mx < w - 1 && my >= 1 && my < h - 1 && lum[my * w + mx] < 92) {
            mergedPrimFlag[j] = 1;
            accX += rawPrim[j].x * rawPrim[j].area;
            accY += rawPrim[j].y * rawPrim[j].area;
            accArea += rawPrim[j].area;
            maxR = Math.max(maxR, rawPrim[j].r, d * 0.5 + 2.5 * ls);
            hasDrill = true;
          }
        }
      }
    }
    workPads.push({
      idx: workPads.length,
      x: accX / accArea,
      y: accY / accArea,
      r: Math.max(maxR, Math.sqrt(accArea / Math.PI) + 1.2),
      area: accArea,
      hasDrill,
      isSecondary: false,
      isSilkRing: false,
    });
  }

  const secondaryCandidates = findSecondaryAnnularPadCandidates(buf, workPads);
  const secondaryOffset = workPads.length;
  for (let i = 0; i < secondaryCandidates.length; i++) {
    const s = secondaryCandidates[i];
    workPads.push({
      idx: secondaryOffset + i,
      x: s.x,
      y: s.y,
      r: s.r,
      area: s.area,
      hasDrill: true,
      isSecondary: true,
      isSilkRing: s.isSilkRing,
    });
  }

  const usedPad = new Set<number>();
  const rawProposals: Array<{
    bbox: { x: number; y: number; width: number; height: number };
    pads: WorkPad[];
    kind: CvComponentProposal['kind'];
  }> = [];

  // Build pure silkscreen mask excluding copper pads so white outlines stay crisp
  const totalPx = w * h;
  const silkOnly = new Uint8Array(totalPx);
  for (let p = 0; p < totalPx; p++) {
    if (isInterior[p] && silkMask[p] && padLabels[p] === -1) {
      silkOnly[p] = 1;
    }
  }

  // Close 3x3 bridges tiny 1-2px AA gaps without merging separate parallel resistors (~22-35px apart)
  const closedSilkMask = close(new Mask(w, h, { data: silkOnly }), {
    kernel: [
      [1, 1, 1],
      [1, 1, 1],
      [1, 1, 1],
    ],
  });
  const closedData = new Uint8Array(totalPx);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      closedData[y * w + x] = closedSilkMask.getBit(x, y) ? 1 : 0;
    }
  }

  // Label connected silkscreen components explicitly so topological ray-casting distinguishes walls
  const silkLabels = new Int32Array(totalPx).fill(-1);
  interface SilkComp {
    id: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    width: number;
    height: number;
    area: number;
  }
  const silkComps: SilkComp[] = [];
  {
    const q = new Int32Array(totalPx);
    const dirs = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const start = y * w + x;
        if (!closedData[start] || silkLabels[start] !== -1) continue;
        const id = silkComps.length;
        let head = 0;
        let tail = 0;
        q[tail++] = start;
        silkLabels[start] = id;
        let x0 = x;
        let x1 = x;
        let y0 = y;
        let y1 = y;
        while (head < tail) {
          const cur = q[head++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          if (cx < x0) x0 = cx;
          if (cx > x1) x1 = cx;
          if (cy < y0) y0 = cy;
          if (cy > y1) y1 = cy;
          for (let d = 0; d < 8; d++) {
            const np = cur + dirs[d];
            const nx = np % w;
            const ny = (np - nx) / w;
            if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
            if (closedData[np] && silkLabels[np] === -1) {
              silkLabels[np] = id;
              q[tail++] = np;
            }
          }
        }
        silkComps.push({
          id,
          x0,
          y0,
          x1,
          y1,
          width: x1 - x0 + 1,
          height: y1 - y0 + 1,
          area: tail,
        });
      }
    }
  }

  const pushProposal = (
    matched: WorkPad[],
    kind: CvComponentProposal['kind'],
    extraBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = []
  ) => {
    matched.forEach((p) => usedPad.add(p.idx));
    const padPad = 8 * ls;
    let minX = Math.min(...matched.map((p) => p.x - p.r - padPad));
    let maxX = Math.max(...matched.map((p) => p.x + p.r + padPad));
    let minY = Math.min(...matched.map((p) => p.y - p.r - padPad));
    let maxY = Math.max(...matched.map((p) => p.y + p.r + padPad));
    for (const eb of extraBoxes) {
      minX = Math.min(minX, eb.x0 - 4 * ls);
      minY = Math.min(minY, eb.y0 - 4 * ls);
      maxX = Math.max(maxX, eb.x1 + 4 * ls);
      maxY = Math.max(maxY, eb.y1 + 4 * ls);
    }
    const bx = Math.max(0, minX * scaleX);
    const by = Math.max(0, minY * scaleY);
    const bx2 = Math.min(boardWidth, maxX * scaleX);
    const by2 = Math.min(boardHeight, maxY * scaleY);
    rawProposals.push({
      bbox: { x: bx, y: by, width: bx2 - bx, height: by2 - by },
      pads: matched,
      kind,
    });
  };

  // Helper: cluster aligned pads along a horizontal or vertical strip
  const groupColinearStrip = (cands: WorkPad[], axis: 'h' | 'v', perpTol: number, maxStep: number): WorkPad[][] => {
    const sorted = [...cands].sort((a, b) => (axis === 'h' ? a.x - b.x : a.y - b.y));
    const visited = new Set<number>();
    const chains: WorkPad[][] = [];
    for (const seed of sorted) {
      if (visited.has(seed.idx)) continue;
      const chain = [seed];
      visited.add(seed.idx);
      let sumPerp = axis === 'h' ? seed.y : seed.x;
      while (chain.length < 16) {
        const prev = chain[chain.length - 1];
        const prevM = axis === 'h' ? prev.x : prev.y;
        const meanP = sumPerp / chain.length;
        let best: WorkPad | null = null;
        let bestD = Infinity;
        for (const c of sorted) {
          if (visited.has(c.idx)) continue;
          const dm = (axis === 'h' ? c.x : c.y) - prevM;
          const dp = Math.abs((axis === 'h' ? c.y : c.x) - meanP);
          if (dm >= 14 * ls && dm <= maxStep && dp <= perpTol && dm < bestD) {
            bestD = dm;
            best = c;
          }
        }
        if (!best) break;
        chain.push(best);
        visited.add(best.idx);
        sumPerp += axis === 'h' ? best.y : best.x;
      }
      chains.push(chain);
    }
    return chains.sort((a, b) => b.length - a.length);
  };

  // =========================================================================
  // STAGE 1: Dual-Row IC Outline Detector (DIP / SOIC straddling silkscreen box)
  // =========================================================================
  const icComps = silkComps
    .filter(
      (c) =>
        c.width >= 26 * ls &&
        c.height >= 26 * ls &&
        c.width <= 320 * ls &&
        c.height <= 320 * ls &&
        c.area >= 40 * ls
    )
    .sort((a, b) => b.area - a.area);

  for (const sc of icComps) {
    const perimRatio = sc.area / Math.max(1, 2 * (sc.width + sc.height));
    if (perimRatio < 0.45) continue;

    // 1A. Horizontal IC rows flanking top & bottom edges of sc (like U1 DIP-8)
    {
      const topCands = workPads.filter(
        (p) =>
          !usedPad.has(p.idx) &&
          !p.isSecondary &&
          p.x >= sc.x0 - 16 * ls &&
          p.x <= sc.x1 + 16 * ls &&
          p.y >= sc.y0 - 30 * ls &&
          p.y <= sc.y0 + 6 * ls
      );
      const botCands = workPads.filter(
        (p) =>
          !usedPad.has(p.idx) &&
          !p.isSecondary &&
          p.x >= sc.x0 - 16 * ls &&
          p.x <= sc.x1 + 16 * ls &&
          p.y >= sc.y1 - 6 * ls &&
          p.y <= sc.y1 + 30 * ls
      );
      const topRow = groupColinearStrip(topCands, 'h', 7 * ls, 54 * ls)[0];
      const botRow = groupColinearStrip(botCands, 'h', 7 * ls, 54 * ls)[0];
      if (topRow && botRow && topRow.length >= 2 && botRow.length >= 2 && Math.abs(topRow.length - botRow.length) <= 1) {
        let alignedPairs = 0;
        for (const tp of topRow) {
          if (botRow.some((bp) => Math.abs(tp.x - bp.x) <= 11 * ls)) alignedPairs++;
        }
        if (alignedPairs >= Math.min(topRow.length, botRow.length) && alignedPairs >= 2 && topRow.length + botRow.length >= 6) {
          pushProposal([...topRow, ...botRow], 'ic', [sc]);
          continue;
        }
      }
    }

    // 1B. Vertical IC columns flanking left & right edges of sc
    {
      const leftCands = workPads.filter(
        (p) =>
          !usedPad.has(p.idx) &&
          !p.isSecondary &&
          p.y >= sc.y0 - 16 * ls &&
          p.y <= sc.y1 + 16 * ls &&
          p.x >= sc.x0 - 30 * ls &&
          p.x <= sc.x0 + 6 * ls
      );
      const rightCands = workPads.filter(
        (p) =>
          !usedPad.has(p.idx) &&
          !p.isSecondary &&
          p.y >= sc.y0 - 16 * ls &&
          p.y <= sc.y1 + 16 * ls &&
          p.x >= sc.x1 - 6 * ls &&
          p.x <= sc.x1 + 30 * ls
      );
      const leftCol = groupColinearStrip(leftCands, 'v', 7 * ls, 54 * ls)[0];
      const rightCol = groupColinearStrip(rightCands, 'v', 7 * ls, 54 * ls)[0];
      if (leftCol && rightCol && leftCol.length >= 2 && rightCol.length >= 2 && Math.abs(leftCol.length - rightCol.length) <= 1) {
        let alignedPairs = 0;
        for (const lp of leftCol) {
          if (rightCol.some((rp) => Math.abs(lp.y - rp.y) <= 11 * ls)) alignedPairs++;
        }
        if (alignedPairs >= Math.min(leftCol.length, rightCol.length) && alignedPairs >= 2 && leftCol.length + rightCol.length >= 6) {
          pushProposal([...leftCol, ...rightCol], 'ic', [sc]);
          continue;
        }
      }
    }
  }

  // 1C. Direct Silkscreen-Outline Dual-Row IC Detector (handles ICs where traces split the outline box, e.g. TILT SENSOR)
  {
    const hasSilkLineBand = (x0: number, y0: number, x1: number, y1: number): number => {
      const len = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0)));
      let hits = 0;
      for (let k = 0; k <= len; k++) {
        const cx = Math.round(x0 + ((x1 - x0) * k) / len);
        const cy = Math.round(y0 + ((y1 - y0) * k) / len);
        let found = false;
        for (let dy = -3; dy <= 3 && !found; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx >= 1 && nx < w - 1 && ny >= 1 && ny < h - 1 && silkOnly[ny * w + nx]) {
              found = true;
              break;
            }
          }
        }
        if (found) hits++;
      }
      return hits / (len + 1);
    };

    for (const axis of ['v', 'h'] as const) {
      const primLeft = workPads.filter((p) => !usedPad.has(p.idx) && !p.isSecondary);
      const strips = groupColinearStrip(primLeft, axis, 7 * ls, 48 * ls).filter((s) => s.length >= 3);
      for (let i = 0; i < strips.length; i++) {
        const sa = strips[i];
        if (sa.some((p) => usedPad.has(p.idx))) continue;
        for (let j = i + 1; j < strips.length; j++) {
          const sb = strips[j];
          if (sb.some((p) => usedPad.has(p.idx))) continue;
          if (Math.abs(sa.length - sb.length) > 1) continue;
          const perpA = sa.reduce((s, p) => s + (axis === 'v' ? p.x : p.y), 0) / sa.length;
          const perpB = sb.reduce((s, p) => s + (axis === 'v' ? p.x : p.y), 0) / sb.length;
          const rowSep = Math.abs(perpA - perpB);
          if (rowSep < 38 * ls || rowSep > 135 * ls) continue;

          // Require aligned opposite pin coordinates
          let aligned = 0;
          for (const pa of sa) {
            const ma = axis === 'v' ? pa.y : pa.x;
            if (sb.some((pb) => Math.abs(ma - (axis === 'v' ? pb.y : pb.x)) <= 10 * ls)) aligned++;
          }
          if (aligned < Math.min(sa.length, sb.length)) continue;

          // Verify an IC silkscreen outline sits BETWEEN the two rows (left/right sidebars + top/bottom caps)
          const minMain = Math.min(...[...sa, ...sb].map((p) => (axis === 'v' ? p.y : p.x))) - 14 * ls;
          const maxMain = Math.max(...[...sa, ...sb].map((p) => (axis === 'v' ? p.y : p.x))) + 14 * ls;
          const lowPerp = Math.min(perpA, perpB) + 12 * ls;
          const highPerp = Math.max(perpA, perpB) - 12 * ls;
          if (highPerp <= lowPerp + 12 * ls) continue;

          const edge1 =
            axis === 'v'
              ? hasSilkLineBand(lowPerp, minMain, lowPerp, maxMain)
              : hasSilkLineBand(minMain, lowPerp, maxMain, lowPerp);
          const edge2 =
            axis === 'v'
              ? hasSilkLineBand(highPerp, minMain, highPerp, maxMain)
              : hasSilkLineBand(minMain, highPerp, maxMain, highPerp);
          const cap1 =
            axis === 'v'
              ? hasSilkLineBand(lowPerp, minMain, highPerp, minMain)
              : hasSilkLineBand(minMain, lowPerp, minMain, highPerp);
          const cap2 =
            axis === 'v'
              ? hasSilkLineBand(lowPerp, maxMain, highPerp, maxMain)
              : hasSilkLineBand(maxMain, lowPerp, maxMain, highPerp);

          // Check outer border walls too in case outline is tighter to pins
          const bestEdge1 = Math.max(
            edge1,
            axis === 'v'
              ? hasSilkLineBand(lowPerp + 4 * ls, minMain, lowPerp + 4 * ls, maxMain)
              : hasSilkLineBand(minMain, lowPerp + 4 * ls, maxMain, lowPerp + 4 * ls)
          );
          const bestEdge2 = Math.max(
            edge2,
            axis === 'v'
              ? hasSilkLineBand(highPerp - 4 * ls, minMain, highPerp - 4 * ls, maxMain)
              : hasSilkLineBand(minMain, highPerp - 4 * ls, maxMain, highPerp - 4 * ls)
          );

          if (bestEdge1 >= 0.36 && bestEdge2 >= 0.36 && (cap1 >= 0.3 || cap2 >= 0.3)) {
            const box =
              axis === 'v'
                ? { x0: lowPerp, y0: minMain, x1: highPerp, y1: maxMain }
                : { x0: minMain, y0: lowPerp, x1: maxMain, y1: highPerp };
            pushProposal([...sa, ...sb], 'ic', [box]);
            break;
          }
        }
      }
    }
  }

  // =========================================================================
  // STAGE 2: Topologically Enclosed Silkscreen Courtyards (Headers, TO-92, etc.)
  // =========================================================================
  const rayEnclosedInComp = (px: number, py: number, sc: SilkComp): boolean => {
    const ix = Math.round(px);
    const iy = Math.round(py);
    const tol = 3 * ls;
    if (ix < sc.x0 - tol || ix > sc.x1 + tol || iy < sc.y0 - tol || iy > sc.y1 + tol) {
      return false;
    }
    const scanDir = (dx: number, dy: number): boolean => {
      let x = ix;
      let y = iy;
      while (x >= sc.x0 - tol && x <= sc.x1 + tol && y >= sc.y0 - tol && y <= sc.y1 + tol) {
        const cx = Math.max(1, Math.min(w - 2, x));
        const cy = Math.max(1, Math.min(h - 2, y));
        if (silkLabels[cy * w + cx] === sc.id) return true;
        x += dx;
        y += dy;
      }
      return false;
    };
    const hitL = scanDir(-1, 0);
    const hitR = scanDir(1, 0);
    const hitU = scanDir(0, -1);
    const hitD = scanDir(0, 1);
    const count = (hitL ? 1 : 0) + (hitR ? 1 : 0) + (hitU ? 1 : 0) + (hitD ? 1 : 0);
    return count >= 3 || (count === 2 && ((hitL && hitR) || (hitU && hitD)));
  };

  const courtyardComps = silkComps
    .filter(
      (c) =>
        c.width >= 20 * ls &&
        c.height >= 20 * ls &&
        c.width <= 360 * ls &&
        c.height <= 360 * ls &&
        c.area >= 32 * ls
    )
    .sort((a, b) => a.area - b.area);

  for (const sc of courtyardComps) {
    const insidePrimary = workPads.filter(
      (p) => !usedPad.has(p.idx) && !p.isSecondary && rayEnclosedInComp(p.x, p.y, sc)
    );

    // Case A: Compact enclosed silkscreen box with cool-silver/secondary pads only (e.g. P1 PIEZO)
    if (insidePrimary.length === 0) {
      const boxAr = Math.max(sc.width / Math.max(1, sc.height), sc.height / Math.max(1, sc.width));
      const perimRatio = sc.area / Math.max(1, 2 * (sc.width + sc.height));
      if (boxAr >= 1.8 && perimRatio >= 0.7 && sc.area >= 220 * ls) {
        const axis: 'h' | 'v' = sc.width >= sc.height ? 'h' : 'v';
        const midPerp = axis === 'h' ? (sc.y0 + sc.y1) * 0.5 : (sc.x0 + sc.x1) * 0.5;
        const secInside = workPads
          .filter(
            (p) =>
              !usedPad.has(p.idx) &&
              p.isSecondary &&
              !p.isSilkRing &&
              rayEnclosedInComp(p.x, p.y, sc) &&
              Math.abs((axis === 'h' ? p.y : p.x) - midPerp) <= 7 * ls
          )
          .sort((a, b) => (axis === 'h' ? a.x - b.x : a.y - b.y));
        if (secInside.length >= 2) {
          pushProposal(secInside, secInside.length >= 3 ? 'header' : 'courtyard', [sc]);
        }
      }
      continue;
    }

    // Filter out tiny stray marker-box false pads inside large terminal courtyards (e.g. LED P8 [A]/[C] markers)
    const maxR = Math.max(...insidePrimary.map((p) => p.r));
    let cleanPrimary = insidePrimary;
    if (maxR >= 12 * ls && insidePrimary.length >= 3) {
      const largeOnes = insidePrimary.filter((p) => p.r >= maxR * 0.72);
      if (largeOnes.length >= 2) {
        cleanPrimary = largeOnes;
      }
    }

    let matchedPads = [...cleanPrimary];
    const extraBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [sc];

    if (cleanPrimary.length >= 2) {
      const spanX = Math.max(...cleanPrimary.map((p) => p.x)) - Math.min(...cleanPrimary.map((p) => p.x));
      const spanY = Math.max(...cleanPrimary.map((p) => p.y)) - Math.min(...cleanPrimary.map((p) => p.y));
      const axis: 'h' | 'v' = spanX >= spanY ? 'h' : 'v';
      const sorted = [...cleanPrimary].sort((a, b) => (axis === 'h' ? a.x - b.x : a.y - b.y));
      const perpMean = sorted.reduce((s, p) => s + (axis === 'h' ? p.y : p.x), 0) / sorted.length;
      const allPerpAligned = sorted.every(
        (p) => Math.abs((axis === 'h' ? p.y : p.x) - perpMean) <= 5.5 * ls
      );

      if (allPerpAligned) {
        const steps = sorted.slice(1).map((p, k) => (axis === 'h' ? p.x - sorted[k].x : p.y - sorted[k].y));
        const minStep = Math.min(...steps);
        const estPitch =
          sorted.length === 2 && minStep > 52 * ls && minStep < 105 * ls ? minStep / 2 : minStep;

        // Extend ±1 pitch along row axis if a broken corner piece split one pad just outside sc (e.g. P6 left pad)
        if (estPitch >= 20 * ls && estPitch <= 65 * ls) {
          let changed = true;
          while (changed) {
            changed = false;
            const curMin = Math.min(...matchedPads.map((p) => (axis === 'h' ? p.x : p.y)));
            const curMax = Math.max(...matchedPads.map((p) => (axis === 'h' ? p.x : p.y)));
            for (const cand of workPads) {
              if (usedPad.has(cand.idx) || cand.isSecondary) continue;
              if (matchedPads.some((m) => m.idx === cand.idx)) continue;
              const cm = axis === 'h' ? cand.x : cand.y;
              const cp = axis === 'h' ? cand.y : cand.x;
              if (Math.abs(cp - perpMean) > 5 * ls) continue;
              if (
                Math.abs(curMin - cm - estPitch) <= 6 * ls ||
                Math.abs(cm - curMax - estPitch) <= 6 * ls
              ) {
                // Verify silkscreen outline covers that neighbor pad above/below (broken courtyard corner)
                const checkOff = 18 * ls;
                let hasTopSilk = false;
                let hasBotSilk = false;
                for (let o = 8; o <= checkOff; o++) {
                  const sx1 = Math.round(axis === 'h' ? cand.x : cand.x - o);
                  const sy1 = Math.round(axis === 'h' ? cand.y - o : cand.y);
                  const sx2 = Math.round(axis === 'h' ? cand.x : cand.x + o);
                  const sy2 = Math.round(axis === 'h' ? cand.y + o : cand.y);
                  if (sx1 >= 1 && sx1 < w - 1 && sy1 >= 1 && sy1 < h - 1 && closedData[sy1 * w + sx1]) {
                    hasTopSilk = true;
                  }
                  if (sx2 >= 1 && sx2 < w - 1 && sy2 >= 1 && sy2 < h - 1 && closedData[sy2 * w + sx2]) {
                    hasBotSilk = true;
                  }
                }
                if (hasTopSilk && hasBotSilk) {
                  matchedPads.push(cand);
                  changed = true;
                }
              }
            }
          }
        }

        // Also promote any enclosed metallic secondary annular pad sitting on the exact row & pitch
        const insideSec = workPads.filter(
          (p) =>
            !usedPad.has(p.idx) &&
            p.isSecondary &&
            !p.isSilkRing &&
            rayEnclosedInComp(p.x, p.y, sc) &&
            Math.abs((axis === 'h' ? p.y : p.x) - perpMean) <= 5.0 * ls
        );
        for (const sec of insideSec) {
          const sm = axis === 'h' ? sec.x : sec.y;
          const matchesPitch = matchedPads.some((p) => {
            const d = Math.abs(sm - (axis === 'h' ? p.x : p.y));
            return Math.abs(d - estPitch) <= Math.max(6 * ls, estPitch * 0.22);
          });
          if (matchesPitch) {
            matchedPads.push(sec);
          }
        }
      }
    }

    if (matchedPads.length < 2 || matchedPads.length > 16) continue;
    const spanX = Math.max(...matchedPads.map((p) => p.x)) - Math.min(...matchedPads.map((p) => p.x));
    const spanY = Math.max(...matchedPads.map((p) => p.y)) - Math.min(...matchedPads.map((p) => p.y));
    if (matchedPads.length === 2 && Math.hypot(spanX, spanY) > 135 * ls) continue;
    if (spanX > 320 * ls || spanY > 320 * ls) continue;
    // Reject silkscreen text runs ('RESI', 'SENSOR') if somehow enclosed by small letter contours
    const avgPadArea = matchedPads.reduce((s, p) => s + p.area, 0) / matchedPads.length;
    if (matchedPads.every((p) => p.isSecondary) && avgPadArea < 160 * ls * ls) continue;

    const kind: CvComponentProposal['kind'] =
      matchedPads.length >= 6
        ? 'ic'
        : matchedPads.length >= 3 && Math.min(spanX, spanY) < 16 * ls
          ? 'header'
          : 'courtyard';
    pushProposal(matchedPads, kind, extraBoxes);
  }

  // =========================================================================
  // STAGE 2B: Silkscreen-Bracketed Linear Headers (broken-corner courtyards like P1 PIEZO)
  // =========================================================================
  {
    const bandSilkCoverage = (x0: number, y0: number, x1: number, y1: number): number => {
      const len = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0)));
      let hits = 0;
      for (let k = 0; k <= len; k++) {
        const cx = Math.round(x0 + ((x1 - x0) * k) / len);
        const cy = Math.round(y0 + ((y1 - y0) * k) / len);
        let found = false;
        for (let dy = -3; dy <= 3 && !found; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx >= 1 && nx < w - 1 && ny >= 1 && ny < h - 1 && silkOnly[ny * w + nx]) {
              found = true;
              break;
            }
          }
        }
        if (found) hits++;
      }
      return hits / (len + 1);
    };

    for (const axis of ['h', 'v'] as const) {
      const remPrim2B = workPads.filter((p) => !usedPad.has(p.idx) && !p.isSecondary);
      const chains = groupColinearStrip(remPrim2B, axis, 6 * ls, 50 * ls);
      for (const chain of chains) {
        if (chain.length < 3 || chain.some((p) => usedPad.has(p.idx))) continue;
        // Require uniform pitch & pad radius across the header strip
        const coords = chain.map((p) => (axis === 'h' ? p.x : p.y));
        const diffs = coords.slice(1).map((c, k) => c - coords[k]);
        const minD = Math.min(...diffs);
        const maxD = Math.max(...diffs);
        if (maxD > minD * 1.35 || maxD > 48 * ls) continue;
        const minR = Math.min(...chain.map((p) => p.r));
        const maxR = Math.max(...chain.map((p) => p.r));
        if (maxR / Math.max(1, minR) > 1.45) continue;

        const minMain = coords[0] - 10 * ls;
        const maxMain = coords[coords.length - 1] + 10 * ls;
        const meanPerp = chain.reduce((s, p) => s + (axis === 'h' ? p.y : p.x), 0) / chain.length;

        let bestTopCov = 0;
        let bestBotCov = 0;
        let bestOffTop = 16 * ls;
        let bestOffBot = 16 * ls;
        for (let off = Math.round(13 * ls); off <= Math.round(24 * ls); off += 2) {
          const cTop =
            axis === 'h'
              ? bandSilkCoverage(minMain, meanPerp - off, maxMain, meanPerp - off)
              : bandSilkCoverage(meanPerp - off, minMain, meanPerp - off, maxMain);
          const cBot =
            axis === 'h'
              ? bandSilkCoverage(minMain, meanPerp + off, maxMain, meanPerp + off)
              : bandSilkCoverage(meanPerp + off, minMain, meanPerp + off, maxMain);
          if (cTop > bestTopCov) {
            bestTopCov = cTop;
            bestOffTop = off;
          }
          if (cBot > bestBotCov) {
            bestBotCov = cBot;
            bestOffBot = off;
          }
        }
        if (bestTopCov >= 0.55 && bestBotCov >= 0.55) {
          const box =
            axis === 'h'
              ? { x0: minMain - 6 * ls, y0: meanPerp - bestOffTop, x1: maxMain + 6 * ls, y1: meanPerp + bestOffBot }
              : { x0: meanPerp - bestOffTop, y0: minMain - 6 * ls, x1: meanPerp + bestOffBot, y1: maxMain + 6 * ls };
          pushProposal(chain, 'header', [box]);
        }
      }
    }
  }

  // =========================================================================
  // STAGE 3: 2-Pin Silkscreen-Bridged Discretes (Resistors, Diodes, Capacitors)
  //          WITH Open-Pad Completion — runs BEFORE bare linear row grouping!
  // =========================================================================
  interface PairCand {
    a: WorkPad;
    b: WorkPad;
    score: number;
    bodyComp: SilkComp | null;
  }

  const scoreDiscreteSilkBridge = (a: WorkPad, b: WorkPad): PairCand | null => {
    if (a.isSecondary && b.isSecondary) return null;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    const dist = Math.hypot(dx, dy);

    if (dist < 22 * ls || dist > 160 * ls) return null;
    const isCardinal = absDx <= 11 * ls || absDy <= 11 * ls;
    if (!isCardinal && dist > 105 * ls) return null;

    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;

    // Ensure no other primary pad lies directly between A and B
    for (const mid of workPads) {
      if (mid.isSecondary || mid.idx === a.idx || mid.idx === b.idx) continue;
      const proj = (mid.x - a.x) * ux + (mid.y - a.y) * uy;
      const perp = Math.abs((mid.x - a.x) * nx + (mid.y - a.y) * ny);
      if (proj > 10 * ls && proj < dist - 10 * ls && perp < 12 * ls) {
        return null;
      }
    }

    if (isCardinal) {
      let stubAHits = 0;
      let stubACnt = 0;
      let stubBHits = 0;
      let stubBCnt = 0;
      let railPosSlices = 0;
      let railNegSlices = 0;
      let midCapCrossSlices = 0;
      let midSliceCount = 0;
      let bodySliceCount = 0;
      const compCounts = new Map<number, number>();

      for (let t = 0.12; t <= 0.88; t += 0.03) {
        const cx = a.x + dx * t;
        const cy = a.y + dy * t;
        let centerHit = false;
        let rPos = false;
        let rNeg = false;
        let capSpan = 0;

        for (let o = -Math.round(18 * ls); o <= Math.round(18 * ls); o++) {
          const sx = Math.round(cx + nx * o);
          const sy = Math.round(cy + ny * o);
          if (sx < 1 || sx >= w - 1 || sy < 1 || sy >= h - 1) continue;
          const p = sy * w + sx;
          if (silkOnly[p]) {
            if (Math.abs(o) <= 4 * ls) centerHit = true;
            if (o >= 5 * ls && o <= 18 * ls) rPos = true;
            if (o <= -5 * ls && o >= -18 * ls) rNeg = true;
            if (Math.abs(o) <= 13 * ls) capSpan++;
            const lbl = silkLabels[p];
            if (lbl !== -1) compCounts.set(lbl, (compCounts.get(lbl) || 0) + 1);
          }
        }

        if (t <= 0.34) {
          stubACnt++;
          if (centerHit) stubAHits++;
        } else if (t >= 0.66) {
          stubBCnt++;
          if (centerHit) stubBHits++;
        }
        if (t >= 0.25 && t <= 0.75) {
          bodySliceCount++;
          if (rPos) railPosSlices++;
          if (rNeg) railNegSlices++;
        }
        if (t >= 0.36 && t <= 0.64) {
          midSliceCount++;
          if (capSpan >= 6 * ls) midCapCrossSlices++;
        }
      }

      const stubARatio = stubACnt > 0 ? stubAHits / stubACnt : 0;
      const stubBRatio = stubBCnt > 0 ? stubBHits / stubBCnt : 0;
      const bothStubs = Math.min(stubARatio, stubBRatio) >= 0.28 && (stubARatio + stubBRatio) * 0.5 >= 0.42;

      const hasResistorRails =
        dist >= 42 * ls &&
        railPosSlices >= Math.ceil(bodySliceCount * 0.45) &&
        railNegSlices >= Math.ceil(bodySliceCount * 0.45);
      const hasCapPlates =
        dist >= 30 * ls &&
        dist <= 115 * ls &&
        midCapCrossSlices >= Math.max(2, Math.ceil(midSliceCount * 0.28));

      let bestComp: SilkComp | null = null;
      let bestHits = 0;
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      for (const [cid, hits] of compCounts.entries()) {
        const sc = silkComps[cid];
        if (!sc) continue;
        if (sc.width > 160 * ls || sc.height > 160 * ls) continue;
        const scCx = (sc.x0 + sc.x1) * 0.5;
        const scCy = (sc.y0 + sc.y1) * 0.5;
        if (Math.hypot(scCx - midX, scCy - midY) <= dist * 0.45 && hits > bestHits) {
          bestHits = hits;
          bestComp = sc;
        }
      }

      const isCompactLoop = dist <= 52 * ls && bestComp !== null && bestHits >= 12 * ls;

      if (!((bothStubs && (hasResistorRails || hasCapPlates)) || (hasResistorRails && bestComp) || isCompactLoop)) {
        return null;
      }

      if (b.isSecondary && !(hasResistorRails || (hasCapPlates && bothStubs))) {
        return null;
      }

      // Guard against bridging a true pad to a random secondary artifact (e.g. wavy AC/buzzer icon)
      // when there is NO centered resistor/capacitor body component nor thick silk rails
      if (b.isSecondary && !hasResistorRails && !bestComp) {
        return null;
      }
      // Cool silver rings (isSilkRing) require unmistakable resistor rails + axial leads to be promoted
      if (b.isSilkRing && !(hasResistorRails && bothStubs && bestComp)) {
        return null;
      }

      const score =
        (hasResistorRails ? 55 : 0) +
        (hasCapPlates ? 42 : 0) +
        (bothStubs ? 35 : 0) +
        (bestComp ? 25 : 0) -
        (b.isSecondary ? 8 : 0) -
        dist * 0.12;
      return { a, b, score, bodyComp: bestComp };
    }

    // Diagonal circular radial discrete (e.g. C6 radial capacitor with circle between pads)
    if (b.isSecondary) {
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      for (const sc of silkComps) {
        if (sc.width < 24 * ls || sc.width > 110 * ls || sc.height < 24 * ls || sc.height > 110 * ls) continue;
        const ar = sc.width / Math.max(1, sc.height);
        if (ar < 0.7 || ar > 1.45) continue;
        const scCx = (sc.x0 + sc.x1) * 0.5;
        const scCy = (sc.y0 + sc.y1) * 0.5;
        if (Math.hypot(scCx - midX, scCy - midY) > 22 * ls) continue;
        const da = Math.hypot(a.x - scCx, a.y - scCy);
        const db = Math.hypot(b.x - scCx, b.y - scCy);
        const rEst = (sc.width + sc.height) * 0.25;
        if (Math.abs(da - rEst) <= 12 * ls && Math.abs(db - rEst) <= 12 * ls && dist >= rEst * 1.4) {
          return { a, b, score: 65 - dist * 0.1, bodyComp: sc };
        }
      }
      return null;
    }

    // Compact primary-primary pair touching a curved/square silkscreen symbol (e.g. H2)
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    for (const sc of silkComps) {
      if (sc.width < 16 * ls || sc.width > 80 * ls || sc.height < 16 * ls || sc.height > 80 * ls) continue;
      const scCx = (sc.x0 + sc.x1) * 0.5;
      const scCy = (sc.y0 + sc.y1) * 0.5;
      if (dist <= 45 * ls && Math.hypot(scCx - midX, scCy - midY) <= 22 * ls && sc.area >= 24 * ls) {
        return { a, b, score: 52 - dist * 0.15, bodyComp: sc };
      }
    }
    return null;
  };

  const discretePairs: PairCand[] = [];
  const remStage3 = workPads.filter((p) => !usedPad.has(p.idx));
  for (let i = 0; i < remStage3.length; i++) {
    const a = remStage3[i];
    if (a.isSecondary) continue;
    for (let j = 0; j < remStage3.length; j++) {
      if (i === j) continue;
      const b = remStage3[j];
      if (!b.isSecondary && j < i) continue;
      const cand = scoreDiscreteSilkBridge(a, b);
      if (cand) discretePairs.push(cand);
    }
  }
  discretePairs.sort((p, q) => q.score - p.score);

  for (const pr of discretePairs) {
    if (usedPad.has(pr.a.idx) || usedPad.has(pr.b.idx)) continue;
    const extra = pr.bodyComp ? [pr.bodyComp] : [];
    pushProposal([pr.a, pr.b], 'discrete', extra);
  }

  // =========================================================================
  // STAGE 4: Remaining Bare Un-Boxed Linear Headers (>= 3 uniform colinear pads)
  //          Also supports 2 primary pads bridged at exact midpoint by a secondary pad (e.g. JW1)
  // =========================================================================
  for (const axis of ['h', 'v'] as const) {
    const remPrim4 = workPads.filter((p) => !usedPad.has(p.idx) && !p.isSecondary);
    const chains = groupColinearStrip(remPrim4, axis, 7 * ls, 68 * ls);
    for (const chain of chains) {
      if (chain.some((p) => usedPad.has(p.idx))) continue;
      if (chain.length >= 3) {
        const coords = chain.map((p) => (axis === 'h' ? p.x : p.y));
        const diffs = coords.slice(1).map((c, k) => c - coords[k]);
        const medPitch = [...diffs].sort((a, b) => a - b)[Math.floor(diffs.length / 2)];
        let keep = chain;
        if (diffs[0] > medPitch * 1.28) keep = keep.slice(1);
        if (keep.length >= 3) {
          const kd = keep.slice(1).map((p, k) => (axis === 'h' ? p.x - keep[k].x : p.y - keep[k].y));
          if (kd[kd.length - 1] > medPitch * 1.28) keep = keep.slice(0, -1);
        }
        if (keep.length >= 3) {
          pushProposal(keep, 'header');
          continue;
        }
      }

      // Check 2-pad primary strip bridged cleanly at midpoint by a secondary annular pad (e.g. 3-pin)
      // or tight-pitch bare 2-pin jumper/header (e.g. JW1 at ~31px pitch)
      if (chain.length === 2) {
        const [pa, pb] = chain;
        const d = Math.hypot(pb.x - pa.x, pb.y - pa.y);
        if (d >= 26 * ls && d <= 56 * ls) {
          const mx = (pa.x + pb.x) * 0.5;
          const my = (pa.y + pb.y) * 0.5;
          const midSec = workPads.find(
            (s) => !usedPad.has(s.idx) && s.isSecondary && Math.hypot(s.x - mx, s.y - my) <= 6 * ls
          );
          if (midSec) {
            pushProposal([pa, midSec, pb], 'header');
            continue;
          }
        }
        const rRatio = Math.max(pa.r, pb.r) / Math.max(1, Math.min(pa.r, pb.r));
        if (d >= 20 * ls && d <= 44 * ls && rRatio <= 1.45) {
          pushProposal([pa, pb], 'header');
        }
      }
    }
  }

  rawProposals.sort((a, b) => {
    const rowA = Math.round(a.bbox.y / (boardHeight * 0.08));
    const rowB = Math.round(b.bbox.y / (boardHeight * 0.08));
    if (rowA !== rowB) return rowA - rowB;
    return a.bbox.x - b.bbox.x;
  });

  // Return all primary pads plus any promoted secondary pads that matched a real component
  const finalPads: CvPadFeature[] = workPads
    .filter((p) => !p.isSecondary || usedPad.has(p.idx))
    .map((p) => toCanonicalPad(p));

  const proposals: CvComponentProposal[] = rawProposals.slice(0, 64).map((p, idx) => ({
    id: idx + 1,
    bbox: p.bbox,
    pads: p.pads.map((wp) => toCanonicalPad(wp)),
    kind: p.kind,
  }));

  return { pads: finalPads, proposals };
}

/**
 * Extracts deterministic CV component footprint proposals in canonical board coordinates
 * using high-resolution (1350px) Silkscreen-Topology-First recognition.
 */
export function extractCvComponentProposals(
  sourceCanvas: HTMLCanvasElement,
  boardWidth: number,
  boardHeight: number,
  side: BoardSide = 'top'
): { pads: CvPadFeature[]; proposals: CvComponentProposal[] } {
  const buf = analyzePcbFeatureBuffers(sourceCanvas, boardWidth, boardHeight, 1350);
  if (!buf) return { pads: [], proposals: [] };
  return extractCvComponentProposalsFromBuffers(buf, boardWidth, boardHeight, side);
}

/**
 * Generates compact zoomed JPEG Contact Sheet batches from CV-detected component proposals.
 */
export function createProposalContactSheets(
  sourceCanvas: HTMLCanvasElement,
  proposals: CvComponentProposal[],
  boardWidth: number,
  boardHeight: number,
  batchSize = 8
): ProposalContactSheetBatch[] {
  if (proposals.length === 0) return [];
  const scaleX = sourceCanvas.width / Math.max(1, boardWidth);
  const scaleY = sourceCanvas.height / Math.max(1, boardHeight);

  const cols = 3;
  const cellW = 320;
  const headerH = 22;
  const rotStripH = 44;
  const imgAreaH = 182;
  const cellH = headerH + imgAreaH + rotStripH;
  const padGap = 8;

  const batches: ProposalContactSheetBatch[] = [];
  for (let start = 0; start < proposals.length; start += batchSize) {
    const slice = proposals.slice(start, start + batchSize);
    const rows = Math.ceil(slice.length / cols);
    const sheetW = cols * cellW + (cols + 1) * padGap;
    const sheetH = rows * cellH + (rows + 1) * padGap;

    const canvas = document.createElement('canvas');
    canvas.width = sheetW;
    canvas.height = sheetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#0B1120';
    ctx.fillRect(0, 0, sheetW, sheetH);

    const items: ContactSheetItemMeta[] = [];

    slice.forEach((prop, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const cellX = padGap + col * (cellW + padGap);
      const cellY = padGap + row * (cellH + padGap);

      ctx.fillStyle = '#1E293B';
      ctx.fillRect(cellX, cellY, cellW, headerH);
      ctx.fillStyle = '#38BDF8';
      ctx.font = '700 13px "JetBrains Mono", monospace';
      ctx.fillText(`#${prop.id}  (${prop.pads.length} pads · ${prop.kind})`, cellX + 8, cellY + 15);

      const imgAreaY = cellY + headerH;

      const ctxMargin = Math.max(54, Math.round(Math.max(prop.bbox.width, prop.bbox.height) * 0.78));
      const bx0 = Math.max(0, prop.bbox.x - ctxMargin);
      const by0 = Math.max(0, prop.bbox.y - ctxMargin);
      const bx1 = Math.min(boardWidth, prop.bbox.x + prop.bbox.width + ctxMargin);
      const by1 = Math.min(boardHeight, prop.bbox.y + prop.bbox.height + ctxMargin);

      const cropW = Math.max(20, bx1 - bx0);
      const cropH = Math.max(20, by1 - by0);
      const fitScale = Math.min(cellW / cropW, imgAreaH / cropH);
      const drawW = cropW * fitScale;
      const drawH = cropH * fitScale;
      const drawX = cellX + (cellW - drawW) / 2;
      const drawY = imgAreaY + (imgAreaH - drawH) / 2;

      ctx.fillStyle = '#0F172A';
      ctx.fillRect(cellX, imgAreaY, cellW, imgAreaH);

      ctx.drawImage(
        sourceCanvas,
        bx0 * scaleX,
        by0 * scaleY,
        cropW * scaleX,
        cropH * scaleY,
        drawX,
        drawY,
        drawW,
        drawH
      );

      const tx = drawX + (prop.bbox.x - bx0) * fitScale;
      const ty = drawY + (prop.bbox.y - by0) * fitScale;
      const tw = prop.bbox.width * fitScale;
      const th = prop.bbox.height * fitScale;

      ctx.save();
      ctx.strokeStyle = '#22D3EE';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(tx, ty, tw, th);

      ctx.fillStyle = '#22D3EE';
      for (const pad of prop.pads) {
        const px = drawX + (pad.x - bx0) * fitScale;
        const py = drawY + (pad.y - by0) * fitScale;
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      const stripY = imgAreaY + imgAreaH;
      ctx.fillStyle = '#090D16';
      ctx.fillRect(cellX, stripY, cellW, rotStripH);
      ctx.save();
      ctx.beginPath();
      ctx.rect(cellX, stripY, cellW, rotStripH);
      ctx.clip();
      const sPadX = Math.max(48, prop.bbox.width * 0.55);
      const sb0 = Math.max(0, prop.bbox.x - sPadX);
      const sb1 = Math.min(boardWidth, prop.bbox.x + prop.bbox.width + sPadX);
      const sy0 = Math.max(0, prop.bbox.y - 36);
      const sy1 = Math.min(boardHeight, prop.bbox.y + prop.bbox.height + 36);
      ctx.translate(cellX + cellW / 2, stripY + rotStripH / 2);
      ctx.rotate(Math.PI);
      ctx.drawImage(
        sourceCanvas,
        sb0 * scaleX,
        sy0 * scaleY,
        Math.max(20, sb1 - sb0) * scaleX,
        Math.max(20, sy1 - sy0) * scaleY,
        -cellW / 2,
        -rotStripH / 2,
        cellW,
        rotStripH
      );
      ctx.restore();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(cellX, stripY, 44, 15);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillText('180deg', cellX + 4, stripY + 11);

      items.push({
        proposalId: prop.id,
        kind: prop.kind,
        padCount: prop.pads.length,
        gridRow: row + 1,
        gridCol: col + 1,
      });
    });

    batches.push({
      sheetBase64: canvas.toDataURL('image/jpeg', 0.88),
      mimeType: 'image/jpeg',
      items,
    });
  }

  return batches;
}

const VALID_CATEGORIES = new Set<ComponentCategory>([
  'ic',
  'resistor',
  'capacitor',
  'inductor',
  'diode',
  'led',
  'connector',
  'crystal',
  'switch',
  'transistor',
  'other',
]);

const VALID_PIN_TYPES = new Set<PinElectricalType>([
  'power_in',
  'power_out',
  'input',
  'output',
  'bidirectional',
  'passive',
  'nc',
]);

export function buildComponentFromProposal(
  proposal: CvComponentProposal,
  aiItem: any,
  side: BoardSide
): DetectedComponent {
  const id = `comp_${Date.now()}_${proposal.id}_${Math.random().toString(36).slice(2, 6)}`;
  const rawCat = String(aiItem.category || 'other').toLowerCase() as ComponentCategory;
  const category: ComponentCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : 'other';

  const pads = [...proposal.pads];
  const spanX = Math.max(...pads.map((p) => p.x)) - Math.min(...pads.map((p) => p.x));
  const spanY = Math.max(...pads.map((p) => p.y)) - Math.min(...pads.map((p) => p.y));

  let orderedPads: CvPadFeature[];
  if (pads.length >= 6 && Math.min(spanX, spanY) > 18) {
    const cx = pads.reduce((s, p) => s + p.x, 0) / pads.length;
    const leftSide = pads.filter((p) => p.x < cx).sort((a, b) => a.y - b.y);
    const rightSide = pads.filter((p) => p.x >= cx).sort((a, b) => b.y - a.y);
    orderedPads = [...leftSide, ...rightSide];
  } else {
    orderedPads = pads.sort((a, b) =>
      spanX >= spanY ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x
    );
  }

  const pkg = String(aiItem.package || (pads.length >= 3 ? `HDR-1x${pads.length}` : 'Axial-0.4')).trim();
  const pkgIsTht = isComponentThroughHolePackage(pkg, category);
  const rawPins = Array.isArray(aiItem.pins) ? aiItem.pins : [];
  const pins: PinDefinition[] = orderedPads.map((pad, idx) => {
    const rp = rawPins[idx] || {};
    const rawType = String(rp.pinType || 'passive').toLowerCase() as PinElectricalType;
    return {
      id: `${id}_p_${idx + 1}`,
      pinNumber: String(rp.pinNumber || idx + 1),
      pinName: String(rp.pinName || `${idx + 1}`),
      pinType: VALID_PIN_TYPES.has(rawType) ? rawType : 'passive',
      netId: null,
      x: Math.round(pad.x * 10) / 10,
      y: Math.round(pad.y * 10) / 10,
      isThroughHole: Boolean(pad.hasDrill || pkgIsTht),
    };
  });

  return {
    id,
    designator: String(aiItem.designator || `U${proposal.id}`).trim(),
    partNumber: String(aiItem.partNumber || aiItem.package || 'Component').trim(),
    package: pkg,
    topMarking: String(aiItem.topMarking || '').trim(),
    datasheetSummary: String(aiItem.datasheetSummary || 'Identified via CV footprint & silkscreen analysis.').trim(),
    category,
    side,
    bbox: {
      x: Math.round(proposal.bbox.x),
      y: Math.round(proposal.bbox.y),
      width: Math.max(18, Math.round(proposal.bbox.width)),
      height: Math.max(18, Math.round(proposal.bbox.height)),
    },
    confidence: typeof aiItem.confidence === 'number' ? aiItem.confidence : 0.9,
    pins,
  };
}

export function createFramedScanView(
  sourceCanvas: HTMLCanvasElement,
  normRect: { xmin: number; ymin: number; xmax: number; ymax: number },
  cvPads: CvPadFeature[],
  cvProposals: CvComponentProposal[],
  boardWidth: number,
  boardHeight: number
): {
  imageBase64: string;
  padHints: Array<{ x: number; y: number }>;
  proposalHints: Array<{ id: number; kind: string; padCount: number; box_2d: [number, number, number, number] }>;
  mapTileBoxToGlobalNorm: (box_2d: [number, number, number, number]) => [number, number, number, number];
} {
  const sx = Math.max(0, Math.floor((normRect.xmin / 1000) * sourceCanvas.width));
  const sy = Math.max(0, Math.floor((normRect.ymin / 1000) * sourceCanvas.height));
  const sw = Math.min(
    sourceCanvas.width - sx,
    Math.ceil(((normRect.xmax - normRect.xmin) / 1000) * sourceCanvas.width)
  );
  const sh = Math.min(
    sourceCanvas.height - sy,
    Math.ceil(((normRect.ymax - normRect.ymin) / 1000) * sourceCanvas.height)
  );

  const margin = 28;
  const innerW = Math.max(820, Math.min(1200, sw));
  const innerH = Math.max(480, Math.round((sh / Math.max(1, sw)) * innerW));
  const totalW = innerW + margin * 2;
  const totalH = innerH + margin * 2;

  const out = document.createElement('canvas');
  out.width = totalW;
  out.height = totalH;
  const ctx = out.getContext('2d');

  const rx0 = (normRect.xmin / 1000) * boardWidth;
  const ry0 = (normRect.ymin / 1000) * boardHeight;
  const rw = ((normRect.xmax - normRect.xmin) / 1000) * boardWidth;
  const rh = ((normRect.ymax - normRect.ymin) / 1000) * boardHeight;

  const proposalsInTile = cvProposals.filter((prop) => {
    const cx = prop.bbox.x + prop.bbox.width / 2;
    const cy = prop.bbox.y + prop.bbox.height / 2;
    return cx >= rx0 && cx <= rx0 + rw && cy >= ry0 && cy <= ry0 + rh;
  });

  if (ctx && sw > 0 && sh > 0) {
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, totalW, totalH);
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, margin, margin, innerW, innerH);

    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 6]);
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#7DD3FC';

    for (let t = 200; t <= 800; t += 200) {
      const gx = margin + (t / 1000) * innerW;
      const gy = margin + (t / 1000) * innerH;
      ctx.beginPath();
      ctx.moveTo(gx, margin);
      ctx.lineTo(gx, margin + innerH);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(margin, gy);
      ctx.lineTo(margin + innerW, gy);
      ctx.stroke();

      ctx.fillText(String(t), gx - 10, 18);
      ctx.fillText(String(t), 4, gy + 4);
    }

    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
    ctx.lineWidth = 1;
    for (const prop of proposalsInTile) {
      const px = margin + ((prop.bbox.x - rx0) / Math.max(1, rw)) * innerW;
      const py = margin + ((prop.bbox.y - ry0) / Math.max(1, rh)) * innerH;
      const pw = (prop.bbox.width / Math.max(1, rw)) * innerW;
      const ph = (prop.bbox.height / Math.max(1, rh)) * innerH;
      ctx.strokeRect(px, py, pw, ph);
    }
    ctx.restore();
  }

  const toFramedNormX = (bx: number) =>
    Math.round(((margin + ((bx - rx0) / Math.max(1, rw)) * innerW) / totalW) * 1000);
  const toFramedNormY = (by: number) =>
    Math.round(((margin + ((by - ry0) / Math.max(1, rh)) * innerH) / totalH) * 1000);

  const padHints = cvPads
    .filter((p) => p.x >= rx0 && p.x <= rx0 + rw && p.y >= ry0 && p.y <= ry0 + rh)
    .slice(0, 80)
    .map((p) => ({
      x: toFramedNormX(p.x),
      y: toFramedNormY(p.y),
    }));

  const proposalHints = proposalsInTile.slice(0, 40).map((prop) => ({
    id: prop.id,
    kind: prop.kind,
    padCount: prop.pads.length,
    box_2d: [
      toFramedNormY(prop.bbox.y),
      toFramedNormX(prop.bbox.x),
      toFramedNormY(prop.bbox.y + prop.bbox.height),
      toFramedNormX(prop.bbox.x + prop.bbox.width),
    ] as [number, number, number, number],
  }));

  const mapTileBoxToGlobalNorm = (box_2d: [number, number, number, number]): [number, number, number, number] => {
    const [ymin, xmin, ymax, xmax] = box_2d;
    const fx0 = ((xmin / 1000) * totalW - margin) / innerW;
    const fx1 = ((xmax / 1000) * totalW - margin) / innerW;
    const fy0 = ((ymin / 1000) * totalH - margin) / innerH;
    const fy1 = ((ymax / 1000) * totalH - margin) / innerH;
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    return [
      Math.round(normRect.ymin + clamp01(fy0) * (normRect.ymax - normRect.ymin)),
      Math.round(normRect.xmin + clamp01(fx0) * (normRect.xmax - normRect.xmin)),
      Math.round(normRect.ymin + clamp01(fy1) * (normRect.ymax - normRect.ymin)),
      Math.round(normRect.xmin + clamp01(fx1) * (normRect.xmax - normRect.xmin)),
    ];
  };

  return {
    imageBase64: out.toDataURL('image/jpeg', 0.88),
    padHints,
    proposalHints,
    mapTileBoxToGlobalNorm,
  };
}

export function snapDetectedComponentsToCvPads(
  components: DetectedComponent[],
  cvPads: CvPadFeature[],
  boardWidth: number,
  boardHeight: number
): DetectedComponent[] {
  if (cvPads.length === 0) return components;

  return components.map((comp) => {
    const { x, y, width, height } = comp.bbox;
    const cx = x + width / 2;
    const cy = y + height / 2;
    const margin = 8;

    const insidePads = cvPads
      .filter(
        (p) =>
          p.x >= x - margin &&
          p.x <= x + width + margin &&
          p.y >= y - margin &&
          p.y <= y + height + margin
      )
      .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));

    if (insidePads.length < 2 || comp.pins.length < 2) {
      return comp;
    }

    const pinCount = comp.pins.length;
    let selectedPads = insidePads;

    if (pinCount === 2 && insidePads.length > 2) {
      let bestPair: CvPadFeature[] = [insidePads[0], insidePads[1]];
      let bestScore = Infinity;
      const limit = Math.min(insidePads.length, 6);
      for (let i = 0; i < limit; i++) {
        for (let j = i + 1; j < limit; j++) {
          const a = insidePads[i];
          const b = insidePads[j];
          const span = Math.hypot(a.x - b.x, a.y - b.y);
          if (span < 12) continue;
          const midDist = Math.hypot((a.x + b.x) / 2 - cx, (a.y + b.y) / 2 - cy);
          const score = midDist * 1.6 + Math.abs(span - Math.max(width, height) * 0.72) * 0.5;
          if (score < bestScore) {
            bestScore = score;
            bestPair = [a, b];
          }
        }
      }
      selectedPads = bestPair;
    }

    const orderedPads = [...selectedPads];
    if (pinCount === 2 || comp.category === 'connector' || comp.package.toUpperCase().includes('HDR')) {
      const spanX = Math.max(...orderedPads.map((p) => p.x)) - Math.min(...orderedPads.map((p) => p.x));
      const spanY = Math.max(...orderedPads.map((p) => p.y)) - Math.min(...orderedPads.map((p) => p.y));
      orderedPads.sort((a, b) => (spanX >= spanY ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));
    }

    const pkgIsTht = isComponentThroughHolePackage(comp.package, comp.category);
    const usedPadIdx = new Set<number>();
    let snappedCount = 0;
    const snappedPins = comp.pins.map((pin, idx) => {
      if (orderedPads.length === comp.pins.length && (pinCount === 2 || comp.category === 'connector')) {
        const pad = orderedPads[idx];
        snappedCount++;
        return {
          ...pin,
          x: Math.round(pad.x * 10) / 10,
          y: Math.round(pad.y * 10) / 10,
          isThroughHole: Boolean(pin.isThroughHole || pad.hasDrill || pkgIsTht),
        };
      }

      let bestIdx = -1;
      let bestDist = 20;
      for (let i = 0; i < orderedPads.length; i++) {
        if (usedPadIdx.has(i)) continue;
        const d = Math.hypot(orderedPads[i].x - pin.x, orderedPads[i].y - pin.y);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx !== -1) {
        usedPadIdx.add(bestIdx);
        snappedCount++;
        const matchedPad = orderedPads[bestIdx];
        return {
          ...pin,
          x: Math.round(matchedPad.x * 10) / 10,
          y: Math.round(matchedPad.y * 10) / 10,
          isThroughHole: Boolean(pin.isThroughHole || matchedPad.hasDrill || pkgIsTht),
        };
      }
      return pin.isThroughHole === undefined && pkgIsTht
        ? { ...pin, isThroughHole: true }
        : pin;
    });

    if (snappedCount === comp.pins.length && pinCount <= 4) {
      const xs = snappedPins.map((p) => p.x);
      const ys = snappedPins.map((p) => p.y);
      const padMinX = Math.max(0, Math.min(x, Math.min(...xs) - 10));
      const padMaxX = Math.min(boardWidth, Math.max(x + width, Math.max(...xs) + 10));
      const padMinY = Math.max(0, Math.min(y, Math.min(...ys) - 10));
      const padMaxY = Math.min(boardHeight, Math.max(y + height, Math.max(...ys) + 10));
      return {
        ...comp,
        bbox: {
          x: padMinX,
          y: padMinY,
          width: padMaxX - padMinX,
          height: padMaxY - padMinY,
        },
        pins: snappedPins,
      };
    }

    return {
      ...comp,
      pins: snappedPins,
    };
  });
}

export function cropRegionToBase64(
  sourceCanvas: HTMLCanvasElement,
  bbox: { x: number; y: number; width: number; height: number },
  padding = 18
): string {
  const sx = Math.max(0, Math.floor(bbox.x - padding));
  const sy = Math.max(0, Math.floor(bbox.y - padding));
  const sw = Math.min(sourceCanvas.width - sx, Math.ceil(bbox.width + padding * 2));
  const sh = Math.min(sourceCanvas.height - sy, Math.ceil(bbox.height + padding * 2));

  const crop = document.createElement('canvas');
  crop.width = Math.max(32, sw);
  crop.height = Math.max(32, sh);
  const ctx = crop.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, crop.width, crop.height);
    if (sw > 0 && sh > 0) {
      ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, crop.width, crop.height);
    }
  }
  return crop.toDataURL('image/jpeg', 0.88);
}
