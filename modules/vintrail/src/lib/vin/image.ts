import type { Rgb16 } from "@/lib/vin/types";

export type Luma = { w: number; h: number; d: Float32Array };

export function coverTo(src: Rgb16, dw: number, dh: number): Rgb16 {
  if (src.width === dw && src.height === dh) return src;
  const out = new Uint16Array(dw * dh * 3);
  const scale = Math.max(dw / src.width, dh / src.height);
  const sw = dw / scale;
  const sh = dh / scale;
  const ox = (src.width - sw) / 2;
  const oy = (src.height - sh) / 2;
  const xScale = sw / dw;
  const yScale = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy0 = oy + y * yScale;
    const sy1 = oy + (y + 1) * yScale;
    let iy0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy0)));
    let iy1 = Math.ceil(sy1);
    if (iy1 <= iy0) iy1 = iy0 + 1;
    iy1 = Math.max(iy0 + 1, Math.min(src.height, iy1));
    for (let x = 0; x < dw; x++) {
      const sx0 = ox + x * xScale;
      const sx1 = ox + (x + 1) * xScale;
      let ix0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx0)));
      let ix1 = Math.ceil(sx1);
      if (ix1 <= ix0) ix1 = ix0 + 1;
      ix1 = Math.max(ix0 + 1, Math.min(src.width, ix1));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = iy0; yy < iy1; yy++) {
        for (let xx = ix0; xx < ix1; xx++) {
          const i = (yy * src.width + xx) * 3;
          r += src.data[i];
          g += src.data[i + 1];
          b += src.data[i + 2];
          n++;
        }
      }
      const o = (y * dw + x) * 3;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
    }
  }
  return { width: dw, height: dh, data: out };
}

export function fitLongEdge(src: Rgb16, longEdge: number): Rgb16 {
  const edge = Math.max(src.width, src.height);
  if (!longEdge || edge <= longEdge) return src;
  const s = longEdge / edge;
  const w = Math.max(1, Math.round(src.width * s));
  const h = Math.max(1, Math.round(src.height * s));
  return coverTo(src, w, h);
}

export function makeLuma(rgb: Uint16Array, w: number, h: number, workW: number): Luma {
  const tw = Math.max(32, Math.min(w, workW));
  const th = Math.max(1, Math.round(h * (tw / w)));
  const d = new Float32Array(tw * th);
  const scaleX = w / tw;
  const scaleY = h / th;
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor(y * scaleY);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) * scaleY)));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor(x * scaleX);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor((x + 1) * scaleX)));
      let s = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx < x1; xx++) {
          const i = (row + xx) * 3;
          s += rgb[i] * 0.2126 + rgb[i + 1] * 0.7152 + rgb[i + 2] * 0.0722;
          n++;
        }
      }
      d[y * tw + x] = s / n / 65535;
    }
  }
  return { w: tw, h: th, d };
}

export function landscapeMask(luma: Luma): Uint8Array {
  const { w, h, d } = luma;
  const mask = new Uint8Array(w * h);
  const rad = 2;
  const stride = w + 1;
  const ii = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += d[y * w + x];
      ii[(y + 1) * stride + (x + 1)] = ii[y * stride + (x + 1)] + row;
    }
  }
  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    ii[y1 * stride + x1] - ii[y0 * stride + x1] - ii[y1 * stride + x0] + ii[y0 * stride + x0];
  let land = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - rad);
      const y0 = Math.max(0, y - rad);
      const x1 = Math.min(w, x + rad + 1);
      const y1 = Math.min(h, y + rad + 1);
      const area = (x1 - x0) * (y1 - y0);
      const mean = rect(x0, y0, x1, y1) / area;
      const v = d[y * w + x];
      let darker = 0;
      let seen = 0;
      for (let yy = y0; yy < y1; yy += 1) {
        for (let xx = x0; xx < x1; xx += 1) {
          if (xx === x && yy === y) continue;
          seen++;
          if (d[yy * w + xx] < v * 0.55) darker++;
        }
      }
      const star = seen > 0 && v > 0.18 && v > mean + 0.1 && darker > seen * 0.72;
      let mn = v;
      let mx = v;
      const corners = [d[y0 * w + x0], d[(y1 - 1) * w + (x1 - 1)], d[y0 * w + (x1 - 1)], d[(y1 - 1) * w + x0]];
      for (const s of corners) {
        if (s < mn) mn = s;
        if (s > mx) mx = s;
      }
      const sky = mx - mn < 0.02 && v < 0.22;
      if (!star && !sky) {
        mask[y * w + x] = 1;
        land++;
      }
    }
  }
  if (land < w * h * 0.02) {
    for (let i = 0; i < mask.length; i++) mask[i] = d[i] < 0.85 ? 1 : 0;
  }
  return mask;
}

