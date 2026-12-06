/**
 * PRISM-ported adaptive PCB color profiler (`detection/colors.py`):
 * Estimates dominant soldermask & exposed copper clusters using K-Means (K=4)
 * across HSV (OpenCV 0..180, 0..255, 0..255 scale) and CIE Lab (0..255 scaled).
 */

export interface PcbColorProfile {
  solderHsv: [number, number, number];
  solderLab: [number, number, number];
  copperHsv: [number, number, number];
  copperLab: [number, number, number];
  labThreshold: number;
  hsvThreshold: number;
  maskHue: 'green' | 'blue' | 'red' | 'neutral';
  samples: number;
}

/**
 * Converts sRGB (0..255) to OpenCV-scaled HSV ([0..180, 0..255, 0..255]).
 */
export function rgbToHsvCv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const mx = Math.max(rn, gn, bn);
  const mn = Math.min(rn, gn, bn);
  const d = mx - mn;

  let hDeg = 0;
  if (d > 1e-6) {
    if (mx === rn) {
      hDeg = 60 * (((gn - bn) / d) % 6);
    } else if (mx === gn) {
      hDeg = 60 * ((bn - rn) / d + 2);
    } else {
      hDeg = 60 * ((rn - gn) / d + 4);
    }
    if (hDeg < 0) hDeg += 360;
  }

  const s = mx > 0 ? (d / mx) * 255 : 0;
  const v = mx * 255;
  return [hDeg * 0.5, s, v];
}

/**
 * Converts sRGB (0..255) to OpenCV 8-bit equivalent CIE Lab ([L:0..255, a:0..255, b:0..255]).
 */
export function rgbToLabCv(r: number, g: number, b: number): [number, number, number] {
  const linearize = (c: number) => {
    const cn = c / 255;
    return cn <= 0.04045 ? cn / 12.92 : Math.pow((cn + 0.055) / 1.055, 2.4);
  };
  const rl = linearize(r);
  const gl = linearize(g);
  const bl = linearize(b);

  // sRGB D65 -> XYZ
  const X = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const Y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const Z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);

  const L = 116 * fy - 16; // 0..100
  const a = 500 * (fx - fy); // ~-127..127
  const bb = 200 * (fy - fz); // ~-127..127

  return [
    Math.max(0, Math.min(255, L * 2.55)),
    Math.max(0, Math.min(255, a + 128)),
    Math.max(0, Math.min(255, bb + 128)),
  ];
}

export function hueDistanceCv(a: number, b: number): number {
  const diff = Math.abs(a - b);
  return Math.min(diff, 180 - diff);
}

/**
 * Analyzes sampled board pixels with deterministic K=4 clustering (ported from PRISM colors.py)
 * to isolate soldermask vs exposed copper/pads regardless of board color.
 */
