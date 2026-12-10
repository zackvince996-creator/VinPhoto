import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeU8, mertensMerge } from "./opencv-merge.ts";

describe("opencv mertens", () => {
  it("keeps detail from the darker frame inside a blown patch", async () => {
    const w = 96;
    const h = 64;
    const good = new Uint16Array(w * h * 3);
    const blown = new Uint16Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const p = i * 3;
      const v = 18000 + (i % 13) * 700;
      good[p] = v;
      good[p + 1] = Math.round(v * 0.8);
      good[p + 2] = Math.round(v * 0.6);
      blown[p] = 42000;
      blown[p + 1] = 40000;
      blown[p + 2] = 38000;
    }
    for (let y = 8; y < 40; y++) {
      for (let x = 8; x < 70; x++) {
        const p = (y * w + x) * 3;
        blown[p] = 65535;
        blown[p + 1] = 65535;
        blown[p + 2] = 65535;
      }
    }
    const out = await mertensMerge(
      [
        { rgb: blown, width: w, height: h },
        { rgb: good, width: w, height: h },
      ],
      { refIndex: 0, align: false, deghost: false, deghostStrength: 0 },
    );
    assert.equal(out.width, w);
    assert.equal(out.height, h);
    let white = 0;
    let n = 0;
    for (let y = 16; y < 32; y++) {
      for (let x = 20; x < 50; x++) {
        const p = (y * w + x) * 3;
        const hi = Math.max(out.rgb[p]!, out.rgb[p + 1]!, out.rgb[p + 2]!);
        if (hi > 62000) white++;
        n++;
      }
    }
    assert.ok(white / n < 0.05, `blown patch stayed white: ${white / n}`);
  });

  it("tiles a small pair without changing the size", async () => {
    const w = 96;
    const h = 64;
    const dark = new Uint8Array(w * h * 3);
    const bright = new Uint8Array(w * h * 3);
    dark.fill(40);
    bright.fill(200);
    const out = await mergeU8(
      [
        { u8: dark, width: w, height: h },
        { u8: bright, width: w, height: h },
      ],
      { refIndex: 1, align: false, deghost: false, deghostStrength: 0, forceTiles: true },
    );
    assert.equal(out.width, w);
    assert.equal(out.height, h);
    assert.equal(out.u8.length, w * h * 3);
    const mid = out.u8[(32 * w + 48) * 3]!;
    assert.ok(mid > 80 && mid < 190, `tile blend left the midtone: ${mid}`);
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < out.u8.length; i += 3) {
      if (out.u8[i]! < lo) lo = out.u8[i]!;
      if (out.u8[i]! > hi) hi = out.u8[i]!;
    }
    assert.ok(hi - lo < 6, `seamless blend still has a step: ${lo}..${hi}`);
  });

  it("aligns a shifted frame onto the reference instead of doubling it", async () => {
    const w = 140;
    const h = 96;
    const ref = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = 30 + ((x * 3 + y * 5) % 40);
        const p = (y * w + x) * 3;
        ref[p] = v;
        ref[p + 1] = v;
        ref[p + 2] = v;
      }
    }
    const shifted = new Uint8Array(w * h * 3);
    const dx = 4;
    const dy = -3;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = Math.min(w - 1, Math.max(0, x - dx));
        const sy = Math.min(h - 1, Math.max(0, y - dy));
        const p = (y * w + x) * 3;
        const q = (sy * w + sx) * 3;
        shifted[p] = ref[q]!;
        shifted[p + 1] = ref[q + 1]!;
        shifted[p + 2] = ref[q + 2]!;
      }
    }
    const out = await mergeU8(
      [
        { u8: ref, width: w, height: h },
        { u8: shifted, width: w, height: h },
      ],
      { refIndex: 0, align: true, deghost: false, deghostStrength: 0, forceTiles: true },
    );
    let err = 0;
    const n = w * h;
    for (let i = 0; i < n; i++) err += Math.abs(out.u8[i * 3]! - ref[i * 3]!);
    assert.ok(err / n < 8, `aligned merge still ghosts the reference: ${err / n}`);
  });

  it("does not leave a second copy of a locally moved patch", async () => {
    const w = 160;
    const h = 100;
    const ref = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = 40 + ((x * 5 + y * 3) % 50);
        const p = (y * w + x) * 3;
        ref[p] = v;
        ref[p + 1] = v;
        ref[p + 2] = v;
      }
    }
    const moved = new Uint8Array(ref);
    function paint(buf: Uint8Array, x0: number, y0: number, v: number) {
      for (let y = y0; y < y0 + 14; y++) {
        for (let x = x0; x < x0 + 14; x++) {
          const p = (y * w + x) * 3;
          buf[p] = v;
          buf[p + 1] = v;
          buf[p + 2] = v;
        }
      }
    }
    paint(ref, 60, 40, 220);
    paint(moved, 72, 40, 220);
    const out = await mergeU8(
      [
        { u8: ref, width: w, height: h },
        { u8: moved, width: w, height: h },
      ],
      { refIndex: 0, align: true, deghost: true, deghostStrength: 0.6, forceTiles: true },
    );
    const at = (x: number, y: number) => out.u8[(y * w + x) * 3]!;
    assert.ok(at(67, 47) > 140, `reference patch was lost: ${at(67, 47)}`);
    assert.ok(at(79, 47) < 120, `moved patch left a ghost: ${at(79, 47)}`);
  });
});
