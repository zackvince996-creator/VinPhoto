import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { estimateFlow } from "./align.ts";
import { renderHdr } from "./fuse.ts";
import { sampleBicubic } from "./resample.ts";
import { sampleMapped } from "./flow.ts";
import { segmentSky } from "./sky.ts";
import { decodeTiff, encodeTiff } from "./tiff.ts";
import { classify } from "./decode.ts";

function pattern(w: number, h: number): Uint16Array {
  const rgb = new Uint16Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      if (y < h * 0.42) {
        const v = 1800 + y * 6;
        rgb[p] = v;
        rgb[p + 1] = v + 500;
        rgb[p + 2] = v + 1600;
        continue;
      }
      let v = 14000 + Math.sin(x / 7) * Math.cos(y / 9) * 5000;
      const shapes: [number, number, number][] = [
        [0.3, 0.7, 0.07],
        [0.55, 0.62, 0.045],
        [0.75, 0.82, 0.08],
        [0.42, 0.88, 0.035],
      ];
      for (const [sx, sy, r] of shapes) {
        if ((x / w - sx) ** 2 + (y / h - sy) ** 2 < r * r) v = 50000;
      }
      const value = Math.max(0, Math.min(65535, v));
      rgb[p] = value;
      rgb[p + 1] = value * 0.78;
      rgb[p + 2] = value * 0.5;
    }
  }
  return rgb;
}

function distort(src: Uint16Array, w: number, h: number): Uint16Array {
  const out = new Uint16Array(src.length);
  const angle = (1.1 * Math.PI) / 180;
  const tx = 6;
  const ty = -3;
  const k = 0.08;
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
      out[p] = color[0]!;
      out[p + 1] = color[1]!;
      out[p + 2] = color[2]!;
    }
  }
  return out;
}

function maeLower(a: Uint16Array, b: Uint16Array, w: number, h: number): number {
  let s = 0;
  let n = 0;
  const y0 = Math.floor(h * 0.55);
  for (let y = y0; y < h - 2; y++) {
    for (let x = 8; x < w - 8; x++) {
      const p = (y * w + x) * 3;
      s += Math.abs(a[p]! - b[p]!) + Math.abs(a[p + 1]! - b[p + 1]!) + Math.abs(a[p + 2]! - b[p + 2]!);
      n += 3;
    }
  }
  return s / n / 65535;
}

