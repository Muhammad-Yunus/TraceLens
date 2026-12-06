import {
  BoardSide,
  DEFAULT_VIA_DIAMETER,
  DetectedComponent,
  NetOverlay,
  Point2D,
  TraceSegment,
  ViaPoint,
} from '../../types/pcb';
import { isComponentThroughHolePackage } from '../componentGeometry';
import { hueDistanceCv, rgbToHsvCv, rgbToLabCv } from './colorProfile';
import { cleanPcbPolyline } from './geometry';
import {
  PcbFeatureBuffers,
  CvPadFeature,
  analyzePcbFeatureBuffers,
  pairTopBottomPads,
} from './padsAndHoles';

const EXTRACT_PALETTE = [
  '#06B6D4', // Cyan
  '#F59E0B', // Amber
  '#10B981', // Emerald
  '#F43F5E', // Rose
  '#8B5CF6', // Violet
  '#3B82F6', // Blue
  '#EC4899', // Pink
  '#84CC16', // Lime
  '#F97316', // Orange
  '#14B8A6', // Teal
];

export interface PrismExtractionStats {
  maskHue: string;
  colorSamples: number;
  corridorCount: number;
  planeCount: number;
  pairedViaCount: number;
}

/**
 * 8-connected Zhang-Suen morphological thinning down to 1-pixel centerlines.
 */
function zhangSuenThin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const skel = new Uint8Array(mask);
  const toDelete: number[] = [];

  for (let iter = 0; iter < 48; iter++) {
    let changed = false;

    for (let step = 0; step < 2; step++) {
      toDelete.length = 0;
      for (let y = 2; y < h - 2; y++) {
        const row = y * w;
        for (let x = 2; x < w - 2; x++) {
          const p = row + x;
          if (!skel[p]) continue;

          const p2 = skel[p - w];
          const p3 = skel[p - w + 1];
          const p4 = skel[p + 1];
          const p5 = skel[p + w + 1];
          const p6 = skel[p + w];
          const p7 = skel[p + w - 1];
          const p8 = skel[p - 1];
          const p9 = skel[p - w - 1];

          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;

          const A =
            (p2 === 0 && p3 === 1 ? 1 : 0) +
            (p3 === 0 && p4 === 1 ? 1 : 0) +
            (p4 === 0 && p5 === 1 ? 1 : 0) +
            (p5 === 0 && p6 === 1 ? 1 : 0) +
            (p6 === 0 && p7 === 1 ? 1 : 0) +
            (p7 === 0 && p8 === 1 ? 1 : 0) +
            (p8 === 0 && p9 === 1 ? 1 : 0) +
            (p9 === 0 && p2 === 1 ? 1 : 0);
          if (A !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0) {
              toDelete.push(p);
            }
          } else {
            if (p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0) {
              toDelete.push(p);
            }
          }
        }
      }

      if (toDelete.length > 0) {
        changed = true;
        for (let i = 0; i < toDelete.length; i++) {
          skel[toDelete[i]] = 0;
        }
      }
    }

    if (!changed) break;
  }

  // Eliminate 8-connected diagonal L-corner Staircases (keeps clean 1px topological backbone, removes spurious deg=3 bends)
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 2; y < h - 2; y++) {
      const row = y * w;
      for (let x = 2; x < w - 2; x++) {
        const p = row + x;
        if (!skel[p]) continue;

        const n = skel[p - w];
        const ne = skel[p - w + 1];
        const e = skel[p + 1];
        const se = skel[p + w + 1];
        const s = skel[p + w];
        const sw = skel[p + w - 1];
        const w0 = skel[p - 1];
        const nw = skel[p - w - 1];

        // A pixel on a 90-deg corner has two orthogonal neighbors (e.g. N & E) and zero opposite pixels,
        // so diagonal link NE connects N and E cleanly without p if N & E are both present.
        const removeL =
          (n && e && !s && !w0 && !sw && (!nw || !se)) ||
          (e && s && !w0 && !n && !nw && (!ne || !sw)) ||
          (s && w0 && !n && !e && !ne && (!se || !nw)) ||
          (w0 && n && !e && !s && !se && (!sw || !ne));
        if (removeL) {
          skel[p] = 0;
        }
      }
    }
  }

  return skel;
}

/**
 * Computes 2-pass Chamfer approximate Euclidean distance to barrier pixels (`barrier[p] === 1`).
 */
function computeDistanceToBarrier(barrier: Uint8Array, w: number, h: number): Float32Array {
  const N = w * h;
  const dist = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    dist[i] = barrier[i] ? 0 : 1e6;
  }

  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = r + x;
      if (dist[p] === 0) continue;
      let d = dist[p];
      if (dist[p - 1] + 1 < d) d = dist[p - 1] + 1;
      if (dist[p - w] + 1 < d) d = dist[p - w] + 1;
      if (dist[p - w - 1] + 1.414 < d) d = dist[p - w - 1] + 1.414;
      if (dist[p - w + 1] + 1.414 < d) d = dist[p - w + 1] + 1.414;
      dist[p] = d;
    }
  }

  for (let y = h - 2; y >= 1; y--) {
    const r = y * w;
    for (let x = w - 2; x >= 1; x--) {
      const p = r + x;
      if (dist[p] === 0) continue;
      let d = dist[p];
      if (dist[p + 1] + 1 < d) d = dist[p + 1] + 1;
      if (dist[p + w] + 1 < d) d = dist[p + w] + 1;
      if (dist[p + w + 1] + 1.414 < d) d = dist[p + w + 1] + 1.414;
      if (dist[p + w - 1] + 1.414 < d) d = dist[p + w - 1] + 1.414;
      dist[p] = d;
    }
  }

  return dist;
}

/**
 * Pure feature-buffer PCB copper trace & net extractor (v2.1):
 * 1) Mode Detection + Dual-Physics Copper Mask:
 *    - Asymmetric Bright Skew (`globalP95 - globalP50 >= 18`): Top-side covered traces above bare FR4,
 *      validated by **chroma preservation** (`smExcess >= globalExcessP50 * 0.80`) which eliminates 100% of
 *      desaturated silkscreen edge halos, plus PRISM `plane.py` ground pour suppression and orientation-aware
 *      silkscreen crossing inpainting.
 *    - Flat Luminance + Dark Bevel Grooves (Bottom-side traces): Sharp dark bevel groove detector + directional
 *      1–2px pinhole sealing + strict wide-channel exterior FR4 flood (`dist >= 4.9px`) + pad-anchored corridor retention.
 * 2) Pad-Free Zhang-Suen Morphological Skeletonization + L-Corner Thinning.
 * 3) Spur Pruning + Graph Junction Decomposition + Degree-2 Edge Welding + Clean Pad-Snapped Polylines.
 */