export function analyzeColorsPcb(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  isBoard?: Uint8Array
): PcbColorProfile {
  const totalPx = w * h;
  const step = Math.max(1, Math.floor(Math.sqrt(totalPx / 9000)));
  const samplesHsv: Array<[number, number, number]> = [];
  const samplesLab: Array<[number, number, number]> = [];

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let midSamples = 0;

  for (let y = 2; y < h - 2; y += step) {
    for (let x = 2; x < w - 2; x += step) {
      const p = y * w + x;
      if (isBoard && !isBoard[p]) continue;
      const i = p * 4;
      const r = px[i];
      const g = px[i + 1];
      const b = px[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      samplesHsv.push(rgbToHsvCv(r, g, b));
      samplesLab.push(rgbToLabCv(r, g, b));
      if (l > 40 && l < 210) {
        sumR += r;
        sumG += g;
        sumB += b;
        midSamples++;
      }
    }
  }

  const avgR = midSamples > 0 ? sumR / midSamples : 60;
  const avgG = midSamples > 0 ? sumG / midSamples : 120;
  const avgB = midSamples > 0 ? sumB / midSamples : 70;
  let maskHue: PcbColorProfile['maskHue'] = 'neutral';
  if (avgG > avgR + 10 && avgG > avgB + 8) maskHue = 'green';
  else if (avgB > avgR + 12 && avgB > avgG + 6) maskHue = 'blue';
  else if (avgR > avgG + 14 && avgR > avgB + 14) maskHue = 'red';

  if (samplesHsv.length < 16) {
    return {
      solderHsv: [65, 130, 110],
      solderLab: [110, 96, 140],
      copperHsv: [22, 110, 195],
      copperLab: [190, 132, 165],
      labThreshold: 26,
      hsvThreshold: 40,
      maskHue,
      samples: samplesHsv.length,
    };
  }

  // Deterministic farthest-point K=4 initialization in HSV space
  const K = 4;
  const centers: Array<[number, number, number]> = [[...samplesHsv[0]]];
  const minDist = new Float32Array(samplesHsv.length).fill(1e9);

  for (let cIdx = 1; cIdx < K; cIdx++) {
    let bestIdx = 0;
    let bestD = -1;
    const prevC = centers[cIdx - 1];
    for (let i = 0; i < samplesHsv.length; i++) {
      const s = samplesHsv[i];
      const dh = hueDistanceCv(s[0], prevC[0]) * 1.4;
      const ds = s[1] - prevC[1];
      const dv = s[2] - prevC[2];
      const d = dh * dh + ds * ds + dv * dv;
      if (d < minDist[i]) minDist[i] = d;
      if (minDist[i] > bestD) {
        bestD = minDist[i];
        bestIdx = i;
      }
    }
    centers.push([...samplesHsv[bestIdx]]);
  }

  const labels = new Uint8Array(samplesHsv.length);
  for (let iter = 0; iter < 14; iter++) {
    const sums = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < samplesHsv.length; i++) {
      const s = samplesHsv[i];
      let bestC = 0;
      let bestD = Infinity;
      for (let k = 0; k < K; k++) {
        const ck = centers[k];
        const dh = hueDistanceCv(s[0], ck[0]) * 1.4;
        const ds = s[1] - ck[1];
        const dv = s[2] - ck[2];
        const d = dh * dh + ds * ds + dv * dv;
        if (d < bestD) {
          bestD = d;
          bestC = k;
        }
      }
      labels[i] = bestC;
      sums[bestC][0] += s[0];
      sums[bestC][1] += s[1];
      sums[bestC][2] += s[2];
      sums[bestC][3] += 1;
    }
    for (let k = 0; k < K; k++) {
      if (sums[k][3] > 0) {
        centers[k] = [
          sums[k][0] / sums[k][3],
          sums[k][1] / sums[k][3],
          sums[k][2] / sums[k][3],
        ];
      }
    }
  }

  const labCenters: Array<[number, number, number]> = Array.from({ length: K }, () => [0, 0, 0]);
  const counts = new Int32Array(K);
  for (let i = 0; i < samplesHsv.length; i++) {
    const k = labels[i];
    counts[k]++;
    labCenters[k][0] += samplesLab[i][0];
    labCenters[k][1] += samplesLab[i][1];
    labCenters[k][2] += samplesLab[i][2];
  }
  for (let k = 0; k < K; k++) {
    if (counts[k] > 0) {
      labCenters[k][0] /= counts[k];
      labCenters[k][1] /= counts[k];
      labCenters[k][2] /= counts[k];
    }
  }

  const maskCandidates = [0, 1, 2, 3].filter(
    (k) => centers[k][1] > 35 && centers[k][2] > 35 && counts[k] > samplesHsv.length * 0.05
  );
  const idxMask = (maskCandidates.length > 0 ? maskCandidates : [0, 1, 2, 3]).reduce((best, k) =>
    counts[k] > counts[best] || (counts[k] === counts[best] && centers[k][1] > centers[best][1])
      ? k
      : best
  );

  const scoreCopper = (k: number): number => {
    const [hv, sv, vv] = centers[k];
    const dl = Math.hypot(
      labCenters[k][0] - labCenters[idxMask][0],
      labCenters[k][1] - labCenters[idxMask][1],
      labCenters[k][2] - labCenters[idxMask][2]
    );
    const yellowBonus = hv >= 12 && hv <= 45 ? 40 : 0;
    const brightBonus = Math.max(0, vv - centers[idxMask][2]);
    return dl + yellowBonus + brightBonus * 0.5 + sv * 0.1;
  };

  const remaining = [0, 1, 2, 3].filter((k) => k !== idxMask);
  const idxCopper = remaining.reduce((best, k) => (scoreCopper(k) > scoreCopper(best) ? k : best), remaining[0] ?? idxMask);

  const solderHsv = centers[idxMask];
  const solderLab = labCenters[idxMask];
  const copperHsv = centers[idxCopper];
  const copperLab = labCenters[idxCopper];

  const labDist = Math.hypot(
    copperLab[0] - solderLab[0],
    copperLab[1] - solderLab[1],
    copperLab[2] - solderLab[2]
  );
  const hsvDist = Math.hypot(
    copperHsv[0] - solderHsv[0],
    copperHsv[1] - solderHsv[1],
    copperHsv[2] - solderHsv[2]
  );

  return {
    solderHsv,
    solderLab,
    copperHsv,
    copperLab,
    labThreshold: Math.max(12, Math.min(55, labDist * 0.55)),
    hsvThreshold: Math.max(18, Math.min(80, hsvDist * 0.7)),
    maskHue,
    samples: samplesHsv.length,
  };
}
