import { exposureRank, linearToSrgb } from "./color.ts";
import type { DecodedShot } from "./decode.ts";
import { sampleBicubic } from "./resample.ts";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function horizonAt(x: number, w: number, h: number): number {
  const u = x / w;
  return (
    h * 0.46 +
    Math.sin(u * Math.PI * 2.2) * h * 0.035 +
    Math.sin(u * Math.PI * 6.5) * h * 0.012
  );
}

function splat(
  buf: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  radius: number,
  r: number,
  g: number,
  b: number,
) {
  const x0 = Math.max(0, Math.floor(x - radius - 1));
  const x1 = Math.min(w - 1, Math.ceil(x + radius + 1));
  const y0 = Math.max(0, Math.floor(y - radius - 1));
  const y1 = Math.min(h - 1, Math.ceil(y + radius + 1));
  const r2 = radius * radius;
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const d2 = (xx - x) ** 2 + (yy - y) ** 2;
      if (d2 > r2) continue;
      const m = Math.exp(-d2 / (r2 * 0.45 + 0.2));
      const p = (yy * w + xx) * 3;
      buf[p] = Math.max(buf[p]!, r * m);
      buf[p + 1] = Math.max(buf[p + 1]!, g * m);
      buf[p + 2] = Math.max(buf[p + 2]!, b * m);
    }
  }
}

function renderScene(w: number, h: number, starAngle: number): Float32Array {
  const buf = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hz = horizonAt(x, w, h);
      const p = (y * w + x) * 3;
      if (y < hz) {
        const t = y / hz;
        buf[p] = 0.004 + t * 0.02;
        buf[p + 1] = 0.008 + t * 0.028;
        buf[p + 2] = 0.02 + t * 0.05;
      } else {
        const t = (y - hz) / (h - hz + 1);
        const ridge = Math.abs(Math.sin(x * 0.017) * Math.cos(y * 0.011));
        const rock = ((Math.sin(x * 0.21) + Math.sin(y * 0.17 + x * 0.05)) * 0.5 + 1) * 0.5;
        const shade = 0.018 + t * 0.05 + ridge * 0.04 + rock * 0.03;
        buf[p] = shade * 0.85;
        buf[p + 1] = shade * 0.78;
        buf[p + 2] = shade * 0.62;
        if (rock > 0.72 && t > 0.25 && t < 0.8) {
          buf[p] *= 0.45;
          buf[p + 1] *= 0.42;
          buf[p + 2] *= 0.4;
        }
      }
    }
  }

  const pivotX = w * 0.55;
  const pivotY = h * 0.16;
  const cos = Math.cos(starAngle);
  const sin = Math.sin(starAngle);
  const rand = mulberry32(11);
  for (let i = 0; i < 240; i++) {
    const sx = rand() * w;
    const sy = rand() * h * 0.5;
    const dx = sx - pivotX;
    const dy = sy - pivotY;
    const x = pivotX + dx * cos - dy * sin;
    const y = pivotY + dx * sin + dy * cos;
    if (y > horizonAt(x, w, h)) continue;
    const bright = rand();
    const radius = bright > 0.92 ? 2.4 : bright > 0.7 ? 1.5 : 0.9;
    const v = 0.35 + bright * 3.2;
    splat(buf, w, h, x, y, radius, v, v, v * 1.05);
  }

  const mdx = w * 0.78 - pivotX;
  const mdy = h * 0.14 - pivotY;
  splat(
    buf,
    w,
    h,
    pivotX + mdx * cos - mdy * sin,
    pivotY + mdx * sin + mdy * cos,
    18,
    1.6,
    1.55,
    1.35,
  );

  const cabinX = Math.round(w * 0.68);
  const cabinY = Math.round(horizonAt(cabinX, w, h) + h * 0.08);
  for (let y = cabinY; y < Math.min(h, cabinY + Math.round(h * 0.16)); y++) {
    for (let x = cabinX; x < Math.min(w, cabinX + Math.round(w * 0.09)); x++) {
      const p = (y * w + x) * 3;
      buf[p] = 0.03;
      buf[p + 1] = 0.025;
      buf[p + 2] = 0.02;
    }
  }
  const winX = cabinX + Math.round(w * 0.028);
  const winY = cabinY + Math.round(h * 0.03);
  for (let y = winY; y < winY + Math.round(h * 0.045); y++) {
    for (let x = winX; x < winX + Math.round(w * 0.028); x++) {
      const p = (y * w + x) * 3;
      buf[p] = 2.4;
      buf[p + 1] = 1.7;
      buf[p + 2] = 0.7;
    }
  }
  return buf;
}

