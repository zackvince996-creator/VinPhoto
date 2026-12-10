declare module "utif" {
  export interface UtifIfd {
    width?: number;
    height?: number;
    data?: Uint8Array;
    isLE?: boolean;
    t256?: number[];
    t257?: number[];
    t258?: number[];
    t259?: number[];
    t262?: number[];
    t274?: number[];
    t277?: number[];
    t278?: number[];
    t284?: number[];
    t306?: Array<string | Uint8Array>;
    exifIFD?: UtifIfd;
    t36867?: Array<string | Uint8Array>;
    [key: string]: unknown;
  }

  const UTIF: {
    decode(buffer: ArrayBuffer | Uint8Array): UtifIfd[];
    decodeImage(buffer: ArrayBuffer | Uint8Array, image: UtifIfd, ifds?: UtifIfd[]): void;
  };

  export default UTIF;
}
