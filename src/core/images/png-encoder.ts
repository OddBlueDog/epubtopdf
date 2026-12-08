/**
 * Minimal synchronous PNG encoder for opaque 8-bit RGB and 4-bit/8-bit grayscale images.
 *
 * Canvas `convertToBlob("image/png")` always produces 32-bit RGBA. Direct encoding avoids:
 * - pdfkit's async alpha-splitting Worker (forbidden by our CSP) on EPUB → PDF, and
 * - bloated 4-channel RGBA PNGs on monochrome/text pages during PDF → EPUB.
 */
import { zlibSync } from "fflate";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const COLOR_TYPE_GRAYSCALE = 0;
const COLOR_TYPE_RGB = 2;

export type GrayscaleBitDepth = 4 | 8;

export type PixelRegion = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

/** Precomputed nearest-multiple-of-17 lookup mapping 8-bit luminance [0..255] → 4-bit [0..15]. */
const LUMA_TO_4BIT = Uint8Array.from({ length: 256 }, (_, value) => Math.round(value / 17));

export const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const output = new Uint8Array(12 + data.length);
  const view = new DataView(output.buffer);
  view.setUint32(0, data.length);
  output.set(new TextEncoder().encode(type), 4);
  output.set(data, 8);
  view.setUint32(8 + data.length, crc32(output.subarray(4, 8 + data.length)));
  return output;
};

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
};

const finishPng = (
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  rawScanlines: Uint8Array,
): Uint8Array => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([bitDepth, colorType, 0, 0, 0], 8);

  return concat([
    Uint8Array.from(SIGNATURE),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(rawScanlines, { level: 6 })),
    chunk("IEND", new Uint8Array()),
  ]);
};

/** Exact integer BT.601 luminance: maps monochrome (v,v,v) identically to v (77+150+29 = 256). */
const rgbaLuma = (rgba: Uint8Array | Uint8ClampedArray, offset: number): number =>
  ((rgba[offset] ?? 0) * 77 + (rgba[offset + 1] ?? 0) * 150 + (rgba[offset + 2] ?? 0) * 29) >> 8;

const validateRgbaLength = (
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): void => {
  if (width <= 0 || height <= 0 || rgba.length !== width * height * 4) {
    throw new RangeError(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}`);
  }
};

/**
 * Encodes RGBA pixels (e.g. from `getImageData`) as an RGB PNG. Alpha is discarded, so the
 * caller should composite onto an opaque background first.
 */
export const encodeRgbPng = (
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Uint8Array => {
  validateRgbaLength(width, height, rgba);
  const stride = width * 3 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    // Filter type 0 (None) — zlib does the heavy lifting.
    let target = y * stride + 1;
    let source = y * width * 4;
    for (let x = 0; x < width; x++) {
      raw[target++] = rgba[source] ?? 0;
      raw[target++] = rgba[source + 1] ?? 0;
      raw[target++] = rgba[source + 2] ?? 0;
      source += 4;
    }
  }

  return finishPng(width, height, 8, COLOR_TYPE_RGB, raw);
};

const packGrayscale8 = (
  rgba: Uint8Array | Uint8ClampedArray,
  sourceWidth: number,
  left: number,
  top: number,
  width: number,
  height: number,
): Uint8Array => {
  const stride = width + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    let target = y * stride + 1;
    let source = ((top + y) * sourceWidth + left) * 4;
    for (let x = 0; x < width; x++) {
      raw[target++] = rgbaLuma(rgba, source);
      source += 4;
    }
  }
  return raw;
};

const packGrayscale4 = (
  rgba: Uint8Array | Uint8ClampedArray,
  sourceWidth: number,
  left: number,
  top: number,
  width: number,
  height: number,
): Uint8Array => {
  const rowBytes = (width + 1) >> 1;
  const stride = rowBytes + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    let target = y * stride + 1;
    let source = ((top + y) * sourceWidth + left) * 4;
    for (let x = 0; x < width; x += 2) {
      const high = LUMA_TO_4BIT[rgbaLuma(rgba, source)] ?? 0;
      const low = x + 1 < width ? (LUMA_TO_4BIT[rgbaLuma(rgba, source + 4)] ?? 0) : 0;
      raw[target++] = (high << 4) | low;
      source += 8;
    }
  }
  return raw;
};

/**
 * Encodes an opaque RGBA image (or a cropped sub-region of it without extra copies) as a
 * grayscale PNG (`colorType = 0`). `bitDepth = 4` packs two pixels per byte with 16 evenly
 * spaced grey shades — preserving smooth anti-aliased text at a fraction of RGB/JPEG size.
 */
export const encodeGrayscalePng = (
  sourceWidth: number,
  sourceHeight: number,
  rgba: Uint8Array | Uint8ClampedArray,
  bitDepth: GrayscaleBitDepth = 8,
  region?: PixelRegion,
): Uint8Array => {
  validateRgbaLength(sourceWidth, sourceHeight, rgba);
  const left =
    region === undefined ? 0 : Math.max(0, Math.min(sourceWidth - 1, Math.floor(region.left)));
  const top =
    region === undefined ? 0 : Math.max(0, Math.min(sourceHeight - 1, Math.floor(region.top)));
  const right =
    region === undefined
      ? sourceWidth
      : Math.max(left + 1, Math.min(sourceWidth, Math.ceil(region.right)));
  const bottom =
    region === undefined
      ? sourceHeight
      : Math.max(top + 1, Math.min(sourceHeight, Math.ceil(region.bottom)));
  const width = right - left;
  const height = bottom - top;

  const raw =
    bitDepth === 4
      ? packGrayscale4(rgba, sourceWidth, left, top, width, height)
      : packGrayscale8(rgba, sourceWidth, left, top, width, height);

  return finishPng(width, height, bitDepth, COLOR_TYPE_GRAYSCALE, raw);
};