export function extractCopperTracesAndNetsFromBuffers(params: {
  buf: PcbFeatureBuffers;
  oppBuf?: PcbFeatureBuffers | null;
  side: BoardSide;
  boardWidth: number;
  boardHeight: number;
  existingComponents: DetectedComponent[];
  existingNetsCount?: number;
}): {
  nets: NetOverlay[];
  traces: TraceSegment[];
  vias: ViaPoint[];
  pinNetAssignments: Record<string, string>;
  prismStats: PrismExtractionStats;
} {
  const {
    buf,
    oppBuf = null,
    side,
    boardWidth,
    boardHeight,
    existingComponents,
    existingNetsCount = 0,
  } = params;

  const {
    w,
    h,
    scaleX,
    scaleY,
    px,
    lum,
    sat,
    isInterior,
    padMask,
    holeMask,
    silkMask,
    colorProfile,
    maskHue,
    maskExcess,
    padLabels,
    padCentroids,
  } = buf;
  const totalPx = w * h;

  const dirs8: Array<[number, number]> = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
  ];
  const dirs4: Array<[number, number]> = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];

  // Lightly smoothed luminance & maskExcess (suppresses JPEG ringing while preserving 2px bevel walls)
  const smLum = new Float32Array(lum);
  const smExcess = new Float32Array(maskExcess);
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = r + x;
      smLum[p] = 0.52 * lum[p] + 0.12 * (lum[p - 1] + lum[p + 1] + lum[p - w] + lum[p + w]);
      smExcess[p] =
        0.52 * maskExcess[p] +
        0.12 * (maskExcess[p - 1] + maskExcess[p + 1] + maskExcess[p - w] + maskExcess[p + w]);
    }
  }

  // Global soldermask chromatic distribution: distinguishes dark-groove Bottom boards from bright-ridge Top boards
  const globalLums: number[] = [];
  const globalExcessVals: number[] = [];
  for (let y = 8; y < h - 8; y += 3) {
    for (let x = 8; x < w - 8; x += 3) {
      const p = y * w + x;
      if (!isInterior[p] || padMask[p] || holeMask[p] || silkMask[p]) continue;
      const isMaskPx = maskHue === 'neutral' ? sat[p] > 0.08 : smExcess[p] >= 16;
      if (isMaskPx) {
        globalLums.push(smLum[p]);
        globalExcessVals.push(smExcess[p]);
      }
    }
  }
  globalLums.sort((a, b) => a - b);
  globalExcessVals.sort((a, b) => a - b);

  const gP50 = globalLums.length > 20 ? globalLums[Math.floor(globalLums.length * 0.5)] : 95;
  const gP95 = globalLums.length > 20 ? globalLums[Math.floor(globalLums.length * 0.95)] : 115;
  const gExcessP50 =
    globalExcessVals.length > 20
      ? globalExcessVals[Math.floor(globalExcessVals.length * 0.5)]
      : 55;

  // True bright-ridge mode ONLY activates when bright upper tail is substantial (p95 - p50 >= 18, e.g. Top ~38 vs Bottom ~9.6)
  const hasBrightRidges = gP95 - gP50 >= 18;

  // 1. Local Soldermask Low (28th pct = bare FR4 substrate) & High (78th pct = flat substrate)
  const step = 22;
  const gw = Math.ceil(w / step) + 1;
  const gh = Math.ceil(h / step) + 1;
  const gridLow = new Float32Array(gw * gh).fill(gP50);
  const gridHigh = new Float32Array(gw * gh).fill(gP50 + 10);
  const gridExc = new Float32Array(gw * gh).fill(gExcessP50);

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const cx = Math.min(w - 1, gx * step);
      const cy = Math.min(h - 1, gy * step);
      const vals: number[] = [];
      const excs: number[] = [];
      for (let dy = -28; dy <= 28; dy += 2) {
        for (let dx = -28; dx <= 28; dx += 2) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 6 || nx >= w - 6 || ny < 6 || ny >= h - 6) continue;
          const p = ny * w + nx;
          const matchesMask =
            maskHue === 'neutral' ? sat[p] > 0.08 : smExcess[p] >= Math.max(22, gExcessP50 * 0.55);
          if (isInterior[p] && !padMask[p] && !holeMask[p] && !silkMask[p] && matchesMask) {
            vals.push(smLum[p]);
            excs.push(smExcess[p]);
          }
        }
      }
      if (vals.length >= 6) {
        vals.sort((a, b) => a - b);
        excs.sort((a, b) => a - b);
        gridLow[gy * gw + gx] = vals[Math.floor(vals.length * 0.28)];
        gridHigh[gy * gw + gx] = vals[Math.floor(vals.length * 0.78)];
        gridExc[gy * gw + gx] = excs[Math.floor(excs.length * 0.5)];
      }
    }
  }

  const bgLow = new Float32Array(totalPx);
  const bgHigh = new Float32Array(totalPx);
  const bgExc = new Float32Array(totalPx);
  for (let y = 0; y < h; y++) {
    const fy = y / step;
    const y0 = Math.min(gh - 2, Math.floor(fy));
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = x / step;
      const x0 = Math.min(gw - 2, Math.floor(fx));
      const tx = fx - x0;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const idx = y0 * gw + x0;
      const p = y * w + x;
      bgLow[p] =
        gridLow[idx] * w00 +
        gridLow[idx + 1] * w10 +
        gridLow[idx + gw] * w01 +
        gridLow[idx + gw + 1] * w11;
      bgHigh[p] =
        gridHigh[idx] * w00 +
        gridHigh[idx + 1] * w10 +
        gridHigh[idx + gw] * w01 +
        gridHigh[idx + gw + 1] * w11;
      bgExc[p] =
        gridExc[idx] * w00 +
        gridExc[idx + 1] * w10 +
        gridExc[idx + gw] * w01 +
        gridExc[idx + gw + 1] * w11;
    }
  }

  // Local 11x11 max luminance across clean non-pad/non-silk pixels
  const rowMax = new Float32Array(totalPx);
  const localMax11 = new Float32Array(totalPx);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 5; x < w - 5; x++) {
      let mx = 0;
      for (let dx = -5; dx <= 5; dx++) {
        const p = r + x + dx;
        if (!padMask[p] && !silkMask[p] && smLum[p] > mx) mx = smLum[p];
      }
      rowMax[r + x] = mx;
    }
  }
  for (let y = 5; y < h - 5; y++) {
    for (let x = 5; x < w - 5; x++) {
      let mx = 0;
      for (let dy = -5; dy <= 5; dy++) {
        const v = rowMax[(y + dy) * w + x];
        if (v > mx) mx = v;
      }
      localMax11[y * w + x] = mx;
    }
  }

  // 2. Sharp Dark Bevel Wall Detector + 1-2px Pinhole Closing
  const wall = new Uint8Array(totalPx);
  for (let y = 6; y < h - 6; y++) {
    const r = y * w;
    for (let x = 6; x < w - 6; x++) {
      const p = r + x;
      if (!isInterior[p] || padLabels[p] !== -1 || silkMask[p]) continue;
      const dropLocal = localMax11[p] - smLum[p];
      const dropBg = bgHigh[p] - smLum[p];
      if ((dropLocal >= 24 && dropBg >= 16) || (holeMask[p] && dropLocal >= 16)) {
        wall[p] = 1;
      }
    }
  }

  // Bridge 1-2px gaps along groove edges without thickening walls into trace interiors
  const wallAdditions: number[] = [];
  for (let y = 8; y < h - 8; y++) {
    const r = y * w;
    for (let x = 8; x < w - 8; x++) {
      const p = r + x;
      if (wall[p] || !isInterior[p] || padLabels[p] !== -1 || silkMask[p]) continue;
      const hasOpp1 =
        (wall[p - 1] && wall[p + 1]) ||
        (wall[p - w] && wall[p + w]) ||
        (wall[p - w - 1] && wall[p + w + 1]) ||
        (wall[p - w + 1] && wall[p + w - 1]);
      const hasOpp2 =
        (wall[p - 1] && wall[p + 2]) ||
        (wall[p - 2] && wall[p + 1]) ||
        (wall[p - w] && wall[p + 2 * w]) ||
        (wall[p - 2 * w] && wall[p + w]);
      if ((hasOpp1 || hasOpp2) && (localMax11[p] - smLum[p] >= 12 || bgHigh[p] - smLum[p] >= 10)) {
        wallAdditions.push(p);
      }
    }
  }
  for (const p of wallAdditions) wall[p] = 1;

  // 3. Mode A: Wall-Enclosed Pad-Anchored Copper Corridor Extraction (Bottom-style boards)
  // Run when board lacks prominent bright ridges (OR as primary when dark bevel grooves are prominent)
  const bevelCopperMask = new Uint8Array(totalPx);
  const qBuf = new Int32Array(totalPx);
  let corridorCount = 0;

  if (!hasBrightRidges) {
    const barrier = new Uint8Array(totalPx);
    for (let y = 5; y < h - 5; y++) {
      const r = y * w;
      for (let x = 5; x < w - 5; x++) {
        const p = r + x;
        if (!isInterior[p] || wall[p] || padLabels[p] !== -1 || holeMask[p]) {
          barrier[p] = 1;
        }
      }
    }

    const distWall = computeDistanceToBarrier(barrier, w, h);

    // Exterior bare-FR4 flood: seeded in wide-open FR4 (dist >= 12.0px) and propagated strictly through
    // wide channels (dist >= 4.9px) so 1-8px wall breaks CANNOT leak into trace interiors.
    const isExterior = new Uint8Array(totalPx);
    let qHead = 0;
    let qTail = 0;
    for (let y = 10; y < h - 10; y++) {
      const r = y * w;
      for (let x = 10; x < w - 10; x++) {
        const p = r + x;
        if (!barrier[p] && distWall[p] >= 12.0) {
          isExterior[p] = 1;
          qBuf[qTail++] = p;
        }
      }
    }
    while (qHead < qTail) {
      const c = qBuf[qHead++];
      const cx = c % w;
      const cy = (c - cx) / w;
      for (const [dx, dy] of dirs4) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 8 || nx >= w - 8 || ny < 8 || ny >= h - 8) continue;
        const np = ny * w + nx;
        if (!barrier[np] && !isExterior[np] && distWall[np] >= 4.9) {
          isExterior[np] = 1;
          qBuf[qTail++] = np;
        }
      }
    }

    // Bounded monotonic downhill watershed (max 7 steps, strictly descending distWall toward barrier):
    // consumes the 1..4.8px bare-FR4 outer moat hugging the OUTSIDE of bevel walls and pads,
    // while mathematically halting at any narrow wall pinhole saddle point (cannot go uphill into traces!).
    let frontier: number[] = [];
    for (let y = 8; y < h - 8; y++) {
      const r = y * w;
      for (let x = 8; x < w - 8; x++) {
        const p = r + x;
        if (!isExterior[p]) continue;
        for (const [dx, dy] of dirs4) {
          const np = (y + dy) * w + (x + dx);
          if (!barrier[np] && !isExterior[np]) {
            frontier.push(p);
            break;
          }
        }
      }
    }
    for (let step = 0; step < 7 && frontier.length > 0; step++) {
      const nextFrontier: number[] = [];
      for (const c of frontier) {
        const cx = c % w;
        const cy = (c - cx) / w;
        const dc = distWall[c];
        for (const [dx, dy] of dirs8) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 8 || nx >= w - 8 || ny < 8 || ny >= h - 8) continue;
          const np = ny * w + nx;
          if (!barrier[np] && !isExterior[np] && distWall[np] <= dc + 0.15) {
            isExterior[np] = 1;
            nextFrontier.push(np);
          }
        }
      }
      frontier = nextFrontier;
    }

    // Also mark outer board rim (< 13px from edge) as exterior so board cut-edges never become traces
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) {
        if (x < 13 || x >= w - 13 || y < 13 || y >= h - 13) {
          isExterior[r + x] = 1;
        }
      }
    }

    // Extract connected interior non-exterior corridors; require true pad contact & green trace fill
    const visitedCorridor = new Uint8Array(totalPx);
    for (let y = 6; y < h - 6; y++) {
      for (let x = 6; x < w - 6; x++) {
        const start = y * w + x;
        if (barrier[start] || isExterior[start] || visitedCorridor[start]) continue;

        let head = 0;
        let tail = 0;
        qBuf[tail++] = start;
        visitedCorridor[start] = 1;
        const directPads = new Set<number>();
        const rimPads = new Set<number>();
        let maxD = 0;
        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;

        while (head < tail) {
          const c = qBuf[head++];
          if (distWall[c] > maxD) maxD = distWall[c];
          const cx = c % w;
          const cy = (c - cx) / w;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (const [dx, dy] of dirs8) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 4 || nx >= w - 4 || ny < 4 || ny >= h - 4) continue;
            const np = ny * w + nx;
            if (padLabels[np] !== -1) {
              directPads.add(padLabels[np]);
              continue;
            }
            if (!barrier[np] && !isExterior[np] && !visitedCorridor[np]) {
              visitedCorridor[np] = 1;
              qBuf[tail++] = np;
            }
          }
        }

        // Check pad touch across a 2-3px dark solder-fillet shadow ring if direct pads < 2
        if (directPads.size < 2 && tail >= 30) {
          for (let i = 0; i < tail; i++) {
            const c = qBuf[i];
            const cx = c % w;
            const cy = (c - cx) / w;
            for (let dy = -3; dy <= 3; dy++) {
              for (let dx = -3; dx <= 3; dx++) {
                const nx = cx + dx;
                const ny = cy + dy;
                if (nx < 2 || nx >= w - 2 || ny < 2 || ny >= h - 2) continue;
                const np = ny * w + nx;
                if (padLabels[np] !== -1) rimPads.add(padLabels[np]);
              }
            }
          }
        }

        const span = Math.hypot(maxX - minX, maxY - minY);
        const touchesPad = directPads.size >= 1 || (rimPads.size >= 1 && span >= 26);
        if (tail >= 24 && maxD <= 13.5 && touchesPad) {
          corridorCount++;
          for (let i = 0; i < tail; i++) {
            bevelCopperMask[qBuf[i]] = 1;
          }
        }
      }
    }
  }

  // 4. Mode B: High-Chroma Elevated Under-Mask Copper Ridges (Top-style boards) + PRISM Neutral Support
  const ridgeCandidate = new Uint8Array(totalPx);
  const solderLab = colorProfile.solderLab;
  const copperLab = colorProfile.copperLab;
  const labDiff = Math.hypot(
    copperLab[0] - solderLab[0],
    copperLab[1] - solderLab[1],
    copperLab[2] - solderLab[2]
  );
  const labMin = Math.max(4, labDiff * 0.12);
  const labMax = Math.max(28, labDiff * 1.35);

  let planeCount = 0;
  if (hasBrightRidges || maskHue === 'neutral') {
    const ridgeThresh = Math.max(14, Math.min(23, (gP95 - gP50) * 0.45));
    for (let y = 14; y < h - 14; y++) {
      const r = y * w;
      for (let x = 14; x < w - 14; x++) {
        const p = r + x;
        if (!isInterior[p] || padLabels[p] !== -1 || holeMask[p] || silkMask[p] || wall[p]) {
          continue;
        }
        if (hasBrightRidges && maskHue !== 'neutral') {
          const i = p * 4;
          const dLum = smLum[p] - bgLow[p];
          // CRITICAL: Real covered traces KEEP vivid green chroma (smExcess >= 80% of local mask chroma & G-B >= 28),
          // whereas desaturated silkscreen halos around text/boxes drop chroma below 55%!
          const minChroma = Math.max(36, bgExc[p] * 0.80, gExcessP50 * 0.78);
          const gbDiff = px[i + 1] - px[i + 2];
          if (dLum >= ridgeThresh && smExcess[p] >= minChroma && gbDiff >= 28) {
            ridgeCandidate[p] = 1;
          }
        } else if (maskHue === 'neutral') {
          const i = p * 4;
          const lab = rgbToLabCv(px[i], px[i + 1], px[i + 2]);
          const hsv = rgbToHsvCv(px[i], px[i + 1], px[i + 2]);
          const sDist = Math.hypot(
            lab[0] - solderLab[0],
            lab[1] - solderLab[1],
            lab[2] - solderLab[2]
          );
          const hDist = hueDistanceCv(hsv[0], colorProfile.solderHsv[0]);
          if (sDist >= labMin && sDist <= labMax && hDist <= 36 && hsv[1] >= 18) {
            ridgeCandidate[p] = 1;
          }
        }
      }
    }

    // PRISM `plane.py` Copper/Ground Plane Flood Suppressor
    const planeVis = new Uint8Array(totalPx);
    const minPlaneArea = Math.max(1800, Math.round(totalPx * 0.022));
    for (let y = 8; y < h - 8; y += 2) {
      for (let x = 8; x < w - 8; x += 2) {
        const start = y * w + x;
        if (!ridgeCandidate[start] || planeVis[start]) continue;
        let head = 0;
        let tail = 0;
        qBuf[tail++] = start;
        planeVis[start] = 1;
        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;
        while (head < tail) {
          const c = qBuf[head++];
          const cx = c % w;
          const cy = (c - cx) / w;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          for (const [dx, dy] of dirs4) {
            const np = c + dy * w + dx;
            if (!planeVis[np] && ridgeCandidate[np]) {
              planeVis[np] = 1;
              qBuf[tail++] = np;
            }
          }
        }
        const fillRatio = tail / Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
        if (tail >= minPlaneArea && fillRatio >= 0.36) {
          planeCount++;
          for (let k = 0; k < tail; k++) ridgeCandidate[qBuf[k]] = 0;
        }
      }
    }

    // Reject broad amorphous lighting glares or padless silkscreen smudges on Top ridges:
    // Measure max local radius (`distRidge`); genuine traces never exceed half-width ~12px!
    const ridgeBarrier = new Uint8Array(totalPx);
    for (let p = 0; p < totalPx; p++) {
      if (!ridgeCandidate[p]) ridgeBarrier[p] = 1;
    }
    const distRidge = computeDistanceToBarrier(ridgeBarrier, w, h);
    const rVis = new Uint8Array(totalPx);
    for (let y = 8; y < h - 8; y++) {
      for (let x = 8; x < w - 8; x++) {
        const start = y * w + x;
        if (!ridgeCandidate[start] || rVis[start]) continue;
        let head = 0;
        let tail = 0;
        qBuf[tail++] = start;
        rVis[start] = 1;
        let maxD = 0;
        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;
        let nearPad = false;
        while (head < tail) {
          const c = qBuf[head++];
          if (distRidge[c] > maxD) maxD = distRidge[c];
          const cx = c % w;
          const cy = (c - cx) / w;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          for (const [dx, dy] of dirs8) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 3 || nx >= w - 3 || ny < 3 || ny >= h - 3) continue;
            const np = ny * w + nx;
            if (padLabels[np] !== -1) nearPad = true;
            if (ridgeCandidate[np] && !rVis[np]) {
              rVis[np] = 1;
              qBuf[tail++] = np;
            }
          }
        }
        const span = Math.hypot(maxX - minX, maxY - minY);
        const bbArea = Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
        const density = tail / bbArea;
        // Drop small noise specks (< 36px & short span < 18px) and wide lighting glare blobs (maxD > 13.5 & chunky fill)
        if ((span < 16 && !nearPad) || tail < 32 || (maxD > 14 && density > 0.38)) {
          for (let i = 0; i < tail; i++) ridgeCandidate[qBuf[i]] = 0;
        }
      }
    }
  }

  // Fuse Mode A + Mode B strictly outside pads, holes, walls, and silkscreen
  const copperMask = new Uint8Array(totalPx);
  for (let p = 0; p < totalPx; p++) {
    if ((bevelCopperMask[p] || ridgeCandidate[p]) && !wall[p] && padLabels[p] === -1 && !holeMask[p]) {
      copperMask[p] = 1;
    }
  }

  // 5. Orientation-Aware Silkscreen & Dark-Halo Crossing Inpainting
  // Bridges white R4/R5/R8/C6/C7/U1 legends (and their 1-3px edge halos) cleanly over covered traces
  const probeAxes: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ];
  const crossGap: number[] = [];
  for (let y = 14; y < h - 14; y++) {
    const r = y * w;
    for (let x = 14; x < w - 14; x++) {
      const p = r + x;
      if (copperMask[p] || !isInterior[p] || padLabels[p] !== -1 || holeMask[p]) continue;
      let nearSilk = false;
      for (let dy = -3; dy <= 3 && !nearSilk; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          if (silkMask[(y + dy) * w + (x + dx)]) {
            nearSilk = true;
            break;
          }
        }
      }
      if (!nearSilk) continue;

      for (const [dx, dy] of probeAxes) {
        let posStep = -1;
        let posIsPad = false;
        let negStep = -1;
        let negIsPad = false;
        for (let k = 1; k <= 12; k++) {
          const np = (y + dy * k) * w + (x + dx * k);
          if (copperMask[np]) {
            posStep = k;
            break;
          }
          if (padLabels[np] !== -1) {
            posStep = k;
            posIsPad = true;
            break;
          }
          if (holeMask[np]) break;
        }
        for (let k = 1; k <= 12; k++) {
          const np = (y - dy * k) * w + (x - dx * k);
          if (copperMask[np]) {
            negStep = k;
            break;
          }
          if (padLabels[np] !== -1) {
            negStep = k;
            negIsPad = true;
            break;
          }
          if (holeMask[np]) break;
        }
        // Require at least ONE side to be actual copper (cannot bridge pad-to-pad directly!)
        const hasCopperAnchor = (!posIsPad && posStep !== -1) || (!negIsPad && negStep !== -1);
        const maxBridge = posIsPad || negIsPad ? 17 : 19;
        if (posStep !== -1 && negStep !== -1 && hasCopperAnchor && posStep + negStep <= maxBridge) {
          crossGap.push(p);
          break;
        }
      }
    }
  }
  for (const p of crossGap) copperMask[p] = 1;

  // Fill single/double pixel pinholes inside copperMask (never bridging into walls or pads)
  const holeFills: number[] = [];
  for (let y = 6; y < h - 6; y++) {
    const r = y * w;
    for (let x = 6; x < w - 6; x++) {
      const p = r + x;
      if (copperMask[p] || wall[p] || padLabels[p] !== -1 || holeMask[p] || !isInterior[p]) continue;
      let c4 = 0;
      for (const [dx, dy] of dirs4) {
        if (copperMask[(y + dy) * w + (x + dx)]) c4++;
      }
      if (c4 >= 3) holeFills.push(p);
    }
  }
  for (const p of holeFills) copperMask[p] = 1;

  // Seal small enclosed non-pad/non-hole 0-pockets inside copper traces/junctions (prevents tiny square skeleton loops)
  const pocketVis = new Uint8Array(totalPx);
  for (let y = 6; y < h - 6; y++) {
    const r = y * w;
    for (let x = 6; x < w - 6; x++) {
      const start = r + x;
      if (
        copperMask[start] ||
        pocketVis[start] ||
        !isInterior[start] ||
        wall[start] ||
        padLabels[start] !== -1 ||
        holeMask[start]
      ) {
        continue;
      }
      let head = 0;
      let tail = 0;
      qBuf[tail++] = start;
      pocketVis[start] = 1;
      let valid = true;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      while (head < tail) {
        const c = qBuf[head++];
        const cx = c % w;
        const cy = (c - cx) / w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx <= 5 || cx >= w - 6 || cy <= 5 || cy >= h - 6) {
          valid = false;
        }
        for (const [dx, dy] of dirs4) {
          const np = (cy + dy) * w + (cx + dx);
          if (copperMask[np]) continue;
          if (!isInterior[np] || wall[np] || padLabels[np] !== -1 || holeMask[np]) {
            valid = false;
            continue;
          }
          if (!pocketVis[np]) {
            pocketVis[np] = 1;
            qBuf[tail++] = np;
            if (tail > 32) {
              valid = false;
            }
          }
        }
      }
      if (valid && tail <= 28 && maxX - minX <= 8 && maxY - minY <= 8) {
        for (let k = 0; k < tail; k++) {
          copperMask[qBuf[k]] = 1;
        }
      }
    }
  }

  // 6. Zhang-Suen Morphological Thinning (strictly outside pads -> zero internal pad spokes!)
  const skel = zhangSuenThin(copperMask, w, h);

  const degAt = (p: number): number => {
    let d = 0;
    for (const [dx, dy] of dirs8) {
      if (skel[p + dy * w + dx]) d++;
    }
    return d;
  };

  // Identify skeleton pixels approaching a pad:
  // Any skeleton pixel adjacent within 2px touches unconditionally; 3-4.5px bridging across a fillet shadow
  // applies ONLY at skeleton endpoints (`deg <= 1`) so unrelated traces passing beside a pad never false-snap!
  const skelPad = new Int32Array(totalPx).fill(-1);
  for (let y = 5; y < h - 5; y++) {
    const r = y * w;
    for (let x = 5; x < w - 5; x++) {
      const p = r + x;
      if (!skel[p]) continue;
      const isEndpoint = degAt(p) <= 1;
      const maxRad = isEndpoint ? 4 : 2;
      const maxD2 = isEndpoint ? 20 : 5;
      let bestPid = -1;
      let bestD2 = 99;
      for (let dy = -maxRad; dy <= maxRad; dy++) {
        for (let dx = -maxRad; dx <= maxRad; dx++) {
          const np = (y + dy) * w + (x + dx);
          if (padLabels[np] !== -1) {
            const d2 = dx * dx + dy * dy;
            if (d2 <= maxD2 && d2 < bestD2) {
              bestD2 = d2;
              bestPid = padLabels[np];
            }
          }
        }
      }
      if (bestPid !== -1) skelPad[p] = bestPid;
    }
  }

  // Iteratively prune un-anchored short hair spurs (length <= 14px) not terminating near a pad

  for (let pass = 0; pass < 14; pass++) {
    const tips: number[] = [];
    for (let y = 4; y < h - 4; y++) {
      const r = y * w;
      for (let x = 4; x < w - 4; x++) {
        const p = r + x;
        if (!skel[p] || skelPad[p] !== -1) continue;
        if (degAt(p) <= 1) tips.push(p);
      }
    }
    if (tips.length === 0) break;
    let removedAny = false;
    for (const tip of tips) {
      if (!skel[tip]) continue;
      const chain: number[] = [tip];
      let cur = tip;
      let prev = -1;
      let hitJunction = false;
      for (let sIdx = 0; sIdx < 15; sIdx++) {
        let next = -1;
        let nCnt = 0;
        const cx = cur % w;
        const cy = (cur - cx) / w;
        for (const [dx, dy] of dirs8) {
          const np = (cy + dy) * w + (cx + dx);
          if (skel[np] && np !== prev) {
            next = np;
            nCnt++;
          }
        }
        if (nCnt === 0) {
          hitJunction = chain.length <= 13;
          break;
        }
        if (nCnt >= 2 || degAt(cur) >= 3) {
          hitJunction = true;
          break;
        }
        if (skelPad[next] !== -1) {
          hitJunction = false;
          break;
        }
        chain.push(next);
        prev = cur;
        cur = next;
      }
      if (hitJunction && chain.length <= 14) {
        const limit = degAt(cur) >= 3 ? chain.length - 1 : chain.length;
        for (let k = 0; k < limit; k++) {
          skel[chain[k]] = 0;
          removedAny = true;
        }
      }
    }
    if (!removedAny) break;
  }

  // Re-run pad proximity touch on remaining pruned skeleton ends (only endpoint tips or tight runs within 4px of pads)
  // Notice: we keep ONLY one entry/exit per trace-to-pad junction by clustering adjacent skelPad pixels of the same pad
  const numPads = padCentroids.length;
  const pixelNode = new Int32Array(totalPx).fill(-1);
  const nodePos: Point2D[] = padCentroids.map((p) => ({ x: p.x, y: p.y }));
  const nodeIsPad: boolean[] = padCentroids.map(() => true);

  for (let p = 0; p < totalPx; p++) {
    if (skel[p] && skelPad[p] !== -1) {
      pixelNode[p] = skelPad[p];
    }
  }

  // Cluster remaining degree != 2 skeleton pixels (endpoints & true T/Y/X junctions)
  const specialPixels: number[] = [];
  for (let y = 4; y < h - 4; y++) {
    const r = y * w;
    for (let x = 4; x < w - 4; x++) {
      const p = r + x;
      if (!skel[p] || pixelNode[p] !== -1) continue;
      if (degAt(p) !== 2) specialPixels.push(p);
    }
  }

  const specialSet = new Set(specialPixels);
  for (const start of specialPixels) {
    if (pixelNode[start] !== -1) continue;
    let head = 0;
    let tail = 0;
    qBuf[tail++] = start;
    const nodeIdx = nodePos.length;
    pixelNode[start] = nodeIdx;
    let sx = 0;
    let sy = 0;
    while (head < tail) {
      const c = qBuf[head++];
      const cx = c % w;
      const cy = (c - cx) / w;
      sx += cx;
      sy += cy;
      for (const [dx, dy] of dirs8) {
        const np = (cy + dy) * w + (cx + dx);
        if (specialSet.has(np) && pixelNode[np] === -1) {
          pixelNode[np] = nodeIdx;
          qBuf[tail++] = np;
        }
      }
    }
    nodePos.push({ x: sx / tail, y: sy / tail });
    nodeIsPad.push(false);
  }

  // 7. Trace Maximal Branches Between Graph Nodes
  interface SkelEdge {
    uNode: number;
    vNode: number;
    pts: Point2D[];
    pixelLen: number;
  }
  const rawEdges: SkelEdge[] = [];
  const visitedEdgePix = new Uint8Array(totalPx);

  const traceFromNodePixel = (startNodePix: number, firstStep: number) => {
    const uNode = pixelNode[startNodePix];
    const chain: number[] = [startNodePix];
    let prev = startNodePix;
    let cur = firstStep;

    while (cur !== -1) {
      chain.push(cur);
      if (pixelNode[cur] !== -1) {
        break;
      }
      visitedEdgePix[cur] = 1;
      const cx = cur % w;
      const cy = (cur - cx) / w;
      let next = -1;
      let bestPriority = -1;
      for (const [dx, dy] of dirs8) {
        const np = (cy + dy) * w + (cx + dx);
        if (!skel[np] || np === prev) continue;
        if (pixelNode[np] === uNode && chain.length < 3) continue;
        const prio =
          (pixelNode[np] !== -1 ? 8 : 0) +
          (visitedEdgePix[np] ? 0 : 4) +
          (dx === 0 || dy === 0 ? 1 : 0);
        if (prio > bestPriority) {
          bestPriority = prio;
          next = np;
        }
      }
      prev = cur;
      cur = next;
      if (chain.length > 4000) break;
    }

    const endPix = chain[chain.length - 1];
    const vNode = pixelNode[endPix];
    if (vNode === -1 || uNode === vNode || chain.length < 4) return;

    const workPts: Point2D[] = [];
    if (nodeIsPad[uNode]) {
      workPts.push({ x: nodePos[uNode].x * scaleX, y: nodePos[uNode].y * scaleY });
    }
    for (let i = 0; i < chain.length; i++) {
      const p = chain[i];
      if (i === 0 && nodeIsPad[uNode]) continue;
      if (i === chain.length - 1 && nodeIsPad[vNode]) continue;
      const px0 = p % w;
      const py0 = (p - px0) / w;
      workPts.push({ x: px0 * scaleX, y: py0 * scaleY });
    }
    if (nodeIsPad[vNode]) {
      workPts.push({ x: nodePos[vNode].x * scaleX, y: nodePos[vNode].y * scaleY });
    }

    if (workPts.length >= 2) {
      rawEdges.push({ uNode, vNode, pts: workPts, pixelLen: chain.length });
    }
  };

  for (let p = 0; p < totalPx; p++) {
    if (!skel[p] || pixelNode[p] === -1) continue;
    const uNode = pixelNode[p];
    const ux = p % w;
    const uy = (p - ux) / w;
    for (const [dx, dy] of dirs8) {
      const np = (uy + dy) * w + (ux + dx);
      if (!skel[np] || visitedEdgePix[np]) continue;
      if (pixelNode[np] === uNode) continue;
      traceFromNodePixel(p, np);
    }
  }

  // Handle rare closed loops
  for (let y = 4; y < h - 4; y++) {
    for (let x = 4; x < w - 4; x++) {
      const start = y * w + x;
      if (!skel[start] || pixelNode[start] !== -1 || visitedEdgePix[start]) continue;
      const loopNode = nodePos.length;
      nodePos.push({ x, y });
      nodeIsPad.push(false);
      pixelNode[start] = loopNode;
      for (const [dx, dy] of dirs8) {
        const np = (y + dy) * w + (x + dx);
        if (skel[np] && !visitedEdgePix[np]) {
          traceFromNodePixel(start, np);
          break;
        }
      }
    }
  }

  // Direct pad-to-pad bridge if two pads touch directly via skelPad without intermediate degree-2 pixels
  for (let y = 4; y < h - 4; y++) {
    const r = y * w;
    for (let x = 4; x < w - 4; x++) {
      const p = r + x;
      if (!skel[p] || pixelNode[p] === -1 || !nodeIsPad[pixelNode[p]]) continue;
      const uNode = pixelNode[p];
      for (const [dx, dy] of dirs8) {
        const np = (y + dy) * w + (x + dx);
        const vNode = pixelNode[np];
        if (skel[np] && vNode !== -1 && nodeIsPad[vNode] && vNode !== uNode && uNode < vNode) {
          const exists = rawEdges.some(
            (e) =>
              (e.uNode === uNode && e.vNode === vNode) ||
              (e.uNode === vNode && e.vNode === uNode)
          );
          if (!exists) {
            rawEdges.push({
              uNode,
              vNode,
              pts: [
                { x: nodePos[uNode].x * scaleX, y: nodePos[uNode].y * scaleY },
                { x: nodePos[vNode].x * scaleX, y: nodePos[vNode].y * scaleY },
              ],
              pixelLen: 6,
            });
          }
        }
      }
    }
  }

  // Deduplicate parallel short duplicate chords (eliminates tiny diamond loops at pad necks) & prune 1-pad leaf stubs
  const dedupEdges: SkelEdge[] = [];
  for (const e of rawEdges) {
    if (e.pixelLen < 4) continue;
    if (e.uNode === e.vNode && e.pixelLen <= 65) continue;
    const dupIdx = dedupEdges.findIndex(
      (d) =>
        ((d.uNode === e.uNode && d.vNode === e.vNode) ||
          (d.uNode === e.vNode && d.vNode === e.uNode)) &&
        Math.min(d.pixelLen, e.pixelLen) <= 85
    );
    if (dupIdx !== -1) {
      if (e.pixelLen < dedupEdges[dupIdx].pixelLen) {
        dedupEdges[dupIdx] = e;
      }
      continue;
    }
    dedupEdges.push(e);
  }
  let activeEdges: SkelEdge[] = dedupEdges;

  // Iteratively prune short dangling non-pad leaf edges, weld degree-2 nodes,
  // drop self-loops/parallel chords, and collapse tiny non-pad hollow-fillet 3/4-cycles
  for (let topoPass = 0; topoPass < 6; topoPass++) {
    let passChanged = false;

    // 1. Prune short dangling non-pad leaf edges (degree 1 leaf whose pixelLen < 16)
    let prunedLeaf = true;
    while (prunedLeaf) {
      prunedLeaf = false;
      const deg = new Int32Array(nodePos.length);
      for (const e of activeEdges) {
        deg[e.uNode]++;
        deg[e.vNode]++;
      }
      const nextEdges: SkelEdge[] = [];
      for (const e of activeEdges) {
        const deadU = !nodeIsPad[e.uNode] && deg[e.uNode] === 1;
        const deadV = !nodeIsPad[e.vNode] && deg[e.vNode] === 1;
        if ((deadU || deadV) && e.pixelLen < 16) {
          prunedLeaf = true;
          passChanged = true;
          continue;
        }
        nextEdges.push(e);
      }
      activeEdges = nextEdges;
    }

    // 2. Drop self-loops & deduplicate parallel short edges between identical node pairs
    const cleanedParallel: SkelEdge[] = [];
    for (const e of activeEdges) {
      if (e.uNode === e.vNode) {
        if (e.pixelLen <= 165) {
          passChanged = true;
          continue;
        }
      }
      const dupIdx = cleanedParallel.findIndex(
        (d) =>
          ((d.uNode === e.uNode && d.vNode === e.vNode) ||
            (d.uNode === e.vNode && d.vNode === e.uNode)) &&
          Math.min(d.pixelLen, e.pixelLen) <= 135
      );
      if (dupIdx !== -1) {
        passChanged = true;
        if (e.pixelLen < cleanedParallel[dupIdx].pixelLen) {
          cleanedParallel[dupIdx] = e;
        }
        continue;
      }
      cleanedParallel.push(e);
    }
    activeEdges = cleanedParallel;

    // 3. Weld non-pad Degree-2 nodes iteratively so straight traces are single continuous polylines
    let welded = true;
    while (welded) {
      welded = false;
      const adj = new Map<number, number[]>();
      activeEdges.forEach((e, idx) => {
        if (!adj.has(e.uNode)) adj.set(e.uNode, []);
        if (!adj.has(e.vNode)) adj.set(e.vNode, []);
        adj.get(e.uNode)!.push(idx);
        adj.get(e.vNode)!.push(idx);
      });

      for (const [mid, edgeIdxs] of adj.entries()) {
        if (nodeIsPad[mid] || edgeIdxs.length !== 2) continue;
        const [ia, ib] = edgeIdxs;
        if (ia === ib) continue;
        const ea = activeEdges[ia];
        const eb = activeEdges[ib];
        const ptsA = ea.vNode === mid ? [...ea.pts] : [...ea.pts].reverse();
        const ptsB = eb.uNode === mid ? [...eb.pts] : [...eb.pts].reverse();
        const uNew = ea.vNode === mid ? ea.uNode : ea.vNode;
        const vNew = eb.uNode === mid ? eb.vNode : eb.uNode;
        if (uNew === vNew) {
          // 2-edge closed loop back onto the same node -> drop if small loop
          if (ea.pixelLen + eb.pixelLen <= 165) {
            activeEdges = activeEdges.filter((_, k) => k !== ia && k !== ib);
            welded = true;
            passChanged = true;
            break;
          }
          continue;
        }

        const mergedPts = [...ptsA, ...ptsB.slice(1)];
        activeEdges = activeEdges.filter((_, k) => k !== ia && k !== ib);
        activeEdges.push({
          uNode: uNew,
          vNode: vNew,
          pts: mergedPts,
          pixelLen: ea.pixelLen + eb.pixelLen,
        });
        welded = true;
        passChanged = true;
        break;
      }
    }

    // 4. Collapse tiny hollow-fillet 3-cycles (turns tiny A-frame triangles and pad-rim triangles into crisp junctions)
    const adjEdges = new Map<number, Array<{ neighbor: number; edgeIdx: number; len: number }>>();
    activeEdges.forEach((e, idx) => {
      if (!adjEdges.has(e.uNode)) adjEdges.set(e.uNode, []);
      if (!adjEdges.has(e.vNode)) adjEdges.set(e.vNode, []);
      adjEdges.get(e.uNode)!.push({ neighbor: e.vNode, edgeIdx: idx, len: e.pixelLen });
      adjEdges.get(e.vNode)!.push({ neighbor: e.uNode, edgeIdx: idx, len: e.pixelLen });
    });

    let collapsedTri = false;
    for (let a = 0; a < nodePos.length && !collapsedTri; a++) {
      const nbsA = adjEdges.get(a);
      if (!nbsA || nbsA.length < 2) continue;
      for (let i = 0; i < nbsA.length && !collapsedTri; i++) {
        const eb = nbsA[i];
        const b = eb.neighbor;
        if (b <= a || eb.len > 60) continue;
        for (let j = i + 1; j < nbsA.length && !collapsedTri; j++) {
          const ec = nbsA[j];
          const c = ec.neighbor;
          if (c <= a || ec.len > 60) continue;
          const padCnt = (nodeIsPad[a] ? 1 : 0) + (nodeIsPad[b] ? 1 : 0) + (nodeIsPad[c] ? 1 : 0);
          if (padCnt > 1) continue;
          const nbsB = adjEdges.get(b);
          const bcMatch = nbsB?.find((x) => x.neighbor === c && x.len <= 60);
          if (bcMatch && eb.len + ec.len + bcMatch.len <= 165) {
            const targetPad = nodeIsPad[a] ? a : nodeIsPad[b] ? b : nodeIsPad[c] ? c : -1;
            let anchorNode = targetPad;
            let anchorPt: Point2D;
            if (anchorNode === -1) {
              anchorNode = nodePos.length;
              const cxWork = (nodePos[a].x + nodePos[b].x + nodePos[c].x) / 3;
              const cyWork = (nodePos[a].y + nodePos[b].y + nodePos[c].y) / 3;
              nodePos.push({ x: cxWork, y: cyWork });
              nodeIsPad.push(false);
              anchorPt = { x: cxWork * scaleX, y: cyWork * scaleY };
            } else {
              anchorPt = {
                x: nodePos[anchorNode].x * scaleX,
                y: nodePos[anchorNode].y * scaleY,
              };
            }
            const triSet = new Set([a, b, c]);
            const nextEdges: SkelEdge[] = [];
            for (const edge of activeEdges) {
              const inU = triSet.has(edge.uNode);
              const inV = triSet.has(edge.vNode);
              if (inU && inV) continue; // drop internal triangle edges
              if (inU) {
                nextEdges.push({
                  ...edge,
                  uNode: anchorNode,
                  pts: [anchorPt, ...edge.pts.slice(1)],
                });
              } else if (inV) {
                nextEdges.push({
                  ...edge,
                  vNode: anchorNode,
                  pts: [...edge.pts.slice(0, -1), anchorPt],
                });
              } else {
                nextEdges.push(edge);
              }
            }
            activeEdges = nextEdges;
            collapsedTri = true;
            passChanged = true;
          }
        }
      }
    }

    if (!passChanged) break;
  }

  // Apply CAD octilinear PCB polyline regularizer without corner-rounding blur
  const simplifyTol = Math.max(2.0, 2.35 * Math.min(scaleX, scaleY));
  const skelEdges: SkelEdge[] = activeEdges.map((edge) => ({
    ...edge,
    pts: cleanPcbPolyline(edge.pts, simplifyTol),
  }));

  // 8. Group Connected Edges into Electrical Nets via Union-Find
  const totalNodes = nodePos.length;
  const ufParent = new Int32Array(totalNodes);
  for (let i = 0; i < totalNodes; i++) ufParent[i] = i;
  const ufFind = (x: number): number => {
    while (ufParent[x] !== x) {
      ufParent[x] = ufParent[ufParent[x]];
      x = ufParent[x];
    }
    return x;
  };
  const ufUnion = (a: number, b: number) => {
    const ra = ufFind(a);
    const rb = ufFind(b);
    if (ra !== rb) ufParent[rb] = ra;
  };

  for (const e of skelEdges) {
    ufUnion(e.uNode, e.vNode);
  }

  const edgesByRoot = new Map<number, SkelEdge[]>();
  const padsByRoot = new Map<number, Set<number>>();
  for (const e of skelEdges) {
    const root = ufFind(e.uNode);
    if (!edgesByRoot.has(root)) edgesByRoot.set(root, []);
    edgesByRoot.get(root)!.push(e);
    if (!padsByRoot.has(root)) padsByRoot.set(root, new Set());
    if (nodeIsPad[e.uNode]) padsByRoot.get(root)!.add(e.uNode);
    if (nodeIsPad[e.vNode]) padsByRoot.get(root)!.add(e.vNode);
  }

  const nets: NetOverlay[] = [];
  const traces: TraceSegment[] = [];
  const vias: ViaPoint[] = [];
  const pinNetAssignments: Record<string, string> = {};
  const netIdByRoot = new Map<number, string>();
  const connectedPadSet = new Set<number>();
  let netCounter = existingNetsCount;
  const now = Date.now();

  for (const [root, edges] of edgesByRoot.entries()) {
    const padSet = padsByRoot.get(root) ?? new Set<number>();
    const totalLenPx = edges.reduce((s, e) => s + e.pixelLen, 0);
    if (padSet.size === 0 && totalLenPx < 130) continue;
    if (padSet.size === 1 && totalLenPx < 48) continue;

    netCounter++;
    const netId = `net_cv_${now}_${netCounter}`;
    const color = EXTRACT_PALETTE[(netCounter - 1) % EXTRACT_PALETTE.length];
    netIdByRoot.set(root, netId);
    for (const pid of padSet) connectedPadSet.add(pid);

    nets.push({
      id: netId,
      name: `NET_${String(netCounter).padStart(3, '0')}`,
      color,
      visible: true,
      description: `Extracted ${side.toUpperCase()} copper net (${edges.length} segments, ${padSet.size} pads)`,
    });

    edges.forEach((edge, segIdx) => {
      traces.push({
        id: `tr_cv_${now}_${netCounter}_${segIdx}`,
        netId,
        side,
        points: edge.pts,
        width: 3.5,
      });
    });
  }

  const snapDist = 22;
  const matchedPadIndices = new Set<number>();
  for (const comp of existingComponents) {
    const pkgIsTht = isComponentThroughHolePackage(comp.package, comp.category);
    for (const pin of comp.pins) {
      const isPinOnSideOrTht = comp.side === side || Boolean(pin.isThroughHole || pkgIsTht);
      if (!isPinOnSideOrTht) continue;
      let matchedNetId: string | undefined;
      let matchedPid = -1;
      let bestDist = snapDist;
      for (let pid = 0; pid < padCentroids.length; pid++) {
        const pc = padCentroids[pid];
        const d = Math.hypot(pc.x * scaleX - pin.x, pc.y * scaleY - pin.y);
        if (d <= bestDist) {
          const nid = netIdByRoot.get(ufFind(pid));
          if (nid) {
            bestDist = d;
            matchedNetId = nid;
            matchedPid = pid;
          }
        }
      }
      if (matchedNetId) {
        pinNetAssignments[pin.id] = matchedNetId;
        if (matchedPid !== -1) matchedPadIndices.add(matchedPid);
      }
    }
  }

  // PRISM Cross-Layer Through-Hole Via Detection (`detection/pairs.py`)
  let pairedViaCount = 0;
  let oppPairedSet: Set<number> | null = null;
  const activePadsBoard: CvPadFeature[] = padCentroids.map((p) => ({
    x: p.x * scaleX,
    y: p.y * scaleY,
    r: p.r * scaleX,
    area: p.area,
    hasDrill: p.hasDrill,
  }));

  if (oppBuf) {
    const oppPadsBoard: CvPadFeature[] = oppBuf.padCentroids.map((p) => ({
      x: p.x * oppBuf.scaleX,
      y: p.y * oppBuf.scaleY,
      r: p.r * oppBuf.scaleX,
      area: p.area,
      hasDrill: p.hasDrill,
    }));
    const pairs = pairTopBottomPads(activePadsBoard, oppPadsBoard);
    oppPairedSet = new Set(pairs.map((pr) => pr.topPadIndex));
    pairedViaCount = pairs.length;
  }

  let viaCounter = 0;
  for (let pid = 0; pid < padCentroids.length; pid++) {
    if (!connectedPadSet.has(pid) || matchedPadIndices.has(pid)) continue;
    const pad = padCentroids[pid];
    if (pad.r > 13.5) continue;
    const nid = netIdByRoot.get(ufFind(pid));
    if (!nid) continue;

    const hasDrill = buf.padPixelsList[pid].some((p) => holeMask[p] === 1);
    const pairedAcross = oppPairedSet ? oppPairedSet.has(pid) : true;
    if (!hasDrill || !pairedAcross) continue;

    viaCounter++;
    vias.push({
      id: `via_cv_${side}_${now}_${viaCounter}`,
      netId: nid,
      x: Math.round(pad.x * scaleX * 10) / 10,
      y: Math.round(pad.y * scaleY * 10) / 10,
      diameter: DEFAULT_VIA_DIAMETER,
      label: `V${viaCounter}`,
    });
  }

  return {
    nets,
    traces,
    vias,
    pinNetAssignments,
    prismStats: {
      maskHue: colorProfile.maskHue,
      colorSamples: colorProfile.samples,
      corridorCount,
      planeCount,
      pairedViaCount,
    },
  };
}

