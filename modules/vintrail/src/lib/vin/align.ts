import type { AlignMode } from "@/lib/vin/types";
import type { Luma } from "@/lib/vin/image";

export type AlignKind = "keep" | "warp" | "drop";

export type AlignModel = {
  kind: AlignKind;
  angle: number;
  sx: number;
  sy: number;
  cols: number;
  rows: number;
  grid: Float32Array | null;
  workW: number;
  workH: number;
};

const EMPTY: AlignModel = {
  kind: "drop",
  angle: 0,
  sx: 0,
  sy: 0,
  cols: 0,
  rows: 0,
  grid: null,
  workW: 0,
  workH: 0,
};

function bilinear(d: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const i00 = y0 * w + x0;
  const i10 = y0 * w + x1;
  const i01 = y1 * w + x0;
  const i11 = y1 * w + x1;
  return d[i00] * (1 - tx) * (1 - ty) + d[i10] * tx * (1 - ty) + d[i01] * (1 - tx) * ty + d[i11] * tx * ty;
}

function buildIdx(mask: Uint8Array, w: number, h: number, stride: number): Int32Array {
  const tmp: number[] = [];
  const m = Math.max(1, stride);
  for (let y = m; y < h - m; y += m) {
    for (let x = m; x < w - m; x += m) {
      if (mask[y * w + x]) tmp.push(y * w + x);
    }
  }
  return Int32Array.from(tmp);
}

function ssdShift(ref: Float32Array, cur: Float32Array, w: number, h: number, idx: Int32Array, sx: number, sy: number): number {
  let sum = 0;
  let n = 0;
  const frac = sx !== (sx | 0) || sy !== (sy | 0);
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const x = i % w;
    const y = (i / w) | 0;
    const xs = x + sx;
    const ys = y + sy;
    if (xs < 0 || ys < 0 || xs > w - 1 || ys > h - 1) continue;
    const v = frac ? bilinear(cur, w, h, xs, ys) : cur[(ys | 0) * w + (xs | 0)];
    const d = ref[i] - v;
    sum += d * d;
    n++;
  }
  if (n < idx.length * 0.45) return Number.POSITIVE_INFINITY;
  return sum / n;
}

function ssdRot(
  ref: Float32Array,
  cur: Float32Array,
  w: number,
  h: number,
  idx: Int32Array,
  angle: number,
  sx: number,
  sy: number,
): number {
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  let sum = 0;
  let n = 0;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const x = i % w;
    const y = (i / w) | 0;
    const dx = x - cx;
    const dy = y - cy;
    const xs = cx + cos * dx - sin * dy + sx;
    const ys = cy + sin * dx + cos * dy + sy;
    if (xs < 0 || ys < 0 || xs > w - 1 || ys > h - 1) continue;
    const v = bilinear(cur, w, h, xs, ys);
    const dlt = ref[i] - v;
    sum += dlt * dlt;
    n++;
  }
  if (n < idx.length * 0.4) return Number.POSITIVE_INFINITY;
  return sum / n;
}

function searchShift(
  ref: Float32Array,
  cur: Float32Array,
  w: number,
  h: number,
  idx: Int32Array,
  range: number,
  step: number,
  hintX: number,
  hintY: number,
): { best: number; bx: number; by: number } {
  let best = Number.POSITIVE_INFINITY;
  let bx = hintX;
  let by = hintY;
  const steps = Math.max(1, Math.ceil(range / Math.max(1, step)));
  for (let iy = -steps; iy <= steps; iy++) {
    for (let ix = -steps; ix <= steps; ix++) {
      const y = hintY + iy * step;
      const x = hintX + ix * step;
      const s = ssdShift(ref, cur, w, h, idx, x, y);
      if (s < best) {
        best = s;
        bx = x;
        by = y;
      }
    }
  }
  return { best, bx, by };
}

function downLuma(src: Luma, targetW: number): Luma {
  const tw = Math.max(24, Math.min(src.w, targetW));
  const th = Math.max(1, Math.round(src.h * (tw / src.w)));
  if (tw === src.w && th === src.h) return src;
  const d = new Float32Array(tw * th);
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor((y * src.h) / th);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.h) / th));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor((x * src.w) / tw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.w) / tw));
      let s = 0;
      let n = 0;
      for (let yy = y0; yy < y1 && yy < src.h; yy++) {
        for (let xx = x0; xx < x1 && xx < src.w; xx++) {
          s += src.d[yy * src.w + xx];
          n++;
        }
      }
      d[y * tw + x] = n ? s / n : 0;
    }
  }
  return { w: tw, h: th, d };
}