describe("hdr pipeline", () => {
  it("aligns wide-angle distortion on the ground", () => {
    const w = 360;
    const h = 240;
    const ref = pattern(w, h);
    const src = distort(ref, w, h);
    const before = maeLower(ref, src, w, h);
    const sky = segmentSky(ref, w, h, { night: true, bias: 0, feather: 6 });
    const flow = estimateFlow(ref, w, h, src, w, h, {
      mesh: true,
      sky: sky.mask,
      skyW: w,
      skyH: h,
    });
    const warped = new Uint16Array(ref.length);
    const color = [0, 0, 0];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ok = sampleMapped(src, w, h, flow, x, y, w, h, color);
        const p = (y * w + x) * 3;
        if (!ok) continue;
        warped[p] = Math.round(color[0]!);
        warped[p + 1] = Math.round(color[1]!);
        warped[p + 2] = Math.round(color[2]!);
      }
    }
    const after = maeLower(ref, warped, w, h);
    assert.ok(before > 0.02, `unaligned error too small: ${before}`);
    assert.ok(after < before * 0.5, `alignment did not help: before ${before} after ${after}`);
    assert.ok(after < 0.04, `residual error too high: ${after}`);
  });

  it("segments night sky without swallowing a bright beam", () => {
    const w = 160;
    const h = 100;
    const rgb = pattern(w, h);
    const sky = segmentSky(rgb, w, h, { night: true, bias: 0, feather: 2 });
    assert.ok(sky.coverage > 0.15 && sky.coverage < 0.75, `coverage ${sky.coverage}`);
    assert.ok(sky.mask[2 * w + 10]! > 0.8);
    assert.ok(sky.mask[(h - 4) * w + 10]! < 0.2);

    const beam = new Uint16Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 3;
        let v = y < 70 ? 2800 : 16000;
        if (y > 18 && y < 32 && x > 20 && x < 140) v = 46000;
        beam[p] = v;
        beam[p + 1] = v * 0.9;
        beam[p + 2] = v * 0.7;
      }
    }
    const cut = segmentSky(beam, w, h, { night: true, bias: 0, feather: 2 });
    assert.ok(cut.mask[8 * w + 8]! > 0.75, "open sky should stay selected");
    assert.ok(cut.mask[24 * w + 80]! < 0.25, `beam was marked as sky: ${cut.mask[24 * w + 80]}`);
  });

  it("keeps the reference dimensions", () => {
    const a = pattern(80, 48);
    const b = pattern(80, 48);
    for (let i = 0; i < b.length; i++) b[i] = Math.min(65535, (b[i]! * 0.45) | 0);
    const out = renderHdr(
      [
        { rgb: a, width: 80, height: 48 },
        { rgb: b, width: 80, height: 48 },
      ],
      {
        refIndex: 0,
        skyIndex: 0,
        starry: false,
        horizonBias: 0,
        feather: 8,
        align: false,
        mesh: false,
        deghost: false,
      },
    );
    assert.equal(out.width, 80);
    assert.equal(out.height, 48);
    assert.equal(out.rgb.length, 80 * 48 * 3);
  });

  it("replaces a clipped patch with the frame that still has detail", () => {
    const w = 96;
    const h = 64;
    const good = pattern(w, h);
    const blown = new Uint16Array(good);
    const paint = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = (y * w + x) * 3;
          blown[p] = 65535;
          blown[p + 1] = 65535;
          blown[p + 2] = 65535;
        }
      }
    };
    paint(28, 40, 68, 58);
    paint(4, 0, 40, 22);
    const out = renderHdr(
      [
        { rgb: blown, width: w, height: h },
        { rgb: good, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 0,
        starry: true,
        horizonBias: 0,
        feather: 4,
        align: false,
        mesh: false,
        deghost: true,
      },
    );
    const score = (x0: number, y0: number, x1: number, y1: number) => {
      let errGood = 0;
      let errWhite = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = (y * w + x) * 3;
          errGood +=
            Math.abs(out.rgb[p]! - good[p]!) +
            Math.abs(out.rgb[p + 1]! - good[p + 1]!) +
            Math.abs(out.rgb[p + 2]! - good[p + 2]!);
          errWhite +=
            Math.abs(out.rgb[p]! - 65535) + Math.abs(out.rgb[p + 1]! - 65535) + Math.abs(out.rgb[p + 2]! - 65535);
          n += 3;
        }
      }
      return { good: errGood / n / 65535, white: errWhite / n / 65535 };
    };
    const ground = score(32, 44, 64, 54);
    const sky = score(12, 6, 28, 14);
    assert.ok(ground.good < 0.03, `ground still far from the detailed frame: ${ground.good}`);
    assert.ok(ground.white > 0.2, `ground still looks clipped: ${ground.white}`);
    assert.ok(sky.good < 0.03, `sky still far from the detailed frame: ${sky.good}`);
    assert.ok(sky.white > 0.2, `sky still looks clipped: ${sky.white}`);
  });

  it("recovers texture from a frame that is only nearly clipped", () => {
    const w = 48;
    const h = 32;
    const detail = new Uint16Array(w * h * 3);
    const hot = new Uint16Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const p = i * 3;
      const v = 16000 + (i % 17) * 900;
      detail[p] = v;
      detail[p + 1] = v * 0.8;
      detail[p + 2] = v * 0.55;
      hot[p] = 62000;
      hot[p + 1] = 61000;
      hot[p + 2] = 60000;
    }
    const out = renderHdr(
      [
        { rgb: hot, width: w, height: h },
        { rgb: detail, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 0,
        starry: false,
        horizonBias: 0,
        feather: 4,
        align: false,
        mesh: false,
        deghost: true,
      },
    );
    let errDetail = 0;
    let errHot = 0;
    const n = w * h * 3;
    for (let i = 0; i < n; i++) {
      errDetail += Math.abs(out.rgb[i]! - detail[i]!);
      errHot += Math.abs(out.rgb[i]! - hot[i]!);
    }
    errDetail /= n * 65535;
    errHot /= n * 65535;
    assert.ok(errDetail < 0.04, `near-clip still lost the detailed frame: ${errDetail}`);
    assert.ok(errHot > 0.25, `near-clip still matches the hot frame: ${errHot}`);
  });

  it("keeps a well-exposed midtone instead of the darker bracket", () => {
    const w = 32;
    const h = 24;
    const bright = new Uint16Array(w * h * 3);
    const dark = new Uint16Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const p = i * 3;
      bright[p] = 40000;
      bright[p + 1] = 40000;
      bright[p + 2] = 40000;
      dark[p] = 8000;
      dark[p + 1] = 8000;
      dark[p + 2] = 8000;
    }
    const out = renderHdr(
      [
        { rgb: bright, width: w, height: h },
        { rgb: dark, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 0,
        starry: false,
        horizonBias: 0,
        feather: 4,
        align: false,
        mesh: false,
        deghost: false,
      },
    );
    const mid = out.rgb[(12 * w + 16) * 3]!;
    assert.ok(Math.abs(mid - 40000) < Math.abs(mid - 8000), `midtone drifted to the dark frame: ${mid}`);
    assert.ok(mid > 28000, `midtone collapsed: ${mid}`);
  });

  it("drops a shoulder highlight when another frame still has the texture", () => {
    const w = 36;
    const h = 24;
    const hot = new Uint16Array(w * h * 3);
    const detail = new Uint16Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 3;
        const v = 22000 + (x % 5) * 1400;
        detail[p] = v;
        detail[p + 1] = v * 0.72;
        detail[p + 2] = v * 0.4;
        hot[p] = 62000;
        hot[p + 1] = 60000;
        hot[p + 2] = 58000;
      }
    }
    const out = renderHdr(
      [
        { rgb: hot, width: w, height: h },
        { rgb: detail, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 0,
        starry: false,
        horizonBias: 0,
        feather: 4,
        align: false,
        mesh: false,
        deghost: true,
      },
    );
    let maxHi = 0;
    let errDetail = 0;
    const n = w * h;
    for (let i = 0; i < n; i++) {
      const p = i * 3;
      maxHi = Math.max(maxHi, out.rgb[p]!, out.rgb[p + 1]!, out.rgb[p + 2]!);
      errDetail +=
        Math.abs(out.rgb[p]! - detail[p]!) +
        Math.abs(out.rgb[p + 1]! - detail[p + 1]!) +
        Math.abs(out.rgb[p + 2]! - detail[p + 2]!);
    }
    errDetail /= n * 3 * 65535;
    assert.ok(maxHi / 65535 < 0.7, `highlight still clipped: ${maxHi / 65535}`);
    assert.ok(errDetail < 0.04, `shoulder still missed the detailed frame: ${errDetail}`);
  });

  it("keeps a base-frame beam instead of a brighter sky frame", () => {
    const w = 48;
    const h = 36;
    const ref = new Uint16Array(w * h * 3);
    const sky = new Uint16Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 3;
        if (y < 10) {
          ref[p] = 2800;
          ref[p + 1] = 3200;
          ref[p + 2] = 4800;
          sky[p] = 2600;
          sky[p + 1] = 3000;
          sky[p + 2] = 4600;
          continue;
        }
        const v = 24000 + (x % 5) * 900;
        ref[p] = v;
        ref[p + 1] = v * 0.72;
        ref[p + 2] = v * 0.38;
        sky[p] = 63000;
        sky[p + 1] = 61000;
        sky[p + 2] = 58000;
      }
    }
    const out = renderHdr(
      [
        { rgb: ref, width: w, height: h },
        { rgb: sky, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 1,
        starry: true,
        horizonBias: 0,
        feather: 4,
        align: false,
        mesh: false,
        deghost: true,
      },
    );
    const p = (22 * w + 16) * 3;
    const miss =
      Math.abs(out.rgb[p]! - ref[p]!) +
      Math.abs(out.rgb[p + 1]! - ref[p + 1]!) +
      Math.abs(out.rgb[p + 2]! - ref[p + 2]!);
    assert.ok(miss / 3 < 400, `beam left the base frame: ${miss / 3}`);
    assert.ok(out.rgb[p]! < 40000, `beam was brightened: ${out.rgb[p]}`);
  });

  it("does not brighten or speckle a beam the base frame already holds", () => {
    const w = 160;
    const h = 110;
    const ref = new Uint16Array(w * h * 3);
    const other = new Uint16Array(w * h * 3);
    const y0 = 36;
    const y1 = 78;
    const x0 = 16;
    const x1 = 144;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 3;
        const sky = 2200;
        ref[p] = sky;
        ref[p + 1] = sky + 400;
        ref[p + 2] = sky + 1400;
        other[p] = sky;
        other[p + 1] = sky + 300;
        other[p + 2] = sky + 1200;
        if (y >= y0 && y < y1 && x >= x0 && x < x1) {
          const v = 24000 + (x % 7) * 700;
          ref[p] = v;
          ref[p + 1] = v * 0.72;
          ref[p + 2] = v * 0.4;
          if ((x + y) % 2 === 0) {
            other[p] = 65535;
            other[p + 1] = 65535;
            other[p + 2] = 65535;
          } else {
            other[p] = 43000;
            other[p + 1] = 41000;
            other[p + 2] = 36000;
          }
        }
      }
    }
    const out = renderHdr(
      [
        { rgb: ref, width: w, height: h },
        { rgb: other, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 1,
        starry: true,
        horizonBias: 0,
        feather: 6,
        align: true,
        mesh: true,
        deghost: true,
      },
    );
    let hot = 0;
    let jumps = 0;
    let err = 0;
    let n = 0;
    let prev = -1;
    for (let y = y0 + 4; y < y1 - 4; y++) {
      prev = -1;
      for (let x = x0 + 4; x < x1 - 4; x++) {
        const p = (y * w + x) * 3;
        const hi = Math.max(out.rgb[p]!, out.rgb[p + 1]!, out.rgb[p + 2]!) / 65535;
        if (hi > 0.8) hot++;
        if (prev >= 0 && Math.abs(hi - prev) > 0.22) jumps++;
        prev = hi;
        err +=
          Math.abs(out.rgb[p]! - ref[p]!) +
          Math.abs(out.rgb[p + 1]! - ref[p + 1]!) +
          Math.abs(out.rgb[p + 2]! - ref[p + 2]!);
        n++;
      }
    }
    assert.ok(hot / n < 0.02, `beam still clipped: ${hot / n}`);
    assert.ok(err / n / 3 / 65535 < 0.04, `beam left the base frame: ${err / n / 3 / 65535}`);
    assert.ok(jumps / n < 0.05, `beam is torn: ${jumps / n}`);
  });

  it("replaces a white beam with one intact frame", () => {
    const w = 120;
    const h = 80;
    const blown = new Uint16Array(w * h * 3);
    const detail = new Uint16Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 3;
        const sky = 2000 + y * 4;
        blown[p] = sky;
        blown[p + 1] = sky + 200;
        blown[p + 2] = sky + 900;
        detail[p] = sky;
        detail[p + 1] = sky + 180;
        detail[p + 2] = sky + 800;
        if (y > 28 && y < 58 && x > 10 && x < 110) {
          blown[p] = 65535;
          blown[p + 1] = 64000;
          blown[p + 2] = 62000;
          const v = 22000 + (x % 5) * 900;
          detail[p] = v;
          detail[p + 1] = v * 0.7;
          detail[p + 2] = v * 0.38;
        }
      }
    }
    const out = renderHdr(
      [
        { rgb: blown, width: w, height: h },
        { rgb: detail, width: w, height: h },
      ],
      {
        refIndex: 0,
        skyIndex: 0,
        starry: true,
        horizonBias: 0,
        feather: 4,
        align: false,
        mesh: false,
        deghost: true,
      },
    );
    let hot = 0;
    let err = 0;
    let n = 0;
    for (let y = 34; y < 52; y++) {
      for (let x = 20; x < 100; x++) {
        const p = (y * w + x) * 3;
        const hi = Math.max(out.rgb[p]!, out.rgb[p + 1]!, out.rgb[p + 2]!) / 65535;
        if (hi > 0.8) hot++;
        err +=
          Math.abs(out.rgb[p]! - detail[p]!) +
          Math.abs(out.rgb[p + 1]! - detail[p + 1]!) +
          Math.abs(out.rgb[p + 2]! - detail[p + 2]!);
        n++;
      }
    }
    assert.ok(hot / n < 0.02, `white beam survived: ${hot / n}`);
    assert.ok(err / n / 3 / 65535 < 0.05, `beam did not take the intact frame: ${err / n / 3 / 65535}`);
  });

  it("roundtrips 16-bit tiff", async () => {
    const w = 30;
    const h = 18;
    const rgb = pattern(w, h);
    const file = await encodeTiff(rgb, w, h, 16);
    const back = await decodeTiff(file);
    assert.equal(back.width, w);
    assert.equal(back.height, h);
    let max = 0;
    for (let i = 0; i < rgb.length; i++) max = Math.max(max, Math.abs(rgb[i]! - back.rgb[i]!));
    assert.equal(max, 0);
  });
});

