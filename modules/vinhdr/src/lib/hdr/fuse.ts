import { estimateFlow } from "./align.ts";
import { luma709, linearToSrgb, srgbToLinear } from "./color.ts";
import { sampleMapped, zeroFlow, type FlowField } from "./flow.ts";
import { boxDownRgb } from "./resample.ts";

export type RgbImage = { rgb: Uint16Array; width: number; height: number };

export type FuseOptions = {
  refIndex: number;
  starry: boolean;
  skyIndex: number;
  /** Kept so older calls still type-check. Starry replacement is no longer applied. */
  horizonBias: number;
  feather: number;
  align: boolean;
  mesh: boolean;
  deghost: boolean;
  onProgress?: (ratio: number, stage: string) => void;
};

export type FuseResult = {
  rgb: Uint16Array;
  width: number;
  height: number;
  skyCoverage: number;
  alignConfidence: number;
};

const px = [0, 0, 0];

function sampleWeights(
  weights: Float32Array[],
  dw: number,
  dh: number,
  x: number,
  y: number,
  refW: number,
  refH: number,
  out: number[],
) {
  const lx = ((x + 0.5) * dw) / refW - 0.5;
  const ly = ((y + 0.5) * dh) / refH - 0.5;
  const x0 = Math.floor(lx);
  const y0 = Math.floor(ly);
  const tx = lx - x0;
  const ty = ly - y0;
  for (let i = 0; i < weights.length; i++) {
    const plane = weights[i]!;
    let acc = 0;
    let wsum = 0;
    for (let oy = 0; oy <= 1; oy++) {
      const yy = y0 + oy;
      if (yy < 0 || yy >= dh) continue;
      const wy = oy === 0 ? 1 - ty : ty;
      for (let ox = 0; ox <= 1; ox++) {
        const xx = x0 + ox;
        if (xx < 0 || xx >= dw) continue;
        const wx = ox === 0 ? 1 - tx : tx;
        acc += plane[yy * dw + xx]! * wx * wy;
        wsum += wx * wy;
      }
    }
    out[i] = wsum > 0 ? acc / wsum : 0;
  }
}

function median(values: number[]): number {
  if (!values.length) return 0.2;
  const a = values.slice().sort((p, q) => p - q);
  return a[a.length >> 1]!;
}

function keepScore(hi: number): number {
  const clip = clipWeight(hi);
  if (hi < 0.03) return 0.0002;
  if (clip <= 0) return 0.001 + (1 - hi) * 0.01;
  return clip * (0.25 + Math.min(hi, 0.6));
}

function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius < 1) return src;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const div = radius * 2 + 1;
  const horiz = (input: Float32Array, output: Float32Array) => {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -radius; x <= radius; x++) {
        const xx = x < 0 ? 0 : x >= w ? w - 1 : x;
        sum += input[row + xx]!;
      }
      for (let x = 0; x < w; x++) {
        output[row + x] = sum / div;
        const x0 = x - radius;
        const x1 = x + radius + 1;
        const a = x0 < 0 ? 0 : x0 >= w ? w - 1 : x0;
        const b = x1 < 0 ? 0 : x1 >= w ? w - 1 : x1;
        sum += input[row + b]! - input[row + a]!;
      }
    }
  };
  const vert = (input: Float32Array, output: Float32Array) => {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -radius; y <= radius; y++) {
        const yy = y < 0 ? 0 : y >= h ? h - 1 : y;
        sum += input[yy * w + x]!;
      }
      for (let y = 0; y < h; y++) {
        output[y * w + x] = sum / div;
        const y0 = y - radius;
        const y1 = y + radius + 1;
        const a = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0;
        const b = y1 < 0 ? 0 : y1 >= h ? h - 1 : y1;
        sum += input[b * w + x]! - input[a * w + x]!;
      }
    }
  };
  horiz(src, tmp);
  vert(tmp, out);
  horiz(out, tmp);
  vert(tmp, out);
  return out;
}

