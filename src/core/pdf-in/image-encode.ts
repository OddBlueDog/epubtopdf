/**
 * Encodes rendered PDF pages and extracted PDF images into EPUB-ready JPEG or PNG bytes,
 * respecting the chosen `ImageQualityProfile` and flattening alpha onto white paper.
 */
import type { GrayscaleBitDepth } from "@/core/images/png-encoder";
import { encodeGrayscalePng, encodeRgbPng } from "@/core/images/png-encoder";
import type { PixelBounds } from "@/core/pdf-in/crop-bounds";
import type { EncodedImage, EncodedImageMediaType } from "@/core/pdf-in/model";
import type { ImageQualityProfile } from "@/core/settings";

const MAX_EDGE = 4096;

/** Minimal structural subset of `OffscreenCanvas` needed for direct zero-readback encoding. */
export type EncodableCanvas = {
  readonly width: number;
  readonly height: number;
  readonly convertToBlob: (options?: {
    readonly type?: string;
    readonly quality?: number;
  }) => Promise<Blob>;
};

export type CanvasDrawTarget<S = OffscreenCanvas> = EncodableCanvas & {
  width: number;
  height: number;
  readonly getContext: (contextId: "2d") => {
    fillStyle: string | CanvasGradient | CanvasPattern;
    fillRect: (x: number, y: number, w: number, h: number) => void;
    imageSmoothingQuality: ImageSmoothingQuality;
    drawImage: (
      image: S,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ) => void;
  } | null;
};

/** Normalises PDF.js raw image bytes (1bpp greyscale, 24bpp RGB, or 32bpp RGBA) to opaque RGBA. */
export const normalizePdfImageToRgba = (
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  kind: number,
): Uint8ClampedArray => {
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);

  if (kind === 3 && data.length >= pixelCount * 4) {
    // RGBA_32BPP: composite over opaque white.
    for (let i = 0; i < pixelCount; i++) {
      const offset = i * 4;
      const alpha = (data[offset + 3] ?? 255) / 255;
      const inv = 1 - alpha;
      out[offset] = Math.round((data[offset] ?? 255) * alpha + 255 * inv);
      out[offset + 1] = Math.round((data[offset + 1] ?? 255) * alpha + 255 * inv);
      out[offset + 2] = Math.round((data[offset + 2] ?? 255) * alpha + 255 * inv);
      out[offset + 3] = 255;
    }
    return out;
  }

  if (kind === 2 && data.length >= pixelCount * 3) {
    // RGB_24BPP
    for (let i = 0; i < pixelCount; i++) {
      const src = i * 3;
      const dst = i * 4;
      out[dst] = data[src] ?? 255;
      out[dst + 1] = data[src + 1] ?? 255;
      out[dst + 2] = data[src + 2] ?? 255;
      out[dst + 3] = 255;
    }
    return out;
  }

  // GRAYSCALE_1BPP (packed 8 pixels per byte, MSB first, padded per row)
  const rowBytes = Math.ceil(width / 8);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = data[y * rowBytes + (x >> 3)] ?? 0;
      const bit = (byte >> (7 - (x & 7))) & 1;
      const value = bit === 1 ? 255 : 0;
      const dst = (y * width + x) * 4;
      out[dst] = value;
      out[dst + 1] = value;
      out[dst + 2] = value;
      out[dst + 3] = 255;
    }
  }
  return out;
};

/** Computes target dimensions capped by `maxDimension` while keeping aspect ratio intact. */
export const fitDimensions = (
  width: number,
  height: number,
  maxDimension: number | undefined,
): { readonly width: number; readonly height: number } => {
  const longest = Math.max(width, height, 1);
  const limit = Math.min(maxDimension ?? MAX_EDGE, MAX_EDGE);
  if (longest <= limit) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = limit / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

const blobFromCanvas = async (
  canvas: EncodableCanvas,
  mediaType: EncodedImageMediaType,
  jpegQuality: number | undefined,
): Promise<EncodedImage> => {
  const blob = await canvas.convertToBlob(
    mediaType === "image/jpeg"
      ? { type: mediaType, quality: jpegQuality ?? 0.88 }
      : { type: mediaType },
  );
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    mediaType,
    width: canvas.width,
    height: canvas.height,
  };
};

const defaultCreateCanvas = (width: number, height: number): CanvasDrawTarget =>
  new OffscreenCanvas(width, height);