function encodeExposure(linear: Float32Array, ev: number): Uint16Array {
  const gain = 2 ** ev;
  const out = new Uint16Array(linear.length);
  for (let i = 0; i < linear.length; i++) {
    const v = Math.min(1, Math.max(0, linear[i]! * gain));
    out[i] = Math.round(linearToSrgb(v) * 65535);
  }
  return out;
}

function cameraWarp(
  src: Uint16Array,
  w: number,
  h: number,
  angle: number,
  tx: number,
  ty: number,
  k: number,
): Uint16Array {
  const out = new Uint16Array(src.length);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const color = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - tx - cx;
      const dy = y - ty - cy;
      const rx = cos * dx + sin * dy;
      const ry = -sin * dx + cos * dy;
      const nx = rx / (w / 2);
      const ny = ry / (h / 2);
      const f = 1 + k * (nx * nx + ny * ny);
      const ok = sampleBicubic(src, w, h, cx + rx * f, cy + ry * f, color);
      const p = (y * w + x) * 3;
      if (!ok) continue;
      out[p] = Math.round(color[0]!);
      out[p + 1] = Math.round(color[1]!);
      out[p + 2] = Math.round(color[2]!);
    }
  }
  return out;
}

export type DemoShot = DecodedShot & { name: string };

export function buildDemoShots(): DemoShot[] {
  const w = 960;
  const h = 640;
  const specs = [
    {
      name: "示例 · 暗部",
      ev: -2,
      iso: 1600,
      shutter: 8,
      fnumber: 2.8,
      angle: 0,
      tx: 0,
      ty: 0,
      k: 0,
      star: 0,
    },
    {
      name: "示例 · 中间",
      ev: 0,
      iso: 800,
      shutter: 2,
      fnumber: 2.8,
      angle: (0.9 * Math.PI) / 180,
      tx: 6,
      ty: -4,
      k: 0.07,
      star: (1.6 * Math.PI) / 180,
    },
    {
      name: "示例 · 高光",
      ev: 2,
      iso: 400,
      shutter: 0.5,
      fnumber: 2.8,
      angle: (-0.7 * Math.PI) / 180,
      tx: -5,
      ty: 3,
      k: -0.045,
      star: (-1.3 * Math.PI) / 180,
    },
  ];
  return specs.map((spec) => {
    const linear = renderScene(w, h, spec.star);
    const encoded = encodeExposure(linear, spec.ev);
    const rgb =
      spec.angle === 0 && spec.tx === 0 && spec.ty === 0 && spec.k === 0
        ? encoded
        : cameraWarp(encoded, w, h, spec.angle, spec.tx, spec.ty, spec.k);
    return {
      name: spec.name,
      rgb,
      width: w,
      height: h,
      kind: "jpeg" as const,
      kindLabel: "示例",
      camera: "VinHDR 示例",
      shutter: spec.shutter,
      iso: spec.iso,
      fnumber: spec.fnumber,
      ev: exposureRank(spec.iso, spec.shutter, spec.fnumber),
      meanLuma: spec.ev < 0 ? 0.08 : spec.ev > 0 ? 0.42 : 0.18,
    };
  });
}
