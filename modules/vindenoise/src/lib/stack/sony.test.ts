import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SONY_DECIPHER, burstFrom9400, fitOutput } from "./sony.ts";

function encipher(plain: Uint8Array): Uint8Array {
  const inverse = new Uint8Array(256);
  for (let i = 0; i < 256; i++) inverse[SONY_DECIPHER[i]!] = i;
  const out = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) out[i] = inverse[plain[i]!]!;
  return out;
}

function putU32(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
  bytes[offset + 2] = (value >>> 16) & 255;
  bytes[offset + 3] = (value >>> 24) & 255;
}

describe("sony multi-frame mark", () => {
  it("reads 降噪拍摄 index and count from Tag9400c", () => {
    const plain = new Uint8Array(0x20);
    plain[0] = SONY_DECIPHER[0x43]!;
    plain[0x09] = 20;
    putU32(plain, 0x12, 5);
    putU32(plain, 0x1a, 1);
    const found = burstFrom9400(encipher(plain));
    assert.equal(found?.burst, "降噪拍摄");
    assert.equal(found?.mark, "降噪拍摄 2/6");
  });
});

describe("a7r vi frame size", () => {
  it("crops a padded raw buffer to 9984×6656", () => {
    const frame = fitOutput(10432, 6976, {
      model: "ILCE-7RM6",
      exifWidth: 10432,
      exifHeight: 6976,
      mark: null,
      burst: null,
    });
    assert.equal(frame.width, 9984);
    assert.equal(frame.height, 6656);
    assert.equal(frame.x0, Math.floor((10432 - 9984) / 2));
    assert.equal(frame.y0, Math.floor((6976 - 6656) / 2));
  });

  it("leaves an already-correct frame and a small jpeg alone", () => {
    const exact = fitOutput(9984, 6656, {
      model: "ILCE-7RM6",
      exifWidth: 9984,
      exifHeight: 6656,
      mark: null,
      burst: null,
    });
    assert.equal(exact.width, 9984);
    assert.equal(exact.x0, 0);
    const small = fitOutput(640, 400, { model: "", exifWidth: null, exifHeight: null, mark: null, burst: null });
    assert.equal(small.width, 640);
    assert.equal(small.height, 400);
  });
});