export function medianLuma(rgb: Uint16Array, w: number, h: number): number {
  const step = Math.max(1, Math.floor((w * h) / 4000));
  const arr: number[] = [];
  for (let p = 0; p < w * h; p += step) {
    const i = p * 3;
    arr.push(rgb[i] * 0.2126 + rgb[i + 1] * 0.7152 + rgb[i + 2] * 0.0722);
  }
  arr.sort((a, b) => a - b);
  return arr[arr.length >> 1] ?? 0;
}

export function scaleRgb(rgb: Uint16Array, gain: number) {
  if (Math.abs(gain - 1) < 0.03) return;
  for (let i = 0; i < rgb.length; i++) {
    const v = rgb[i] * gain;
    rgb[i] = v < 0 ? 0 : v > 65535 ? 65535 : v;
  }
}

export function suppressHotPixels(rgb: Uint16Array, w: number, h: number) {
  if (w < 3 || h < 3) return;
  const stride = w * 3;
  const offs = [-stride - 3, -stride, -stride + 3, -3, 3, stride - 3, stride, stride + 3];
  const neigh = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let pass = 0; pass < 2; pass++) {
    const fixes: number[] = [];
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = (row + x) * 3;
        const r = rgb[i];
        const g = rgb[i + 1];
        const b = rgb[i + 2];
        if (r < 1400 && g < 1400 && b < 1400) continue;
        let rMax = 0;
        let gMax = 0;
        let bMax = 0;
        for (let k = 0; k < 8; k++) {
          const j = i + offs[k];
          const rv = rgb[j];
          const gv = rgb[j + 1];
          const bv = rgb[j + 2];
          if (rv > rMax) rMax = rv;
          if (gv > gMax) gMax = gv;
          if (bv > bMax) bMax = bv;
        }
        const dr = r - rMax;
        const dg = g - gMax;
        const db = b - bMax;
        if (dr < 1400 && dg < 1400 && db < 1400) continue;
        const kill = (c: number, delta: number, otherA: number, otherB: number) => {
          if (delta < 1400) return;
          if (delta < otherA * 1.7 + 600 || delta < otherB * 1.7 + 600) return;
          let similar = 0;
          for (let k = 0; k < 8; k++) {
            neigh[k] = rgb[i + offs[k] + c];
            if (neigh[k] > rgb[i + c] - delta * 0.55) similar++;
          }
          if (similar > 1) return;
          neigh.sort((a, b) => a - b);
          fixes.push(i + c, (neigh[3] + neigh[4]) >> 1);
        };
        kill(0, dr, dg, db);
        kill(1, dg, dr, db);
        kill(2, db, dr, dg);
      }
    }
    for (let k = 0; k < fixes.length; k += 2) rgb[fixes[k]] = fixes[k + 1];
    if (!fixes.length) break;
  }
}

export function streakMaskFromLuma(luma: Luma): Uint8Array | null {
  const { w, h, d } = luma;
  const bright = new Uint8Array(w * h);
  const rad = 4;
  for (let y = rad; y < h - rad; y++) {
    for (let x = rad; x < w - rad; x++) {
      const v = d[y * w + x];
      if (v < 0.12) continue;
      const samples = [
        d[(y - rad) * w + x],
        d[(y + rad) * w + x],
        d[y * w + x - rad],
        d[y * w + x + rad],
        d[(y - rad) * w + x - rad],
        d[(y - rad) * w + x + rad],
        d[(y + rad) * w + x - rad],
        d[(y + rad) * w + x + rad],
      ];
      let sum = 0;
      for (const s of samples) sum += s;
      if (v > sum / samples.length + 0.1) bright[y * w + x] = 1;
    }
  }
  const mask = new Uint8Array(w * h);
  const seen = new Uint8Array(w * h);
  const nbs = [-1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, -1, -1, 1, 1, 1];
  for (let start = 0; start < bright.length; start++) {
    if (!bright[start] || seen[start]) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      cells.push(i);
      const x = i % w;
      const y = (i / w) | 0;
      for (let k = 0; k < nbs.length; k += 2) {
        const nx = x + nbs[k];
        const ny = y + nbs[k + 1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!bright[j] || seen[j]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (cells.length < 8) continue;
    let mx = 0;
    let my = 0;
    for (const i of cells) {
      mx += i % w;
      my += (i / w) | 0;
    }
    mx /= cells.length;
    my /= cells.length;
    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (const i of cells) {
      const dx = (i % w) - mx;
      const dy = ((i / w) | 0) - my;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    const tr = cxx + cyy;
    const det = cxx * cyy - cxy * cxy;
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const major = tr / 2 + disc;
    const minor = Math.max(1e-3, tr / 2 - disc);
    if (major / minor < 8 || Math.sqrt(major) < 5) continue;
    let vx = Math.abs(cxy) < 1e-3 ? (cxx >= cyy ? 1 : 0) : cxy;
    let vy = Math.abs(cxy) < 1e-3 ? (cxx >= cyy ? 0 : 1) : major - cxx;
    const norm = Math.hypot(vx, vy) || 1;
    vx /= norm;
    vy /= norm;
    const px = -vy;
    const py = vx;
    let sided = 0;
    for (const i of cells) {
      const x = i % w;
      const y = (i / w) | 0;
      const v = d[i];
      for (const s of [-1, 1]) {
        const qx = Math.round(x + px * 3 * s);
        const qy = Math.round(y + py * 3 * s);
        if (qx >= 0 && qy >= 0 && qx < w && qy < h && d[qy * w + qx] > v * 0.62) sided++;
      }
    }
    if (sided / cells.length > 0.55) continue;
    for (const i of cells) mask[i] = 1;
  }
  const dil = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let yy = Math.max(0, y - 3); yy <= Math.min(h - 1, y + 3); yy++) {
        for (let xx = Math.max(0, x - 3); xx <= Math.min(w - 1, x + 3); xx++) dil[yy * w + xx] = 1;
      }
    }
  }
  let any = 0;
  for (let i = 0; i < dil.length; i++) any += dil[i];
  if (any < 10 || any > w * h * 0.06) return null;
  return dil;
}

