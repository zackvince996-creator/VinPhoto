import type { FileKind } from "./kinds.ts";
import type { StackMethod } from "./stack-tile.ts";

export type { StackMethod };

export type InspectRequest = {
  kind: "inspect";
  id: string;
  name: string;
  fileKind: FileKind;
  buffer: ArrayBuffer;
};

export type DecodeRequest = {
  kind: "decode";
  id: string;
  name: string;
  fileKind: FileKind;
  buffer: ArrayBuffer;
  storeName: string;
};

export type DecodeResponse = {
  kind: "decoded";
  id: string;
  width: number;
  height: number;
  time: number | null;
  camera: string;
  gray: Float32Array;
  rgba: Uint8ClampedArray;
  grayW: number;
  grayH: number;
  blur: number;
  meanLinear: number;
};

export type InspectResponse = {
  kind: "inspected";
  id: string;
  width: number;
  height: number;
  time: number | null;
  camera: string;
  thumb: Uint8Array | null;
  thumbType: string;
  mark?: string | null;
  burst?: string | null;
};

export type WorkerNote = { kind: "note"; id: string; detail: string };
export type WorkerError = { kind: "error"; id: string; message: string };

export type DecodeOut = DecodeResponse | InspectResponse | WorkerNote | WorkerError;

export type StackTile = { y0: number; tileH: number };

export type StackRequest = {
  kind: "stack";
  width: number;
  height: number;
  method: StackMethod;
  kappa: number;
  step: number;
  tiles: StackTile[];
  frames: { name: string; dx: number; dy: number; angle: number }[];
  runId: string;
};

export type StackTileDone = {
  kind: "tile";
  y0: number;
  tileH: number;
  preview: Uint8ClampedArray | null;
};

export type StackDone = { kind: "stack-done" };
export type StackOut = StackTileDone | StackDone | WorkerNote | WorkerError;

export type ExportFormat = "jpeg" | "raw8" | "raw16";

export type ExportRequest = {
  kind: "export";
  format: ExportFormat;
  width: number;
  height: number;
  strips: { name: string; rows: number }[];
};

export type ExportResponse = { kind: "exported"; blob: Blob } | WorkerNote | WorkerError;
