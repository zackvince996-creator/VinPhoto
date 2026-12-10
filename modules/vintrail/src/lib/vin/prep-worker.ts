import { fitLongEdge, suppressHotPixels } from "./image";
import { bitmapFileToRgb } from "./raster";
import { decodeTiffRgb } from "./tiff";

type Req = {
  id: number;
  kind: "bitmap" | "tiff";
  bytes: ArrayBuffer;
  longEdge: number;
  hot: boolean;
};

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Req>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = async (event: MessageEvent<Req>) => {
  const { id, kind, bytes, longEdge, hot } = event.data;
  try {
    const rgb =
      kind === "tiff"
        ? fitLongEdge(await decodeTiffRgb(bytes), longEdge)
        : await bitmapFileToRgb(new Blob([bytes]), longEdge);
    if (hot) suppressHotPixels(rgb.data, rgb.width, rgb.height);
    scope.postMessage({ id, w: rgb.width, h: rgb.height, buffer: rgb.data.buffer }, [rgb.data.buffer]);
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : "解码失败" });
  }
};