export function extractCopperTracesAndNets(params: {
  sourceCanvas: HTMLCanvasElement;
  side: BoardSide;
  boardWidth: number;
  boardHeight: number;
  existingComponents: DetectedComponent[];
  existingNetsCount?: number;
  oppositeLayerCanvas?: HTMLCanvasElement | null;
}): {
  nets: NetOverlay[];
  traces: TraceSegment[];
  vias: ViaPoint[];
  pinNetAssignments: Record<string, string>;
  prismStats?: PrismExtractionStats;
} {
  const {
    sourceCanvas,
    side,
    boardWidth,
    boardHeight,
    existingComponents,
    existingNetsCount = 0,
    oppositeLayerCanvas = null,
  } = params;

  const buf = analyzePcbFeatureBuffers(sourceCanvas, boardWidth, boardHeight, 1350);
  if (!buf) {
    return { nets: [], traces: [], vias: [], pinNetAssignments: {} };
  }

  const oppBuf = oppositeLayerCanvas
    ? analyzePcbFeatureBuffers(oppositeLayerCanvas, boardWidth, boardHeight, 1350)
    : null;

  return extractCopperTracesAndNetsFromBuffers({
    buf,
    oppBuf,
    side,
    boardWidth,
    boardHeight,
    existingComponents,
    existingNetsCount,
  });
}
