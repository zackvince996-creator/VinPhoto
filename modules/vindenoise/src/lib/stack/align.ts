/** Radix-2 complex FFT. `inverse` divides by n. Length must be a power of two. */
export function fft1d(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((Math.PI * 2) / len) * (inverse ? 1 : -1);
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j]!;
        const uIm = im[i + j]!;
        const vr = re[i + j + half]!;
        const vi = im[i + j + half]!;
        const vRe = vr * wRe - vi * wIm;
        const vIm = vr * wIm + vi * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i]! /= n;
      im[i]! /= n;
    }
  }
}

function fft2(re: Float32Array, im: Float32Array, w: number, h: number, inverse: boolean): void {
  const rowRe = new Float32Array(w);
  const rowIm = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    const off = y * w;
    rowRe.set(re.subarray(off, off + w));
    rowIm.set(im.subarray(off, off + w));
    fft1d(rowRe, rowIm, inverse);
    re.set(rowRe, off);
    im.set(rowIm, off);
  }
  const colRe = new Float32Array(h);
  const colIm = new Float32Array(h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      colRe[y] = re[y * w + x]!;
      colIm[y] = im[y * w + x]!;
    }
    fft1d(colRe, colIm, inverse);
    for (let y = 0; y < h; y++) {
      re[y * w + x] = colRe[y]!;
      im[y * w + x] = colIm[y]!;
    }
  }
}

export function nextPow2(value: number): number {
  let n = 1;
  while (n < value) n <<= 1;
  return n;
}

function parabolic(left: number, center: number, right: number): number {
  const denom = left - 2 * center + right;
  if (Math.abs(denom) < 1e-8) return 0;
  const delta = (0.5 * (left - right)) / denom;
  return delta > 0.5 ? 0.5 : delta < -0.5 ? -0.5 : delta;
}

export type PhaseShift = { dx: number; dy: number; psr: number };

/**
 * Translation that lines `moving` up with `reference`.
 * Sampler convention: read the moving frame at (x - dx, y - dy).
 * Peak-to-sidelobe ratio (`psr`) is the alignment confidence used by MOSSE-style trackers.
 * `maxShift` limits the search (handheld bursts are small). Inside that, a peak near the
 * origin wins when it is at least 55% of the strongest peak, so a repeating window or
 * tree does not lock onto the next copy.
 */
export function phaseShift(
  reference: Float32Array,
  moving: Float32Array,
  width: number,
  height: number,
  maxShift = Number.POSITIVE_INFINITY,
): PhaseShift {
  const W = nextPow2(width);
  const H = nextPow2(height);
  const n = W * H;
  const ar = new Float32Array(n);
  const ai = new Float32Array(n);
  const br = new Float32Array(n);
  const bi = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const hannY = 0.5 - 0.5 * Math.cos((2 * Math.PI * y) / Math.max(1, height - 1));
    for (let x = 0; x < width; x++) {
      const hann = hannY * (0.5 - 0.5 * Math.cos((2 * Math.PI * x) / Math.max(1, width - 1)));
      const i = y * width + x;
      const o = y * W + x;
      ar[o] = reference[i]! * hann;
      br[o] = moving[i]! * hann;
    }
  }
  fft2(ar, ai, W, H, false);
  fft2(br, bi, W, H, false);
  for (let i = 0; i < n; i++) {
    const re = ar[i]! * br[i]! + ai[i]! * bi[i]!;
    const im = ai[i]! * br[i]! - ar[i]! * bi[i]!;
    const mag = Math.hypot(re, im) || 1;
    ar[i] = re / mag;
    ai[i] = im / mag;
  }
  fft2(ar, ai, W, H, true);

  const span = Math.max(width, height);
  const hard = Number.isFinite(maxShift) ? maxShift : Math.hypot(W, H);
  const prefer = Number.isFinite(maxShift) ? Math.min(hard, Math.max(10, span * 0.035)) : hard;
  let best = -Infinity;
  let bestX = 0;
  let bestY = 0;
  let near = -Infinity;
  let nearX = 0;
  let nearY = 0;
  for (let y = 0; y < H; y++) {
    let dy = y;
    if (dy > H / 2) dy -= H;
    for (let x = 0; x < W; x++) {
      let dx = x;
      if (dx > W / 2) dx -= W;
      if (Math.hypot(dx, dy) > hard) continue;
      const v = ar[y * W + x]!;
      if (v > best) {
        best = v;
        bestX = x;
        bestY = y;
      }
      if (Math.hypot(dx, dy) <= prefer && v > near) {
        near = v;
        nearX = x;
        nearY = y;
      }
    }
  }
  let px = bestX;
  let py = bestY;
  let peak = best;
  if (near >= best * 0.55) {
    px = nearX;
    py = nearY;
    peak = near;
  }
  const left = ar[py * W + ((px - 1 + W) % W)]!;
  const right = ar[py * W + ((px + 1) % W)]!;
  const up = ar[((py - 1 + H) % H) * W + px]!;
  const down = ar[((py + 1) % H) * W + px]!;
  let fx = px + parabolic(left, peak, right);
  let fy = py + parabolic(up, peak, down);
  if (fx > W / 2) fx -= W;
  if (fy > H / 2) fy -= H;

  let sum = 0;
  let sum2 = 0;
  let count = 0;
  for (let y = 0; y < H; y++) {
    const wy = Math.min(Math.abs(y - py), H - Math.abs(y - py));
    for (let x = 0; x < W; x++) {
      const wx = Math.min(Math.abs(x - px), W - Math.abs(x - px));
      if (wx <= 4 && wy <= 4) continue;
      const v = ar[y * W + x]!;
      sum += v;
      sum2 += v * v;
      count++;
    }
  }
  const mean = count ? sum / count : 0;
  const variance = count ? sum2 / count - mean * mean : 0;
  const std = Math.sqrt(Math.max(0, variance));
  const psr = (peak - mean) / (std + 1e-6);
  return { dx: fx, dy: fy, psr };
}

