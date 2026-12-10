import { LINEAR_TO_SRGB8 } from "./color.ts";

export type LinearPreview = {
  rgba: Uint8ClampedArray;
  gray: Float32Array;
  pw: number;
  ph: number;
  blur: number;
  meanLinear: number;
};

export function laplacianVariance(gray: Float32Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = gray[i - 1]! + gray[i + 1]! + gray[i - width]! + gray[i + width]! - 4 * gray[i]!;
      sum += v;
      sum2 += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

/** Box-downsample linear RGB uint16 into a display preview and an alignment plane. */
export function previewFromLinear(
  src: Uint16Array,
  width: number,
  height: number,
  maxEdge: number,
): LinearPreview {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / maxEdge));
  const pw = Math.ceil(width / step);
  const ph = Math.ceil(height / step);
  const rgba = new Uint8ClampedArray(pw * ph * 4);
  const gray = new Float32Array(pw * ph);
  let lumaSum = 0;
  let lumaCount = 0;
  for (let py = 0; py < ph; py++) {
    const y0 = py * step;
    const y1 = Math.min(height, y0 + step);
    for (let px = 0; px < pw; px++) {
      const x0 = px * step;
      const x1 = Math.min(width, x0 + step);
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        let i = (y * width + x0) * 3;
        for (let x = x0; x < x1; x++) {
          r += src[i]!;
          g += src[i + 1]!;
          b += src[i + 2]!;
          lumaSum += (0.2126 * src[i]! + 0.7152 * src[i + 1]! + 0.0722 * src[i + 2]!) / 65535;
          lumaCount++;
          n++;
          i += 3;
        }
      }
      const rr = n ? Math.round(r / n) : 0;
      const gg = n ? Math.round(g / n) : 0;
      const bb = n ? Math.round(b / n) : 0;
      const o = (py * pw + px) * 4;
      const R = LINEAR_TO_SRGB8[rr] ?? 0;
      const G = LINEAR_TO_SRGB8[gg] ?? 0;
      const B = LINEAR_TO_SRGB8[bb] ?? 0;
      rgba[o] = R;
      rgba[o + 1] = G;
      rgba[o + 2] = B;
      rgba[o + 3] = 255;
      gray[py * pw + px] = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
    }
  }
  return {
    rgba,
    gray,
    pw,
    ph,
    blur: laplacianVariance(gray, pw, ph),
    meanLinear: lumaCount ? lumaSum / lumaCount : 0,
  };
}
