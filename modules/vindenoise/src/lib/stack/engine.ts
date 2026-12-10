import { alignMoving } from "./align.ts";
import { deviceProfile } from "./device.ts";
import { fileKind } from "./kinds.ts";
import type { ExportFormat, ExportResponse, StackOut, DecodeOut } from "./protocol.ts";
import { classifyFrames, pickReference, type RejectReason } from "./reject.ts";
import type { StackMethod } from "./stack-tile.ts";

export class Cancelled extends Error {
  constructor() {
    super("已取消");
    this.name = "Cancelled";
  }
}

export type Runner = {
  cancelled: boolean;
  cancel: () => void;
  track: (worker: Worker) => Worker;
  release: (worker: Worker) => void;
};

export function createRunner(): Runner {
  const workers = new Set<Worker>();
  const runner: Runner = {
    cancelled: false,
    cancel() {
      runner.cancelled = true;
      for (const worker of workers) worker.terminate();
      workers.clear();
    },
    track(worker) {
      workers.add(worker);
      return worker;
    },
    release(worker) {
      worker.terminate();
      workers.delete(worker);
    },
  };
  return runner;
}

export type ProgressUpdate = { fraction: number; stage: string; detail: string };

export type Inspected = {
  width: number;
  height: number;
  time: number | null;
  camera: string;
  thumb: Uint8Array | null;
  thumbType: string;
  mark: string | null;
  burst: string | null;
};

export type DecodedFrame = {
  id: string;
  width: number;
  height: number;
  gray: Float32Array;
  grayW: number;
  grayH: number;
  rgba: Uint8ClampedArray;
  blur: number;
  meanLinear: number;
  time: number | null;
  camera: string;
};

export type FrameJob = {
  id: string;
  file: File;
  included: boolean;
  pinned: boolean;
  decoded?: DecodedFrame;
};

export type FrameDecision = {
  id: string;
  reason: RejectReason;
  shiftX: number;
  shiftY: number;
  angle: number;
  blur: number;
  included: boolean;
  error?: string;
};

export type StackResult = {
  width: number;
  height: number;
  used: number;
  strips: { name: string; rows: number }[];
  preview: Uint8ClampedArray;
  previewW: number;
  previewH: number;
  decisions: FrameDecision[];
  decoded: DecodedFrame[];
};

function guard(runner: Runner) {
  if (runner.cancelled) throw new Cancelled();
}