function sampleGray(src: Float32Array, width: number, height: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  return (
    src[y0 * width + x0]! * (1 - fx) * (1 - fy) +
    src[y0 * width + x1]! * fx * (1 - fy) +
    src[y1 * width + x0]! * (1 - fx) * fy +
    src[y1 * width + x1]! * fx * fy
  );
}

function boxBlur(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const div = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    const row = y * width;
    for (let x = -radius; x <= radius; x++) sum += src[row + Math.min(width - 1, Math.max(0, x))]!;
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum / div;
      sum -= src[row + Math.min(width - 1, Math.max(0, x - radius))]!;
      sum += src[row + Math.min(width - 1, Math.max(0, x + radius + 1))]!;
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(height - 1, Math.max(0, y)) * width + x]!;
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / div;
      sum -= tmp[Math.min(height - 1, Math.max(0, y - radius)) * width + x]!;
      sum += tmp[Math.min(height - 1, Math.max(0, y + radius + 1)) * width + x]!;
    }
  }
  return out;
}

/** Content rotates counter-clockwise by `angle` radians. */
export function rotateGray(src: Float32Array, width: number, height: number, angle: number): Float32Array {
  if (Math.abs(angle) < 1e-6) return src;
  const out = new Float32Array(src.length);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const sx = cx + dx * cos + dy * sin;
      const sy = cy - dx * sin + dy * cos;
      out[y * width + x] = sampleGray(src, width, height, sx, sy);
    }
  }
  return out;
}

function highpass(src: Float32Array, width: number, height: number): Float32Array {
  const radius = Math.max(3, Math.round(Math.min(width, height) / 48));
  const blur = boxBlur(src, width, height, radius);
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i]! - blur[i]!;
  return out;
}

function crop(src: Float32Array, width: number, x0: number, y0: number, pw: number, ph: number): Float32Array {
  const out = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) out.set(src.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + pw), y * pw);
  return out;
}

type PatchHit = { x: number; y: number; dx: number; dy: number; psr: number };

function solve3(a: number[], b: number[]): [number, number, number] | null {
  const m = [
    [a[0]!, a[1]!, a[2]!, b[0]!],
    [a[3]!, a[4]!, a[5]!, b[1]!],
    [a[6]!, a[7]!, a[8]!, b[2]!],
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    const div = m[pivot]![col]!;
    if (Math.abs(div) < 1e-8) return null;
    const swap = m[col]!;
    m[col] = m[pivot]!;
    m[pivot] = swap;
    for (let c = col; c < 4; c++) m[col]![c] = m[col]![c]! / div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = m[row]![col]!;
      for (let c = col; c < 4; c++) m[row]![c] = m[row]![c]! - factor * m[col]![c]!;
    }
  }
  return [m[0]![3]!, m[1]![3]!, m[2]![3]!];
}