function downMask(mask: Uint8Array, w: number, h: number, dw: number, dh: number): Uint8Array {
  const out = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(w - 1, Math.floor(((x + 0.5) * w) / dw));
      out[y * dw + x] = mask[sy * w + sx];
    }
  }
  return out;
}

function smoothGrid(grid: Float32Array, cols: number, rows: number): Float32Array {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(rows - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(cols - 1, x + 1); xx++) {
          const i = (yy * cols + xx) * 2;
          sx += grid[i];
          sy += grid[i + 1];
          n++;
        }
      }
      const i = (y * cols + x) * 2;
      out[i] = sx / n;
      out[i + 1] = sy / n;
    }
  }
  return out;
}

function structureOf(d: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const v = d[i] * 4 - d[i - 1] - d[i + 1] - d[i - w] - d[i + w];
      out[i] = v;
      sum += v;
      sum2 += v * v;
      n++;
    }
  }
  const mean = sum / Math.max(1, n);
  const variance = sum2 / Math.max(1, n) - mean * mean;
  const inv = 1 / Math.sqrt(Math.max(1e-8, variance));
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - mean) * inv;
  return out;
}

function completeGrid(raw: Float32Array, known: Uint8Array, cols: number, rows: number): Float32Array {
  const out = raw.slice();
  const ok = known.slice();
  for (let pass = 0; pass < cols + rows; pass++) {
    let changed = false;
    const next = out.slice();
    const nextOk = ok.slice();
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const cell = y * cols + x;
        if (ok[cell]) continue;
        let sx = 0;
        let sy = 0;
        let n = 0;
        const near = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        for (let k = 0; k < near.length; k++) {
          const xx = x + near[k][0];
          const yy = y + near[k][1];
          if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) continue;
          const j = yy * cols + xx;
          if (!ok[j]) continue;
          sx += out[j * 2];
          sy += out[j * 2 + 1];
          n++;
        }
        if (!n) continue;
        next[cell * 2] = sx / n;
        next[cell * 2 + 1] = sy / n;
        nextOk[cell] = 1;
        changed = true;
      }
    }
    out.set(next);
    ok.set(nextOk);
    if (!changed) break;
  }
  return out;
}
export function estimateAlign(
  ref: Luma,
  cur: Luma,
  mask: Uint8Array,
  mode: AlignMode,
  fullW: number,
  fullH: number,
): AlignModel {
  if (mode === "off" || ref.w !== cur.w || ref.h !== cur.h) return { ...EMPTY, kind: "keep" };
  const w = ref.w;
  const h = ref.h;
  const refS = structureOf(ref.d, w, h);
  const curS = structureOf(cur.d, w, h);
  const idx = buildIdx(mask, w, h, w >= 520 ? 3 : 2);
  if (idx.length < 40) return { ...EMPTY, kind: "drop", workW: w, workH: h };
  const range = Math.max(8, Math.min(48, Math.round(w * 0.14)));
  const coarse = searchShift(refS, curS, w, h, idx, range, 4, 0, 0);
  const fine = searchShift(refS, curS, w, h, idx, 3, 1, coarse.bx, coarse.by);
  const left = ssdShift(refS, curS, w, h, idx, fine.bx - 1, fine.by);
  const mid = fine.best;
  const right = ssdShift(refS, curS, w, h, idx, fine.bx + 1, fine.by);
  const up = ssdShift(refS, curS, w, h, idx, fine.bx, fine.by - 1);
  const down = ssdShift(refS, curS, w, h, idx, fine.bx, fine.by + 1);
  const denomX = left - 2 * mid + right;
  const denomY = up - 2 * mid + down;
  let bx = fine.bx + (Math.abs(denomX) > 1e-8 ? Math.max(-0.6, Math.min(0.6, (0.5 * (left - right)) / denomX)) : 0);
  let by = fine.by + (Math.abs(denomY) > 1e-8 ? Math.max(-0.6, Math.min(0.6, (0.5 * (up - down)) / denomY)) : 0);
  let angle = 0;
  let score = ssdShift(refS, curS, w, h, idx, bx, by);

  if (mode === "similarity" || mode === "distortion") {
    const small = downLuma(ref, 160);
    const smallCur = downLuma(cur, 160);
    const smallS = structureOf(small.d, small.w, small.h);
    const smallCurS = structureOf(smallCur.d, smallCur.w, smallCur.h);
    const smallMask = downMask(mask, w, h, small.w, small.h);
    const sidx = buildIdx(smallMask, small.w, small.h, 2);
    if (sidx.length >= 30) {
      const k = small.w / w;
      let bestA = 0;
      let bestS = Number.POSITIVE_INFINITY;
      let bsx = bx * k;
      let bsy = by * k;
      for (let a = -6; a <= 6.01; a += 1.5) {
        const hintX = bx * k;
        const hintY = by * k;
        for (let sy = hintY - 10; sy <= hintY + 10.1; sy += 2) {
          for (let sx = hintX - 10; sx <= hintX + 10.1; sx += 2) {
            const s = ssdRot(smallS, smallCurS, small.w, small.h, sidx, a, sx, sy);
            if (s < bestS) {
              bestS = s;
              bestA = a;
              bsx = sx;
              bsy = sy;
            }
          }
        }
      }
      const rotIdx = buildIdx(mask, w, h, w >= 520 ? 4 : 3);
      let bestFull = Number.POSITIVE_INFINITY;
      let fa = bestA;
      let fsx = bsx / k;
      let fsy = bsy / k;
      for (let a = bestA - 0.8; a <= bestA + 0.81; a += 0.4) {
        for (let sy = fsy - 2; sy <= fsy + 2.1; sy += 1) {
          for (let sx = fsx - 2; sx <= fsx + 2.1; sx += 1) {
            const s = ssdRot(refS, curS, w, h, rotIdx, a, sx, sy);
            if (s < bestFull) {
              bestFull = s;
              fa = a;
              fsx = sx;
              fsy = sy;
            }
          }
        }
      }
      if (bestFull < score) {
        angle = fa;
        bx = fsx;
        by = fsy;
        score = bestFull;
      }
    }
  }

  let grid: Float32Array | null = null;
  const cols = mode === "distortion" ? 8 : 6;
  const rows = mode === "distortion" ? 6 : 4;
  if (mode === "similarity" || mode === "distortion") {
    const raw = new Float32Array(cols * rows * 2);
    const known = new Uint8Array(cols * rows);
    const rad = (angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const local = mode === "distortion" ? 12 : 6;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const x0 = Math.floor((gx * w) / cols);
        const x1 = Math.floor(((gx + 1) * w) / cols);
        const y0 = Math.floor((gy * h) / rows);
        const y1 = Math.floor(((gy + 1) * h) / rows);
        const cell: number[] = [];
        const step = mode === "distortion" ? 2 : 3;
        for (let y = y0 + 1; y < y1; y += step) {
          for (let x = x0 + 1; x < x1; x += step) {
            if (mask[y * w + x]) cell.push(y * w + x);
            if (cell.length >= 90) break;
          }
          if (cell.length >= 90) break;
        }
        if (cell.length < 16) continue;
        const cidx = Int32Array.from(cell);
        const scoreAt = (dx: number, dy: number) => {
          let sum = 0;
          let n = 0;
          for (let k = 0; k < cidx.length; k++) {
            const i = cidx[k];
            const x = i % w;
            const y = (i / w) | 0;
            const ddx = x - cx;
            const ddy = y - cy;
            const xs = cx + cos * ddx - sin * ddy + bx + dx;
            const ys = cy + sin * ddx + cos * ddy + by + dy;
            if (xs < 0 || ys < 0 || xs > w - 1 || ys > h - 1) continue;
            const v = bilinear(curS, w, h, xs, ys);
            const dlt = refS[i] - v;
            sum += dlt * dlt;
            n++;
          }
          if (n < cidx.length * 0.4) return Number.POSITIVE_INFINITY;
          return sum / n;
        };
        let best = scoreAt(0, 0);
        let bdx = 0;
        let bdy = 0;
        for (let dy = -local; dy <= local; dy += 2) {
          for (let dx = -local; dx <= local; dx += 2) {
            const s = scoreAt(dx, dy);
            if (s < best) {
              best = s;
              bdx = dx;
              bdy = dy;
            }
          }
        }
        for (let dy = bdy - 1; dy <= bdy + 1; dy++) {
          for (let dx = bdx - 1; dx <= bdx + 1; dx++) {
            const s = scoreAt(dx, dy);
            if (s < best) {
              best = s;
              bdx = dx;
              bdy = dy;
            }
          }
        }
        const o = (gy * cols + gx) * 2;
        raw[o] = bdx;
        raw[o + 1] = bdy;
        known[gy * cols + gx] = 1;
      }
    }
    let measured = 0;
    for (let i = 0; i < known.length; i++) measured += known[i];
    if (measured >= 3) {
      grid = smoothGrid(completeGrid(raw, known, cols, rows), cols, rows);
      let gmax = 0;
      for (let i = 0; i < grid.length; i++) gmax = Math.max(gmax, Math.abs(grid[i]));
      if (gmax < 0.35 || gmax > w * 0.12) grid = null;
    }
  }

  if (grid) {
    const probe = buildIdx(mask, w, h, 4);
    const rad = (angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const scoreAt = (useGrid: boolean) => {
      let sum = 0;
      let n = 0;
      for (let k = 0; k < probe.length; k++) {
        const i = probe[k];
        const x = i % w;
        const y = (i / w) | 0;
        const ddx = x - cx;
        const ddy = y - cy;
        let xs = cx + cos * ddx - sin * ddy + bx;
        let ys = cy + sin * ddx + cos * ddy + by;
        if (useGrid) {
          const gx = (x / Math.max(1, w - 1)) * (cols - 1);
          const gy = (y / Math.max(1, h - 1)) * (rows - 1);
          const x0 = Math.max(0, Math.min(cols - 1, Math.floor(gx)));
          const y0 = Math.max(0, Math.min(rows - 1, Math.floor(gy)));
          const x1 = Math.min(cols - 1, x0 + 1);
          const y1 = Math.min(rows - 1, y0 + 1);
          const tx = gx - x0;
          const ty = gy - y0;
          const at = (px: number, py: number) => {
            const p = (py * cols + px) * 2;
            return [grid![p], grid![p + 1]];
          };
          const a = at(x0, y0);
          const b = at(x1, y0);
          const c = at(x0, y1);
          const d = at(x1, y1);
          xs += a[0] * (1 - tx) * (1 - ty) + b[0] * tx * (1 - ty) + c[0] * (1 - tx) * ty + d[0] * tx * ty;
          ys += a[1] * (1 - tx) * (1 - ty) + b[1] * tx * (1 - ty) + c[1] * (1 - tx) * ty + d[1] * tx * ty;
        }
        if (xs < 0 || ys < 0 || xs > w - 1 || ys > h - 1) continue;
        const dlt = refS[i] - bilinear(curS, w, h, xs, ys);
        sum += dlt * dlt;
        n++;
      }
      if (n < probe.length * 0.4) return Number.POSITIVE_INFINITY;
      return sum / Math.max(1, n);
    };
    const plain = scoreAt(false);
    const meshed = scoreAt(true);
    if (!(meshed < plain * 0.985)) grid = null;
  }

  const baseIdx = buildIdx(mask, w, h, w >= 520 ? 4 : 3);
  const base =
    Math.abs(angle) < 0.001
      ? ssdShift(refS, curS, w, h, baseIdx, 0, 0)
      : ssdRot(refS, curS, w, h, baseIdx, 0, 0, 0);
  const scale = fullW / w;
  const sx = bx * scale;
  const sy = by * scale;
  const modelBase = { angle, sx, sy, cols, rows, grid, workW: w, workH: h };
  const tooWild = !Number.isFinite(score) || Math.hypot(sx, sy) > fullW * 0.18 || Math.abs(angle) > 8;
  if (tooWild) return { ...EMPTY, ...modelBase, kind: "drop", grid: null, sx: 0, sy: 0, angle: 0 };
  const meaningful = Number.isFinite(base) && score < base * 0.997;
  let gmax = 0;
  if (grid) for (let i = 0; i < grid.length; i++) gmax = Math.max(gmax, Math.abs(grid[i]));
  if (!meaningful || (Math.hypot(sx, sy) < 0.7 && Math.abs(angle) < 0.12 && gmax < 0.4)) {
    return { ...modelBase, kind: "keep", grid: null, sx: 0, sy: 0, angle: 0 };
  }
  return { ...modelBase, kind: "warp" };
}

