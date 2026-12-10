export const STORE_NAME = "diezhen";

export async function storeDir(): Promise<FileSystemDirectoryHandle> {
  if (!navigator.storage?.getDirectory) {
    throw new Error("这个浏览器没有本地文件空间。请换新版 Chrome、Edge 或 Safari，才能按全尺寸处理。");
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(STORE_NAME, { create: true });
}

export async function wipeStore(): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(STORE_NAME, { recursive: true });
  } catch {
    /* nothing stored yet */
  }
}

export async function writeBytes(name: string, bytes: Uint8Array): Promise<void> {
  const dir = await storeDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const access = await handle.createSyncAccessHandle();
  try {
    access.truncate(0);
    const chunk = 8 * 1024 * 1024;
    for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
      const view = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunk));
      const piece = new Uint8Array(view.byteLength);
      piece.set(view);
      access.write(piece, { at: offset });
    }
    access.flush();
  } finally {
    access.close();
  }
}

export async function readRange(name: string, start: number, end: number): Promise<Uint8Array> {
  const dir = await storeDir();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

export function bytesOf(data: Uint16Array): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function cloneBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
