import { luma709 } from "./color.ts";

export type SkyMask = {
  mask: Float32Array;
  coverage: number;
};

function smoothstep(e0: number, e1: number, x: number): number {
  const t = e0 === e1 ? (x < e0 ? 0 : 1) : Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function median3(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(src.length);
  const win = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let ky = -1; ky <= 1; ky++) {
        const yy = y + ky < 0 ? 0 : y + ky >= h ? h - 1 : y + ky;
        for (let kx = -1; kx <= 1; kx++) {
          const xx = x + kx < 0 ? 0 : x + kx >= w ? w - 1 : x + kx;
          win[n++] = src[yy * w + xx]!;
        }
      }
      for (let i = 1; i < n; i++) {
        const v = win[i]!;
        let j = i - 1;
        while (j >= 0 && win[j]! > v) {
          win[j + 1] = win[j]!;
          j--;
        }
        win[j + 1] = v;
      }
      out[y * w + x] = win[4]!;
    }
  }
  return out;
}

function gradientMag(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(src.length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx = src[y * w + x + 1]! - src[y * w + x - 1]!;
      const gy = src[(y + 1) * w + x]! - src[(y - 1) * w + x]!;
      out[y * w + x] = Math.hypot(gx, gy);
    }
  }
  return out;
}

/**
 * Sky = 1, ground = 0, feathered.
 * Grows from sky-like pixels instead of filling everything above a horizon,
 * so a beam or post that sticks into the sky stays out of the mask.
 */
export function segmentSky(
  rgb: Uint16Array,
  w: number,
  h: number,
  opts: { night: boolean; bias: number; feather: number },
): SkyMask {
  const luma = new Float32Array(w * h);
  const blue = new Float32Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 3) {
    const r = rgb[p]! / 65535;
    const g = rgb[p + 1]! / 65535;
    const b = rgb[p + 2]! / 65535;
    luma[i] = luma709(r, g, b);
    blue[i] = b - Math.max(r, g * 0.85);
  }
  const base = opts.night ? median3(luma, w, h) : luma;
  const mag = gradientMag(base, w, h);
  let magSum = 0;
  for (let i = 0; i < mag.length; i++) magSum += mag[i]!;
  const magScale = magSum / Math.max(1, mag.length) + 1e-4;
  const score = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const upper = 1 - smoothstep(0.2, 0.98, y / h);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const smooth = 1 - smoothstep(0.45, 2.2, mag[i]! / magScale);
      if (base[i]! > 0.16) {
        score[i] = 0;
        continue;
      }
      if (opts.night) {
        const darkness = 1 - smoothstep(0.02, 0.12, base[i]!);
        const blueScore = smoothstep(0, 0.08, blue[i]!);
        const skyLike = Math.max(darkness, blueScore * 0.75);
        score[i] = (0.35 + 0.65 * upper) * (0.25 + 0.75 * smooth) * skyLike;
      } else {
        const blueScore = smoothstep(0.01, 0.12, blue[i]!);
        score[i] = upper * (0.3 + 0.7 * blueScore) * (0.25 + 0.75 * smooth);
      }
    }
  }

  const skyBin = new Uint8Array(w * h);
  const qx = new Int32Array(w * h);
  const qy = new Int32Array(w * h);
  let qt = 0;
  const seedRows = Math.max(1, Math.round(h * 0.28));
  for (let y = 0; y < seedRows; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (score[i]! < 0.38) continue;
      skyBin[i] = 1;
      qx[qt] = x;
      qy[qt] = y;
      qt++;
    }
  }
  let qh = 0;
  const nbs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  while (qh < qt) {
    const x = qx[qh]!;
    const y = qy[qh]!;
    qh++;
    for (const [dx, dy] of nbs) {
      const xx = x + dx!;
      const yy = y + dy!;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (skyBin[j]) continue;
      if (score[j]! < 0.22) continue;
      if (base[j]! > 0.14) continue;
      if (mag[j]! / magScale > 1.35 && score[j]! < 0.5) continue;
      skyBin[j] = 1;
      qx[qt] = xx;
      qy[qt] = yy;
      qt++;
    }
  }

  // Close pinholes left by stars. A solid beam has no sky inside it, so it stays out.
  for (let pass = 0; pass < 2; pass++) {
    const add: number[] = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (skyBin[i] || base[i]! > 0.32) continue;
        const around =
          skyBin[i - 1]! + skyBin[i + 1]! + skyBin[i - w]! + skyBin[i + w]!;
        if (around >= 3) add.push(i);
      }
    }
    for (const i of add) skyBin[i] = 1;
  }

  const feather = Math.max(1, opts.feather);
  const mask = new Float32Array(w * h);
  let skyPx = 0;
  const rad = Math.min(12, feather);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let near = rad + 1;
      const y0 = Math.max(0, y - rad);
      const y1 = Math.min(h - 1, y + rad);
      const x0 = Math.max(0, x - rad);
      const x1 = Math.min(w - 1, x + rad);
      if (skyBin[i]) {
        for (let yy = y0; yy <= y1 && near > 1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            if (skyBin[yy * w + xx]) continue;
            const d = Math.max(Math.abs(xx - x), Math.abs(yy - y));
            if (d < near) near = d;
          }
        }
        mask[i] = near > rad ? 1 : near / rad;
      } else {
        for (let yy = y0; yy <= y1 && near > 1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            if (!skyBin[yy * w + xx]) continue;
            const d = Math.max(Math.abs(xx - x), Math.abs(yy - y));
            if (d < near) near = d;
          }
        }
        mask[i] = near > rad ? 0 : (1 - near / rad) * 0.65;
      }
      skyPx += mask[i]!;
    }
  }
  return { mask, coverage: skyPx / (w * h) };
}
