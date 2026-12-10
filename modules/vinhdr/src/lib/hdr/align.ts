import type { FlowField } from "./flow.ts";
import { bilinearGrid } from "./flow.ts";
import {
  boxDownGray,
  downLinearGray,
  edgeMag,
  sampleGray,
  warpGray,
} from "./resample.ts";

const ALIGN_LONG = 640;

type Pose = { angle: number; tx: number; ty: number; score: number };

function nccAt(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  tx: number,
  ty: number,
  sky: Float32Array | null,
  step: number,
): number {
  let n = 0;
  let sa = 0;
  let sb = 0;
  let sa2 = 0;
  let sb2 = 0;
  let sab = 0;
  for (let y = 0; y < h; y += step) {
    const sy = y - ty;
    if (sy < 0 || sy >= h) continue;
    const row = y * w;
    const srow = sy * w;
    for (let x = 0; x < w; x += step) {
      if (sky && sky[row + x]! > 0.55) continue;
      const sx = x - tx;
      if (sx < 0 || sx >= w) continue;
      const a = ref[row + x]!;
      const b = src[srow + sx]!;
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      sa += a;
      sb += b;
      sa2 += a * a;
      sb2 += b * b;
      sab += a * b;
      n++;
    }
  }
  if (n < 24) return -2;
  const varA = n * sa2 - sa * sa;
  const varB = n * sb2 - sb * sb;
  if (varA < 1e-6 || varB < 1e-6) return -2;
  return (n * sab - sa * sb) / Math.sqrt(varA * varB);
}

function refineShift(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
  tx0: number,
  ty0: number,
  radius: number,
): { tx: number; ty: number; score: number } {
  const step = w * h > 8000 ? 2 : 1;
  let best = -3;
  let tx = tx0;
  let ty = ty0;
  const prefer = (score: number, ox: number, oy: number) => {
    const mag = Math.hypot(tx0 + ox, ty0 + oy);
    const bestMag = Math.hypot(tx, ty);
    if (score > best + 0.02) return true;
    if (score > best - 0.02 && mag + 0.75 < bestMag) return true;
    return false;
  };
  for (let oy = -radius; oy <= radius; oy++) {
    for (let ox = -radius; ox <= radius; ox++) {
      const score = nccAt(ref, src, w, h, tx0 + ox, ty0 + oy, sky, step);
      if (prefer(score, ox, oy)) {
        best = score;
        tx = tx0 + ox;
        ty = ty0 + oy;
      }
    }
  }
  const xm = nccAt(ref, src, w, h, tx - 1, ty, sky, step);
  const xp = nccAt(ref, src, w, h, tx + 1, ty, sky, step);
  const ym = nccAt(ref, src, w, h, tx, ty - 1, sky, step);
  const yp = nccAt(ref, src, w, h, tx, ty + 1, sky, step);
  return { tx: tx + parabola(xm, best, xp), ty: ty + parabola(ym, best, yp), score: best };
}

function parabola(ym: number, y0: number, yp: number): number {
  if (ym < -1 || yp < -1) return 0;
  const den = ym - 2 * y0 + yp;
  if (Math.abs(den) < 1e-6) return 0;
  const s = (0.5 * (ym - yp)) / den;
  return s < -0.6 ? -0.6 : s > 0.6 ? 0.6 : s;
}

function findShift(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
): { tx: number; ty: number; score: number } {
  const zero = nccAt(ref, src, w, h, 0, 0, sky, 2);
  if (Math.max(w, h) <= 110) {
    const hit = refineShift(ref, src, w, h, sky, 0, 0, 14);
    return hit.score > zero + 0.01 ? hit : { tx: 0, ty: 0, score: zero };
  }
  const scale = 110 / Math.max(w, h);
  const dw = Math.max(24, Math.round(w * scale));
  const dh = Math.max(24, Math.round(h * scale));
  const coarse = refineShift(
    boxDownGray(ref, w, h, dw, dh),
    boxDownGray(src, w, h, dw, dh),
    dw,
    dh,
    sky ? boxDownGray(sky, w, h, dw, dh) : null,
    0,
    0,
    14,
  );
  const fine = refineShift(
    ref,
    src,
    w,
    h,
    sky,
    Math.round(coarse.tx * (w / dw)),
    Math.round(coarse.ty * (h / dh)),
    4,
  );
  return fine.score > zero + 0.01 ? fine : { tx: 0, ty: 0, score: zero };
}

