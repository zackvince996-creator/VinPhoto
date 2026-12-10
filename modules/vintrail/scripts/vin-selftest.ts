import assert from "node:assert/strict";
import { estimateAlign } from "../src/lib/vin/align.ts";
import { parseCaptureTime } from "../src/lib/vin/exif.ts";
import { blendMax, coverTo, landscapeMask, medianLuma, streakMaskFromLuma, suppressHotPixels, type Luma } from "../src/lib/vin/image.ts";
import { makeGroups } from "../src/lib/vin/group.ts";
import { decodeTiffRgb, encodeTiffRgb } from "../src/lib/vin/tiff.ts";
import type { FrameInfo } from "../src/lib/vin/types.ts";

function shiftLuma(src: Luma, sx: number, sy: number): Luma {
  const d = new Float32Array(src.w * src.h);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const xs = x - sx;
      const ys = y - sy;
      d[y * src.w + x] = xs < 0 || ys < 0 || xs >= src.w || ys >= src.h ? 0 : src.d[ys * src.w + xs];
    }
  }
  return { w: src.w, h: src.h, d };
}

function textured(w: number, h: number): Luma {
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ground = y > h * 0.52;
      let v = ground ? 0.16 + 0.28 * Math.abs(Math.sin(x * 0.37 + 0.2) * Math.cos(y * 0.21)) : 0.04;
      if (ground && Math.abs(x - w * 0.33) < 2) v = 0.42;
      if (ground && y > h * 0.7 && y < h * 0.74 && x > w * 0.2) v += 0.12;
      d[y * w + x] = v;
    }
  }
  d[20 * w + 30] = 0.95;
  d[40 * w + 80] = 0.9;
  return { w, h, d };
}

const base = textured(160, 100);
const moved = shiftLuma(base, 4, -2);
const mask = landscapeMask(base);
const model = estimateAlign(base, moved, mask, "translation", 160, 100);
assert.equal(model.kind, "warp", `expected warp, got ${model.kind} sx=${model.sx} sy=${model.sy}`);
assert.ok(Math.abs(model.sx - 4) < 0.8, `sx ${model.sx}`);
assert.ok(Math.abs(model.sy + 2) < 0.8, `sy ${model.sy}`);

const same = estimateAlign(base, base, mask, "translation", 160, 100);
assert.equal(same.kind, "keep");

const exposed = shiftLuma(base, 4, -2);
for (let i = 0; i < exposed.d.length; i++) exposed.d[i] = exposed.d[i] * 1.35 + 0.04;
const exposedModel = estimateAlign(base, exposed, mask, "translation", 160, 100);
assert.equal(exposedModel.kind, "warp", `exposure shift kind ${exposedModel.kind}`);
assert.ok(Math.abs(exposedModel.sx - 4) < 1.2, `exposure sx ${exposedModel.sx}`);
assert.ok(Math.abs(exposedModel.sy + 2) < 1.2, `exposure sy ${exposedModel.sy}`);

const wide = estimateAlign(base, moved, mask, "distortion", 160, 100);
assert.equal(wide.kind, "warp", `wide kind ${wide.kind}`);
assert.ok(Math.abs(wide.sx - 4) < 1.5, `wide sx ${wide.sx}`);
assert.ok(Math.abs(wide.sy + 2) < 1.5, `wide sy ${wide.sy}`);

const rgb = new Uint16Array(2 * 2 * 3);
rgb.set([1000, 2000, 3000, 4000, 5000, 6000, 0, 10, 20, 30, 40, 50]);
const acc = rgb.slice();
const frame = new Uint16Array(rgb.length);
frame[0] = 5000;
blendMax(acc, frame, null, 2, 2);
assert.equal(acc[0], 5000);
assert.equal(acc[1], 2000);