export function alignInset(model: AlignModel, w: number, h: number): { l: number; t: number; r: number; b: number } {
  if (model.kind !== "warp") return { l: 0, t: 0, r: 0, b: 0 };
  const ang = (Math.abs(model.angle) * Math.PI) / 180;
  const corner = Math.hypot(w, h) * 0.5 * ang;
  let g = 0;
  if (model.grid) {
    const sc = w / Math.max(1, model.workW);
    for (let i = 0; i < model.grid.length; i++) g = Math.max(g, Math.abs(model.grid[i]) * sc);
  }
  const cap = Math.round(Math.min(w, h) * 0.12);
  if (model.grid || Math.abs(model.angle) > 0.05) {
    const m = Math.min(cap, Math.ceil(Math.max(Math.abs(model.sx), Math.abs(model.sy)) + corner + g + 2));
    return { l: m, t: m, r: m, b: m };
  }
  return {
    l: model.sx < 0 ? Math.min(cap, Math.ceil(-model.sx)) : 0,
    r: model.sx > 0 ? Math.min(cap, Math.ceil(model.sx)) : 0,
    t: model.sy < 0 ? Math.min(cap, Math.ceil(-model.sy)) : 0,
    b: model.sy > 0 ? Math.min(cap, Math.ceil(model.sy)) : 0,
  };
}