function applySky(src: Float32Array, sky: Float32Array | null, w: number, h: number): Float32Array {
  if (!sky) return src;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = sky[i]! > 0.55 ? 0 : src[i]!;
  return out;
}

function packWindow(src: Float32Array, w: number, h: number, n: number): Float64Array {
  const scale = n / Math.max(w, h);
  const dw = Math.max(8, Math.round(w * scale));
  const dh = Math.max(8, Math.round(h * scale));
  const small = boxDownGray(src, w, h, dw, dh);
  const out = new Float64Array(n * n);
  const ox = Math.floor((n - dw) / 2);
  const oy = Math.floor((n - dh) / 2);
  for (let y = 0; y < dh; y++) {
    const wy = 0.5 - 0.5 * Math.cos((2 * Math.PI * y) / Math.max(1, dh - 1));
    for (let x = 0; x < dw; x++) {
      const wx = 0.5 - 0.5 * Math.cos((2 * Math.PI * x) / Math.max(1, dw - 1));
      const v = small[y * dw + x]!;
      out[(y + oy) * n + (x + ox)] = Number.isFinite(v) ? v * wx * wy : 0;
    }
  }
  return out;
}

function fft1d(re: Float64Array, im: Float64Array, invert: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      const ti = im[i]!;
      re[i] = re[j]!;
      im[i] = im[j]!;
      re[j] = tr;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((2 * Math.PI) / len) * (invert ? -1 : 1);
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const a = i + j;
        const b = a + half;
        const vr = re[b]! * wRe - im[b]! * wIm;
        const vi = re[b]! * wIm + im[b]! * wRe;
        re[b] = re[a]! - vr;
        im[b] = im[a]! - vi;
        re[a] = re[a]! + vr;
        im[a] = im[a]! + vi;
        const next = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = next;
      }
    }
  }
  if (invert) {
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! / n;
      im[i] = im[i]! / n;
    }
  }
}

function fft2(re: Float64Array, im: Float64Array, n: number, invert: boolean) {
  const rowRe = new Float64Array(n);
  const rowIm = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    rowRe.set(re.subarray(y * n, y * n + n));
    rowIm.set(im.subarray(y * n, y * n + n));
    fft1d(rowRe, rowIm, invert);
    re.set(rowRe, y * n);
    im.set(rowIm, y * n);
  }
  const colRe = new Float64Array(n);
  const colIm = new Float64Array(n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      colRe[y] = re[y * n + x]!;
      colIm[y] = im[y * n + x]!;
    }
    fft1d(colRe, colIm, invert);
    for (let y = 0; y < n; y++) {
      re[y * n + x] = colRe[y]!;
      im[y * n + x] = colIm[y]!;
    }
  }
}

function phaseShift(ref: Float32Array, src: Float32Array, w: number, h: number): { tx: number; ty: number; score: number } {
  const n = 128;
  const A = packWindow(ref, w, h, n);
  const B = packWindow(src, w, h, n);
  const Ar = A;
  const Ai = new Float64Array(n * n);
  const Br = B;
  const Bi = new Float64Array(n * n);
  fft2(Ar, Ai, n, false);
  fft2(Br, Bi, n, false);
  const Rr = new Float64Array(n * n);
  const Ri = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const cr = Ar[i]! * Br[i]! + Ai[i]! * Bi[i]!;
    const ci = Ai[i]! * Br[i]! - Ar[i]! * Bi[i]!;
    const mag = Math.hypot(cr, ci) + 1e-8;
    Rr[i] = cr / mag;
    Ri[i] = ci / mag;
  }
  fft2(Rr, Ri, n, true);
  let peak = -1;
  let px = 0;
  let py = 0;
  let energy = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = Rr[y * n + x]!;
      energy += Math.abs(v);
      if (v > peak) {
        peak = v;
        px = x;
        py = y;
      }
    }
  }
  const xm = Rr[py * n + ((px - 1 + n) % n)]!;
  const xp = Rr[py * n + ((px + 1) % n)]!;
  const ym = Rr[((py - 1 + n) % n) * n + px]!;
  const yp = Rr[((py + 1) % n) * n + px]!;
  let ux = px + parabola(xm, peak, xp);
  let uy = py + parabola(ym, peak, yp);
  if (ux > n / 2) ux -= n;
  if (uy > n / 2) uy -= n;
  const scale = n / Math.max(w, h);
  return {
    tx: ux / scale,
    ty: uy / scale,
    score: energy > 0 ? peak / (energy / (n * n) + 1e-8) : 0,
  };
}