export function blendMax(
  acc: Uint16Array,
  frame: Uint16Array,
  mask: Uint8Array | null,
  w: number,
  h: number,
  mw = 0,
  mh = 0,
) {
  if (!mask || !mw || !mh) {
    for (let i = 0; i < acc.length; i++) if (frame[i] > acc[i]) acc[i] = frame[i];
    return;
  }
  for (let y = 0; y < h; y++) {
    const my = Math.min(mh - 1, (y * mh / h) | 0);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const mx = Math.min(mw - 1, (x * mw / w) | 0);
      if (mask[my * mw + mx]) continue;
      const i = (row + x) * 3;
      if (frame[i] > acc[i]) acc[i] = frame[i];
      if (frame[i + 1] > acc[i + 1]) acc[i + 1] = frame[i + 1];
      if (frame[i + 2] > acc[i + 2]) acc[i + 2] = frame[i + 2];
    }
  }
}

export function blendMean(
  acc: Float32Array,
  frame: Uint16Array,
  nBefore: number,
  mask: Uint8Array | null,
  w: number,
  h: number,
  mw = 0,
  mh = 0,
) {
  const inv = 1 / (nBefore + 1);
  const keep = nBefore * inv;
  if (!mask || !mw || !mh) {
    for (let i = 0; i < acc.length; i++) acc[i] = acc[i] * keep + frame[i] * inv;
    return;
  }
  for (let y = 0; y < h; y++) {
    const my = Math.min(mh - 1, (y * mh / h) | 0);
    for (let x = 0; x < w; x++) {
      const mx = Math.min(mw - 1, (x * mw / w) | 0);
      if (mask[my * mw + mx]) continue;
      const i = (y * w + x) * 3;
      acc[i] = acc[i] * keep + frame[i] * inv;
      acc[i + 1] = acc[i + 1] * keep + frame[i + 1] * inv;
      acc[i + 2] = acc[i + 2] * keep + frame[i + 2] * inv;
    }
  }
}

export function floatToUint16(src: Float32Array): Uint16Array {
  const out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = Math.round(src[i]);
    out[i] = v < 0 ? 0 : v > 65535 ? 65535 : v;
  }
  return out;
}

export function cropBuffer(data: Uint16Array, w: number, h: number, l: number, t: number, r: number, b: number): Rgb16 {
  l = Math.max(0, l | 0);
  t = Math.max(0, t | 0);
  r = Math.max(0, r | 0);
  b = Math.max(0, b | 0);
  const dw = w - l - r;
  const dh = h - t - b;
  if (dw < 32 || dh < 32 || (l | t | r | b) === 0) return { width: w, height: h, data };
  const out = new Uint16Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const srcOff = ((y + t) * w + l) * 3;
    out.set(data.subarray(srcOff, srcOff + dw * 3), y * dw * 3);
  }
  return { width: dw, height: dh, data: out };
}

export function cropFloat(
  data: Float32Array,
  w: number,
  h: number,
  l: number,
  t: number,
  r: number,
  b: number,
): { data: Float32Array; width: number; height: number } {
  l = Math.max(0, l | 0);
  t = Math.max(0, t | 0);
  r = Math.max(0, r | 0);
  b = Math.max(0, b | 0);
  const dw = w - l - r;
  const dh = h - t - b;
  if (dw < 32 || dh < 32 || (l | t | r | b) === 0) return { width: w, height: h, data };
  const out = new Float32Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const srcOff = ((y + t) * w + l) * 3;
    out.set(data.subarray(srcOff, srcOff + dw * 3), y * dw * 3);
  }
  return { width: dw, height: dh, data: out };
}
