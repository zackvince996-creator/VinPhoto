import { decodeFrame } from "@/lib/vin/decode";
import { fileKind } from "@/lib/vin/group";
import type { Rgb16 } from "@/lib/vin/types";

type RgbMsg = { id: number; w?: number; h?: number; buffer?: ArrayBuffer; error?: string };

let workers: Worker[] = [];
let free: Worker[] = [];
let disabled = false;
let seq = 0;
let active = 0;
const waiters: Array<() => void> = [];

function workerCount(prep: number) {
  if (disabled || prep < 2) return 0;
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return 0;
  return prep;
}

function ensure(n: number) {
  while (workers.length < n) {
    const worker = new Worker(new URL("./prep-worker.ts", import.meta.url), { type: "module" });
    workers.push(worker);
    free.push(worker);
  }
}

function slot<T>(limit: number, run: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = () => {
      active++;
      run().then(resolve, reject).finally(() => {
        active--;
        waiters.shift()?.();
      });
    };
    if (active < limit) start();
    else waiters.push(start);
  });
}

function ask(worker: Worker, kind: "bitmap" | "tiff", bytes: ArrayBuffer, longEdge: number, hot: boolean) {
  const id = ++seq;
  return new Promise<Rgb16>((resolve, reject) => {
    const finish = (error?: Error, rgb?: Rgb16) => {
      worker.removeEventListener("message", onMsg);
      worker.removeEventListener("error", onErr);
      if (error) reject(error);
      else resolve(rgb!);
    };
    const onMsg = (event: MessageEvent<RgbMsg>) => {
      if (event.data?.id !== id) return;
      if (event.data.error || !event.data.buffer) finish(new Error(event.data.error || "解码失败"));
      else finish(undefined, { width: event.data.w ?? 0, height: event.data.h ?? 0, data: new Uint16Array(event.data.buffer) });
    };
    const onErr = () => finish(new Error("处理线程中断"));
    worker.addEventListener("message", onMsg);
    worker.addEventListener("error", onErr);
    worker.postMessage({ id, kind, bytes, longEdge, hot }, [bytes]);
  });
}

export async function loadPrepared(
  file: File,
  longEdge: number,
  hot: boolean,
  prep: number,
): Promise<{ rgb: Rgb16; hotDone: boolean }> {
  const kind = fileKind(file);
  if (kind === "raw") return { rgb: await decodeFrame(file, longEdge), hotDone: false };
  const n = workerCount(prep);
  if (!n) return { rgb: await decodeFrame(file, longEdge), hotDone: false };
  try {
    const rgb = await slot(n, async () => {
      ensure(n);
      const worker = free.pop();
      if (!worker) throw new Error("处理线程中断");
      try {
        const bytes = await file.arrayBuffer();
        return await ask(worker, kind === "tiff" ? "tiff" : "bitmap", bytes, longEdge, hot);
      } finally {
        free.push(worker);
      }
    });
    return { rgb, hotDone: hot };
  } catch (error) {
    if (error instanceof Error && error.message === "处理线程中断") disabled = true;
    return { rgb: await decodeFrame(file, longEdge), hotDone: false };
  }
}
