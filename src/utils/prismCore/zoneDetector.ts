import {
  BoardSide,
  CopperZone,
  DetectedComponent,
  Point2D,
  ViaPoint,
} from '../../types/pcb';
import { isPointInPolygon } from '../componentGeometry';
import { rgbToLabCv } from './colorProfile';
import { simplifyPolyline } from './geometry';
import { analyzePcbFeatureBuffersFromRgba } from './padsAndHoles';

export interface DetectedCopperZoneResult {
  points: Point2D[];
  holes: Point2D[][];
  excludedPinIds: string[];
  excludedViaIds: string[];
  connectedViaIds: string[];
  connectedPinIds: string[];
  areaRatio: number;
  side: BoardSide;
}

interface DirectedEdge {
  u: number;
  v: number;
  dir: number; // 0: right, 1: down, 2: left, 3: up
  used: boolean;
}

function polygonSignedArea(pts: Point2D[]): number {
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return area * 0.5;
}

function simplifyClosedPolygon(pts: Point2D[], epsilon: number): Point2D[] {
  if (pts.length <= 4) return pts;
  let bestA = 0;
  let bestB = Math.floor(pts.length / 2);
  let maxDistSq = -1;
  const step = Math.max(1, Math.floor(pts.length / 40));
  for (let i = 0; i < pts.length; i += step) {
    for (let j = i + 1; j < pts.length; j += step) {
      const dx = pts[j].x - pts[i].x;
      const dy = pts[j].y - pts[i].y;
      const dSq = dx * dx + dy * dy;
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        bestA = i;
        bestB = j;
      }
    }
  }

  const rotated: Point2D[] = [];
  for (let i = 0; i < pts.length; i++) {
    rotated.push(pts[(bestA + i) % pts.length]);
  }
  const splitIdx = (bestB - bestA + pts.length) % pts.length;
  if (splitIdx <= 1 || splitIdx >= rotated.length - 1) {
    const simple = simplifyPolyline([...rotated, rotated[0]], epsilon);
    return simple.slice(0, -1);
  }

  const half1 = simplifyPolyline(rotated.slice(0, splitIdx + 1), epsilon);
  const half2 = simplifyPolyline([...rotated.slice(splitIdx), rotated[0]], epsilon);
  const combined = [...half1.slice(0, -1), ...half2.slice(0, -1)];
  return combined.length >= 3 ? combined : pts;
}

/**
 * Traces exact non-self-intersecting grid boundary loops around `mask === 1`.
 * Returns sorted loops descending by |area| (outer loop first, internal cutouts second).
 */
function traceBinaryMaskContours(
  mask: Uint8Array,
  w: number,
  h: number
): Array<{ loop: Point2D[]; absArea: number }> {
  const stride = w + 1;
  const edges: DirectedEdge[] = [];
  const outgoingByVertex = new Map<number, number[]>();

  const addEdge = (x1: number, y1: number, x2: number, y2: number, dir: number) => {
    const u = y1 * stride + x1;
    const v = y2 * stride + x2;
    const idx = edges.length;
    edges.push({ u, v, dir, used: false });
    let list = outgoingByVertex.get(u);
    if (!list) {
      list = [];
      outgoingByVertex.set(u, list);
    }
    list.push(idx);
  };

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!mask[row + x]) continue;
      if (y === 0 || !mask[(y - 1) * w + x]) addEdge(x, y, x + 1, y, 0);
      if (x === w - 1 || !mask[row + x + 1]) addEdge(x + 1, y, x + 1, y + 1, 1);
      if (y === h - 1 || !mask[(y + 1) * w + x]) addEdge(x + 1, y + 1, x, y + 1, 2);
      if (x === 0 || !mask[row + x - 1]) addEdge(x, y + 1, x, y, 3);
    }
  }

  const turnOrder = [1, 0, 3, 2];
  const loops: Array<{ loop: Point2D[]; absArea: number }> = [];

  for (let startIdx = 0; startIdx < edges.length; startIdx++) {
    if (edges[startIdx].used) continue;
    const rawPts: Point2D[] = [];
    let curIdx = startIdx;
    const startVertex = edges[startIdx].u;

    for (let safety = 0; safety <= edges.length; safety++) {
      const e = edges[curIdx];
      e.used = true;
      const vx = e.u % stride;
      const vy = (e.u - vx) / stride;
      rawPts.push({ x: vx, y: vy });

      if (e.v === startVertex) break;

      const candidates = outgoingByVertex.get(e.v);
      if (!candidates || candidates.length === 0) break;

      let chosen = -1;
      if (candidates.length === 1) {
        if (!edges[candidates[0]].used) chosen = candidates[0];
      } else {
        let bestRank = 99;
        for (const cIdx of candidates) {
          if (edges[cIdx].used) continue;
          const rel = (edges[cIdx].dir - e.dir + 4) % 4;
          const rank = turnOrder.indexOf(rel);
          if (rank !== -1 && rank < bestRank) {
            bestRank = rank;
            chosen = cIdx;
          }
        }
      }
      if (chosen === -1) break;
      curIdx = chosen;
    }

    if (rawPts.length >= 4) {
      const absArea = Math.abs(polygonSignedArea(rawPts));
      if (absArea >= 20) {
        loops.push({ loop: rawPts, absArea });
      }
    }
  }

  loops.sort((a, b) => b.absArea - a.absArea);
  return loops;
}

