const RAW = new Set([
  "arw",
  "cr2",
  "cr3",
  "crw",
  "nef",
  "nrw",
  "raf",
  "orf",
  "rw2",
  "pef",
  "srw",
  "erf",
  "raw",
  "dng",
  "3fr",
  "fff",
  "iiq",
  "rwl",
  "mef",
  "mos",
  "x3f",
  "sr2",
  "srf",
  "dcr",
  "kdc",
  "mrw",
]);

export type FileKind = "jpeg" | "tiff" | "raw" | "unknown";

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function fileKind(name: string): FileKind {
  const ext = extensionOf(name);
  if (ext === "jpg" || ext === "jpeg" || ext === "jpe") return "jpeg";
  if (ext === "tif" || ext === "tiff") return "tiff";
  if (RAW.has(ext)) return "raw";
  return "unknown";
}

export const ACCEPT =
  ".jpg,.jpeg,.jpe,.tif,.tiff,.dng,.arw,.cr2,.cr3,.crw,.nef,.nrw,.raf,.orf,.rw2,.pef,.srw,.erf,.raw,.3fr,.fff,.iiq,.rwl,.mef,.mos,.x3f,.sr2,.srf,.dcr,.kdc,.mrw";

export const MAX_FRAMES = 32;