function fitSimilarity(
  patches: PatchHit[],
  width: number,
  height: number,
): { dx: number; dy: number; angle: number } | null {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  let rows = patches.filter((patch) => patch.psr >= 5.5);
  if (rows.length < 4) return null;
  const solve = (pts: PatchHit[]) => {
    let n = 0;
    let sgx = 0;
    let sgy = 0;
    let sq = 0;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (const patch of pts) {
      const gy = patch.y - cy;
      const gx = -(patch.x - cx);
      n += 1;
      sgx += gx;
      sgy += gy;
      sq += gx * gx + gy * gy;
      b0 += patch.dx;
      b1 += patch.dy;
      b2 += gy * patch.dx + gx * patch.dy;
    }
    if (sq < 16) return null;
    return solve3([n, 0, sgy, 0, n, sgx, sgy, sgx, sq], [b0, b1, b2]);
  };
  const residual = (patch: PatchHit, dx: number, dy: number, angle: number) => {
    const predX = dx + angle * (patch.y - cy);
    const predY = dy - angle * (patch.x - cx);
    return Math.hypot(patch.dx - predX, patch.dy - predY);
  };
  let solved = solve(rows);
  if (!solved) return null;
  const score = rows.map((patch) => residual(patch, solved![0], solved![1], solved![2]));
  score.sort((a, b) => a - b);
  const med = score[score.length >> 1] ?? 99;
  const limit = Math.max(1.35, med * 2.5);
  const kept = rows.filter((patch) => residual(patch, solved![0], solved![1], solved![2]) <= limit);
  if (kept.length >= 4 && kept.length < rows.length) {
    rows = kept;
    const again = solve(rows);
    if (again) solved = again;
  }
  const dx = solved[0];
  const dy = solved[1];
  const angle = solved[2];
  const left = rows.map((patch) => residual(patch, dx, dy, angle));
  left.sort((a, b) => a - b);
  const err = left[left.length >> 1] ?? 99;
  const confident = rows.reduce((sum, patch) => sum + patch.psr, 0) / rows.length;
  if (err > 1.35 || confident < 6 || Math.abs(angle) > (3.5 * Math.PI) / 180) return null;
  return { dx, dy, angle };
}

export type FrameAlign = { dx: number; dy: number; angle: number; psr: number };

/**
 * Translation plus a small rotation that lines `moving` up with `reference`.
 * Local phase correlation on a 3×3 grid is fit to a similarity (the same model
 * Hugin uses once it has point pairs). `angle` is radians, counter-clockwise,
 * of the moving frame's content.
 * Sampler: derotate by `angle`, then read at (x - dx, y - dy).
 */
export function alignMoving(
  reference: Float32Array,
  moving: Float32Array,
  width: number,
  height: number,
): FrameAlign {
  const ref = highpass(reference, width, height);
  const mov = highpass(moving, width, height);
  const span = Math.max(width, height);
  const maxShift = Math.max(18, span * 0.08);
  const base = phaseShift(ref, mov, width, height, maxShift);
  if (width < 72 || height < 72) return { dx: base.dx, dy: base.dy, angle: 0, psr: base.psr };
  const cols = 3;
  const rows = 3;
  const pw = Math.max(32, Math.round(width * 0.5));
  const ph = Math.max(32, Math.round(height * 0.5));
  const hits: PatchHit[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x0 = Math.round((i * (width - pw)) / (cols - 1));
      const y0 = Math.round((j * (height - ph)) / (rows - 1));
      const shift = phaseShift(crop(ref, width, x0, y0, pw, ph), crop(mov, width, x0, y0, pw, ph), pw, ph, maxShift);
      hits.push({ x: x0 + (pw - 1) / 2, y: y0 + (ph - 1) / 2, dx: shift.dx, dy: shift.dy, psr: shift.psr });
    }
  }
  const fit = fitSimilarity(hits, width, height);
  // Below ~0.12° the corner error is a couple of pixels and the fit is mostly noise.
  if (!fit || Math.abs(fit.angle) < (0.12 * Math.PI) / 180) return { dx: base.dx, dy: base.dy, angle: 0, psr: base.psr };
  const turned = rotateGray(mov, width, height, -fit.angle);
  const shift = phaseShift(ref, turned, width, height, maxShift);
  if (shift.psr < base.psr + 1.2) return { dx: base.dx, dy: base.dy, angle: 0, psr: base.psr };
  return { dx: shift.dx, dy: shift.dy, angle: fit.angle, psr: shift.psr };
}