function searchPose(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
): Pose {
  const refM = applySky(ref, sky, w, h);
  const srcM = applySky(src, sky, w, h);
  let best: Pose = { angle: 0, tx: 0, ty: 0, score: -1 };
  const consider = (angle: number) => {
    const rot = angle === 0 ? srcM : warpGray(srcM, w, h, angle, 0, 0);
    const shift = phaseShift(refM, rot, w, h);
    if (shift.score > best.score) best = { angle, tx: shift.tx, ty: shift.ty, score: shift.score };
  };
  for (let deg = -3; deg <= 3.001; deg += 0.25) consider((deg * Math.PI) / 180);
  const center = (best.angle * 180) / Math.PI;
  for (let deg = center - 0.2; deg <= center + 0.201; deg += 0.05) consider((deg * Math.PI) / 180);
  return best;
}

function patchNcc(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  half: number,
  sky: Float32Array | null,
): { score: number; texture: number } {
  let n = 0;
  let sa = 0;
  let sb = 0;
  let sa2 = 0;
  let sb2 = 0;
  let sab = 0;
  const step = 2;
  for (let y = -half; y <= half; y += step) {
    const ry = cy + y;
    const sy = ry + dy;
    if (ry < 0 || sy < 0 || ry >= h || sy >= h) continue;
    for (let x = -half; x <= half; x += step) {
      const rx = cx + x;
      const sx = rx + dx;
      if (rx < 0 || sx < 0 || rx >= w || sx >= w) continue;
      if (sky && sky[ry * w + rx]! > 0.55) continue;
      const a = ref[ry * w + rx]!;
      const b = src[sy * w + sx]!;
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      sa += a;
      sb += b;
      sa2 += a * a;
      sb2 += b * b;
      sab += a * b;
      n++;
    }
  }
  if (n < 12) return { score: -2, texture: 0 };
  const varA = n * sa2 - sa * sa;
  const varB = n * sb2 - sb * sb;
  const texture = varA / (n * n);
  if (varA < 1e-4 || varB < 1e-4) return { score: -2, texture };
  return { score: (n * sab - sa * sb) / Math.sqrt(varA * varB), texture };
}

function matchGrid(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
  dx: Float32Array,
  dy: Float32Array,
  conf: Float32Array,
  cols: number,
  rows: number,
  radius: number,
  tile: number,
) {
  const half = tile >> 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const cx = Math.round(((c + 0.5) / cols) * (w - 1));
      const cy = Math.round(((r + 0.5) / rows) * (h - 1));
      const initX = Math.round(dx[i]!);
      const initY = Math.round(dy[i]!);
      let best = -3;
      let second = -3;
      let bx = 0;
      let by = 0;
      let texture = 0;
      for (let oy = -radius; oy <= radius; oy++) {
        for (let ox = -radius; ox <= radius; ox++) {
          const hit = patchNcc(ref, src, w, h, cx, cy, initX + ox, initY + oy, half, sky);
          texture = Math.max(texture, hit.texture);
          if (hit.score > best) {
            second = best;
            best = hit.score;
            bx = ox;
            by = oy;
          } else if (hit.score > second) second = hit.score;
        }
      }
      const sxm = patchNcc(ref, src, w, h, cx, cy, initX + bx - 1, initY + by, half, sky).score;
      const sxp = patchNcc(ref, src, w, h, cx, cy, initX + bx + 1, initY + by, half, sky).score;
      const sym = patchNcc(ref, src, w, h, cx, cy, initX + bx, initY + by - 1, half, sky).score;
      const syp = patchNcc(ref, src, w, h, cx, cy, initX + bx, initY + by + 1, half, sky).score;
      dx[i] = initX + bx + parabola(sxm, best, sxp);
      dy[i] = initY + by + parabola(sym, best, syp);
      const margin = best < -1 ? 0 : Math.max(0, best - Math.max(second, 0));
      conf[i] = texture < 1e-4 ? 0 : Math.max(0, Math.min(1, best)) * (0.35 + margin);
    }
  }
}

