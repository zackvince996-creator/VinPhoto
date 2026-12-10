declare module "utif" {
  export interface TiffIfd {
    width?: number;
    height?: number;
    data?: Uint8Array;
    t256?: number[];
    t257?: number[];
    t258?: number[];
    t262?: number[];
    t274?: number[];
    t277?: number[];
    [key: string]: unknown;
  }

  interface UtifApi {
    decode: (buff: ArrayBuffer | Uint8Array) => TiffIfd[];
    decodeImage: (buff: ArrayBuffer | Uint8Array, img: TiffIfd, ifds: TiffIfd[]) => void;
    toRGBA8: (img: TiffIfd) => Uint8Array;
  }

  const UTIF: UtifApi;
  export default UTIF;
}