function gaussDown3(src: Float32Array, w: number, h: number) {
  const nw = Math.max(1, w >> 1);
  const nh = Math.max(1, h >> 1);
  const dst = new Float32Array(nw * nh * 3);
  const k = [0.0625, 0.25, 0.375, 0.25, 0.0625];
  for (let y = 0; y < nh; y++) {
    const sy = y * 2;
    for (let x = 0; x < nw; x++) {
      const sx = x * 2;
      let r = 0;
      let g = 0;
      let b = 0;
      let ws = 0;
      for (let ky = -2; ky <= 2; ky++) {
        const yy = sy + ky;
        if (yy < 0 || yy >= h) continue;
        const wy = k[ky + 2]!;
        const row = yy * w;
        for (let kx = -2; kx <= 2; kx++) {
          const xx = sx + kx;
          if (xx < 0 || xx >= w) continue;
          const ww = wy * k[kx + 2]!;
          const p = (row + xx) * 3;
          r += src[p]! * ww;
          g += src[p + 1]! * ww;
          b += src[p + 2]! * ww;
          ws += ww;
        }
      }
      const q = (y * nw + x) * 3;
      dst[q] = r / ws;
      dst[q + 1] = g / ws;
      dst[q + 2] = b / ws;
    }
  }
  return dst;
}

function gaussDown1(src: Float32Array, w: number, h: number) {
  const nw = Math.max(1, w >> 1);
  const nh = Math.max(1, h >> 1);
  const dst = new Float32Array(nw * nh);
  const k = [0.0625, 0.25, 0.375, 0.25, 0.0625];
  for (let y = 0; y < nh; y++) {
    const sy = y * 2;
    for (let x = 0; x < nw; x++) {
      const sx = x * 2;
      let acc = 0;
      let ws = 0;
      for (let ky = -2; ky <= 2; ky++) {
        const yy = sy + ky;
        if (yy < 0 || yy >= h) continue;
        const wy = k[ky + 2]!;
        const row = yy * w;
        for (let kx = -2; kx <= 2; kx++) {
          const xx = sx + kx;
          if (xx < 0 || xx >= w) continue;
          const ww = wy * k[kx + 2]!;
          acc += src[row + xx]! * ww;
          ws += ww;
        }
      }
      dst[y * nw + x] = acc / ws;
    }
  }
  return dst;
}

function gaussUp3(src: Float32Array, sw: number, sh: number, dw: number, dh: number) {
  const dst = new Float32Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const fy = ((y + 0.5) * sh) / dh - 0.5;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const y0c = y0 < 0 ? 0 : y0 >= sh ? sh - 1 : y0;
    const y1c = y0 + 1 < 0 ? 0 : y0 + 1 >= sh ? sh - 1 : y0 + 1;
    const row0 = y0c * sw;
    const row1 = y1c * sw;
    for (let x = 0; x < dw; x++) {
      const fx = ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const x0c = x0 < 0 ? 0 : x0 >= sw ? sw - 1 : x0;
      const x1c = x0 + 1 < 0 ? 0 : x0 + 1 >= sw ? sw - 1 : x0 + 1;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const p00 = (row0 + x0c) * 3;
      const p10 = (row0 + x1c) * 3;
      const p01 = (row1 + x0c) * 3;
      const p11 = (row1 + x1c) * 3;
      const q = (y * dw + x) * 3;
      dst[q] = src[p00]! * w00 + src[p10]! * w10 + src[p01]! * w01 + src[p11]! * w11;
      dst[q + 1] = src[p00 + 1]! * w00 + src[p10 + 1]! * w10 + src[p01 + 1]! * w01 + src[p11 + 1]! * w11;
      dst[q + 2] = src[p00 + 2]! * w00 + src[p10 + 2]! * w10 + src[p01 + 2]! * w01 + src[p11 + 2]! * w11;
    }
  }
  return dst;
}

