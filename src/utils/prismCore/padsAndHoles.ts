import { Mask, fromMask, getRois } from 'image-js';
import { PcbColorProfile, analyzeColorsPcb, hueDistanceCv, rgbToHsvCv } from './colorProfile';

export interface CvPadFeature {
  x: number;
  y: number;
  r: number;
  area: number;
  hasDrill?: boolean;
}

export interface CvHolePair {
  topPadIndex: number;
  bottomPadIndex: number;
  x: number;
  y: number;
  distance: number;
  confidence: number;
}

export interface PcbFeatureBuffers {
  w: number;
  h: number;
  scaleX: number;
  scaleY: number;
  px: Uint8ClampedArray;
  lum: Float32Array;
  sat: Float32Array;
  isBoard: Uint8Array;
  isInterior: Uint8Array;
  padMask: Uint8Array;
  holeMask: Uint8Array;
  silkMask: Uint8Array;
  suppressMask: Uint8Array;
  colorProfile: PcbColorProfile;
  maskHue: PcbColorProfile['maskHue'];
  maskExcess: Float32Array;
  padLabels: Int32Array;
  padCentroids: Array<{ x: number; y: number; r: number; area: number; hasDrill?: boolean }>;
  padPixelsList: number[][];
}

/**
 * PRISM local pad ring vs center contrast verification (`detection/pads.py`):
 * Rejects silkscreen rings ("O", "0") and flat soldermask circles lacking true copper or bore contrast.
 */
function verifyPadRingContrast(
  px: Uint8ClampedArray,
  lum: Float32Array,
  maskExcess: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number
): boolean {
  const outer = Math.max(4, Math.ceil(r * 1.25));
  const inner = Math.max(2.0, r * 0.45);
  let ringTotal = 0;
  let warmMetalRing = 0;
  let ringLumSum = 0;
  let ringRMinusBSum = 0;
  let centerDark = 0;
  let minCenterLum = 255;
  let centerLumSum = 0;
  let centerTotal = 0;

  for (let dy = -outer; dy <= outer; dy++) {
    for (let dx = -outer; dx <= outer; dx++) {
      const nx = Math.round(cx + dx);
      const ny = Math.round(cy + dy);
      if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
      const d = Math.hypot(dx, dy);
      const p = ny * w + nx;
      if (d <= inner) {
        centerTotal++;
        centerLumSum += lum[p];
        if (lum[p] < 78) centerDark++;
        if (lum[p] < minCenterLum) minCenterLum = lum[p];
      } else if (d <= outer) {
        const i = p * 4;
        const rr = px[i];
        const bb = px[i + 2];
        if (lum[p] > 95 && maskExcess[p] < 24) {
          ringTotal++;
          ringLumSum += lum[p];
          ringRMinusBSum += rr - bb;
          const [hv, sv, vv] = rgbToHsvCv(rr, px[i + 1], bb);
          if ((hv >= 8 && hv <= 58 && sv >= 34 && vv >= 80) || rr - bb >= 14) {
            warmMetalRing++;
          }
        }
      }
    }
  }

  if (ringTotal < 4) return false;
  const warmShare = warmMetalRing / ringTotal;
  const meanRingLum = ringLumSum / ringTotal;
  const meanRingWarmth = ringRMinusBSum / ringTotal;
  const meanCenterLum = centerTotal > 0 ? centerLumSum / centerTotal : 255;

  const hasTrueDrillBore =
    centerTotal > 0 &&
    minCenterLum <= 56 &&
    meanCenterLum <= 82 &&
    centerDark / centerTotal >= 0.25 &&
    meanRingLum - minCenterLum >= 82 &&
    meanRingWarmth >= -12;

  if (hasTrueDrillBore) return true;
  if (warmShare >= 0.28 && meanRingWarmth >= 10) return true;
  return false;
}

/**
 * Pure RGBA buffer feature extraction (usable in both Browser Canvas and Node verification).
 */