/**
 * Computes normalized distance inside `mask === 1` to any `!mask` barrier pixel
 * (2-pass chamfer Euclidean distance) to verify broad plate vs narrow trace.
 */
function computeMaskHalfWidthMax(mask: Uint8Array, w: number, h: number): number {
  const N = w * h;
  const dist = new Float32Array(N);
  const INF = 1e6;
  for (let p = 0; p < N; p++) {
    dist[p] = mask[p] ? INF : 0;
  }
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = r + x;
      if (!mask[p]) continue;
      let d = dist[p];
      if (dist[p - 1] + 1 < d) d = dist[p - 1] + 1;
      if (dist[p - w] + 1 < d) d = dist[p - w] + 1;
      if (dist[p - w - 1] + 1.414 < d) d = dist[p - w - 1] + 1.414;
      if (dist[p - w + 1] + 1.414 < d) d = dist[p - w + 1] + 1.414;
      dist[p] = d;
    }
  }
  let maxD = 0;
  for (let y = h - 2; y >= 1; y--) {
    const r = y * w;
    for (let x = w - 2; x >= 1; x--) {
      const p = r + x;
      if (!mask[p]) continue;
      let d = dist[p];
      if (dist[p + 1] + 1 < d) d = dist[p + 1] + 1;
      if (dist[p + w] + 1 < d) d = dist[p + w] + 1;
      if (dist[p + w + 1] + 1.414 < d) d = dist[p + w + 1] + 1.414;
      if (dist[p + w - 1] + 1.414 < d) d = dist[p + w - 1] + 1.414;
      dist[p] = d;
      if (d > maxD && d < INF * 0.5) maxD = d;
    }
  }
  return maxD;
}

/**
 * Pure RGBA click-seeded Copper Pour / Ground Plane extractor.
 * Flood-fills uniform soldermask-covered or bare copper plates bounded by dark
 * clearance grooves & board edges, traces clean outer + cutout polygons, and tests
 * enclosed pads/vias for 360° isolation moats vs thermal-spoke / direct connections.
 */