/** Mertens pyramid: low frequencies crossfade, fine detail does not form a cut line. */
function pyramidBlend(frames: Float32Array[], weights: Float32Array[], w: number, h: number) {
  const n = frames.length;
  const sizes: { w: number; h: number }[] = [{ w, h }];
  let cw = w;
  let ch = h;
  while (sizes.length < 6 && Math.min(cw, ch) >= 96) {
    cw = Math.max(1, cw >> 1);
    ch = Math.max(1, ch >> 1);
    sizes.push({ w: cw, h: ch });
  }
  const acc = sizes.map((s) => new Float32Array(s.w * s.h * 3));
  for (let k = 0; k < n; k++) {
    const gs = [frames[k]!];
    const ws = [weights[k]!];
    for (let i = 1; i < sizes.length; i++) {
      const prev = sizes[i - 1]!;
      gs.push(gaussDown3(gs[i - 1]!, prev.w, prev.h));
      ws.push(gaussDown1(ws[i - 1]!, prev.w, prev.h));
    }
    for (let i = 0; i < sizes.length - 1; i++) {
      const size = sizes[i]!;
      const up = gaussUp3(gs[i + 1]!, sizes[i + 1]!.w, sizes[i + 1]!.h, size.w, size.h);
      const g = gs[i]!;
      const wt = ws[i]!;
      const a = acc[i]!;
      for (let p = 0, q = 0; p < wt.length; p++, q += 3) {
        const wk = wt[p]!;
        if (wk <= 0) continue;
        a[q] += (g[q]! - up[q]!) * wk;
        a[q + 1] += (g[q + 1]! - up[q + 1]!) * wk;
        a[q + 2] += (g[q + 2]! - up[q + 2]!) * wk;
      }
    }
    const last = sizes.length - 1;
    const g = gs[last]!;
    const wt = ws[last]!;
    const a = acc[last]!;
    for (let p = 0, q = 0; p < wt.length; p++, q += 3) {
      const wk = wt[p]!;
      a[q] += g[q]! * wk;
      a[q + 1] += g[q + 1]! * wk;
      a[q + 2] += g[q + 2]! * wk;
    }
  }
  let cur = acc[acc.length - 1]!;
  for (let i = sizes.length - 2; i >= 0; i--) {
    const size = sizes[i]!;
    const up = gaussUp3(cur, sizes[i + 1]!.w, sizes[i + 1]!.h, size.w, size.h);
    const lap = acc[i]!;
    const next = new Float32Array(up.length);
    for (let q = 0; q < next.length; q++) next[q] = up[q]! + lap[q]!;
    cur = next;
  }
  return cur;
}

function clipWeight(hi: number) {
  if (hi <= 0.72) return 1;
  if (hi >= 0.9) return 0;
  const t = (hi - 0.72) / 0.18;
  const s = t * t * (3 - 2 * t);
  return 1 - s;
}

function hat(hi: number): number {
  if (hi >= 0.8 || hi <= 0.02) return 0;
  if (hi >= 0.68) {
    const t = (hi - 0.68) / 0.12;
    const s = t * t * (3 - 2 * t);
    return 1 - s;
  }
  if (hi <= 0.05) return (hi - 0.02) / 0.03;
  return 1;
}

