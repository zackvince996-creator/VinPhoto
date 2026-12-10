import { LINEAR_TO_SRGB8, clamp16 } from "./color.ts";

export type StackMethod = "mean" | "median" | "sigma";

export type FrameWindow = {
  data: Uint16Array;
  originX: number;
  originY: number;
  winW: number;
  winH: number;
  dx: number;
  dy: number;
  angle?: number;
  fullW?: number;
  fullH?: number;
};

export type MeanAcc = {
  sum: Float64Array;
  cnt: Uint16Array;
  y0: number;
  tileH: number;
  width: number;
};

export function fractionalShift(dx: number, dy: number): boolean {
  return Math.abs(dx - Math.round(dx)) >= 0.04 || Math.abs(dy - Math.round(dy)) >= 0.04;
}

export function rowWindow(
  y0: number,
  tileH: number,
  height: number,
  dy: number,
  fractional: boolean,
  angle = 0,
  width = 0,
): { row0: number; row1: number } {
  const spin = Math.ceil((Math.abs(Math.sin(angle)) * width) / 2);
  const pad = (fractional || Math.abs(angle) > 1e-4 ? 2 : 1) + spin;
  let row0 = Math.floor(y0 - dy) - pad;
  let row1 = Math.ceil(y0 + tileH - 1 - dy) + pad + 1;
  if (row0 < 0) row0 = 0;
  if (row1 > height) row1 = height;
  if (row1 < row0) row1 = row0;
  return { row0, row1 };
}

export function beginMean(y0: number, tileH: number, width: number): MeanAcc {
  return {
    sum: new Float64Array(tileH * width * 3),
    cnt: new Uint16Array(tileH * width),
    y0,
    tileH,
    width,
  };
}