export function analyzePcbFeatureBuffersFromRgba(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  boardWidth: number,
  boardHeight: number
): PcbFeatureBuffers {
  const totalPx = w * h;
  const lum = new Float32Array(totalPx);
  const sat = new Float32Array(totalPx);
  const isBoard = new Uint8Array(totalPx).fill(1);
  const isBgSeed = new Uint8Array(totalPx);

  for (let p = 0; p < totalPx; p++) {
    const i = p * 4;
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const s = mx > 0 ? (mx - mn) / mx : 0;
    lum[p] = l;
    sat[p] = s;
    if (l < 30 && s < 0.26) {
      isBgSeed[p] = 1;
    }
  }

  // Border-seeded flood fill to cleanly remove dark external table/mat background
  const bgQueue = new Int32Array(totalPx);
  let qHead = 0;
  let qTail = 0;
  const trySeedBg = (p: number) => {
    if (isBgSeed[p] && isBoard[p]) {
      isBoard[p] = 0;
      bgQueue[qTail++] = p;
    }
  };
  for (let x = 0; x < w; x++) {
    trySeedBg(x);
    trySeedBg((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    trySeedBg(y * w);
    trySeedBg(y * w + (w - 1));
  }
  while (qHead < qTail) {
    const cur = bgQueue[qHead++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    if (cx > 0) trySeedBg(cur - 1);
    if (cx < w - 1) trySeedBg(cur + 1);
    if (cy > 0) trySeedBg(cur - w);
    if (cy < h - 1) trySeedBg(cur + w);
  }

  // Erode board boundary by 6px so edge shadows / fiberglass rims never become fake traces
  const isInterior = new Uint8Array(totalPx);
  const borderMargin = 6;
  for (let y = borderMargin; y < h - borderMargin; y++) {
    for (let x = borderMargin; x < w - borderMargin; x++) {
      const p = y * w + x;
      if (
        isBoard[p] &&
        isBoard[p - borderMargin] &&
        isBoard[p + borderMargin] &&
        isBoard[p - borderMargin * w] &&
        isBoard[p + borderMargin * w]
      ) {
        isInterior[p] = 1;
      }
    }
  }

  // PRISM K-Means (K=4) color profiling across HSV + CIE Lab
  const colorProfile = analyzeColorsPcb(px, w, h, isBoard);
  const { maskHue, copperHsv, solderHsv } = colorProfile;
  const copperNonGreenSupport =
    maskHue === 'neutral' &&
    hueDistanceCv(copperHsv[0], solderHsv[0]) > 16 &&
    copperHsv[2] > solderHsv[2] + 20;

  const maskExcess = new Float32Array(totalPx);
  const holeMask = new Uint8Array(totalPx);
  const padMask = new Uint8Array(totalPx);
  const silkMask = new Uint8Array(totalPx);

  for (let p = 0; p < totalPx; p++) {
    if (!isBoard[p]) continue;
    const i = p * 4;
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    const l = lum[p];
    const s = sat[p];

    const exc =
      maskHue === 'green'
        ? g - 0.55 * r - 0.45 * b
        : maskHue === 'blue'
          ? b - 0.55 * r - 0.45 * g
          : maskHue === 'red'
            ? r - 0.5 * g - 0.5 * b
            : 0;
    maskExcess[p] = exc;

    // 1. Dark drill holes & via bores
    if (l < 84 && exc < 26) {
      holeMask[p] = 1;
      continue;
    }

    // 2. Warm ENIG / Gold / Copper / Warm-HASL exposed pads
    const isGoldPad =
      r > 116 && g > 104 && b < r * 0.94 && g - r < 22 && l > 104 && l < 248 && exc < 22;
    const isNeutralCopperPad =
      copperNonGreenSupport &&
      hueDistanceCv(rgbToHsvCv(r, g, b)[0], copperHsv[0]) <= 18 &&
      l > Math.max(105, solderHsv[2] + 15) &&
      s > 0.2;
    if (isGoldPad || isNeutralCopperPad) {
      padMask[p] = 1;
      continue;
    }

    // 3. White/cool-neutral silkscreen legends & component outlines
    const isSilk =
      (l > 150 && exc < 38 && r - b < 20 && g - r <= 34 && b > 114 && s < 0.36) ||
      (l > 176 && exc < 44 && r - b < 22 && g - r <= 44 && b > 158 && s < 0.36);
    if (isSilk) {
      silkMask[p] = 1;
    }
  }

  // 4. Image-JS Hole ROI Annular Ring Detector: confirms HASL/silver/tinned pads around drill bores
  const holeImgMask = new Mask(w, h, { data: holeMask });
  const holeRois = getRois(fromMask(holeImgMask, { allowCorners: true }), {
    minSurface: 5,
    maxSurface: 1600,
  });

  const maxHoleDim = Math.max(44, Math.round(w * 0.04));
  const confirmedHoleCenters: Array<{
    cx: number;
    cy: number;
    outerR: number;
    score: number;
    canSplit: boolean;
  }> = [];
  for (const roi of holeRois) {
    const ar = roi.width / Math.max(1, roi.height);
    const fill = roi.surface / Math.max(1, roi.width * roi.height);
    if (
      ar < 0.38 ||
      ar > 2.6 ||
      fill < 0.28 ||
      roi.width > maxHoleDim ||
      roi.height > maxHoleDim
    ) {
      continue;
    }

    const cx = roi.origin.column + roi.width / 2;
    const cy = roi.origin.row + roi.height / 2;
    const boreR = Math.max(roi.width, roi.height) * 0.5;
    const innerR = boreR * 0.72;
    const outerR = Math.min(boreR + Math.max(7, boreR * 1.15), 26);
    const quads = [0, 0, 0, 0];
    let silkRingPx = 0;
    let goldRingPx = 0;
    let ringPx = 0;
    let ringLumSum = 0;

    let ringWarmSum = 0;
    for (let dy = -Math.ceil(outerR); dy <= Math.ceil(outerR); dy++) {
      for (let dx = -Math.ceil(outerR); dx <= Math.ceil(outerR); dx++) {
        const d = Math.hypot(dx, dy);
        if (d < innerR || d > outerR) continue;
        const nx = Math.round(cx + dx);
        const ny = Math.round(cy + dy);
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const p = ny * w + nx;
        if (!isInterior[p]) continue;
        if ((lum[p] > 104 && maskExcess[p] < 22) || padMask[p]) {
          const qIdx = dx >= 0 ? (dy >= 0 ? 0 : 1) : dy >= 0 ? 2 : 3;
          quads[qIdx]++;
          ringPx++;
          ringLumSum += lum[p];
          ringWarmSum += px[p * 4] - px[p * 4 + 2];
          if (padMask[p]) goldRingPx++;
          else if (silkMask[p]) silkRingPx++;
        }
      }
    }

    let minHoleLum = 255;
    let sumHoleLum = 0;
    let sumHoleExc = 0;
    let holePx = 0;
    for (let ry = roi.origin.row; ry < roi.origin.row + roi.height; ry++) {
      for (let rx = roi.origin.column; rx < roi.origin.column + roi.width; rx++) {
        const p = ry * w + rx;
        if (holeMask[p]) {
          holePx++;
          if (lum[p] < minHoleLum) minHoleLum = lum[p];
          sumHoleLum += lum[p];
          sumHoleExc += maskExcess[p];
        }
      }
    }
    const meanHoleLum = holePx > 0 ? sumHoleLum / holePx : 255;
    const meanHoleExc = holePx > 0 ? sumHoleExc / holePx : 0;
    const meanRingLum = ringPx > 0 ? ringLumSum / ringPx : 0;
    const meanRingWarm = ringPx > 0 ? ringWarmSum / ringPx : 0;

    // A genuine drilled pad has a deeply dark bore surrounded by metallic ring (not hollow white silkscreen letters)
    const isTrueBore =
      (minHoleLum <= 46 && meanHoleLum <= 74 && meanHoleExc <= 26 && meanRingWarm >= -10) ||
      (minHoleLum <= 58 &&
        meanHoleLum <= 80 &&
        meanRingLum - minHoleLum >= 85 &&
        meanHoleExc <= 25 &&
        meanRingWarm >= -10);
    const isSilkHollow =
      !isTrueBore ||
      (roi.surface <= 48 && goldRingPx < 4 && silkRingPx > ringPx * 0.65 && meanRingWarm < 6) ||
      (roi.surface <= 32 && goldRingPx < 3 && silkRingPx > ringPx * 0.85 && minHoleLum > 46);

    if (!isSilkHollow && ringPx >= 12 && quads.filter((c) => c >= 3).length >= 3) {
      confirmedHoleCenters.push({
        cx,
        cy,
        outerR: Math.min(outerR + 2, 18),
        score: roi.surface - minHoleLum * 1.5 + (goldRingPx - silkRingPx) * 0.3,
        canSplit:
          minHoleLum <= 38 &&
          meanHoleExc <= 26 &&
          (goldRingPx >= ringPx * 0.2 || silkRingPx <= ringPx * 0.55),
      });
      // Flood outward strictly across metallic ring pixels connected to bore rim (prevents grabbing nearby silkscreen text)
      const qExp: number[] = [];
      const visExp = new Uint8Array(totalPx);
      const maxPadR = outerR + 3;
      const startRad = Math.ceil(boreR + 2.5);
      for (let dy = -startRad; dy <= startRad; dy++) {
        for (let dx = -startRad; dx <= startRad; dx++) {
          const d = Math.hypot(dx, dy);
          if (d < innerR * 0.8 || d > startRad) continue;
          const nx = Math.round(cx + dx);
          const ny = Math.round(cy + dy);
          if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
          const p = ny * w + nx;
          if (isInterior[p] && lum[p] > 104 && maskExcess[p] < 20 && !visExp[p]) {
            visExp[p] = 1;
            qExp.push(p);
          }
        }
      }

      let qh = 0;
      const n4 = [-1, 1, -w, w];
      while (qh < qExp.length) {
        const cur = qExp[qh++];
        padMask[cur] = 1;
        silkMask[cur] = 0;
        const ux = cur % w;
        const uy = (cur - ux) / w;
        for (const off of n4) {
          const np = cur + off;
          if (visExp[np] || !isInterior[np]) continue;
          const vx = np % w;
          const vy = (np - vx) / w;
          if (Math.hypot(vx - cx, vy - cy) > maxPadR) continue;
          if (lum[np] > 108 && maskExcess[np] < 19) {
            // Avoid leaking onto thin pure-white silkscreen box lines (2px wide with high blue = r)
            const ni = np * 4;
            const isThinCoolWhiteLine =
              px[ni] > 215 &&
              px[ni + 2] > 210 &&
              Math.abs(px[ni] - px[ni + 2]) < 12 &&
              Math.hypot(vx - cx, vy - cy) > boreR + 5.5;
            if (!isThinCoolWhiteLine) {
              visExp[np] = 1;
              qExp.push(np);
            }
          }
        }
      }
    }
  }

  // Keep-out halo around pads, holes, and silkscreen
  const suppressMask = new Uint8Array(totalPx);
  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const p = y * w + x;
      if (padMask[p] || holeMask[p] || silkMask[p]) {
        const isPadOrHole = padMask[p] || holeMask[p];
        const rad = isPadOrHole ? 2 : 1;
        const r2 = isPadOrHole ? 6 : 2;
        for (let dy = -rad; dy <= rad; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            if (dx * dx + dy * dy <= r2) {
              suppressMask[(y + dy) * w + (x + dx)] = 1;
            }
          }
        }
      }
    }
  }

  // Extract Pad Centroids via Connected Components
  const rawPadLabels = new Int32Array(totalPx).fill(-1);
  const rawPads: Array<{ x: number; y: number; r: number; area: number; pixels: number[] }> = [];
  const qBuf = new Int32Array(totalPx);
  const dirs8 = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
  ];

  let nextRawBlobId = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const start = y * w + x;
      if (!padMask[start] || rawPadLabels[start] !== -1) continue;
      const pid = nextRawBlobId++;
      const members: number[] = [];
      let head = 0;
      let tail = 0;
      qBuf[tail++] = start;
      rawPadLabels[start] = pid;
      let sumX = 0;
      let sumY = 0;
      while (head < tail) {
        const cur = qBuf[head++];
        members.push(cur);
        const cx = cur % w;
        const cy = (cur - cx) / w;
        sumX += cx;
        sumY += cy;
        for (let d = 0; d < 8; d++) {
          const nx = cx + dirs8[d][0];
          const ny = cy + dirs8[d][1];
          if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
          const nIdx = ny * w + nx;
          if (padMask[nIdx] && rawPadLabels[nIdx] === -1) {
            rawPadLabels[nIdx] = pid;
            qBuf[tail++] = nIdx;
          }
        }
      }
      if (tail >= 34 && tail <= 8500) {
        // Check if this padMask blob spans multiple distinct confirmed drill holes (>= 23px apart, e.g. P1 3-pin)
        const overlappingHoles = confirmedHoleCenters.filter((hc) => {
          const ir = Math.max(4, Math.ceil(hc.outerR));
          for (let dy = -ir; dy <= ir; dy += 2) {
            for (let dx = -ir; dx <= ir; dx += 2) {
              if (dx * dx + dy * dy > ir * ir) continue;
              const nx = Math.round(hc.cx + dx);
              const ny = Math.round(hc.cy + dy);
              if (nx >= 0 && nx < w && ny >= 0 && ny < h && rawPadLabels[ny * w + nx] === pid) {
                return true;
              }
            }
          }
          return false;
        });

        // Deduplicate sub-pad shadows/bevels within 23px of a stronger drill bore
        const splitMinSep = 23 * (w / 1350);
        const splitHoles: typeof confirmedHoleCenters = [];
        const sortedSplittable = overlappingHoles
          .filter((hc) => hc.canSplit)
          .sort((a, b) => b.score - a.score);
        for (const hc of sortedSplittable) {
          if (splitHoles.every((kept) => Math.hypot(kept.cx - hc.cx, kept.cy - hc.cy) >= splitMinSep)) {
            splitHoles.push(hc);
          }
        }

        if (splitHoles.length >= 2) {
          // Voronoi-split multi-hole metal blob so each real drill bore retains its own distinct pad
          const buckets = splitHoles.map(() => [] as number[]);
          for (const p of members) {
            const pxCoord = p % w;
            const pyCoord = (p - pxCoord) / w;
            let bestIdx = -1;
            let bestDist = Infinity;
            for (let hi = 0; hi < splitHoles.length; hi++) {
              const hc = splitHoles[hi];
              const d = Math.hypot(pxCoord - hc.cx, pyCoord - hc.cy);
              if (d <= hc.outerR * 1.45 && d < bestDist) {
                bestDist = d;
                bestIdx = hi;
              }
            }
            if (bestIdx !== -1) {
              buckets[bestIdx].push(p);
            }
          }
          for (let hi = 0; hi < splitHoles.length; hi++) {
            const pts = buckets[hi];
            if (pts.length < 22) continue;
            const hc = splitHoles[hi];
            const rad = Math.max(4.5, Math.sqrt(pts.length / Math.PI) + 0.8);
            rawPads.push({
              x: hc.cx,
              y: hc.cy,
              r: rad,
              area: pts.length,
              pixels: pts,
            });
          }
        } else {
          const cx = sumX / tail;
          const cy = sumY / tail;
          const rad = Math.max(4, Math.sqrt(tail / Math.PI));
          const hasSingleConfirmedBore = splitHoles.length === 1 && tail >= 48;
          if (hasSingleConfirmedBore || verifyPadRingContrast(px, lum, maskExcess, w, h, cx, cy, rad)) {
            rawPads.push({
              x: hasSingleConfirmedBore ? splitHoles[0].cx : cx,
              y: hasSingleConfirmedBore ? splitHoles[0].cy : cy,
              r: rad,
              area: tail,
              pixels: members,
            });
          }
        }
      }
    }
  }

  // Merge split pad fragments ONLY if no green soldermask / dark bevel gap separates their centers
  const hasGapBetween = (ax: number, ay: number, bx: number, by: number): boolean => {
    const dist = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(2, Math.ceil(dist));
    let greenOrDark = 0;
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      const sx = Math.round(ax + (bx - ax) * t);
      const sy = Math.round(ay + (by - ay) * t);
      const sp = sy * w + sx;
      if (maskExcess[sp] >= 14 || (lum[sp] < 90 && !holeMask[sp])) {
        greenOrDark++;
      }
    }
    return greenOrDark >= 2;
  };

  const padLabels = new Int32Array(totalPx).fill(-1);
  const padCentroids: Array<{ x: number; y: number; r: number; area: number; hasDrill?: boolean }> = [];
  const padPixelsList: number[][] = [];
  const mergedFlag = new Uint8Array(rawPads.length);

  // Assign each rawPad fragment to its enclosing confirmed drill hole (if any) so split crescent rings unify cleanly
  const rawPadHoleId = new Int32Array(rawPads.length).fill(-1);
  for (let i = 0; i < rawPads.length; i++) {
    let bestH = -1;
    let bestD = Infinity;
    for (let hi = 0; hi < confirmedHoleCenters.length; hi++) {
      const hc = confirmedHoleCenters[hi];
      const d = Math.hypot(rawPads[i].x - hc.cx, rawPads[i].y - hc.cy);
      if (d <= hc.outerR && d < bestD) {
        bestD = d;
        bestH = hi;
      }
    }
    rawPadHoleId[i] = bestH;
  }

  for (let i = 0; i < rawPads.length; i++) {
    if (mergedFlag[i]) continue;
    mergedFlag[i] = 1;
    const group = [rawPads[i]];
    for (let j = i + 1; j < rawPads.length; j++) {
      if (mergedFlag[j]) continue;
      const sameHole = rawPadHoleId[i] !== -1 && rawPadHoleId[i] === rawPadHoleId[j];
      const dist = Math.hypot(rawPads[j].x - rawPads[i].x, rawPads[j].y - rawPads[i].y);
      if (
        sameHole ||
        (dist <= Math.max(7.5, (rawPads[i].r + rawPads[j].r) * 0.72) &&
          !hasGapBetween(rawPads[i].x, rawPads[i].y, rawPads[j].x, rawPads[j].y))
      ) {
        mergedFlag[j] = 1;
        group.push(rawPads[j]);
      }
    }
    const newPid = padCentroids.length;
    let totalArea = 0;
    let wx = 0;
    let wy = 0;
    const combinedPixels: number[] = [];
    for (const g of group) {
      totalArea += g.area;
      wx += g.x * g.area;
      wy += g.y * g.area;
      for (const p of g.pixels) {
        padLabels[p] = newPid;
        combinedPixels.push(p);
      }
    }
    const cx = wx / totalArea;
    const cy = wy / totalArea;
    const rad = Math.max(4.5, Math.sqrt(totalArea / Math.PI) + 1.2);
    const holeRad = Math.ceil(rad + 1.5);
    for (let dy = -holeRad; dy <= holeRad; dy++) {
      for (let dx = -holeRad; dx <= holeRad; dx++) {
        const nx = Math.round(cx + dx);
        const ny = Math.round(cy + dy);
        if (nx < 2 || nx >= w - 2 || ny < 2 || ny >= h - 2) continue;
        const p = ny * w + nx;
        if (holeMask[p] && padLabels[p] === -1 && Math.hypot(dx, dy) <= rad + 1.5) {
          padLabels[p] = newPid;
          combinedPixels.push(p);
        }
      }
    }
    const hasDrill = combinedPixels.some((p) => holeMask[p] === 1);
    padCentroids.push({ x: cx, y: cy, r: rad, area: totalArea, hasDrill });
    padPixelsList.push(combinedPixels);
  }

  return {
    w,
    h,
    scaleX: boardWidth / w,
    scaleY: boardHeight / h,
    px,
    lum,
    sat,
    isBoard,
    isInterior,
    padMask,
    holeMask,
    silkMask,
    suppressMask,
    colorProfile,
    maskHue,
    maskExcess,
    padLabels,
    padCentroids,
    padPixelsList,
  };
}