/** Edge-aware base so highlight compression does not ring the lighthouse. */
function logBase(logL: Float32Array, w: number, h: number): Float32Array {
  const long = Math.max(w, h);
  const sw = Math.max(16, Math.round((w * 72) / long));
  const sh = Math.max(16, Math.round((h * 72) / long));
  const small = new Float32Array(sw * sh);
  const count = new Float32Array(sw * sh);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, (y * sh) / h | 0);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = sy * sw + Math.min(sw - 1, (x * sw) / w | 0);
      small[i] += logL[row + x]!;
      count[i] += 1;
    }
  }
  for (let i = 0; i < small.length; i++) small[i] /= count[i] || 1;

  const rad = 16;
  const spatial = 11;
  const range = 0.9;
  const rangeDenom = 2 * range * range;
  const spat = new Float32Array((rad * 2 + 1) * (rad * 2 + 1));
  for (let dy = -rad; dy <= rad; dy++) {
    for (let dx = -rad; dx <= rad; dx++) {
      spat[(dy + rad) * (rad * 2 + 1) + (dx + rad)] = Math.exp(-(dx * dx + dy * dy) / (2 * spatial * spatial));
    }
  }
  const filtered = new Float32Array(sw * sh);
  const span = rad * 2 + 1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const center = small[y * sw + x]!;
      let acc = 0;
      let ws = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        const yy = y + dy < 0 ? 0 : y + dy >= sh ? sh - 1 : y + dy;
        const srow = yy * sw;
        const prow = (dy + rad) * span;
        for (let dx = -rad; dx <= rad; dx++) {
          const xx = x + dx < 0 ? 0 : x + dx >= sw ? sw - 1 : x + dx;
          const v = small[srow + xx]!;
          const d = v - center;
          const wgt = spat[prow + (dx + rad)]! * Math.exp(-(d * d) / rangeDenom);
          acc += v * wgt;
          ws += wgt;
        }
      }
      filtered[y * sw + x] = acc / ws;
    }
  }

  const full = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = ((y + 0.5) * sh) / h - 0.5;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const y0c = y0 < 0 ? 0 : y0 >= sh ? sh - 1 : y0;
    const y1c = y0 + 1 >= sh ? sh - 1 : y0 + 1 < 0 ? 0 : y0 + 1;
    const row0 = y0c * sw;
    const row1 = y1c * sw;
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) * sw) / w - 0.5;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const x0c = x0 < 0 ? 0 : x0 >= sw ? sw - 1 : x0;
      const x1c = x0 + 1 >= sw ? sw - 1 : x0 + 1 < 0 ? 0 : x0 + 1;
      const v00 = filtered[row0 + x0c]!;
      const v10 = filtered[row0 + x1c]!;
      const v01 = filtered[row1 + x0c]!;
      const v11 = filtered[row1 + x1c]!;
      full[y * w + x] =
        v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
    }
  }
  return full;
}

/** Identity through midtones. Log shoulder on the local base only. */
function filmic(x: number): number {
  if (x <= 0.45) return x < 0 ? 0 : x;
  const a = 0.1;
  const u = x - 0.45;
  const y = 0.45 + a * Math.log(1 + u / a);
  return y > 1 ? 1 : y;
}

function toneMap(rgb: Float32Array, w: number, h: number): Uint16Array {
  const n = w * h;
  const logL = new Float32Array(n);
  const lums = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const L = luma709(rgb[p]!, rgb[p + 1]!, rgb[p + 2]!);
    const safe = L < 1e-5 ? 1e-5 : L;
    lums[i] = safe;
    logL[i] = Math.log(safe);
  }
  const base = logBase(logL, w, h);
  const out = new Uint16Array(n * 3);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const L = lums[i]!;
    let scale = 1;
    if (L > 0.45) {
      const baseL = Math.exp(base[i]!);
      const shown = Math.exp(Math.log(filmic(baseL)) + (logL[i]! - base[i]!) * 0.62);
      scale = shown / L;
    }
    const rr = Math.round(linearToSrgb(rgb[p]! * scale) * 65535);
    const gg = Math.round(linearToSrgb(rgb[p + 1]! * scale) * 65535);
    const bb = Math.round(linearToSrgb(rgb[p + 2]! * scale) * 65535);
    out[p] = rr < 0 ? 0 : rr > 65535 ? 65535 : rr;
    out[p + 1] = gg < 0 ? 0 : gg > 65535 ? 65535 : gg;
    out[p + 2] = bb < 0 ? 0 : bb > 65535 ? 65535 : bb;
  }
  return out;
}