function yieldNow(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function sourceAt(frame: FrameWindow, x: number, y: number): [number, number] {
  const u = x - frame.dx;
  const v = y - frame.dy;
  const angle = frame.angle ?? 0;
  if (Math.abs(angle) < 1e-4 || !frame.fullW || !frame.fullH) return [u, v];
  const cx = (frame.fullW - 1) / 2;
  const cy = (frame.fullH - 1) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = u - cx;
  const ry = v - cy;
  return [cx + rx * cos - ry * sin, cy + rx * sin + ry * cos];
}

export async function addFrameMean(
  acc: MeanAcc,
  frame: FrameWindow,
  shouldStop: () => boolean,
): Promise<boolean> {
  const { width, tileH, y0 } = acc;
  const dx = frame.dx;
  const dy = frame.dy;
  const angled = Math.abs(frame.angle ?? 0) > 1e-4;
  const integer = !angled && !fractionalShift(dx, dy);
  const rdx = Math.round(dx);
  const rdy = Math.round(dy);
  const right = frame.originX + frame.winW - 1;
  const bottom = frame.originY + frame.winH - 1;

  for (let ly = 0; ly < tileH; ly++) {
    if ((ly & 7) === 0) {
      await yieldNow();
      if (shouldStop()) return false;
    }
    const y = y0 + ly;
    const row = ly * width;
    if (integer) {
      const sy = y - rdy;
      if (sy < frame.originY || sy > bottom) continue;
      const lySrc = sy - frame.originY;
      for (let x = 0; x < width; x++) {
        const sx = x - rdx;
        if (sx < frame.originX || sx > right) continue;
        const si = (lySrc * frame.winW + (sx - frame.originX)) * 3;
        const di = (row + x) * 3;
        acc.sum[di]! += frame.data[si]!;
        acc.sum[di + 1]! += frame.data[si + 1]!;
        acc.sum[di + 2]! += frame.data[si + 2]!;
        acc.cnt[row + x]!++;
      }
      continue;
    }
    for (let x = 0; x < width; x++) {
      const [sx, sy] = sourceAt(frame, x, y);
      if (sx < frame.originX || sy < frame.originY || sx > right || sy > bottom) continue;
      const x0 = Math.floor(sx);
      const y0s = Math.floor(sy);
      const x1 = Math.min(x0 + 1, right);
      const y1 = Math.min(y0s + 1, bottom);
      const fx = sx - x0;
      const fy = sy - y0s;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const i00 = ((y0s - frame.originY) * frame.winW + (x0 - frame.originX)) * 3;
      const i10 = ((y0s - frame.originY) * frame.winW + (x1 - frame.originX)) * 3;
      const i01 = ((y1 - frame.originY) * frame.winW + (x0 - frame.originX)) * 3;
      const i11 = ((y1 - frame.originY) * frame.winW + (x1 - frame.originX)) * 3;
      const di = (row + x) * 3;
      const data = frame.data;
      acc.sum[di]! += data[i00]! * w00 + data[i10]! * w10 + data[i01]! * w01 + data[i11]! * w11;
      acc.sum[di + 1]! +=
        data[i00 + 1]! * w00 + data[i10 + 1]! * w10 + data[i01 + 1]! * w01 + data[i11 + 1]! * w11;
      acc.sum[di + 2]! +=
        data[i00 + 2]! * w00 + data[i10 + 2]! * w10 + data[i01 + 2]! * w01 + data[i11 + 2]! * w11;
      acc.cnt[row + x]!++;
    }
  }
  return true;
}

export function finishMean(
  acc: MeanAcc,
  step: number,
  fullHeight: number,
): { pixels: Uint16Array; preview: Uint8ClampedArray | null; previewRowCount: number } {
  const { tileH, width, y0, sum, cnt } = acc;
  const pixels = new Uint16Array(tileH * width * 3);
  const previewRows: number[] = [];
  for (let y = y0; y < y0 + tileH && y < fullHeight; y++) {
    if (y % step === 0) previewRows.push(y);
  }
  const pw = Math.ceil(width / step);
  const preview = previewRows.length ? new Uint8ClampedArray(previewRows.length * pw * 4) : null;
  let previewRow = 0;
  for (let ly = 0; ly < tileH; ly++) {
    const y = y0 + ly;
    const onPreview = preview !== null && y < fullHeight && y % step === 0;
    let px = 0;
    for (let x = 0; x < width; x++) {
      const di = (ly * width + x) * 3;
      const n = cnt[ly * width + x] ?? 0;
      const r = n ? clamp16(sum[di]! / n) : 0;
      const g = n ? clamp16(sum[di + 1]! / n) : 0;
      const b = n ? clamp16(sum[di + 2]! / n) : 0;
      pixels[di] = r;
      pixels[di + 1] = g;
      pixels[di + 2] = b;
      if (onPreview && preview && x % step === 0) {
        const o = (previewRow * pw + px) * 4;
        preview[o] = LINEAR_TO_SRGB8[r]!;
        preview[o + 1] = LINEAR_TO_SRGB8[g]!;
        preview[o + 2] = LINEAR_TO_SRGB8[b]!;
        preview[o + 3] = 255;
        px++;
      }
    }
    if (onPreview) previewRow++;
  }
  return { pixels, preview, previewRowCount: previewRows.length };
}

function sampleAll(
  frame: FrameWindow,
  x: number,
  y: number,
  red: Float64Array,
  green: Float64Array,
  blue: Float64Array,
  n: number,
): boolean {
  const [sx, sy] = sourceAt(frame, x, y);
  const right = frame.originX + frame.winW - 1;
  const bottom = frame.originY + frame.winH - 1;
  if (sx < frame.originX || sy < frame.originY || sx > right || sy > bottom) return false;
  if (Math.abs(frame.angle ?? 0) < 1e-4 && !fractionalShift(frame.dx, frame.dy)) {
    const ix = Math.round(sx);
    const iy = Math.round(sy);
    if (ix < frame.originX || iy < frame.originY || ix > right || iy > bottom) return false;
    const i = ((iy - frame.originY) * frame.winW + (ix - frame.originX)) * 3;
    red[n] = frame.data[i]!;
    green[n] = frame.data[i + 1]!;
    blue[n] = frame.data[i + 2]!;
    return true;
  }
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(x0 + 1, right);
  const y1 = Math.min(y0 + 1, bottom);
  const fx = sx - x0;
  const fy = sy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const p00 = ((y0 - frame.originY) * frame.winW + (x0 - frame.originX)) * 3;
  const p10 = ((y0 - frame.originY) * frame.winW + (x1 - frame.originX)) * 3;
  const p01 = ((y1 - frame.originY) * frame.winW + (x0 - frame.originX)) * 3;
  const p11 = ((y1 - frame.originY) * frame.winW + (x1 - frame.originX)) * 3;
  const d = frame.data;
  for (let c = 0; c < 3; c++) {
    const value =
      d[p00 + c]! * w00 + d[p10 + c]! * w10 + d[p01 + c]! * w01 + d[p11 + c]! * w11;
    if (c === 0) red[n] = value;
    else if (c === 1) green[n] = value;
    else blue[n] = value;
  }
  return true;
}

function medianOf(buf: Float64Array, n: number): number {
  for (let i = 1; i < n; i++) {
    const v = buf[i]!;
    let j = i - 1;
    while (j >= 0 && buf[j]! > v) {
      buf[j + 1] = buf[j]!;
      j--;
    }
    buf[j + 1] = v;
  }
  if (n % 2 === 1) return buf[n >> 1]!;
  return (buf[(n >> 1) - 1]! + buf[n >> 1]!) * 0.5;
}

/** Iterated kappa-sigma clip, the same reduction Siril and DeepSkyStacker use. */
function sigmaOf(buf: Float64Array, n: number, kappa: number): number {
  let count = n;
  let lo = Number.NEGATIVE_INFINITY;
  let hi = Number.POSITIVE_INFINITY;
  for (let iter = 0; iter < 3; iter++) {
    let sum = 0;
    let kept = 0;
    for (let i = 0; i < count; i++) {
      const v = buf[i]!;
      if (v < lo || v > hi) continue;
      sum += v;
      kept++;
    }
    if (kept === 0) break;
    const mean = sum / kept;
    let varsum = 0;
    for (let i = 0; i < count; i++) {
      const v = buf[i]!;
      if (v < lo || v > hi) continue;
      const d = v - mean;
      varsum += d * d;
    }
    const std = Math.sqrt(varsum / kept);
    const nlo = mean - kappa * std;
    const nhi = mean + kappa * std;
    let write = 0;
    for (let i = 0; i < count; i++) {
      const v = buf[i]!;
      if (v >= nlo && v <= nhi) buf[write++] = v;
    }
    if (write === 0) return mean;
    count = write;
    lo = nlo;
    hi = nhi;
    if (std < 1e-3) return mean;
  }
  let sum = 0;
  for (let i = 0; i < count; i++) sum += buf[i]!;
  return sum / count;
}

export async function renderRobust(opts: {
  width: number;
  height: number;
  y0: number;
  tileH: number;
  method: "median" | "sigma";
  kappa: number;
  step: number;
  frames: FrameWindow[];
  shouldStop?: () => boolean;
}): Promise<{ pixels: Uint16Array; preview: Uint8ClampedArray | null; previewRowCount: number } | null> {
  const { width, height, y0, tileH, frames, method, kappa, step } = opts;
  const stop = opts.shouldStop ?? (() => false);
  const pixels = new Uint16Array(tileH * width * 3);
  const red = new Float64Array(frames.length);
  const green = new Float64Array(frames.length);
  const blue = new Float64Array(frames.length);
  const channel = new Float64Array(frames.length);
  const pw = Math.ceil(width / step);
  const previewRows: number[] = [];
  for (let y = y0; y < y0 + tileH && y < height; y++) if (y % step === 0) previewRows.push(y);
  const preview = previewRows.length ? new Uint8ClampedArray(previewRows.length * pw * 4) : null;
  let previewRow = 0;

  for (let ly = 0; ly < tileH; ly++) {
    if ((ly & 3) === 0) {
      await yieldNow();
      if (stop()) return null;
    }
    const y = y0 + ly;
    const onPreview = preview !== null && y < height && y % step === 0;
    const reduce =
      method === "median"
        ? medianOf
        : (buf: Float64Array, count: number) => sigmaOf(buf, count, kappa);
    let px = 0;
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let f = 0; f < frames.length; f++) {
        if (sampleAll(frames[f]!, x, y, red, green, blue, n)) n++;
      }
      let r = 0;
      let g = 0;
      let b = 0;
      if (n > 0) {
        channel.set(red.subarray(0, n));
        r = reduce(channel, n);
        channel.set(green.subarray(0, n));
        g = reduce(channel, n);
        channel.set(blue.subarray(0, n));
        b = reduce(channel, n);
      }
      const di = (ly * width + x) * 3;
      const rr = clamp16(r);
      const gg = clamp16(g);
      const bb = clamp16(b);
      pixels[di] = rr;
      pixels[di + 1] = gg;
      pixels[di + 2] = bb;
      if (onPreview && preview && x % step === 0) {
        const o = (previewRow * pw + px) * 4;
        preview[o] = LINEAR_TO_SRGB8[rr]!;
        preview[o + 1] = LINEAR_TO_SRGB8[gg]!;
        preview[o + 2] = LINEAR_TO_SRGB8[bb]!;
        preview[o + 3] = 255;
        px++;
      }
    }
    if (onPreview) previewRow++;
  }
  return { pixels, preview, previewRowCount: previewRows.length };
}
