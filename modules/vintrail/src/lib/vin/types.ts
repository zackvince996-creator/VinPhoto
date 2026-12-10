export type BlendMode = "max" | "mean";
export type AlignMode = "off" | "translation" | "similarity" | "distortion";
export type GroupMode = "perGroup" | "groupCount" | "time";
export type ExportFormat = "jpg" | "png" | "tiff8" | "tiff16";
export type SortMode = "name" | "time";

export type Settings = {
  blend: BlendMode;
  align: AlignMode;
  longEdge: number;
  groupMode: GroupMode;
  groupValue: number;
  mergeGroups: boolean;
  exposureMatch: boolean;
  rejectOutliers: boolean;
  hotPixel: boolean;
  streakReject: boolean;
  autoCrop: boolean;
  jpgQuality: number;
  exportFormat: ExportFormat;
  sort: SortMode;
};

export type FrameInfo = {
  id: string;
  file: File;
  name: string;
  size: number;
  time: number | null;
  width: number | null;
  height: number | null;
};

export type Rgb16 = {
  width: number;
  height: number;
  data: Uint16Array;
};

export const DEFAULT_SETTINGS: Settings = {
  blend: "max",
  align: "off",
  longEdge: 1600,
  groupMode: "perGroup",
  groupValue: 30,
  mergeGroups: true,
  exposureMatch: true,
  rejectOutliers: true,
  hotPixel: true,
  streakReject: false,
  autoCrop: true,
  jpgQuality: 0.92,
  exportFormat: "jpg",
  sort: "name",
};

export const LONG_EDGE_OPTIONS = [
  { value: 1280, label: "流畅", hint: "长边 1280" },
  { value: 1600, label: "标准", hint: "长边 1600" },
  { value: 2048, label: "均衡", hint: "长边 2048" },
  { value: 3200, label: "精细", hint: "长边 3200" },
  { value: 4096, label: "高清", hint: "长边 4096" },
  { value: 0, label: "原尺寸", hint: "不缩小" },
] as const;
