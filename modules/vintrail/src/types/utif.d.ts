declare module "utif" {
  interface TiffIfd {
    width?: number;
    height?: number;
    data?: Uint8Array;
    t258?: number[];
    t262?: number[];
    t274?: number[];
    t277?: number[];
    t284?: number[];
    [key: string]: unknown;
  }
  interface UtifApi {
    decode: (buff: ArrayBuffer) => TiffIfd[];
    decodeImage: (buff: ArrayBuffer, img: TiffIfd) => void;
    toRGBA8: (img: TiffIfd) => Uint8Array;
  }
  const UTIF: UtifApi;
  export default UTIF;
}