function classicTiff(opts: {
  be?: boolean;
  w: number;
  h: number;
  photo: number;
  bps: number;
  spp: number;
  strip: Uint8Array;
  sampleFormat?: number;
  palette?: number[];
}): Uint8Array {
  const be = opts.be ?? false;
  const tags: [number, number, number[]][] = [
    [256, 4, [opts.w]],
    [257, 4, [opts.h]],
    [258, 3, Array.from({ length: opts.spp }, () => opts.bps)],
    [259, 3, [1]],
    [262, 3, [opts.photo]],
    [273, 4, [0]],
    [277, 3, [opts.spp]],
    [278, 4, [opts.h]],
    [279, 4, [opts.strip.length]],
    [284, 3, [1]],
  ];
  if (opts.sampleFormat) tags.push([339, 3, [opts.sampleFormat]]);
  if (opts.palette) tags.push([320, 3, opts.palette]);
  tags.sort((a, b) => a[0] - b[0]);
  const n = tags.length;
  const ifdBytes = 2 + n * 12 + 4;
  let extra = 0;
  for (const [, type, val] of tags) {
    const dlen = (type === 3 ? 2 : 4) * val.length;
    if (dlen > 4) extra += dlen + (dlen & 1);
  }
  const header = 8 + ifdBytes + extra;
  const file = new Uint8Array(header + opts.strip.length);
  const view = new DataView(file.buffer);
  const u16 = (o: number, v: number) => view.setUint16(o, v, !be);
  const u32 = (o: number, v: number) => view.setUint32(o, v, !be);
  file[0] = be ? 0x4d : 0x49;
  file[1] = be ? 0x4d : 0x49;
  u16(2, 42);
  u32(4, 8);
  u16(8, n);
  let cursor = 8 + ifdBytes;
  tags.forEach(([tag, type, val], i) => {
    const at = 10 + i * 12;
    u16(at, tag);
    u16(at + 2, type);
    u32(at + 4, val.length);
    const dlen = (type === 3 ? 2 : 4) * val.length;
    if (tag === 273) {
      u32(at + 8, header);
      return;
    }
    if (dlen <= 4) {
      val.forEach((v, k) => (type === 3 ? u16(at + 8 + k * 2, v) : u32(at + 8 + k * 4, v)));
    } else {
      u32(at + 8, cursor);
      val.forEach((v, k) => (type === 3 ? u16(cursor + k * 2, v) : u32(cursor + k * 4, v)));
      cursor += dlen + (dlen & 1);
    }
  });
  file.set(opts.strip, header);
  return file;
}

