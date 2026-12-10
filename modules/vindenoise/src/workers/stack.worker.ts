import type { StackOut, StackRequest } from "../lib/stack/protocol.ts";
import { bytesOf, readRange, writeBytes } from "../lib/stack/store.ts";
import {
  addFrameMean,
  beginMean,
  finishMean,
  fractionalShift,
  renderRobust,
  rowWindow,
  type FrameWindow,
} from "../lib/stack/stack-tile.ts";

let stop = false;

function post(message: StackOut, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

async function loadWindow(
  name: string,
  width: number,
  row0: number,
  row1: number,
  dx: number,
  dy: number,
  angle: number,
  fullW: number,
  fullH: number,
): Promise<FrameWindow> {
  const bytes = await readRange(name, row0 * width * 3 * 2, row1 * width * 3 * 2);
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    data: new Uint16Array(copy),
    originX: 0,
    originY: row0,
    winW: width,
    winH: row1 - row0,
    dx,
    dy,
    angle,
    fullW,
    fullH,
  };
}

self.onmessage = (event: MessageEvent<StackRequest | { kind: "cancel" }>) => {
  if (event.data.kind === "cancel") {
    stop = true;
    return;
  }
  const job = event.data;
  void (async () => {
    try {
      for (const tile of job.tiles) {
        if (stop) return;
        const pixels = await render(job, tile.y0, tile.tileH);
        if (!pixels || stop) return;
        const name = `${job.runId}-y${tile.y0}.u16`;
        await writeBytes(name, bytesOf(pixels.pixels));
        post(
          { kind: "tile", y0: tile.y0, tileH: tile.tileH, preview: pixels.preview },
          pixels.preview ? [pixels.preview.buffer] : [],
        );
      }
      post({ kind: "stack-done" });
    } catch (error) {
      post({ kind: "error", id: job.runId, message: error instanceof Error ? error.message : "合成失败。" });
    }
  })();
};

async function render(job: StackRequest, y0: number, tileH: number) {
  const shouldStop = () => stop;
  if (job.method === "mean") {
    const acc = beginMean(y0, tileH, job.width);
    for (const frame of job.frames) {
      if (stop) return null;
      const fractional = fractionalShift(frame.dx, frame.dy) || Math.abs(frame.angle) > 1e-4;
      const rows = rowWindow(y0, tileH, job.height, frame.dy, fractional, frame.angle, job.width);
      if (rows.row1 <= rows.row0) continue;
      const window = await loadWindow(frame.name, job.width, rows.row0, rows.row1, frame.dx, frame.dy, frame.angle, job.width, job.height);
      const ok = await addFrameMean(acc, window, shouldStop);
      if (!ok) return null;
    }
    return finishMean(acc, job.step, job.height);
  }
  const frames: FrameWindow[] = [];
  for (const frame of job.frames) {
    if (stop) return null;
    const fractional = fractionalShift(frame.dx, frame.dy) || Math.abs(frame.angle) > 1e-4;
    const rows = rowWindow(y0, tileH, job.height, frame.dy, fractional, frame.angle, job.width);
    if (rows.row1 <= rows.row0) continue;
    frames.push(await loadWindow(frame.name, job.width, rows.row0, rows.row1, frame.dx, frame.dy, frame.angle, job.width, job.height));
  }
  return renderRobust({
    width: job.width,
    height: job.height,
    y0,
    tileH,
    method: job.method,
    kappa: job.kappa,
    step: job.step,
    frames,
    shouldStop,
  });
}
