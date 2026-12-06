import { LayerTransform, Point2D } from '../../types/pcb';

function mul3x3(A: number[], B: number[]): number[] {
  return [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
    A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
    A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
    A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
    A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
    A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
    A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
    A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
    A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
}

function normalizePointsHartley(pts: Point2D[]): {
  normPts: Point2D[];
  T: number[];
  Tinv: number[];
} | null {
  const n = pts.length;
  if (n === 0) return null;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;

  let meanDist = 0;
  for (const p of pts) {
    meanDist += Math.hypot(p.x - cx, p.y - cy);
  }
  meanDist /= n;
  if (meanDist < 1e-6) return null;

  const s = Math.SQRT2 / meanDist;
  const invS = 1 / s;

  return {
    normPts: pts.map((p) => ({ x: (p.x - cx) * s, y: (p.y - cy) * s })),
    T: [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1],
    Tinv: [invS, 0, cx, 0, invS, cy, 0, 0, 1],
  };
}

/**
 * Finds the unit eigenvector corresponding to the smallest eigenvalue of a 9x9 symmetric
 * positive semi-definite matrix M = A^T A using Jacobi rotations.
 */
function smallestEigenvector9x9(M: number[][]): number[] {
  const n = 9;
  const A = M.map((row) => [...row]);
  const V: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => (i === j ? 1 : 0))
  );

  for (let sweep = 0; sweep < 300; sweep++) {
    let maxOff = 0;
    let p = 0;
    let q = 1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const val = Math.abs(A[i][j]);
        if (val > maxOff) {
          maxOff = val;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-14) break;

    const app = A[p][p];
    const aqq = A[q][q];
    const apq = A[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t =
      tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;

    for (let r = 0; r < n; r++) {
      if (r === p || r === q) continue;
      const arp = A[r][p];
      const arq = A[r][q];
      A[r][p] = c * arp - s * arq;
      A[p][r] = A[r][p];
      A[r][q] = s * arp + c * arq;
      A[q][r] = A[r][q];
    }

    for (let r = 0; r < n; r++) {
      const vrp = V[r][p];
      const vrq = V[r][q];
      V[r][p] = c * vrp - s * vrq;
      V[r][q] = s * vrp + c * vrq;
    }
  }

  let minIdx = 0;
  let minVal = A[0][0];
  for (let i = 1; i < n; i++) {
    if (A[i][i] < minVal) {
      minVal = A[i][i];
      minIdx = i;
    }
  }

  return Array.from({ length: n }, (_, r) => V[r][minIdx]);
}

function triangleCross(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function applyHomography(H: number[], x: number, y: number): Point2D {
  const denom = H[6] * x + H[7] * y + H[8];
  if (Math.abs(denom) < 1e-9) return { x, y };
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom,
  };
}

/**
 * Computes a 3x3 projective homography matrix H (row-major length 9)
 * mapping srcPts[i] -> dstPts[i] for 4 point correspondences using Hartley-normalized
 * homogeneous DLT (Jacobi SVD) + orientation & cheirality validation.
 */
