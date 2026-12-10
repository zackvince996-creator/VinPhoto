import { copyFile } from "node:fs/promises";

const decoderEntry = import.meta.resolve("@wasmedia/wlibraw");
const source = new URL("./wlibraw.wasm", decoderEntry);
const target = new URL("../src/lib/stack/wlibraw.wasm", import.meta.url);

await copyFile(source, target);