describe("tiff and raw import", () => {
  it("reads 8-bit gray, inverted gray, and cmyk", async () => {
    const gray = await decodeTiff(
      classicTiff({ w: 2, h: 1, photo: 1, bps: 8, spp: 1, strip: Uint8Array.of(0, 255) }),
    );
    assert.equal(gray.rgb[0], 0);
    assert.equal(gray.rgb[3], 255 * 257);
    const white = await decodeTiff(
      classicTiff({ w: 1, h: 1, photo: 0, bps: 8, spp: 1, strip: Uint8Array.of(0) }),
    );
    assert.equal(white.rgb[0], 65535);
    const cmyk = await decodeTiff(
      classicTiff({ w: 1, h: 1, photo: 5, bps: 8, spp: 4, strip: Uint8Array.of(255, 0, 0, 0) }),
    );
    assert.ok(cmyk.rgb[0]! < 1000);
    assert.ok(cmyk.rgb[1]! > 60000 && cmyk.rgb[2]! > 60000);
  });

  it("reads big-endian 16-bit rgb and 32-bit float", async () => {
    const strip = new Uint8Array(6);
    const view = new DataView(strip.buffer);
    view.setUint16(0, 0x1234, false);
    view.setUint16(2, 0x0100, false);
    view.setUint16(4, 0x00ff, false);
    const back = await decodeTiff(
      classicTiff({ be: true, w: 1, h: 1, photo: 2, bps: 16, spp: 3, strip }),
    );
    assert.equal(back.rgb[0], 0x1234);
    assert.equal(back.rgb[1], 0x0100);
    assert.equal(back.rgb[2], 0x00ff);
    const floats = new Uint8Array(12);
    const fv = new DataView(floats.buffer);
    fv.setFloat32(0, 1, true);
    fv.setFloat32(4, 0.5, true);
    fv.setFloat32(8, 0, true);
    const hdr = await decodeTiff(
      classicTiff({
        w: 1,
        h: 1,
        photo: 2,
        bps: 32,
        spp: 3,
        sampleFormat: 3,
        strip: floats,
      }),
    );
    assert.equal(hdr.rgb[0], 65535);
    assert.ok(Math.abs(hdr.rgb[1]! - 32768) < 2);
    assert.equal(hdr.rgb[2], 0);
  });

  it("classifies camera raw extensions", () => {
    const tiff = Uint8Array.of(0x49, 0x49, 42, 0);
    assert.equal(classify("DSC.NEF", tiff), "raw");
    assert.equal(classify("IMG.CR3", Uint8Array.of(0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x63, 0x72, 0x78, 0x20)), "raw");
    assert.equal(classify("plate.tif", tiff), "tiff");
    assert.equal(classify("10000071756.jpg", tiff), "tiff");
    assert.equal(classify("frame.RAF", Uint8Array.of(0x46, 0x55, 0x4a, 0x49, 0, 0, 0, 0)), "raw");
  });
});
