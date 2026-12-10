import { luma709, srgbToLinear } from "./color.ts";

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function cubic(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3;
  const b = p0 - 2.5 * p1 + 2 * p2 - 0.5 * p3;
  const c = -0.5 * p0 + 0.5 * p2;
  const d = p1;
  return ((a * t + b) * t + c) * t + d;
}

/** Catmull-Rom sample. Writes 0–65535 into out[0..2]. */
export function sampleBicubic(
  src: Uint16Array,
  w: number,
  h: number,
  x: number,
  y: number,
  out: number[],
): boolean {
  if (x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5) return false;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const col0 = [0, 0, 0, 0];
  for (let c = 0; c < 3; c++) {
    for (let j = 0; j < 4; j++) {
      const yy = clamp(y0 - 1 + j, 0, h - 1);
      const row = yy * w;
      const i0 = (row + clamp(x0 - 1, 0, w - 1)) * 3 + c;
      const i1 = (row + clamp(x0, 0, w - 1)) * 3 + c;
      const i2 = (row + clamp(x0 + 1, 0, w - 1)) * 3 + c;
      const i3 = (row + clamp(x0 + 2, 0, w - 1)) * 3 + c;
      col0[j] = cubic(src[i0]!, src[i1]!, src[i2]!, src[i3]!, tx);
    }
    let v = cubic(col0[0]!, col0[1]!, col0[2]!, col0[3]!, ty);
    if (v < 0) v = 0;
    else if (v > 65535) v = 65535;
    out[c] = v;
  }
  return true;
}

export function sampleGray(
  src: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
): number | null {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return null;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const tx = x - x0;
  const ty = y - y0;
  const i00 = src[y0 * w + x0]!;
  const i10 = src[y0 * w + x1]!;
  const i01 = src[y1 * w + x0]!;
  const i11 = src[y1 * w + x1]!;
  if (
    !Number.isFinite(i00) ||
    !Number.isFinite(i10) ||
    !Number.isFinite(i01) ||
    !Number.isFinite(i11)
  ) {
    return null;
  }
  return (i00 * (1 - tx) + i10 * tx) * (1 - ty) + (i01 * (1 - tx) + i11 * tx) * ty;
}

export function boxDownGray(
  src: Float32Array,
  w: number,
  h: number,
  dw: number,
  dh: number,
): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * h) / dh);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / dh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * w) / dw);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor(((x + 1) * w) / dw)));
      let s = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx < x1; xx++) {
          const v = src[row + xx]!;
          if (!Number.isFinite(v)) continue;
          s += v;
          n++;
        }
      }
      out[y * dw + x] = n ? s / n : 0;
    }
  }
  return out;
}

/** Area-average an sRGB-16 image down to linear luma. */
export function downLinearGray(
  rgb: Uint16Array,
  w: number,
  h: number,
  dw: number,
  dh: number,
): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * h) / dh);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / dh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * w) / dw);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor(((x + 1) * w) / dw)));
      let s = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const p = (yy * w + xx) * 3;
          const r = srgbToLinear(rgb[p]! / 65535);
          const g = srgbToLinear(rgb[p + 1]! / 65535);
          const b = srgbToLinear(rgb[p + 2]! / 65535);
          s += luma709(r, g, b);
          n++;
        }
      }
      out[y * dw + x] = n ? s / n : 0;
    }
  }
  return out;
}

export function boxDownRgb(
  rgb: Uint16Array,
  w: number,
  h: number,
  dw: number,
  dh: number,
): Uint16Array {
  const out = new Uint16Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * h) / dh);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / dh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * w) / dw);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor(((x + 1) * w) / dw)));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const p = (yy * w + xx) * 3;
          r += rgb[p]!;
          g += rgb[p + 1]!;
          b += rgb[p + 2]!;
          n++;
        }
      }
      const q = (y * dw + x) * 3;
      out[q] = Math.round(r / n);
      out[q + 1] = Math.round(g / n);
      out[q + 2] = Math.round(b / n);
    }
  }
  return out;
}

/**
 * Inverse-map a gray image.
 * out(x, y) = src(R(x - t - c) + c), angle in radians, translation in pixels.
 * Outside samples are NaN.
 */
export function warpGray(
  src: Float32Array,
  w: number,
  h: number,
  angle: number,
  tx: number,
  ty: number,
): Float32Array {
  const out = new Float32Array(w * h);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - tx - cx;
      const dy = y - ty - cy;
      const rx = cos * dx + sin * dy + cx;
      const ry = -sin * dx + cos * dy + cy;
      const v = sampleGray(src, w, h, rx, ry);
      out[y * w + x] = v == null ? Number.NaN : v;
    }
  }
  return out;
}

export function boxBlurGray(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, radius | 0);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, w - 1)]! || 0;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum -= src[row + clamp(x - r, 0, w - 1)]! || 0;
      sum += src[row + clamp(x + r + 1, 0, w - 1)]! || 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x]!;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      sum -= tmp[clamp(y - r, 0, h - 1) * w + x]!;
      sum += tmp[clamp(y + r + 1, 0, h - 1) * w + x]!;
    }
  }
  return out;
}

/** Gradient magnitude. Global exposure gain is removed later by normalized correlation. */
export function edgeMag(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(src.length);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const gx = src[row + x + 1]! - src[row + x - 1]!;
      const gy = src[row + w + x]! - src[row - w + x]!;
      out[row + x] = Math.hypot(gx, gy);
    }
  }
  return out;
}