/**
 * Core canvas encoder parameterised over a canvas factory so it can be tested without a DOM.
 */
export const encodeCanvasWithFactory = async <S extends EncodableCanvas>(
  source: S,
  profile: ImageQualityProfile,
  preferJpeg: boolean,
  createCanvas: (width: number, height: number) => CanvasDrawTarget<S>,
  crop?: PixelBounds,
  jpegQualityOverride?: number,
): Promise<EncodedImage> => {
  const wantJpeg =
    jpegQualityOverride !== undefined || profile.jpegQuality !== undefined || preferJpeg;
  const mediaType: EncodedImageMediaType = wantJpeg ? "image/jpeg" : "image/png";
  const jpegQuality = jpegQualityOverride ?? profile.jpegQuality;

  const sx =
    crop === undefined ? 0 : Math.max(0, Math.min(source.width - 1, Math.floor(crop.left)));
  const sy =
    crop === undefined ? 0 : Math.max(0, Math.min(source.height - 1, Math.floor(crop.top)));
  const sr =
    crop === undefined
      ? source.width
      : Math.max(sx + 1, Math.min(source.width, Math.ceil(crop.right)));
  const sb =
    crop === undefined
      ? source.height
      : Math.max(sy + 1, Math.min(source.height, Math.ceil(crop.bottom)));
  const sw = sr - sx;
  const sh = sb - sy;

  const target = fitDimensions(sw, sh, profile.maxDimension);
  const needsCopy =
    sx !== 0 ||
    sy !== 0 ||
    sw !== source.width ||
    sh !== source.height ||
    target.width !== source.width ||
    target.height !== source.height;

  if (!needsCopy) {
    return blobFromCanvas(source, mediaType, jpegQuality);
  }

  const dest = createCanvas(target.width, target.height);
  try {
    const ctx = dest.getContext("2d");
    if (ctx === null) {
      return await blobFromCanvas(source, mediaType, jpegQuality);
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, target.width, target.height);
    return await blobFromCanvas(dest, mediaType, jpegQuality);
  } finally {
    dest.width = 0;
    dest.height = 0;
  }
};

/**
 * Encodes an already-rendered `OffscreenCanvas` directly via native `convertToBlob` without
 * pixel readback. When `crop` or downscaling is needed, performs a single GPU-accelerated
 * `drawImage` crop/scale onto a temporary target canvas and immediately releases it afterwards.
 */
export const encodeCanvasImage = (
  source: OffscreenCanvas,
  profile: ImageQualityProfile,
  preferJpeg: boolean,
  crop?: PixelBounds,
  jpegQualityOverride?: number,
): Promise<EncodedImage> =>
  encodeCanvasWithFactory(
    source,
    profile,
    preferJpeg,
    defaultCreateCanvas,
    crop,
    jpegQualityOverride,
  );

/**
 * Encodes an opaque RGBA buffer (or sub-region of it) as a compact 4-bit or 8-bit grayscale PNG
 * with zero intermediate RGBA crop copies.
 */
export const encodeGrayscaleImage = (
  rgba: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  bitDepth: GrayscaleBitDepth,
  region?: PixelBounds,
): EncodedImage => {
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

  return {
    bytes: encodeGrayscalePng(sourceWidth, sourceHeight, rgba, bitDepth, region),
    mediaType: "image/png",
    width: right - left,
    height: bottom - top,
  };
};

/**
 * Encodes an RGBA pixel buffer as JPEG or lossless PNG according to `profile`.
 * Uses native `OffscreenCanvas.convertToBlob` in browsers & Web Workers (much faster than
 * pure-JS PNG encoding) and falls back cleanly to `encodeRgbPng` in Node tests.
 */
export const encodeRgbaImage = async (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  profile: ImageQualityProfile,
  preferJpeg = false,
): Promise<EncodedImage> => {
  if (typeof OffscreenCanvas !== "undefined") {
    const source = new OffscreenCanvas(width, height);
    try {
      const sourceCtx = source.getContext("2d");
      if (sourceCtx !== null) {
        const imageData = sourceCtx.createImageData(width, height);
        imageData.data.set(rgba);
        sourceCtx.putImageData(imageData, 0, 0);
        return await encodeCanvasImage(source, profile, preferJpeg);
      }
    } finally {
      source.width = 0;
      source.height = 0;
    }
  }

  return {
    bytes: encodeRgbPng(width, height, rgba),
    mediaType: "image/png",
    width,
    height,
  };
};