function smoothGrid(
  dx: Float32Array,
  dy: Float32Array,
  conf: Float32Array,
  cols: number,
  rows: number,
) {
  const ndx = new Float32Array(dx.length);
  const ndy = new Float32Array(dy.length);
  for (let iter = 0; iter < 4; iter++) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const self = conf[i]! + 0.08;
        let wx = dx[i]! * self * 3;
        let wy = dy[i]! * self * 3;
        let ww = self * 3;
        const nbs = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        for (const [dc, dr] of nbs) {
          const cc = c + dc!;
          const rr = r + dr!;
          if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const j = rr * cols + cc;
          const wgt = conf[j]! + 0.08;
          wx += dx[j]! * wgt;
          wy += dy[j]! * wgt;
          ww += wgt;
        }
        ndx[i] = wx / ww;
        ndy[i] = wy / ww;
      }
    }
    dx.set(ndx);
    dy.set(ndy);
  }
}

function estimateResidual(
  ref: Float32Array,
  aligned: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
  cols: number,
  rows: number,
): { dx: Float32Array; dy: Float32Array; conf: Float32Array } {
  const dw = Math.max(16, Math.round(w / 2));
  const dh = Math.max(16, Math.round(h / 2));
  const ccols = Math.max(4, Math.round(cols / 2));
  const crows = Math.max(3, Math.round(rows / 2));
  const cdx = new Float32Array(ccols * crows);
  const cdy = new Float32Array(ccols * crows);
  const cconf = new Float32Array(ccols * crows);
  matchGrid(
    boxDownGray(ref, w, h, dw, dh),
    boxDownGray(aligned, w, h, dw, dh),
    dw,
    dh,
    sky ? boxDownGray(sky, w, h, dw, dh) : null,
    cdx,
    cdy,
    cconf,
    ccols,
    crows,
    12,
    24,
  );
  const dx = new Float32Array(cols * rows);
  const dy = new Float32Array(cols * rows);
  const conf = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const gx = ((c + 0.5) / cols) * ccols - 0.5;
      const gy = ((r + 0.5) / rows) * crows - 0.5;
      const s = bilinearGrid(cdx, cdy, ccols, crows, gx, gy);
      const i = r * cols + c;
      dx[i] = s.dx * (w / dw);
      dy[i] = s.dy * (h / dh);
    }
  }
  matchGrid(ref, aligned, w, h, sky, dx, dy, conf, cols, rows, 3, 36);
  smoothGrid(dx, dy, conf, cols, rows);
  const cap = Math.max(w, h) * 0.08;
  for (let i = 0; i < dx.length; i++) {
    if (conf[i]! < 0.12) {
      dx[i] = 0;
      dy[i] = 0;
      continue;
    }
    if (dx[i]! > cap) dx[i] = cap;
    else if (dx[i]! < -cap) dx[i] = -cap;
    if (dy[i]! > cap) dy[i] = cap;
    else if (dy[i]! < -cap) dy[i] = -cap;
  }
  return { dx, dy, conf };
}

function radialWarp(
  src: Float32Array,
  w: number,
  h: number,
  angle: number,
  tx: number,
  ty: number,
  k: number,
): Float32Array {
  const out = new Float32Array(src.length);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const invW = 2 / w;
  const invH = 2 / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - tx - cx;
      const dy = y - ty - cy;
      const rx = cos * dx + sin * dy;
      const ry = -sin * dx + cos * dy;
      const f = 1 + k * ((rx * invW) ** 2 + (ry * invH) ** 2);
      const v = sampleGray(src, w, h, cx + rx * f, cy + ry * f);
      out[y * w + x] = v == null ? Number.NaN : v;
    }
  }
  return out;
}

/** Barrel / pincushion difference on top of the rigid pose. k = 0 if it does not help. */
function fitRadial(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
  pose: Pose,
): number {
  let bestK = 0;
  let best = meanScore(ref, warpGray(src, w, h, pose.angle, pose.tx, pose.ty), w, h, sky);
  const tryK = (k: number) => {
    const score = meanScore(ref, radialWarp(src, w, h, pose.angle, pose.tx, pose.ty, k), w, h, sky);
    if (score > best + 0.004) {
      best = score;
      bestK = k;
    }
  };
  for (let k = -0.16; k <= 0.28; k += 0.04) tryK(k);
  const center = bestK;
  for (let k = center - 0.03; k <= center + 0.031; k += 0.01) tryK(k);
  return bestK;
}

