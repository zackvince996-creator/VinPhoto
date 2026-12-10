import UTIF from "utif";
import { timeFromIfd } from "./tiff-read.ts";

export function jpegSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = data[offset + 1]!;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return {
        height: (data[offset + 5]! << 8) | data[offset + 6]!,
        width: (data[offset + 7]! << 8) | data[offset + 8]!,
      };
    }
    if (marker === 0xda || marker === 0xd9) break;
    const size = (data[offset + 2]! << 8) | data[offset + 3]!;
    if (size < 2) break;
    offset += 2 + size;
  }
  return null;
}

export function timestampFromJpeg(data: Uint8Array): number | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < data.length) {
    if (data[offset] !== 0xff) break;
    const marker = data[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    const size = (data[offset + 2]! << 8) | data[offset + 3]!;
    if (size < 2) break;
    if (marker === 0xe1 && size > 16) {
      const start = offset + 4;
      if (
        data[start] === 0x45 &&
        data[start + 1] === 0x78 &&
        data[start + 2] === 0x69 &&
        data[start + 3] === 0x66 &&
        data[start + 4] === 0 &&
        data[start + 5] === 0
      ) {
        const tiff = data.slice(start + 6, offset + 2 + size);
        try {
          return timeFromIfd(UTIF.decode(tiff)[0]);
        } catch {
          return null;
        }
      }
    }
    offset += 2 + size;
  }
  return null;
}