function gridOffset(model: AlignModel, x: number, y: number, w: number, h: number): { dx: number; dy: number } {
  if (!model.grid || model.cols < 2 || model.rows < 2) return { dx: 0, dy: 0 };
  const gx = (x / Math.max(1, w - 1)) * (model.cols - 1);
  const gy = (y / Math.max(1, h - 1)) * (model.rows - 1);
  const x0 = Math.max(0, Math.min(model.cols - 1, Math.floor(gx)));
  const y0 = Math.max(0, Math.min(model.rows - 1, Math.floor(gy)));
  const x1 = Math.min(model.cols - 1, x0 + 1);
  const y1 = Math.min(model.rows - 1, y0 + 1);
  const tx = gx - x0;
  const ty = gy - y0;
  const at = (cx: number, cy: number) => {
    const i = (cy * model.cols + cx) * 2;
    return [model.grid![i], model.grid![i + 1]];
  };
  const a = at(x0, y0);
  const b = at(x1, y0);
  const c = at(x0, y1);
  const d = at(x1, y1);
  const sc = w / Math.max(1, model.workW);
  const dx = (a[0] * (1 - tx) * (1 - ty) + b[0] * tx * (1 - ty) + c[0] * (1 - tx) * ty + d[0] * tx * ty) * sc;
  const dy = (a[1] * (1 - tx) * (1 - ty) + b[1] * tx * (1 - ty) + c[1] * (1 - tx) * ty + d[1] * tx * ty) * sc;
  return { dx, dy };
}