async function runDecode(
  runner: Runner,
  payload: unknown,
  transfer: Transferable[],
  onNote: (detail: string) => void,
): Promise<DecodeOut> {
  guard(runner);
  const worker = runner.track(
    new Worker(new URL("../../workers/decode.worker.ts", import.meta.url), { type: "module" }),
  );
  try {
    const result = await new Promise<DecodeOut>((resolve, reject) => {
      const timer = setInterval(() => {
        if (runner.cancelled) {
          cleanup();
          reject(new Cancelled());
        }
      }, 80);
      const cleanup = () => {
        clearInterval(timer);
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
      };
      const onError = (event: ErrorEvent) => {
        cleanup();
        const detail = [event.message, event.filename, event.lineno].filter(Boolean).join(" ");
        reject(new Error(detail || "处理线程中断了。"));
      };
      const onMessage = (event: MessageEvent<DecodeOut>) => {
        if (event.data.kind === "note") {
          onNote(event.data.detail);
          return;
        }
        cleanup();
        resolve(event.data);
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage(payload, transfer);
    });
    return result;
  } finally {
    runner.release(worker);
  }
}

export async function inspectOne(runner: Runner, id: string, file: File): Promise<Inspected> {
  const buffer = await file.arrayBuffer();
  guard(runner);
  const result = await runDecode(
    runner,
    { kind: "inspect", id, name: file.name, fileKind: fileKind(file.name), buffer },
    [buffer],
    () => {},
  );
  if (result.kind === "error") throw new Error(result.message);
  if (result.kind !== "inspected") throw new Error("读取预览失败。");
  return {
    width: result.width,
    height: result.height,
    time: result.time,
    camera: result.camera,
    thumb: result.thumb,
    thumbType: result.thumbType,
    mark: result.mark ?? null,
    burst: result.burst ?? null,
  };
}

function tilesFor(width: number, height: number, frames: number, method: StackMethod, mobile: boolean) {
  const rowBytes = Math.max(1, width * 6);
  const simultaneous = method === "mean" ? 1 : Math.max(1, frames);
  const budget = mobile ? 18 * 1024 * 1024 : 64 * 1024 * 1024;
  let tileH = Math.floor(budget / (rowBytes * simultaneous)) - 4;
  if (!Number.isFinite(tileH) || tileH < 4) tileH = 4;
  if (tileH > 80) tileH = 80;
  const tiles: { y0: number; tileH: number }[] = [];
  for (let y = 0; y < height; y += tileH) tiles.push({ y0: y, tileH: Math.min(tileH, height - y) });
  return tiles;
}

export async function stackGroup(
  runner: Runner,
  frames: FrameJob[],
  options: {
    method: StackMethod;
    kappa: number;
    autoReject: boolean;
    onProgress: (update: ProgressUpdate) => void;
  },
): Promise<StackResult> {
  guard(runner);
  const profile = deviceProfile();
  const decoded: DecodedFrame[] = [];
  const errors = new Map<string, string>();
  const todo = frames.filter((frame) => frame.included || !frame.pinned);
  let done = 0;
  for (const frame of todo) {
    guard(runner);
    if (frame.decoded) {
      decoded.push(frame.decoded);
      done++;
      options.onProgress({
        fraction: (done / Math.max(1, todo.length)) * 0.62,
        stage: "解码",
        detail: `已有全尺寸缓存 ${done}/${todo.length}`,
      });
      continue;
    }
    options.onProgress({
      fraction: (done / Math.max(1, todo.length)) * 0.62,
      stage: "解码",
      detail: `全尺寸解码 ${done + 1}/${todo.length} · ${frame.file.name}`,
    });
    const buffer = await frame.file.arrayBuffer();
    guard(runner);
    const result = await runDecode(
      runner,
      {
        kind: "decode",
        id: frame.id,
        name: frame.file.name,
        fileKind: fileKind(frame.file.name),
        buffer,
        storeName: `f-${frame.id}.u16`,
      },
      [buffer],
      (detail) =>
        options.onProgress({
          fraction: (done / Math.max(1, todo.length)) * 0.62,
          stage: "解码",
          detail: `${detail} · ${frame.file.name}`,
        }),
    );
    if (result.kind === "error") errors.set(frame.id, result.message);
    else if (result.kind === "decoded") {
      decoded.push({
        id: frame.id,
        width: result.width,
        height: result.height,
        gray: result.gray,
        grayW: result.grayW,
        grayH: result.grayH,
        rgba: result.rgba,
        blur: result.blur,
        meanLinear: result.meanLinear,
        time: result.time,
        camera: result.camera,
      });
    }
    done++;
  }

  const sized = decoded.filter((frame) => frame.width > 0 && frame.height > 0);
  if (sized.length === 0) throw new Error(errors.values().next().value || "没有解出来的画面。");
  const width = sized[0]!.width;
  const height = sized[0]!.height;
  const same = sized.filter((frame) => frame.width === width && frame.height === height);
  for (const frame of sized) {
    if (frame.width !== width || frame.height !== height) errors.set(frame.id, "尺寸和本组第一张不一致");
  }

  options.onProgress({ fraction: 0.62, stage: "对齐", detail: "分块相位相关，校正平移和旋转" });
  const refId = pickReference(
    same.map((frame) => ({
      id: frame.id,
      blur: frame.blur,
      meanLinear: frame.meanLinear,
      psr: 100,
      shiftX: 0,
      shiftY: 0,
    })),
  );
  const ref = same.find((frame) => frame.id === refId) ?? same[0]!;
  const shifts = new Map<string, { dx: number; dy: number; angle: number; psr: number }>();
  let aligned = 0;
  for (const frame of same) {
    guard(runner);
    aligned++;
    options.onProgress({
      fraction: 0.62 + (aligned / same.length) * 0.08,
      stage: "对齐",
      detail: `分块相位相关 ${aligned}/${same.length}`,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    guard(runner);
    if (frame.id === ref.id) {
      shifts.set(frame.id, { dx: 0, dy: 0, angle: 0, psr: 100 });
      continue;
    }
    if (frame.grayW !== ref.grayW || frame.grayH !== ref.grayH) {
      errors.set(frame.id, "预览尺寸不一致");
      continue;
    }
    const shift = alignMoving(ref.gray, frame.gray, ref.grayW, ref.grayH);
    shifts.set(frame.id, {
      dx: shift.dx * (width / frame.grayW),
      dy: shift.dy * (height / frame.grayH),
      angle: shift.angle,
      psr: shift.psr,
    });
  }

  const stats = same
    .filter((frame) => shifts.has(frame.id))
    .map((frame) => {
      const shift = shifts.get(frame.id)!;
      return {
        id: frame.id,
        blur: frame.blur,
        meanLinear: frame.meanLinear,
        psr: shift.psr,
        shiftX: shift.dx,
        shiftY: shift.dy,
      };
    });
  const reasons = classifyFrames(stats, ref.id, width, height);
  const decisions: FrameDecision[] = frames.map((frame) => {
    const error = errors.get(frame.id);
    const reason = reasons.get(frame.id) ?? null;
    const shift = shifts.get(frame.id);
    const info = same.find((item) => item.id === frame.id);
    let included = frame.included;
    if (error) included = false;
    else if (options.autoReject && !frame.pinned) included = !reason && shifts.has(frame.id);
    if (!same.some((item) => item.id === frame.id)) included = false;
    return {
      id: frame.id,
      reason: error ? null : reason,
      shiftX: shift?.dx ?? 0,
      shiftY: shift?.dy ?? 0,
      angle: shift?.angle ?? 0,
      blur: info?.blur ?? 0,
      included,
      error,
    };
  });

  const used = decisions.filter((decision) => decision.included);
  if (used.length === 0) throw new Error("坏帧剔除后没有可合成的画面。可以手动把某一张加回来。");

  const step = Math.max(1, Math.ceil(Math.max(width, height) / 900));
  const tiles = tilesFor(width, height, used.length, options.method, profile.mobile);
  const threads = Math.max(1, Math.min(profile.threads, tiles.length));
  const buckets = Array.from({ length: threads }, () => [] as { y0: number; tileH: number }[]);
  tiles.forEach((tile, index) => buckets[index % threads]!.push(tile));
  const runId = `s-${Math.random().toString(36).slice(2, 8)}`;
  const previewW = Math.ceil(width / step);
  const previewH = Math.ceil(height / step);
  const preview = new Uint8ClampedArray(previewW * previewH * 4);
  for (let i = 3; i < preview.length; i += 4) preview[i] = 255;
  const strips: { name: string; rows: number; y0: number }[] = [];
  let finished = 0;

  options.onProgress({
    fraction: 0.72,
    stage: "合成",
    detail: profile.mobile ? "手机单线程，全尺寸慢慢算" : `${threads} 线程全尺寸合成`,
  });

  await Promise.all(
    buckets.map(async (bucket) => {
      if (bucket.length === 0) return;
      guard(runner);
      const worker = runner.track(
        new Worker(new URL("../../workers/stack.worker.ts", import.meta.url), { type: "module" }),
      );
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setInterval(() => {
            if (runner.cancelled) {
              worker.postMessage({ kind: "cancel" });
              cleanup();
              reject(new Cancelled());
            }
          }, 80);
          const cleanup = () => {
            clearInterval(timer);
            worker.removeEventListener("message", onMessage);
            worker.removeEventListener("error", onError);
          };
          const onError = () => {
            cleanup();
            reject(new Error("合成线程中断了。"));
          };
          const onMessage = (event: MessageEvent<StackOut>) => {
            const data = event.data;
            if (data.kind === "note") return;
            if (data.kind === "error") {
              cleanup();
              reject(new Error(data.message));
              return;
            }
            if (data.kind === "tile") {
              finished++;
              strips.push({ name: `${runId}-y${data.y0}.u16`, rows: data.tileH, y0: data.y0 });
              if (data.preview) {
                let src = 0;
                const rowBytes = previewW * 4;
                for (let y = data.y0; y < data.y0 + data.tileH && y < height; y++) {
                  if (y % step !== 0) continue;
                  const dest = Math.floor(y / step) * rowBytes;
                  preview.set(data.preview.subarray(src, src + rowBytes), dest);
                  src += rowBytes;
                }
              }
              options.onProgress({
                fraction: 0.72 + (finished / tiles.length) * 0.28,
                stage: "合成",
                detail: `全尺寸条带 ${finished}/${tiles.length}`,
              });
              return;
            }
            cleanup();
            resolve();
          };
          worker.addEventListener("message", onMessage);
          worker.addEventListener("error", onError);
          worker.postMessage({
            kind: "stack",
            width,
            height,
            method: options.method,
            kappa: options.kappa,
            step,
            tiles: bucket,
            runId,
            frames: used.map((decision) => ({
              name: `f-${decision.id}.u16`,
              dx: decision.shiftX,
              dy: decision.shiftY,
              angle: decision.angle,
            })),
          });
        });
      } finally {
        runner.release(worker);
      }
    }),
  );

  strips.sort((a, b) => a.y0 - b.y0);
  return {
    width,
    height,
    used: used.length,
    strips: strips.map(({ name, rows }) => ({ name, rows })),
    preview,
    previewW,
    previewH,
    decisions,
    decoded,
  };
}