export function computeHomography4Points(
  srcPts: Point2D[],
  dstPts: Point2D[]
): { matrix: number[]; rmsError: number } | null {
  if (srcPts.length !== 4 || dstPts.length !== 4) return null;

  const nSrc = normalizePointsHartley(srcPts);
  const nDst = normalizePointsHartley(dstPts);
  if (!nSrc || !nDst) return null;

  const sPts = nSrc.normPts;
  const dPts = nDst.normPts;

  // Reject collinear or crossed/bow-tie point correspondences while allowing valid reflections
  const triplets: Array<[number, number, number]> = [
    [0, 1, 2],
    [1, 2, 3],
    [2, 3, 0],
    [3, 0, 1],
  ];
  let expectedParity = 0;
  for (const [i, j, k] of triplets) {
    const cs = triangleCross(sPts[i], sPts[j], sPts[k]);
    const cd = triangleCross(dPts[i], dPts[j], dPts[k]);
    if (Math.abs(cs) < 1e-3 || Math.abs(cd) < 1e-3) return null;
    const parity = Math.sign(cs) * Math.sign(cd);
    if (expectedParity === 0) expectedParity = parity;
    else if (parity !== expectedParity) return null;
  }

  // Build 8x9 homogeneous DLT system A h = 0
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = sPts[i];
    const { x: u, y: v } = dPts[i];
    A.push([0, 0, 0, -x, -y, -1, v * x, v * y, v]);
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, -u]);
  }

  const M: number[][] = Array.from({ length: 9 }, () => new Array(9).fill(0));
  for (let r = 0; r < 8; r++) {
    const row = A[r];
    for (let j = 0; j < 9; j++) {
      for (let k = j; k < 9; k++) {
        M[j][k] += row[j] * row[k];
      }
    }
  }
  for (let j = 0; j < 9; j++) {
    for (let k = 0; k < j; k++) {
      M[j][k] = M[k][j];
    }
  }

  const hNorm = smallestEigenvector9x9(M);
  let matrix = mul3x3(nDst.Tinv, mul3x3(hNorm, nSrc.T));

  // Verify cheirality (all 4 source points stay strictly on same side of projective horizon)
  const w0 = matrix[6] * srcPts[0].x + matrix[7] * srcPts[0].y + matrix[8];
  if (Math.abs(w0) < 1e-9) return null;
  if (w0 < 0) {
    matrix = matrix.map((v) => -v);
  }
  for (let i = 0; i < 4; i++) {
    const wi = matrix[6] * srcPts[i].x + matrix[7] * srcPts[i].y + matrix[8];
    if (wi <= 1e-6) return null;
  }

  const scaleNorm =
    Math.abs(matrix[8]) > 1e-7
      ? Math.abs(matrix[8])
      : Math.hypot(...matrix);
  if (scaleNorm < 1e-12) return null;
  matrix = matrix.map((v) => v / scaleNorm);

  if (!invert3x3(matrix)) return null;

  let errSq = 0;
  for (let i = 0; i < 4; i++) {
    const mapped = applyHomography(matrix, srcPts[i].x, srcPts[i].y);
    const dx = mapped.x - dstPts[i].x;
    const dy = mapped.y - dstPts[i].y;
    errSq += dx * dx + dy * dy;
  }
  const rmsError = Math.sqrt(errSq / 4);
  if (!Number.isFinite(rmsError) || rmsError > 4) return null;

  return { matrix, rmsError };
}

export function invert3x3(m: number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1 / det;
  return [
    A * invDet,
    D * invDet,
    G * invDet,
    B * invDet,
    E * invDet,
    H * invDet,
    C * invDet,
    F * invDet,
    I * invDet,
  ];
}

