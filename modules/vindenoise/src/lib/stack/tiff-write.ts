const TAGS = {
  width: 256,
  height: 257,
  bits: 258,
  compression: 259,
  photo: 262,
  strips: 273,
  samples: 277,
  rows: 278,
  counts: 279,
  xres: 282,
  yres: 283,
  planar: 284,
  unit: 296,
  software: 305,
} as const;

function longFits(count: number): boolean {
  return count === 1;
}

export type TiffPlan = {
  preamble: Uint8Array;
  stripHeights: number[];
};

/** Uncompressed RGB TIFF, little-endian, strips laid out immediately after the preamble. */
export function planTiff(width: number, height: number, bits: 8 | 16, rowsPerStrip: number): TiffPlan {
  const stripHeights: number[] = [];
  for (let y = 0; y < height; y += rowsPerStrip) {
    stripHeights.push(Math.min(rowsPerStrip, height - y));
  }
  const bytesPerPixel = 3 * (bits >> 3);
  const stripBytes = stripHeights.map((rows) => rows * width * bytesPerPixel);
  const tagCount = 14;
  const ifdStart = 8;
  const afterIfd = ifdStart + 2 + tagCount * 12 + 4;
  const bitsBytes = 6;
  const software = "DieZhen";
  const softwareBytes = software.length + 1;
  const xresBytes = 8;
  const yresBytes = 8;
  const offsetsBytes = longFits(stripHeights.length) ? 0 : stripHeights.length * 4;
  const countsBytes = longFits(stripHeights.length) ? 0 : stripHeights.length * 4;
  let extra = afterIfd;
  const bitsAt = extra;
  extra += bitsBytes;
  const softwareAt = extra;
  extra += softwareBytes;
  if (extra & 1) extra += 1;
  const xresAt = extra;
  extra += xresBytes;
  const yresAt = extra;
  extra += yresBytes;
  const offsetsAt = extra;
  extra += offsetsBytes;
  const countsAt = extra;
  extra += countsBytes;
  if (extra & 1) extra += 1;
  const dataAt = extra;

  const preamble = new Uint8Array(dataAt);
  const view = new DataView(preamble.buffer);
  preamble[0] = 0x49;
  preamble[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdStart, true);
  view.setUint16(ifdStart, tagCount, true);

  let cursor = dataAt;
  const stripOffsets = stripBytes.map((size) => {
    const at = cursor;
    cursor += size;
    return at;
  });

  const writeTag = (index: number, tag: number, type: number, count: number, value: number) => {
    const at = ifdStart + 2 + index * 12;
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, count, true);
    view.setUint32(at + 8, value, true);
  };

  writeTag(0, TAGS.width, 4, 1, width);
  writeTag(1, TAGS.height, 4, 1, height);
  writeTag(2, TAGS.bits, 3, 3, bitsAt);
  writeTag(3, TAGS.compression, 3, 1, 1);
  writeTag(4, TAGS.photo, 3, 1, 2);
  writeTag(5, TAGS.strips, 4, stripHeights.length, longFits(stripHeights.length) ? stripOffsets[0]! : offsetsAt);
  writeTag(6, TAGS.samples, 3, 1, 3);
  writeTag(7, TAGS.rows, 4, 1, rowsPerStrip);
  writeTag(8, TAGS.counts, 4, stripHeights.length, longFits(stripHeights.length) ? stripBytes[0]! : countsAt);
  writeTag(9, TAGS.xres, 5, 1, xresAt);
  writeTag(10, TAGS.yres, 5, 1, yresAt);
  writeTag(11, TAGS.planar, 3, 1, 1);
  writeTag(12, TAGS.unit, 3, 1, 2);
  writeTag(13, TAGS.software, 2, softwareBytes, softwareAt);
  view.setUint32(ifdStart + 2 + tagCount * 12, 0, true);

  view.setUint16(bitsAt, bits, true);
  view.setUint16(bitsAt + 2, bits, true);
  view.setUint16(bitsAt + 4, bits, true);
  for (let i = 0; i < software.length; i++) preamble[softwareAt + i] = software.charCodeAt(i);
  view.setUint32(xresAt, 72, true);
  view.setUint32(xresAt + 4, 1, true);
  view.setUint32(yresAt, 72, true);
  view.setUint32(yresAt + 4, 1, true);
  if (!longFits(stripHeights.length)) {
    for (let i = 0; i < stripOffsets.length; i++) {
      view.setUint32(offsetsAt + i * 4, stripOffsets[i]!, true);
      view.setUint32(countsAt + i * 4, stripBytes[i]!, true);
    }
  }
  return { preamble, stripHeights };
}