export async function exportResult(
  runner: Runner,
  format: ExportFormat,
  width: number,
  height: number,
  strips: { name: string; rows: number }[],
  onProgress: (update: ProgressUpdate) => void,
): Promise<Blob> {
  guard(runner);
  const worker = runner.track(
    new Worker(new URL("../../workers/export.worker.ts", import.meta.url), { type: "module" }),
  );
  try {
    return await new Promise<Blob>((resolve, reject) => {
      const timer = setInterval(() => {
        if (runner.cancelled) {
          cleanup();
          reject(new Cancelled());
        }
      }, 80);
      const cleanup = () => {
        clearInterval(timer);
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
      };
      const onError = () => {
        cleanup();
        reject(new Error("导出线程中断了。"));
      };
      const onMessage = (event: MessageEvent<ExportResponse>) => {
        if (event.data.kind === "note") {
          onProgress({ fraction: 0.5, stage: "导出", detail: event.data.detail });
          return;
        }
        if (event.data.kind === "error") {
          cleanup();
          reject(new Error(event.data.message));
          return;
        }
        cleanup();
        resolve(event.data.blob);
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      onProgress({
        fraction: 0.08,
        stage: "导出",
        detail: format === "jpeg" ? "按全尺寸编码 JPEG" : format === "raw16" ? "写出 16-bit RAW" : "写出 8-bit RAW",
      });
      worker.postMessage({ kind: "export", format, width, height, strips });
    });
  } finally {
    runner.release(worker);
  }
}