export function detectCopperZoneFromRgba(params: {
  px: Uint8ClampedArray;
  w: number;
  h: number;
  boardWidth: number;
  boardHeight: number;
  seedBoardX: number;
  seedBoardY: number;
  side: BoardSide;
  existingComponents: DetectedComponent[];
  existingVias: ViaPoint[];
}): DetectedCopperZoneResult | null {
  const {
    px,
    w,
    h,
    boardWidth,
    boardHeight,
    seedBoardX,
    seedBoardY,
    side,
    existingComponents,
    existingVias,
  } = params;

  const buf = analyzePcbFeatureBuffersFromRgba(px, w, h, boardWidth, boardHeight);
  const {
    scaleX,
    scaleY,
    lum,
    sat,
    isInterior,
    padMask,
    holeMask,
    silkMask,
    maskHue,
    maskExcess,
    padLabels,
    padCentroids,
  } = buf;
  const totalPx = w * h;

  const rawSx = Math.max(2, Math.min(w - 3, Math.round(seedBoardX / Math.max(1e-6, scaleX))));
  const rawSy = Math.max(2, Math.min(h - 3, Math.round(seedBoardY / Math.max(1e-6, scaleY))));

  // Snap to nearest clean interior non-pad/non-hole/non-silk pixel within 7px
  let sx = rawSx;
  let sy = rawSy;
  let foundSeed = false;
  let bestSeedScore = -Infinity;
  for (let r = 0; r <= 7 && !foundSeed; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const nx = rawSx + dx;
        const ny = rawSy + dy;
        if (nx < 6 || nx >= w - 6 || ny < 6 || ny >= h - 6) continue;
        const p = ny * w + nx;
        if (!isInterior[p] || padMask[p] || holeMask[p] || silkMask[p]) continue;
        const sc =
          lum[p] + (maskHue !== 'neutral' ? maskExcess[p] * 0.35 : 0) - Math.hypot(dx, dy) * 2;
        if (sc > bestSeedScore) {
          bestSeedScore = sc;
          sx = nx;
          sy = ny;
          foundSeed = true;
        }
      }
    }
  }
  if (!foundSeed) {
    return null;
  }

  // 3x3 smoothed luminance and chroma excess to suppress sensor grain inside copper pours
  const smLum = new Float32Array(totalPx);
  const smExc = new Float32Array(totalPx);
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = r + x;
      smLum[p] =
        (lum[p - w - 1] +
          2 * lum[p - w] +
          lum[p - w + 1] +
          2 * lum[p - 1] +
          4 * lum[p] +
          2 * lum[p + 1] +
          lum[p + w - 1] +
          2 * lum[p + w] +
          lum[p + w + 1]) /
        16;
      smExc[p] =
        (maskExcess[p - w - 1] +
          2 * maskExcess[p - w] +
          maskExcess[p - w + 1] +
          2 * maskExcess[p - 1] +
          4 * maskExcess[p] +
          2 * maskExcess[p + 1] +
          maskExcess[p + w - 1] +
          2 * maskExcess[p + w] +
          maskExcess[p + w + 1]) /
        16;
    }
  }

  // Estimate global board luminance & mask-excess quantiles (clean FR4 vs bright copper)
  const boardLums: number[] = [];
  const boardExcs: number[] = [];
  const sampleStep = Math.max(2, Math.round(Math.min(w, h) / 140));
  for (let y = 8; y < h - 8; y += sampleStep) {
    const row = y * w;
    for (let x = 8; x < w - 8; x += sampleStep) {
      const p = row + x;
      if (!isInterior[p] || padMask[p] || holeMask[p] || silkMask[p]) continue;
      boardLums.push(smLum[p]);
      boardExcs.push(smExc[p]);
    }
  }
  boardLums.sort((a, b) => a - b);
  boardExcs.sort((a, b) => a - b);
  const boardLumP20 = boardLums.length > 10 ? boardLums[Math.floor(boardLums.length * 0.2)] : 45;
  const boardLumP80 = boardLums.length > 10 ? boardLums[Math.floor(boardLums.length * 0.8)] : 90;
  const boardExcP20 = boardExcs.length > 10 ? boardExcs[Math.floor(boardExcs.length * 0.2)] : 35;

  // Sample seed copper color around click (9x9 window)
  const seedLums: number[] = [];
  const seedExcs: number[] = [];
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let rgbCount = 0;
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const nx = sx + dx;
      const ny = sy + dy;
      if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
      const p = ny * w + nx;
      if (!isInterior[p] || padMask[p] || holeMask[p] || silkMask[p]) continue;
      seedLums.push(smLum[p]);
      seedExcs.push(smExc[p]);
      const i = p * 4;
      sumR += px[i];
      sumG += px[i + 1];
      sumB += px[i + 2];
      rgbCount++;
    }
  }
  if (seedLums.length === 0 || rgbCount === 0) return null;

  seedLums.sort((a, b) => a - b);
  seedExcs.sort((a, b) => a - b);
  const seedLum = seedLums[Math.floor(seedLums.length * 0.5)];
  const seedExc = seedExcs[Math.floor(seedExcs.length * 0.5)];
  const seedLab = rgbToLabCv(sumR / rgbCount, sumG / rgbCount, sumB / rgbCount);

  // If board has clear dark-FR4 vs bright-copper bimodal contrast, reject clicking inside dark bare FR4
  if (
    maskHue !== 'neutral' &&
    boardLumP80 - boardLumP20 >= 14 &&
    seedLum <= boardLumP20 + (boardLumP80 - boardLumP20) * 0.28 &&
    seedExc <= boardExcP20 + 8
  ) {
    return null;
  }

  // Build adaptive copper plateau boundary (clears dark FR4 clearance moats cleanly while tolerating slow lighting gradients)
  const hasBimodalCopperContrast = seedLum - boardLumP20 >= 13;
  const minCopperLum = hasBimodalCopperContrast
    ? Math.min(seedLum - 10, boardLumP20 + (seedLum - boardLumP20) * 0.44)
    : Math.max(18, seedLum - Math.max(18, seedLum * 0.2));
  const maxCopperLum = seedLum + Math.max(46, seedLum * 0.55);

  const hasChromaContrast = maskHue !== 'neutral' && seedExc - boardExcP20 >= 12;
  const minCopperExc =
    maskHue !== 'neutral'
      ? hasChromaContrast
        ? Math.min(seedExc - 10, boardExcP20 + (seedExc - boardExcP20) * 0.44)
        : Math.max(12, seedExc * 0.65)
      : -999;

  const labTol = Math.max(42, Math.min(64, seedLab[0] * 0.48));

  const wall = new Uint8Array(totalPx);
  for (let y = 6; y < h - 6; y++) {
    const r = y * w;
    for (let x = 6; x < w - 6; x++) {
      const p = r + x;
      if (!isInterior[p] || holeMask[p] || padLabels[p] !== -1) {
        wall[p] = 1;
        continue;
      }
      if (silkMask[p]) {
        // Silkscreen legend printed over pour does not split the plate
        continue;
      }

      if (smLum[p] < minCopperLum || smLum[p] > maxCopperLum) {
        wall[p] = 1;
        continue;
      }

      if (maskHue !== 'neutral' && smExc[p] < minCopperExc) {
        wall[p] = 1;
        continue;
      }

      const i = p * 4;
      const pLab = rgbToLabCv(px[i], px[i + 1], px[i + 2]);
      const dLab = Math.hypot(pLab[0] - seedLab[0], pLab[1] - seedLab[1], pLab[2] - seedLab[2]);
      if (dLab > labTol && sat[p] > 0.08) {
        wall[p] = 1;
      }
    }
  }

  // Close 1px anti-aliased pinholes along clearance moat walls
  const wallAdditions: number[] = [];
  for (let y = 8; y < h - 8; y++) {
    const r = y * w;
    for (let x = 8; x < w - 8; x++) {
      const p = r + x;
      if (wall[p] || !isInterior[p] || silkMask[p]) continue;
      const hasOpp1 =
        (wall[p - 1] && wall[p + 1]) ||
        (wall[p - w] && wall[p + w]) ||
        (wall[p - w - 1] && wall[p + w + 1]) ||
        (wall[p - w + 1] && wall[p + w - 1]);
      if (hasOpp1 && smLum[p] < minCopperLum + 8) {
        wallAdditions.push(p);
      }
    }
  }
  for (const p of wallAdditions) wall[p] = 1;

  // Seeded 4-connected BFS flood fill from (sx, sy)
  const pourMask = new Uint8Array(totalPx);
  const qBuf = new Int32Array(totalPx);
  let qHead = 0;
  let qTail = 0;
  const startP = sy * w + sx;
  if (wall[startP]) return null;

  pourMask[startP] = 1;
  qBuf[qTail++] = startP;

  const dirs4 = [-1, 1, -w, w];
  while (qHead < qTail) {
    const cur = qBuf[qHead++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    if (cx <= 6 || cx >= w - 7 || cy <= 6 || cy >= h - 7) continue;
    for (const off of dirs4) {
      const np = cur + off;
      if (!pourMask[np] && !wall[np] && isInterior[np]) {
        pourMask[np] = 1;
        qBuf[qTail++] = np;
      }
    }
  }

  const minPourPixels = Math.max(400, Math.round(totalPx * 0.005));
  if (qTail < minPourPixels) {
    return null;
  }

  // Verify region is a genuine broad plate rather than a single narrow trace
  const maxHalfWidth = computeMaskHalfWidthMax(pourMask, w, h);
  if (maxHalfWidth < 5.2 && qTail < Math.round(totalPx * 0.02)) {
    return null;
  }

  const resolvePadRadius = (boardX: number, boardY: number, defaultRadiusPx: number): number => {
    const cx = boardX / Math.max(1e-6, scaleX);
    const cy = boardY / Math.max(1e-6, scaleY);
    let padR = defaultRadiusPx / Math.max(1e-6, scaleX);
    for (const pc of padCentroids) {
      if (Math.hypot(pc.x - cx, pc.y - cy) <= Math.max(10, pc.r + 3)) {
        padR = Math.max(padR, pc.r);
        break;
      }
    }
    return padR;
  };

  // Moat-aware 16-sector radial walk: stops immediately when crossing >=2px of dark FR4 clearance moat
  const countBridgedPourSectors = (cx: number, cy: number, padR: number): {
    bridgedSectors: number;
    touchesPour: boolean;
  } => {
    const rMin = Math.max(1.5, padR * 0.55);
    const rMax = padR + Math.max(7.5, padR * 0.5);
    let bridgedSectors = 0;
    let totalPourHits = 0;

    for (let s = 0; s < 16; s++) {
      const ang = (s / 16) * Math.PI * 2;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      let pourHits = 0;
      let darkMoatStreak = 0;
      let enteredCopper = false;

      for (let rr = rMin; rr <= rMax; rr += 0.75) {
        const sxPt = Math.round(cx + cos * rr);
        const syPt = Math.round(cy + sin * rr);
        if (sxPt < 0 || sxPt >= w || syPt < 0 || syPt >= h) break;
        const p = syPt * w + sxPt;

        if (pourMask[p]) {
          pourHits++;
          totalPourHits++;
          darkMoatStreak = 0;
          enteredCopper = true;
          if (pourHits >= 3) break;
          continue;
        }

        // Still inside bare metallic pad rim or center drill hole
        const isPadOrMetal =
          padLabels[p] !== -1 ||
          holeMask[p] ||
          (!enteredCopper && (sat[p] < 18 || smLum[p] > seedLum + 14));
        if (isPadOrMetal) {
          continue;
        }

        // Dark FR4 clearance groove pixel blocks connection across the moat
        darkMoatStreak++;
        if (darkMoatStreak >= 2 && pourHits < 2) {
          break;
        }
        if (enteredCopper && darkMoatStreak >= 2) {
          break;
        }
      }

      if (pourHits >= 3) {
        bridgedSectors++;
      }
    }

    return {
      bridgedSectors,
      touchesPour: bridgedSectors >= 2 || totalPourHits >= 10,
    };
  };

  // Fuse copper-bridged pad disks directly into pourMask before contour extraction so ground pads
  // enclosed inside or bridging onto the pour do not carve false isolation cutout holes around themselves.
  const fusePadDiskIntoPour = (cx: number, cy: number, radiusPx: number) => {
    const rad = Math.max(3, Math.ceil(radiusPx + 1.5));
    const rSq = (radiusPx + 1.5) * (radiusPx + 1.5);
    const minY = Math.max(6, Math.floor(cy - rad));
    const maxY = Math.min(h - 7, Math.ceil(cy + rad));
    const minX = Math.max(6, Math.floor(cx - rad));
    const maxX = Math.min(w - 7, Math.ceil(cx + rad));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= rSq && isInterior[y * w + x]) {
          pourMask[y * w + x] = 1;
        }
      }
    }
  };

  for (const pc of padCentroids) {
    if (pc.x < 6 || pc.x >= w - 6 || pc.y < 6 || pc.y >= h - 6) continue;
    const { bridgedSectors } = countBridgedPourSectors(pc.x, pc.y, pc.r);
    if (bridgedSectors >= 3) {
      fusePadDiskIntoPour(pc.x, pc.y, pc.r);
    }
  }
  for (const via of existingVias) {
    const cx = via.x / Math.max(1e-6, scaleX);
    const cy = via.y / Math.max(1e-6, scaleY);
    const padR = resolvePadRadius(via.x, via.y, via.diameter * 0.5);
    const { bridgedSectors } = countBridgedPourSectors(cx, cy, padR);
    if (bridgedSectors >= 2) {
      fusePadDiskIntoPour(cx, cy, padR);
    }
  }
  for (const comp of existingComponents) {
    for (const pin of comp.pins) {
      if (comp.side !== side && !pin.isThroughHole) continue;
      const cx = pin.x / Math.max(1e-6, scaleX);
      const cy = pin.y / Math.max(1e-6, scaleY);
      const padR = resolvePadRadius(pin.x, pin.y, 7);
      const { bridgedSectors } = countBridgedPourSectors(cx, cy, padR);
      if (bridgedSectors >= 2) {
        fusePadDiskIntoPour(cx, cy, padR);
      }
    }
  }

  // Fill tiny enclosed holes (silkscreen noise / stray pinholes), while keeping real pad/cutout islands
  const bgVisited = new Uint8Array(totalPx);
  const bgQueue = new Int32Array(totalPx);
  const maxSmallHoleArea = Math.max(90, Math.round(totalPx * 0.0005));
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const start = row + x;
      if (pourMask[start] || bgVisited[start]) continue;
      let bh = 0;
      let bt = 0;
      let touchesBorder = false;
      bgVisited[start] = 1;
      bgQueue[bt++] = start;
      while (bh < bt) {
        const c = bgQueue[bh++];
        const cx = c % w;
        const cy = (c - cx) / w;
        if (cx === 0 || cx === w - 1 || cy === 0 || cy === h - 1) {
          touchesBorder = true;
        }
        if (cx > 0 && !pourMask[c - 1] && !bgVisited[c - 1]) {
          bgVisited[c - 1] = 1;
          bgQueue[bt++] = c - 1;
        }
        if (cx < w - 1 && !pourMask[c + 1] && !bgVisited[c + 1]) {
          bgVisited[c + 1] = 1;
          bgQueue[bt++] = c + 1;
        }
        if (cy > 0 && !pourMask[c - w] && !bgVisited[c - w]) {
          bgVisited[c - w] = 1;
          bgQueue[bt++] = c - w;
        }
        if (cy < h - 1 && !pourMask[c + w] && !bgVisited[c + w]) {
          bgVisited[c + w] = 1;
          bgQueue[bt++] = c + w;
        }
      }
      if (!touchesBorder && bt <= maxSmallHoleArea) {
        for (let k = 0; k < bt; k++) {
          pourMask[bgQueue[k]] = 1;
        }
      }
    }
  }

  const loops = traceBinaryMaskContours(pourMask, w, h);
  if (loops.length === 0) return null;

  const scaleLoopToBoard = (loop: Point2D[], eps: number): Point2D[] =>
    simplifyClosedPolygon(loop, eps).map((pt) => ({
      x: Math.round(pt.x * scaleX * 10) / 10,
      y: Math.round(pt.y * scaleY * 10) / 10,
    }));

  const outerPoints = scaleLoopToBoard(loops[0].loop, 2.2);
  if (outerPoints.length < 3) return null;

  const holes = loops
    .slice(1)
    .filter((item) => item.absArea >= Math.max(90, maxSmallHoleArea * 0.85))
    .map((item) => scaleLoopToBoard(item.loop, 2.0))
    .filter((poly) => poly.length >= 3);

  const testPointConnectionToPour = (
    boardX: number,
    boardY: number,
    defaultRadiusPx: number
  ): 'connected' | 'isolated' | 'outside' => {
    const dummyZone: CopperZone = {
      id: 'tmp',
      netId: 'tmp',
      side,
      points: outerPoints,
      holes,
    };
    const inOuter = isPointInPolygon(boardX, boardY, dummyZone.points, 4);
    if (!inOuter) return 'outside';

    const cx = boardX / Math.max(1e-6, scaleX);
    const cy = boardY / Math.max(1e-6, scaleY);
    const padR = resolvePadRadius(boardX, boardY, defaultRadiusPx);
    const { bridgedSectors } = countBridgedPourSectors(cx, cy, padR);

    const insideCutoutHole = holes.some((hole) => isPointInPolygon(boardX, boardY, hole, 0));
    if (insideCutoutHole) {
      return 'isolated';
    }

    return bridgedSectors >= 2 ? 'connected' : 'isolated';
  };

  const excludedViaIds: string[] = [];
  const connectedViaIds: string[] = [];
  const handledPinIds = new Set<string>();
  const excludedPinIds: string[] = [];
  const connectedPinIds: string[] = [];

  for (const via of existingVias) {
    const res = testPointConnectionToPour(via.x, via.y, via.diameter * 0.5);
    if (res === 'outside') continue;
    if (res === 'isolated') {
      excludedViaIds.push(via.id);
      if (via.pinId) {
        excludedPinIds.push(via.pinId);
        handledPinIds.add(via.pinId);
      }
    } else {
      connectedViaIds.push(via.id);
      if (via.pinId) {
        connectedPinIds.push(via.pinId);
        handledPinIds.add(via.pinId);
      }
    }
  }

  for (const comp of existingComponents) {
    for (const pin of comp.pins) {
      if (handledPinIds.has(pin.id)) continue;
      if (comp.side !== side && !pin.isThroughHole) continue;
      const res = testPointConnectionToPour(pin.x, pin.y, 7);
      if (res === 'outside') continue;
      if (res === 'isolated') {
        excludedPinIds.push(pin.id);
      } else {
        connectedPinIds.push(pin.id);
      }
    }
  }

  return {
    points: outerPoints,
    holes,
    excludedPinIds,
    excludedViaIds,
    connectedViaIds,
    connectedPinIds,
    areaRatio: qTail / totalPx,
    side,
  };
}

/**
 * Browser Canvas wrapper around `detectCopperZoneFromRgba`.
 */
export function detectCopperZoneAtPoint(params: {
  sourceCanvas: HTMLCanvasElement;
  boardWidth: number;
  boardHeight: number;
  seedBoardX: number;
  seedBoardY: number;
  side: BoardSide;
  existingComponents: DetectedComponent[];
  existingVias: ViaPoint[];
  targetLongDim?: number;
}): DetectedCopperZoneResult | null {
  const { sourceCanvas, targetLongDim = 1100 } = params;
  const srcLong = Math.max(sourceCanvas.width, sourceCanvas.height);
  const dsScale = Math.min(1, targetLongDim / Math.max(1, srcLong));
  const w = Math.max(64, Math.round(sourceCanvas.width * dsScale));
  const h = Math.max(64, Math.round(sourceCanvas.height * dsScale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const ctx = workCanvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(sourceCanvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;

  return detectCopperZoneFromRgba({
    px,
    w,
    h,
    boardWidth: params.boardWidth,
    boardHeight: params.boardHeight,
    seedBoardX: params.seedBoardX,
    seedBoardY: params.seedBoardY,
    side: params.side,
    existingComponents: params.existingComponents,
    existingVias: params.existingVias,
  });
}