export function renderHdr(images: RgbImage[], opts: FuseOptions): FuseResult {
  const ref = images[opts.refIndex];
  if (!ref) throw new Error("缺少基准照片");
  const refW = ref.width;
  const refH = ref.height;
  const n = images.length;
  opts.onProgress?.(0.02, "准备对齐");

  const long = Math.max(refW, refH);
  const scale = Math.min(1, 480 / long);
  const dw = Math.max(16, Math.round(refW * scale));
  const dh = Math.max(16, Math.round(refH * scale));
  const refSmall = boxDownRgb(ref.rgb, refW, refH, dw, dh);

  opts.onProgress?.(0.08, "分析画面");

  const flows: FlowField[] = [];
  let confSum = 0;
  let confN = 0;
  for (let i = 0; i < n; i++) {
    const img = images[i]!;
    if (!opts.align || i === opts.refIndex) {
      flows.push(zeroFlow(refW, refH));
    } else {
      opts.onProgress?.(0.08 + (0.18 * i) / n, `对齐 ${i + 1}/${n}`);
      const flow = estimateFlow(ref.rgb, refW, refH, img.rgb, img.width, img.height, {
        mesh: opts.mesh,
        sky: null,
        skyW: 0,
        skyH: 0,
      });
      if (flow.confidence < 0.5) flows.push(zeroFlow(refW, refH));
      else {
        flows.push(flow);
        confSum += flow.confidence;
        confN++;
      }
    }
  }

  opts.onProgress?.(0.28, "计算融合权重");
  const small: Uint16Array[] = [];
  const color = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const img = images[i]!;
    if (i === opts.refIndex) {
      small.push(refSmall);
      continue;
    }
    const buf = new Uint16Array(dw * dh * 3);
    for (let y = 0; y < dh; y++) {
      const fy = ((y + 0.5) * refH) / dh - 0.5;
      for (let x = 0; x < dw; x++) {
        const fx = ((x + 0.5) * refW) / dw - 0.5;
        const ok = sampleMapped(img.rgb, img.width, img.height, flows[i]!, fx, fy, refW, refH, color);
        const p = (y * dw + x) * 3;
        if (ok) {
          buf[p] = color[0]!;
          buf[p + 1] = color[1]!;
          buf[p + 2] = color[2]!;
        }
      }
    }
    small.push(buf);
  }

  const gains = new Float32Array(n).fill(1);
  const refBuf = small[opts.refIndex]!;
  for (let i = 0; i < n; i++) {
    if (i === opts.refIndex) continue;
    const ratios: number[] = [];
    const buf = small[i]!;
    for (let y = 0; y < dh; y += 2) {
      for (let x = 0; x < dw; x += 2) {
        const p = (y * dw + x) * 3;
        const hr = Math.max(refBuf[p]!, refBuf[p + 1]!, refBuf[p + 2]!) / 65535;
        const hf = Math.max(buf[p]!, buf[p + 1]!, buf[p + 2]!) / 65535;
        if (hr < 0.08 || hr > 0.78 || hf < 0.08 || hf > 0.78) continue;
        const lr = luma709(
          srgbToLinear(refBuf[p]! / 65535),
          srgbToLinear(refBuf[p + 1]! / 65535),
          srgbToLinear(refBuf[p + 2]! / 65535),
        );
        const lf = luma709(
          srgbToLinear(buf[p]! / 65535),
          srgbToLinear(buf[p + 1]! / 65535),
          srgbToLinear(buf[p + 2]! / 65535),
        );
        if (lf < 1e-4) continue;
        ratios.push(lr / lf);
      }
    }
    gains[i] = ratios.length >= 24 ? median(ratios) : 1;
  }

  opts.onProgress?.(0.4, "合成辐射度");
  const planes: Float32Array[] = Array.from({ length: n }, () => new Float32Array(refW * refH));
  const rad = new Array<number>(n * 3).fill(0);
  const hats = new Array<number>(n).fill(0);
  const his = new Array<number>(n).fill(0);
  const ok = new Array<boolean>(n).fill(false);
  let lastReport = 0;
  for (let y = 0; y < refH; y++) {
    if (opts.onProgress && y - lastReport >= 64) {
      lastReport = y;
      opts.onProgress(0.4 + (0.55 * y) / refH, "合成辐射度");
    }
    for (let x = 0; x < refW; x++) {
      for (let k = 0; k < n; k++) {
        const img = images[k]!;
        let r = 0;
        let g = 0;
        let b = 0;
        let valid = false;
        if (k === opts.refIndex) {
          const p = (y * refW + x) * 3;
          r = img.rgb[p]!;
          g = img.rgb[p + 1]!;
          b = img.rgb[p + 2]!;
          valid = true;
        } else if (sampleMapped(img.rgb, img.width, img.height, flows[k]!, x, y, refW, refH, px)) {
          r = px[0]!;
          g = px[1]!;
          b = px[2]!;
          valid = true;
        }
        ok[k] = valid;
        if (!valid) {
          hats[k] = 0;
          continue;
        }
        const rs = r / 65535;
        const gs = g / 65535;
        const bs = b / 65535;
        const hi = rs > gs ? (rs > bs ? rs : bs) : gs > bs ? gs : bs;
        his[k] = hi;
        hats[k] = hat(hi);
        const gain = gains[k]!;
        rad[k * 3] = srgbToLinear(rs) * gain;
        rad[k * 3 + 1] = srgbToLinear(gs) * gain;
        rad[k * 3 + 2] = srgbToLinear(bs) * gain;
      }
      const refK = opts.refIndex;
      const refHat = hats[refK] ?? 0;
      let wr = 0;
      let wg = 0;
      let wb = 0;
      let wsum = 0;
      for (let k = 0; k < n; k++) {
        if (!ok[k]) continue;
        let w = hats[k] ?? 0;
        if (opts.deghost && k !== refK && w > 0 && refHat > 0.5) {
          const diff =
            Math.abs(rad[k * 3]! - rad[refK * 3]!) +
            Math.abs(rad[k * 3 + 1]! - rad[refK * 3 + 1]!) +
            Math.abs(rad[k * 3 + 2]! - rad[refK * 3 + 2]!);
          const scale = rad[refK * 3]! + rad[refK * 3 + 1]! + rad[refK * 3 + 2]! + 0.08;
          if (diff / scale > 0.45) {
            const t = (diff / scale - 0.45) / 0.35;
            w *= Math.exp(-t * t);
          }
        }
        if (w <= 0) continue;
        planes[k]![y * refW + x] = w;
        wr += w * rad[k * 3]!;
        wg += w * rad[k * 3 + 1]!;
        wb += w * rad[k * 3 + 2]!;
        wsum += w;
      }
      if (wsum <= 1e-8) {
        let best = ok[refK] ? refK : 0;
        let bestHi = 2;
        for (let k = 0; k < n; k++) {
          if (!ok[k]) continue;
          const hi = his[k] ?? 1;
          if (hi < bestHi) {
            bestHi = hi;
            best = k;
          }
        }
        planes[best]![y * refW + x] = 1;
      }
    }
  }

  const feather = Math.max(1, Math.round(Math.min(refW, refH) * 0.02));
  for (let k = 0; k < n; k++) planes[k] = boxBlur(planes[k]!, refW, refH, feather);
  opts.onProgress?.(0.86, "混合层次");
  const out = new Uint16Array(refW * refH * 3);
  const sample = [0, 0, 0];
  for (let y = 0; y < refH; y++) {
    for (let x = 0; x < refW; x++) {
      const i = y * refW + x;
      let wr = 0;
      let wg = 0;
      let wb = 0;
      let wsum = 0;
      for (let k = 0; k < n; k++) {
        const w = planes[k]![i]!;
        if (w <= 1e-5) continue;
        const img = images[k]!;
        let r = 0;
        let g = 0;
        let b = 0;
        let valid = false;
        if (k === opts.refIndex) {
          const q = i * 3;
          r = img.rgb[q]!;
          g = img.rgb[q + 1]!;
          b = img.rgb[q + 2]!;
          valid = true;
        } else if (sampleMapped(img.rgb, img.width, img.height, flows[k]!, x, y, refW, refH, sample)) {
          r = sample[0]!;
          g = sample[1]!;
          b = sample[2]!;
          valid = true;
        }
        if (!valid) continue;
        wr += w * srgbToLinear(r / 65535);
        wg += w * srgbToLinear(g / 65535);
        wb += w * srgbToLinear(b / 65535);
        wsum += w;
      }
      if (wsum <= 1e-8) wsum = 1;
      const p = i * 3;
      const rr = Math.round(linearToSrgb(wr / wsum) * 65535);
      const gg = Math.round(linearToSrgb(wg / wsum) * 65535);
      const bb = Math.round(linearToSrgb(wb / wsum) * 65535);
      out[p] = rr < 0 ? 0 : rr > 65535 ? 65535 : rr;
      out[p + 1] = gg < 0 ? 0 : gg > 65535 ? 65535 : gg;
      out[p + 2] = bb < 0 ? 0 : bb > 65535 ? 65535 : bb;
    }
  }

  return {
    rgb: out,
    width: refW,
    height: refH,
    skyCoverage: 0,
    alignConfidence: confN ? confSum / confN : 1,
  };
}