export async function warpRgb(
  src: Uint16Array,
  w: number,
  h: number,
  model: AlignModel,
  shouldStop: () => boolean,
): Promise<Uint16Array> {
  const out = new Uint16Array(w * h * 3);
  const rad = (model.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const useGrid = !!model.grid;
  let mark = performance.now();
  for (let y = 0; y < h; y++) {
    if ((y & 31) === 0) {
      if (shouldStop()) throw new DOMException("取消", "AbortError");
      if (performance.now() - mark > 48) {
        await new Promise<void>((r) => setTimeout(r, 0));
        mark = performance.now();
        if (shouldStop()) throw new DOMException("取消", "AbortError");
      }
    }
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      let xs = cx + cos * dx - sin * dy + model.sx;
      let ys = cy + sin * dx + cos * dy + model.sy;
      if (useGrid) {
        const g = gridOffset(model, x, y, w, h);
        xs += g.dx;
        ys += g.dy;
      }
      const oi = (row + x) * 3;
      if (xs < 0 || ys < 0 || xs > w - 1 || ys > h - 1) continue;
      const x0 = Math.floor(xs);
      const y0 = Math.floor(ys);
      const x1 = Math.min(w - 1, x0 + 1);
      const y1 = Math.min(h - 1, y0 + 1);
      const tx = xs - x0;
      const ty = ys - y0;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const i00 = (y0 * w + x0) * 3;
      const i10 = (y0 * w + x1) * 3;
      const i01 = (y1 * w + x0) * 3;
      const i11 = (y1 * w + x1) * 3;
      out[oi] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      out[oi + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      out[oi + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
    }
  }
  return out;
}