function applyFineAffineForward(
  x: number,
  y: number,
  boardWidth: number,
  boardHeight: number,
  transform: LayerTransform
): Point2D {
  const rad = (transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - boardWidth / 2;
  const dy = y - boardHeight / 2;
  return {
    x: boardWidth / 2 + transform.offsetX + transform.scale * (dx * cos - dy * sin),
    y: boardHeight / 2 + transform.offsetY + transform.scale * (dx * sin + dy * cos),
  };
}

function applyFineAffineInverse(
  cx: number,
  cy: number,
  boardWidth: number,
  boardHeight: number,
  transform: LayerTransform
): Point2D {
  const rad = (-transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const invScale = Math.abs(transform.scale) > 1e-6 ? 1 / transform.scale : 1;
  const px = cx - boardWidth / 2 - transform.offsetX;
  const py = cy - boardHeight / 2 - transform.offsetY;
  return {
    x: boardWidth / 2 + (px * cos - py * sin) * invScale,
    y: boardHeight / 2 + (px * sin + py * cos) * invScale,
  };
}

/**
 * Maps a raw unmirrored Bottom image pixel coordinate [0..srcWidth] x [0..srcHeight]
 * into the displayed canonical Top board canvas coordinate [0..boardWidth] x [0..boardHeight].
 */
export function mapRawBottomToDisplayed(
  rawPt: Point2D,
  srcWidth: number,
  srcHeight: number,
  boardWidth: number,
  boardHeight: number,
  transform: LayerTransform
): Point2D {
  const sw = srcWidth > 0 ? srcWidth : boardWidth;
  const sh = srcHeight > 0 ? srcHeight : boardHeight;

  if (transform.homographyMatrix) {
    const hPt = applyHomography(transform.homographyMatrix, rawPt.x, rawPt.y);
    return applyFineAffineForward(hPt.x, hPt.y, boardWidth, boardHeight, transform);
  }

  const mx = transform.mirrorBottomHorizontal ? sw - rawPt.x : rawPt.x;
  const ux = mx * (boardWidth / sw);
  const uy = rawPt.y * (boardHeight / sh);
  return applyFineAffineForward(ux, uy, boardWidth, boardHeight, transform);
}

/**
 * Converts a clicked point on the displayed canonical Bottom board canvas [0..boardWidth] x [0..boardHeight]
 * back into raw unmirrored Bottom photo natural pixel coordinates [0..srcWidth] x [0..srcHeight].
 */
export function mapDisplayedToRawBottom(
  dispPt: Point2D,
  srcWidth: number,
  srcHeight: number,
  boardWidth: number,
  boardHeight: number,
  transform: LayerTransform
): Point2D {
  const sw = srcWidth > 0 ? srcWidth : boardWidth;
  const sh = srcHeight > 0 ? srcHeight : boardHeight;

  const preAffine = applyFineAffineInverse(dispPt.x, dispPt.y, boardWidth, boardHeight, transform);

  if (transform.homographyMatrix) {
    const Hinv = invert3x3(transform.homographyMatrix);
    if (Hinv) {
      return applyHomography(Hinv, preAffine.x, preAffine.y);
    }
  }

  const mx = preAffine.x * (sw / boardWidth);
  const my = preAffine.y * (sh / boardHeight);
  return {
    x: transform.mirrorBottomHorizontal ? sw - mx : mx,
    y: my,
  };
}

/**
 * Renders the Bottom PCB photo aligned into canonical Top board dimensions (boardWidth x boardHeight).
 * When homographyMatrix is present, H maps raw unmirrored Bottom natural pixels (sw x sh) directly to
 * canonical Top coordinates (boardWidth x boardHeight), with bilinear interpolation.
 */
export function renderAlignedBottomCanvas(
  bottomImg: HTMLImageElement,
  boardWidth: number,
  boardHeight: number,
  transform: LayerTransform
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = boardWidth;
  out.height = boardHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  const sw = bottomImg.naturalWidth || boardWidth;
  const sh = bottomImg.naturalHeight || boardHeight;
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sCtx = srcCanvas.getContext('2d');
  if (!sCtx) return out;

  if (transform.homographyMatrix) {
    const Hinv = invert3x3(transform.homographyMatrix);
    if (Hinv) {
      // Draw raw unmirrored bottom photo (homography already captures orientation/mirror/scale/skew)
      sCtx.drawImage(bottomImg, 0, 0, sw, sh);
      const srcData = sCtx.getImageData(0, 0, sw, sh);
      const dstData = ctx.createImageData(boardWidth, boardHeight);
      const sPx = srcData.data;
      const dPx = dstData.data;

      const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = Hinv;

      for (let y = 0; y < boardHeight; y++) {
        for (let x = 0; x < boardWidth; x++) {
          const denom = m6 * x + m7 * y + m8;
          if (Math.abs(denom) < 1e-8) continue;
          const sx = (m0 * x + m1 * y + m2) / denom;
          const sy = (m3 * x + m4 * y + m5) / denom;

          if (sx < -0.5 || sx > sw - 0.5 || sy < -0.5 || sy > sh - 0.5) continue;

          const clampedX = sx < 0 ? 0 : sx > sw - 1 ? sw - 1 : sx;
          const clampedY = sy < 0 ? 0 : sy > sh - 1 ? sh - 1 : sy;

          const x0 = Math.floor(clampedX);
          const y0 = Math.floor(clampedY);
          const x1 = x0 + 1 < sw ? x0 + 1 : x0;
          const y1 = y0 + 1 < sh ? y0 + 1 : y0;
          const fx = clampedX - x0;
          const fy = clampedY - y0;
          const omx = 1 - fx;
          const omy = 1 - fy;

          const w00 = omx * omy;
          const w10 = fx * omy;
          const w01 = omx * fy;
          const w11 = fx * fy;

          const i00 = (y0 * sw + x0) * 4;
          const i10 = (y0 * sw + x1) * 4;
          const i01 = (y1 * sw + x0) * 4;
          const i11 = (y1 * sw + x1) * 4;

          const dIdx = (y * boardWidth + x) * 4;
          dPx[dIdx] = sPx[i00] * w00 + sPx[i10] * w10 + sPx[i01] * w01 + sPx[i11] * w11;
          dPx[dIdx + 1] =
            sPx[i00 + 1] * w00 + sPx[i10 + 1] * w10 + sPx[i01 + 1] * w01 + sPx[i11 + 1] * w11;
          dPx[dIdx + 2] =
            sPx[i00 + 2] * w00 + sPx[i10 + 2] * w10 + sPx[i01 + 2] * w01 + sPx[i11 + 2] * w11;
          dPx[dIdx + 3] =
            sPx[i00 + 3] * w00 + sPx[i10 + 3] * w10 + sPx[i01 + 3] * w01 + sPx[i11 + 3] * w11;
        }
      }

      if (
        transform.offsetX !== 0 ||
        transform.offsetY !== 0 ||
        transform.rotationDeg !== 0 ||
        transform.scale !== 1
      ) {
        const tmp = document.createElement('canvas');
        tmp.width = boardWidth;
        tmp.height = boardHeight;
        tmp.getContext('2d')?.putImageData(dstData, 0, 0);

        ctx.save();
        ctx.translate(boardWidth / 2 + transform.offsetX, boardHeight / 2 + transform.offsetY);
        ctx.rotate((transform.rotationDeg * Math.PI) / 180);
        ctx.scale(transform.scale, transform.scale);
        ctx.drawImage(tmp, -boardWidth / 2, -boardHeight / 2);
        ctx.restore();
      } else {
        ctx.putImageData(dstData, 0, 0);
      }

      return out;
    }
  }

  sCtx.save();
  if (transform.mirrorBottomHorizontal) {
    sCtx.translate(sw, 0);
    sCtx.scale(-1, 1);
  }
  sCtx.drawImage(bottomImg, 0, 0, sw, sh);
  sCtx.restore();

  ctx.save();
  ctx.translate(boardWidth / 2 + transform.offsetX, boardHeight / 2 + transform.offsetY);
  ctx.rotate((transform.rotationDeg * Math.PI) / 180);
  ctx.scale(transform.scale, transform.scale);
  ctx.drawImage(srcCanvas, -boardWidth / 2, -boardHeight / 2, boardWidth, boardHeight);
  ctx.restore();
  return out;
}

/**
 * Ramer-Douglas-Peucker polyline simplification for clean vector PCB traces.
 */
export function simplifyPolyline(points: Point2D[], epsilon = 2.5): Point2D[] {
  if (points.length <= 2) return points;

  const first = points[0];
  const last = points[points.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const lenSq = dx * dx + dy * dy;

  let maxDist = 0;
  let maxIdx = 0;

  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    let dist = 0;
    if (lenSq === 0) {
      dist = Math.hypot(p.x - first.x, p.y - first.y);
    } else {
      const t = Math.max(0, Math.min(1, ((p.x - first.x) * dx + (p.y - first.y) * dy) / lenSq));
      const projX = first.x + t * dx;
      const projY = first.y + t * dy;
      dist = Math.hypot(p.x - projX, p.y - projY);
    }
    if (dist > maxDist) {
      maxDist = dist;
      maxIdx = i;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyPolyline(points.slice(0, maxIdx + 1), epsilon);
    const right = simplifyPolyline(points.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }

  return [first, last];
}

function pointToLineDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

function pointToRayDist(p: Point2D, anchor: Point2D, dir: Point2D): number {
  return Math.abs((p.x - anchor.x) * dir.y - (p.y - anchor.y) * dir.x);
}

function intersectLines(
  a1: Point2D,
  d1: Point2D,
  a2: Point2D,
  d2: Point2D
): Point2D | null {
  const det = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(det) < 1e-4) return null;
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const t = (dx * d2.y - dy * d2.x) / det;
  return {
    x: a1.x + t * d1.x,
    y: a1.y + t * d1.y,
  };
}

/**
 * CAD PCB Trace Regularizer:
 * Eliminates organic skeleton wiggles and curly pad-neck detours, then snaps near-horizontal,
 * near-vertical, and near-45° diagonal runs to clean octilinear geometry with sharp corners.
 */
export function cleanPcbPolyline(rawPts: Point2D[], tolerance = 2.4): Point2D[] {
  if (rawPts.length <= 2) return rawPts;

  const eps = Math.max(1.5, tolerance);
  let pts = simplifyPolyline(rawPts, eps);
  if (pts.length <= 2) return pts;

  // 1. Remove localized curly detours / pad-neck bumps (A -> B -> C -> D where B & C deviate and return)
  let changed = true;
  for (let pass = 0; pass < 4 && changed && pts.length >= 3; pass++) {
    changed = false;

    // 1a. 4-point S-bump, U-detour, or same-side shallow bulge returning back onto line A->D
    if (pts.length >= 4) {
      const next: Point2D[] = [pts[0]];
      let i = 1;
      while (i < pts.length - 2) {
        const a = next[next.length - 1];
        const b = pts[i];
        const c = pts[i + 1];
        const d = pts[i + 2];
        const spanAD = Math.hypot(d.x - a.x, d.y - a.y);
        const bcLen = Math.hypot(c.x - b.x, c.y - b.y);
        const devB = pointToLineDist(b, a, d);
        const devC = pointToLineDist(c, a, d);
        if (
          spanAD > eps * 4 &&
          Math.max(devB, devC) <= eps * 2.9 &&
          bcLen <= eps * 11
        ) {
          i += 2;
          changed = true;
          continue;
        }
        next.push(b);
        i++;
      }
      while (i < pts.length) {
        next.push(pts[i++]);
      }
      pts = next;
    }

    // 1b. 3-point shallow wiggle or pad-neck dog-leg (A -> B -> C)
    if (pts.length >= 3) {
      const next: Point2D[] = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        const a = next[next.length - 1];
        const b = pts[i];
        const c = pts[i + 1];
        const lenAB = Math.hypot(b.x - a.x, b.y - a.y);
        const lenBC = Math.hypot(c.x - b.x, c.y - b.y);
        const devB = pointToLineDist(b, a, c);
        const isShortEndpointHook =
          (i === 1 && lenAB <= eps * 9.5 && devB <= eps * 3.4) ||
          (i === pts.length - 2 && lenBC <= eps * 9.5 && devB <= eps * 3.4);
        const isShallowRipple = devB <= eps * 1.6;
        if (isShortEndpointHook || isShallowRipple) {
          changed = true;
          continue;
        }
        next.push(b);
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }
  }

  if (pts.length <= 2) return pts;

  // 2. Octilinear CAD Angle Snapping (0°, ±45°, ±90°, ±135°, 180°)
  const segCount = pts.length - 1;
  const maxSnapAngleRad = (15 * Math.PI) / 180;
  const maxDrift = eps * 3.4;

  interface SegLine {
    anchor: Point2D;
    dir: Point2D;
    snapped: boolean;
  }

  const lines: SegLine[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) {
      lines.push({ anchor: a, dir: { x: 1, y: 0 }, snapped: false });
      continue;
    }
    const theta = Math.atan2(dy, dx);
    const snapK = Math.round(theta / (Math.PI / 4));
    const snapTheta = snapK * (Math.PI / 4);
    const diff = Math.abs(theta - snapTheta);
    const drift = (len * 0.5) * Math.sin(diff);
    const dirOrig = { x: dx / len, y: dy / len };
    const dirSnap = {
      x: Math.abs(Math.cos(snapTheta)) < 1e-9 ? 0 : Math.cos(snapTheta),
      y: Math.abs(Math.sin(snapTheta)) < 1e-9 ? 0 : Math.sin(snapTheta),
    };
    const shouldSnap = diff <= maxSnapAngleRad && drift <= maxDrift;
    const chosenDir = shouldSnap ? dirSnap : dirOrig;

    let anchor: Point2D = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    if (shouldSnap) {
      if (i === 0 && pointToRayDist(b, a, chosenDir) <= eps * 2.2) {
        anchor = a;
      } else if (i === segCount - 1 && pointToRayDist(a, b, chosenDir) <= eps * 2.2) {
        anchor = b;
      }
    }

    lines.push({ anchor, dir: chosenDir, snapped: shouldSnap });
  }

  // Reconstruct crisp vertices from adjacent snapped CAD lines
  const snappedPts: Point2D[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const lPrev = lines[i - 1];
    const lCurr = lines[i];
    const cross = Math.abs(lPrev.dir.x * lCurr.dir.y - lPrev.dir.y * lCurr.dir.x);
    if (cross < 0.04) {
      // Adjacent lines snapped to exact same direction -> merge collinearly
      continue;
    }
    if (lPrev.snapped || lCurr.snapped) {
      const ix = intersectLines(lPrev.anchor, lPrev.dir, lCurr.anchor, lCurr.dir);
      if (ix && Math.hypot(ix.x - pts[i].x, ix.y - pts[i].y) <= eps * 3.8) {
        snappedPts.push(ix);
        continue;
      }
    }
    snappedPts.push(pts[i]);
  }
  snappedPts.push(pts[pts.length - 1]);

  // 3. Final cleanup: drop duplicate/micro vertices & collinear intermediates
  const out: Point2D[] = [snappedPts[0]];
  for (let i = 1; i < snappedPts.length; i++) {
    const prev = out[out.length - 1];
    const cur = snappedPts[i];
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y) < 1.5 && i < snappedPts.length - 1) {
      continue;
    }
    out.push(cur);
  }
  if (out.length >= 3) {
    const collapsed: Point2D[] = [out[0]];
    for (let i = 1; i < out.length - 1; i++) {
      const a = collapsed[collapsed.length - 1];
      const b = out[i];
      const c = out[i + 1];
      if (pointToLineDist(b, a, c) <= eps * 0.55) {
        continue;
      }
      collapsed.push(b);
    }
    collapsed.push(out[out.length - 1]);
    return collapsed;
  }
  return out;
}

/**
 * Separable 2D Gaussian smoothing for continuous luminance / Frangi Hessian scale-space.
 */
export function gaussianBlurFloat2D(
  src: Float32Array,
  w: number,
  h: number,
  sigma: number
): Float32Array {
  const rad = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float32Array(rad * 2 + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + rad] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const N = w * h;
  const tmp = new Float32Array(N);
  const dst = new Float32Array(N);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
        acc += src[row + xx] * kernel[i + rad];
      }
      tmp[row + x] = acc;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
        acc += tmp[yy * w + x] * kernel[i + rad];
      }
      dst[y * w + x] = acc;
    }
  }
  return dst;
}
