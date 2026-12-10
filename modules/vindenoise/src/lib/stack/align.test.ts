import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fft1d, alignMoving, phaseShift } from "./align.ts";
import { groupIdsByTime } from "./group.ts";
import { classifyFrames, pickReference } from "./reject.ts";

describe("fft", () => {
  it("roundtrips an impulse", () => {
    const n = 32;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    re[3] = 1;
    const copyRe = re.slice();
    const copyIm = im.slice();
    fft1d(copyRe, copyIm, false);
    fft1d(copyRe, copyIm, true);
    for (let i = 0; i < n; i++) {
      assert.ok(Math.abs(copyRe[i]! - re[i]!) < 1e-4, `re ${i}`);
      assert.ok(Math.abs(copyIm[i]!) < 1e-4, `im ${i}`);
    }
  });
});

function paint(target: Float32Array, width: number, cx: number, cy: number): void {
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      target[y * width + x] = Math.exp(-d / 18);
    }
  }
}

function sample(src: Float32Array, width: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > width - 1 || y > width - 1) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(width - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const v =
    src[y0 * width + x0]! * (1 - fx) * (1 - fy) +
    src[y0 * width + x1]! * fx * (1 - fy) +
    src[y1 * width + x0]! * (1 - fx) * fy +
    src[y1 * width + x1]! * fx * fy;
  return v;
}

describe("phase correlation", () => {
  it("recovers an integer shift in sampler convention", () => {
    const width = 64;
    const ref = new Float32Array(width * width);
    paint(ref, width, 24, 28);
    const moving = new Float32Array(width * width);
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) moving[y * width + x] = sample(ref, width, x - 5, y + 3);
    }
    const shift = phaseShift(ref, moving, width, width);
    assert.ok(Math.abs(shift.dx - -5) < 0.35, `dx ${shift.dx}`);
    assert.ok(Math.abs(shift.dy - 3) < 0.35, `dy ${shift.dy}`);
    assert.ok(shift.psr > 8, `psr ${shift.psr}`);
  });

  it("scores a random frame below a real match", () => {
    const width = 48;
    const ref = new Float32Array(width * width);
    paint(ref, width, 20, 18);
    const moving = new Float32Array(width * width);
    paint(moving, width, 26, 18);
    const noise = new Float32Array(width * width);
    for (let i = 0; i < noise.length; i++) noise[i] = ((i * 17) % 100) / 100;
    const good = phaseShift(ref, moving, width, width);
    const bad = phaseShift(ref, noise, width, width);
    assert.ok(good.psr > bad.psr);
    assert.ok(bad.psr < 8, `bad psr ${bad.psr}`);
  });

  it("prefers a small shift over the next repeat of a grid", () => {
    const width = 96;
    const ref = new Float32Array(width * width);
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        ref[y * width + x] = x % 18 < 2 || y % 18 < 2 ? 1 : 0.15;
      }
    }
    const moving = new Float32Array(width * width);
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) moving[y * width + x] = sample(ref, width, x - 3, y + 2);
    }
    const shift = phaseShift(ref, moving, width, width, 20);
    assert.ok(Math.abs(shift.dx - -3) < 0.45, `dx ${shift.dx}`);
    assert.ok(Math.abs(shift.dy - 2) < 0.45, `dy ${shift.dy}`);
  });
});

function sample2(src: Float32Array, width: number, height: number, x: number, y: number): number {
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

function scene(width: number, height: number): Float32Array {
  const img = new Float32Array(width * height);
  const boxes = [
    [18, 16, 36, 28],
    [70, 20, 40, 36],
    [130, 48, 44, 30],
    [40, 70, 50, 36],
    [110, 88, 36, 28],
  ];
  for (const [x0, y0, bw, bh] of boxes) {
    for (let y = y0; y < y0 + bh && y < height; y++) {
      for (let x = x0; x < x0 + bw && x < width; x++) img[y * width + x] = 1;
    }
  }
  return img;
}

describe("similarity alignment", () => {
  it("recovers a pure translation without inventing a rotation", () => {
    const width = 160;
    const height = 112;
    const ref = scene(width, height);
    const moving = new Float32Array(ref.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) moving[y * width + x] = sample2(ref, width, height, x + 4, y - 3);
    }
    const shift = alignMoving(ref, moving, width, height);
    assert.ok(Math.abs(shift.dx - 4) < 0.6, `dx ${shift.dx}`);
    assert.ok(Math.abs(shift.dy - -3) < 0.6, `dy ${shift.dy}`);
    assert.ok(Math.abs(shift.angle) < 0.002, `angle ${shift.angle}`);
  });

  it("recovers a small rotation and translation", () => {
    const width = 192;
    const height = 128;
    const ref = scene(width, height);
    const dx = -3.5;
    const dy = 2;
    const angle = (0.9 * Math.PI) / 180;
    const moving = new Float32Array(ref.length);
    const cx = (width - 1) / 2;
    const cy = (height - 1) / 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const rx = x - cx;
        const ry = y - cy;
        const px = cx + rx * cos + ry * sin + dx;
        const py = cy - rx * sin + ry * cos + dy;
        moving[y * width + x] = sample2(ref, width, height, px, py);
      }
    }
    const shift = alignMoving(ref, moving, width, height);
    assert.ok(Math.abs(shift.dx - dx) < 0.8, `dx ${shift.dx}`);
    assert.ok(Math.abs(shift.dy - dy) < 0.8, `dy ${shift.dy}`);
    assert.ok(Math.abs(shift.angle - angle) < 0.004, `angle ${shift.angle} expected ${angle}`);
  });
});

describe("frame rejection", () => {
  it("drops blur, exposure and alignment failures but keeps the reference", () => {
    const stats = [
      { id: "a", blur: 10, meanLinear: 0.4, psr: 40, shiftX: 0, shiftY: 0 },
      { id: "b", blur: 9, meanLinear: 0.42, psr: 30, shiftX: 4, shiftY: -2 },
      { id: "c", blur: 1, meanLinear: 0.4, psr: 20, shiftX: 1, shiftY: 1 },
      { id: "d", blur: 8, meanLinear: 0.05, psr: 22, shiftX: 0, shiftY: 1 },
      { id: "e", blur: 8, meanLinear: 0.4, psr: 2, shiftX: 1, shiftY: 0 },
    ];
    const ref = pickReference(stats);
    assert.equal(ref, "a");
    const reasons = classifyFrames(stats, ref, 1000, 800);
    assert.equal(reasons.get("a"), null);
    assert.equal(reasons.get("b"), null);
    assert.equal(reasons.get("c"), "糊");
    assert.equal(reasons.get("d"), "曝光离群");
    assert.equal(reasons.get("e"), "对不齐");
  });
});

describe("groups", () => {
  it("splits when the gap is longer than a burst", () => {
    const groups = groupIdsByTime(
      [
        { id: "a", time: 0 },
        { id: "b", time: 400 },
        { id: "c", time: 5000 },
        { id: "d", time: 5400 },
      ],
      3000,
    );
    assert.deepEqual(groups, [
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("does not mix a noise-reduction burst with unmarked shots", () => {
    const groups = groupIdsByTime([
      { id: "a", time: 0, kind: "降噪拍摄" },
      { id: "b", time: 800, kind: "降噪拍摄" },
      { id: "c", time: 900, kind: null },
    ]);
    assert.deepEqual(groups, [["a", "b"], ["c"]]);
  });
});
