import { sampleBicubic } from "./resample.ts";

export type FlowField = {
  cols: number;
  rows: number;
  /** Source-minus-dest offset in the downscaled reference grid, pixels. */
  dx: Float32Array;
  dy: Float32Array;
  dw: number;
  dh: number;
  confidence: number;
  /** True when no geometric correction was estimated. */
  identity: boolean;
};

export function zeroFlow(refW: number, refH: number): FlowField {
  const long = Math.max(refW, refH);
  const scale = Math.min(1, 64 / long);
  const dw = Math.max(8, Math.round(refW * scale));
  const dh = Math.max(8, Math.round(refH * scale));
  return {
    cols: 2,
    rows: 2,
    dx: new Float32Array(4),
    dy: new Float32Array(4),
    dw,
    dh,
    confidence: 1,
    identity: true,
  };
}

export function sampleFlow(flow: FlowField, x: number, y: number): { dx: number; dy: number } {
  const gx = (x / flow.dw) * flow.cols - 0.5;
  const gy = (y / flow.dh) * flow.rows - 0.5;
  return bilinearGrid(flow.dx, flow.dy, flow.cols, flow.rows, gx, gy);
}

export function bilinearGrid(
  dxs: Float32Array,
  dys: Float32Array,
  cols: number,
  rows: number,
  gx: number,
  gy: number,
): { dx: number; dy: number } {
  const x = clampIdx(gx, cols - 1);
  const y = clampIdx(gy, rows - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, cols - 1);
  const y1 = Math.min(y0 + 1, rows - 1);
  const tx = x - x0;
  const ty = y - y0;
  const i00 = y0 * cols + x0;
  const i10 = y0 * cols + x1;
  const i01 = y1 * cols + x0;
  const i11 = y1 * cols + x1;
  const dx =
    (dxs[i00]! * (1 - tx) + dxs[i10]! * tx) * (1 - ty) +
    (dxs[i01]! * (1 - tx) + dxs[i11]! * tx) * ty;
  const dy =
    (dys[i00]! * (1 - tx) + dys[i10]! * tx) * (1 - ty) +
    (dys[i01]! * (1 - tx) + dys[i11]! * tx) * ty;
  return { dx, dy };
}

function clampIdx(v: number, max: number): number {
  if (v < 0) return 0;
  if (v > max) return max;
  return v;
}

/**
 * Map a full-resolution reference pixel to source RGB.
 * Returns false when the sample falls outside the source frame.
 */
export function sampleMapped(
  src: Uint16Array,
  srcW: number,
  srcH: number,
  flow: FlowField,
  x: number,
  y: number,
  refW: number,
  refH: number,
  out: number[],
): boolean {
  if (flow.identity && srcW === refW && srcH === refH) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= srcW || iy >= srcH) return false;
    const p = (iy * srcW + ix) * 3;
    out[0] = src[p]!;
    out[1] = src[p + 1]!;
    out[2] = src[p + 2]!;
    return true;
  }
  const lx = ((x + 0.5) * flow.dw) / refW - 0.5;
  const ly = ((y + 0.5) * flow.dh) / refH - 0.5;
  const { dx, dy } = sampleFlow(flow, lx, ly);
  const sax = lx + dx;
  const say = ly + dy;
  const fx = ((sax + 0.5) * srcW) / flow.dw - 0.5;
  const fy = ((say + 0.5) * srcH) / flow.dh - 0.5;
  return sampleBicubic(src, srcW, srcH, fx, fy, out);
}
