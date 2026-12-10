export type MergeOptions = {
  refId: string;
  starry: boolean;
  skyId: string;
  horizonBias: number;
  feather: number;
  align: boolean;
  mesh: boolean;
  deghost: boolean;
  deghostStrength?: number;
};

export type ExportOptions = {
  format: "tiff" | "jpeg";
  depth: 8 | 16;
  jpegQuality: number;
};

export type ReadyPayload = {
  type: "ready";
  id: string;
  name: string;
  width: number;
  height: number;
  kindLabel: string;
  camera: string | null;
  shutter: number | null;
  iso: number | null;
  fnumber: number | null;
  ev: number | null;
  meanLuma: number;
  thumb: ArrayBuffer;
};

export type WorkerIn =
  | { type: "ingest"; id: string; name: string; buffer: ArrayBuffer }
  | { type: "drop"; id: string }
  | { type: "clear" }
  | { type: "demo" }
  | { type: "merge"; options: MergeOptions }
  | { type: "export"; options: ExportOptions };

export type WorkerOut =
  | ReadyPayload
  | { type: "cleared" }
  | { type: "done" }
  | { type: "progress"; ratio: number; stage: string }
  | {
      type: "result";
      width: number;
      height: number;
      preview: ArrayBuffer;
      reference: ArrayBuffer;
      skyCoverage: number;
      alignConfidence: number;
    }
  | { type: "file"; file: ArrayBuffer; filename: string; mime: string }
  | { type: "error"; message: string; id?: string };
