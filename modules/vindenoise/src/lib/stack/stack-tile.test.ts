import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addFrameMean, beginMean, finishMean, renderRobust, type FrameWindow } from "./stack-tile.ts";
import { decodeTiffToLinear } from "./tiff-read.ts";
import { planTiff } from "./tiff-write.ts";
import { SRGB16_TO_LINEAR, SRGB8_TO_LINEAR } from "./color.ts";

function solid(width: number, height: number, value: number, pixel?: (x: number, y: number) => number): FrameWindow {
  const data = new Uint16Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = pixel ? pixel(x, y) : value;
      const i = (y * width + x) * 3;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
    }
  }
  return { data, originX: 0, originY: 0, winW: width, winH: height, dx: 0, dy: 0 };
}

describe("mean stack", () => {
  it("samples a shifted frame with the sampler convention", async () => {
    const width = 8;
    const height = 2;
    const frame = solid(width, height, 0, (x) => x * 1000);
    frame.dx = -1;
    const acc = beginMean(0, height, width);
    const ok = await addFrameMean(acc, frame, () => false);
    assert.equal(ok, true);
    const { pixels } = finishMean(acc, 1, height);
    assert.equal(pixels[0], 1000);
    assert.equal(pixels[(width - 1) * 3], 0);
  });

  it("averages two frames", async () => {
    const a = solid(2, 1, 1000);
    const b = solid(2, 1, 3000);
    const acc = beginMean(0, 1, 2);
    await addFrameMean(acc, a, () => false);
    await addFrameMean(acc, b, () => false);
    const { pixels } = finishMean(acc, 1, 1);
    assert.equal(pixels[0], 2000);
  });
});

describe("robust stack", () => {
  it("sigma-clips a hot pixel the way kappa-sigma stackers do", async () => {
    const frames: FrameWindow[] = [];
    for (let i = 0; i < 7; i++) frames.push(solid(1, 1, 1000));
    frames.push(solid(1, 1, 60000));
    const result = await renderRobust({
      width: 1,
      height: 1,
      y0: 0,
      tileH: 1,
      method: "sigma",
      kappa: 2,
      step: 1,
      frames,
    });
    assert.ok(result);
    assert.ok(Math.abs(result.pixels[0]! - 1000) < 2, `got ${result.pixels[0]}`);
  });

  it("takes the median", async () => {
    const frames = [solid(1, 1, 10), solid(1, 1, 40), solid(1, 1, 20)];
    const result = await renderRobust({
      width: 1,
      height: 1,
      y0: 0,
      tileH: 1,
      method: "median",
      kappa: 2,
      step: 1,
      frames,
    });
    assert.equal(result?.pixels[0], 20);
  });
});

describe("tiff", () => {
  it("roundtrips 16-bit and 8-bit uncompressed RGB", () => {
    for (const bits of [8, 16] as const) {
      const width = 3;
      const height = 2;
      const plan = planTiff(width, height, bits, 2);
      const raw = new Uint8Array(width * height * 3 * (bits >> 3));
      for (let i = 0; i < width * height; i++) {
        const value = 1000 + i * 40;
        if (bits === 16) {
          raw[i * 6] = value & 255;
          raw[i * 6 + 1] = value >> 8;
          raw[i * 6 + 2] = value & 255;
          raw[i * 6 + 3] = value >> 8;
          raw[i * 6 + 4] = value & 255;
          raw[i * 6 + 5] = value >> 8;
        } else {
          const byte = 20 + i;
          raw[i * 3] = byte;
          raw[i * 3 + 1] = byte;
          raw[i * 3 + 2] = byte;
        }
      }
      const file = new Uint8Array(plan.preamble.length + raw.length);
      file.set(plan.preamble, 0);
      file.set(raw, plan.preamble.length);
      const decoded = decodeTiffToLinear(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
      assert.equal(decoded.width, width);
      assert.equal(decoded.height, height);
      if (bits === 8) {
        assert.equal(decoded.rgb[0], SRGB8_TO_LINEAR[20]);
      } else {
        assert.equal(decoded.rgb[0], SRGB16_TO_LINEAR[1000]);
      }
    }
  });
});