const bytes = new Uint8Array([
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x32, 0x01, 0x02, 0x00, 0x14, 0x00, 0x00, 0x00, 0x1a,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const text = new TextEncoder().encode("2020:01:02 03:04:05\0");
const tiff = new Uint8Array(bytes.length + text.length);
tiff.set(bytes, 0);
tiff.set(text, 26);
const when = parseCaptureTime(tiff);
assert.ok(when);
const date = new Date(when!);
assert.equal(date.getFullYear(), 2020);
assert.equal(date.getMonth(), 0);
assert.equal(date.getDate(), 2);

const tiny = new Uint16Array([257 * 10, 257 * 20, 257 * 30, 257 * 40, 257 * 50, 257 * 60]);
const encoded = encodeTiffRgb(tiny, 1, 2, 16);
const decoded = await decodeTiffRgb(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
assert.equal(decoded.width, 1);
assert.equal(decoded.height, 2);
assert.equal(decoded.data[0], 257 * 10);
assert.equal(decoded.data[4], 257 * 50);

const tall = new Uint16Array(8 * 40 * 3);
for (let i = 0; i < tall.length; i++) tall[i] = (i % 50) * 257;
const encoded8 = encodeTiffRgb(tall, 8, 40, 8);
const back = await decodeTiffRgb(encoded8.buffer.slice(encoded8.byteOffset, encoded8.byteOffset + encoded8.byteLength));
assert.equal(back.width, 8);
assert.equal(back.height, 40);
assert.equal(back.data[0], tall[0]);

const fake = (name: string, time: number): FrameInfo => ({
  id: name,
  file: new File([new Uint8Array([1])], name, { lastModified: time }),
  name,
  size: 1,
  time,
  width: null,
  height: null,
});
const groups = makeGroups(
  [fake("a", 0), fake("b", 1000), fake("c", 2000), fake("d", 20000)],
  "time",
  5,
);
assert.equal(groups.length, 2);
assert.equal(groups[0].length, 3);

const block = { width: 4, height: 2, data: new Uint16Array([1, 1, 1, 9, 9, 9, 1, 1, 1, 9, 9, 9, 3, 3, 3, 4, 4, 4, 3, 3, 3, 4, 4, 4]) };
const covered = coverTo(block, 2, 2);
assert.equal(covered.width, 2);
assert.equal(covered.height, 2);
assert.ok(medianLuma(block.data, 4, 2) > 0);

const line = new Float32Array(120 * 80);
line.fill(0.05);
for (let y = 50; y < 80; y++) for (let x = 0; x < 120; x++) line[y * 120 + x] = 0.32;
for (let t = 0; t < 50; t++) line[(16 + Math.round(t * 0.25)) * 120 + (8 + t)] = 0.92;
line[12 * 120 + 70] = 0.95;
const streak = streakMaskFromLuma({ w: 120, h: 80, d: line });
assert.ok(streak, "streak mask missing");
let streakCount = 0;
for (const v of streak!) streakCount += v;
assert.ok(streakCount > 20 && streakCount < 900, `streak count ${streakCount}`);
assert.equal(streak![50 * 120 + 10] ?? 0, 0);

const hw = 40;
const hh = 40;
const hot = new Uint16Array(hw * hh * 3);
for (let y = 0; y < hh; y++) {
  for (let x = 0; x < hw; x++) {
    const i = (y * hw + x) * 3;
    hot[i] = 18000;
    hot[i + 1] = 9000;
    hot[i + 2] = 4500;
  }
}
const greenAt = (16 * hw + 16) * 3;
const redAt = (22 * hw + 24) * 3;
const blueAt = (28 * hw + 11) * 3;
hot[greenAt + 1] = 42000;
hot[redAt] = 52000;
hot[blueAt + 2] = 48000;
for (let y = 8; y < 11; y++) {
  for (let x = 8; x < 20; x++) {
    const i = (y * hw + x) * 3;
    hot[i] = 47000;
    hot[i + 1] = 49000;
    hot[i + 2] = 45000;
  }
}
const starAt = (30 * hw + 30) * 3;
hot[starAt] = 50000;
hot[starAt + 1] = 51000;
hot[starAt + 2] = 48000;
suppressHotPixels(hot, hw, hh);
assert.ok(hot[greenAt + 1] < 14000, `green hot ${hot[greenAt + 1]}`);
assert.ok(hot[redAt] < 24000, `red hot ${hot[redAt]}`);
assert.ok(hot[blueAt + 2] < 12000, `blue hot ${hot[blueAt + 2]}`);
assert.ok(hot[(8 * hw + 12) * 3] > 42000, "trail eaten");
assert.ok(hot[starAt] > 42000 && hot[starAt + 1] > 42000, "white star eaten");

console.log("vintrack selftest ok", { sx: model.sx, sy: model.sy, kind: model.kind, streakCount });