export function analyzePcbFeatureBuffers(
  sourceCanvas: HTMLCanvasElement,
  boardWidth: number,
  boardHeight: number,
  targetLongDim = 1350
): PcbFeatureBuffers | null {
  const srcLong = Math.max(sourceCanvas.width, sourceCanvas.height);
  const dsScale = targetLongDim / Math.max(1, srcLong);
  const w = Math.max(64, Math.round(sourceCanvas.width * dsScale));
  const h = Math.max(64, Math.round(sourceCanvas.height * dsScale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const wCtx = workCanvas.getContext('2d');
  if (!wCtx) return null;
  wCtx.drawImage(sourceCanvas, 0, 0, w, h);
  const px = wCtx.getImageData(0, 0, w, h).data;
  return analyzePcbFeatureBuffersFromRgba(px, w, h, boardWidth, boardHeight);
}

/**
 * Extracts physical CV pad locations in canonical board coordinates.
 */
export function extractCvPadsAndClusters(
  sourceCanvas: HTMLCanvasElement,
  boardWidth: number,
  boardHeight: number
): CvPadFeature[] {
  const buf = analyzePcbFeatureBuffers(sourceCanvas, boardWidth, boardHeight, 1350);
  if (!buf) return [];
  return buf.padCentroids.map((p) => ({
    x: p.x * buf.scaleX,
    y: p.y * buf.scaleY,
    r: p.r * buf.scaleX,
    area: p.area,
    hasDrill: p.hasDrill,
  }));
}

/**
 * PRISM `find_pairs_holes` port (`detection/pairs.py`):
 * Matches aligned TOP and BOTTOM pads within tolerance max(12, 3*rMin, 1.8*rMax)
 * to identify cross-layer through-hole vias and shared pins.
 */
export function pairTopBottomPads(
  topPads: CvPadFeature[],
  bottomPads: CvPadFeature[]
): CvHolePair[] {
  const pairs: CvHolePair[] = [];
  const usedBottom = new Set<number>();

  for (let ti = 0; ti < topPads.length; ti++) {
    const t = topPads[ti];
    let bestBi = -1;
    let bestDist = Infinity;
    for (let bi = 0; bi < bottomPads.length; bi++) {
      if (usedBottom.has(bi)) continue;
      const b = bottomPads[bi];
      const d = Math.hypot(t.x - b.x, t.y - b.y);
      if (d < bestDist) {
        bestDist = d;
        bestBi = bi;
      }
    }
    if (bestBi === -1) continue;
    const b = bottomPads[bestBi];
    const rMax = Math.max(t.r, b.r);
    const rMin = Math.min(t.r, b.r);
    const tolerance = Math.max(14, 3.0 * rMin, 1.8 * rMax);
    if (bestDist <= tolerance) {
      usedBottom.add(bestBi);
      pairs.push({
        topPadIndex: ti,
        bottomPadIndex: bestBi,
        x: (t.x + b.x) * 0.5,
        y: (t.y + b.y) * 0.5,
        distance: bestDist,
        confidence: Math.max(0.05, 1 - bestDist / tolerance),
      });
    }
  }

  return pairs;
}