function meanScore(
  ref: Float32Array,
  src: Float32Array,
  w: number,
  h: number,
  sky: Float32Array | null,
): number {
  return nccAt(ref, src, w, h, 0, 0, sky, 2);
}

function warpResidual(
  src: Float32Array,
  w: number,
  h: number,
  dx: Float32Array,
  dy: Float32Array,
  cols: number,
  rows: number,
): Float32Array {
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = (x / w) * cols - 0.5;
      const gy = (y / h) * rows - 0.5;
      const s = bilinearGrid(dx, dy, cols, rows, gx, gy);
      const v = sampleGray(src, w, h, x + s.dx, y + s.dy);
      out[y * w + x] = v == null ? Number.NaN : v;
    }
  }
  return out;
}

export function alignSize(refW: number, refH: number): { dw: number; dh: number } {
  const scale = Math.min(1, ALIGN_LONG / Math.max(refW, refH));
  return {
    dw: Math.max(16, Math.round(refW * scale)),
    dh: Math.max(16, Math.round(refH * scale)),
  };
}

/**
 * Estimate a mapping from the reference frame onto `src`.
 * Wide-angle mode adds a smoothed mesh so barrel distortion and mild parallax
 * are absorbed instead of forcing one homography.
 */
export function estimateFlow(
  refRgb: Uint16Array,
  refW: number,
  refH: number,
  srcRgb: Uint16Array,
  srcW: number,
  srcH: number,
  opts: { mesh: boolean; sky: Float32Array | null; skyW: number; skyH: number },
): FlowField {
  const { dw, dh } = alignSize(refW, refH);
  const refG = edgeMag(downLinearGray(refRgb, refW, refH, dw, dh), dw, dh);
  const srcG = edgeMag(downLinearGray(srcRgb, srcW, srcH, dw, dh), dw, dh);
  const sky =
    opts.sky && opts.skyW > 0
      ? boxDownGray(opts.sky, opts.skyW, opts.skyH, dw, dh)
      : null;
  const pose = searchPose(refG, srcG, dw, dh, sky);
  const radialK = fitRadial(refG, srcG, dw, dh, sky, pose);
  const cols = opts.mesh ? 14 : 8;
  const rows = opts.mesh ? 10 : 6;
  const aligned = radialWarp(srcG, dw, dh, pose.angle, pose.tx, pose.ty, radialK);
  let residual: { dx: Float32Array; dy: Float32Array; conf: Float32Array } = {
    dx: new Float32Array(cols * rows),
    dy: new Float32Array(cols * rows),
    conf: new Float32Array(cols * rows).fill(pose.score > 0 ? pose.score : 0),
  };
  if (opts.mesh) {
    const trial = estimateResidual(refG, aligned, dw, dh, sky, cols, rows);
    const withMesh = warpResidual(aligned, dw, dh, trial.dx, trial.dy, cols, rows);
    const before = meanScore(refG, aligned, dw, dh, sky);
    const after = meanScore(refG, withMesh, dw, dh, sky);
    if (after >= before - 0.005) residual = trial;
  }
  const cos = Math.cos(pose.angle);
  const sin = Math.sin(pose.angle);
  const cx = (dw - 1) / 2;
  const cy = (dh - 1) / 2;
  const invW = 2 / dw;
  const invH = 2 / dh;
  const dx = new Float32Array(cols * rows);
  const dy = new Float32Array(cols * rows);
  let confSum = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = ((c + 0.5) / cols) * dw;
      const y = ((r + 0.5) / rows) * dh;
      const ax = x + residual.dx[i]!;
      const ay = y + residual.dy[i]!;
      const ddx = ax - pose.tx - cx;
      const ddy = ay - pose.ty - cy;
      const rx = cos * ddx + sin * ddy;
      const ry = -sin * ddx + cos * ddy;
      const f = 1 + radialK * ((rx * invW) ** 2 + (ry * invH) ** 2);
      dx[i] = cx + rx * f - x;
      dy[i] = cy + ry * f - y;
      confSum += residual.conf[i]!;
    }
  }
  return {
    cols,
    rows,
    dx,
    dy,
    dw,
    dh,
    confidence: Math.max(0, Math.min(1, confSum / (cols * rows))),
    identity: false,
  };
}
