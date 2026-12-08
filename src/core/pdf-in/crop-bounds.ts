/**
 * Content bounding-box detection and RGBA cropping for optional fixed-layout margin trimming.
 * Pure, dependency-free image math that runs identically in Web Workers and Node tests.
 */
import type { ViewportRect } from "@/core/pdf-in/model";

export type PixelBounds = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

/** Luminance threshold below which a pixel is treated as ink rather than white page margin. */
const DEFAULT_WHITE_THRESHOLD = 248;

/** Minimum fraction of page dimension kept even on nearly blank pages to avoid bizarre aspect ratios. */
const MIN_CROP_RATIO = 0.25;

/** Endian-independent 32-bit values for opaque white (255,255,255,255) and fully transparent (0,0,0,0). */
const OPAQUE_WHITE_U32 = 0xffff_ffff;
const TRANSPARENT_U32 = 0x0000_0000;

const isContentPixel = (rgba: Uint8ClampedArray, offset: number, threshold: number): boolean => {
  const alpha = rgba[offset + 3] ?? 255;
  if (alpha < 10) {
    return false;
  }
  const r = rgba[offset] ?? 255;
  const g = rgba[offset + 1] ?? 255;
  const b = rgba[offset + 2] ?? 255;
  return r < threshold || g < threshold || b < threshold;
};

const isContentAt = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  pixelIndex: number,
  threshold: number,
): boolean => {
  if (pixels32 !== undefined) {
    const packed = pixels32[pixelIndex];
    if (packed === OPAQUE_WHITE_U32 || packed === TRANSPARENT_U32) {
      return false;
    }
  }
  return isContentPixel(rgba, pixelIndex * 4, threshold);
};

const rowHasContent = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  y: number,
  width: number,
  threshold: number,
): boolean => {
  const rowStart = y * width;
  for (let x = 0; x < width; x++) {
    if (isContentAt(rgba, pixels32, rowStart + x, threshold)) {
      return true;
    }
  }
  return false;
};

const colHasContent = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  x: number,
  top: number,
  bottom: number,
  width: number,
  threshold: number,
): boolean => {
  for (let y = top; y <= bottom; y++) {
    if (isContentAt(rgba, pixels32, y * width + x, threshold)) {
      return true;
    }
  }
  return false;
};

/**
 * Finds the tight pixel bounding box of non-white content in an RGBA buffer by scanning inward
 * from all four edges with a 32-bit fast path for white/transparent pixels.
 * Returns `undefined` when the entire image is blank/white.
 */
export const findRgbaContentBounds = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  whiteThreshold = DEFAULT_WHITE_THRESHOLD,
): PixelBounds | undefined => {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return undefined;
  }

  const pixels32 =
    rgba.byteOffset % 4 === 0
      ? new Uint32Array(rgba.buffer, rgba.byteOffset, width * height)
      : undefined;

  let top = -1;
  for (let y = 0; y < height; y++) {
    if (rowHasContent(rgba, pixels32, y, width, whiteThreshold)) {
      top = y;
      break;
    }
  }
  if (top === -1) {
    return undefined;
  }

  let bottom = top;
  for (let y = height - 1; y > top; y--) {
    if (rowHasContent(rgba, pixels32, y, width, whiteThreshold)) {
      bottom = y;
      break;
    }
  }

  let left = 0;
  for (let x = 0; x < width; x++) {
    if (colHasContent(rgba, pixels32, x, top, bottom, width, whiteThreshold)) {
      left = x;
      break;
    }
  }

  let right = left;
  for (let x = width - 1; x > left; x--) {
    if (colHasContent(rgba, pixels32, x, top, bottom, width, whiteThreshold)) {
      right = x;
      break;
    }
  }

  return { left, top, right: right + 1, bottom: bottom + 1 };
};

/**
 * Converts a detected pixel content box into a padded, clamped crop rectangle in viewport points.
 * Falls back to the full page when `bounds` is absent (blank page).
 */
export const computeCropViewport = (
  pageWidth: number,
  pageHeight: number,
  pixelWidth: number,
  pixelHeight: number,
  bounds: PixelBounds | undefined,
  paddingPt: number,
): ViewportRect => {
  const full: ViewportRect = { left: 0, top: 0, width: pageWidth, height: pageHeight };
  if (bounds === undefined || pixelWidth <= 0 || pixelHeight <= 0) {
    return full;
  }

  const scaleX = pageWidth / pixelWidth;
  const scaleY = pageHeight / pixelHeight;
  const pad = Math.max(0, paddingPt);

  let left = Math.max(0, bounds.left * scaleX - pad);
  let top = Math.max(0, bounds.top * scaleY - pad);
  let right = Math.min(pageWidth, bounds.right * scaleX + pad);
  let bottom = Math.min(pageHeight, bounds.bottom * scaleY + pad);

  const minWidth = pageWidth * MIN_CROP_RATIO;
  const minHeight = pageHeight * MIN_CROP_RATIO;

  if (right - left < minWidth) {
    const center = (left + right) / 2;
    left = Math.max(0, Math.min(pageWidth - minWidth, center - minWidth / 2));
    right = Math.min(pageWidth, left + minWidth);
  }
  if (bottom - top < minHeight) {
    const center = (top + bottom) / 2;
    top = Math.max(0, Math.min(pageHeight - minHeight, center - minHeight / 2));
    bottom = Math.min(pageHeight, top + minHeight);
  }

  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
};

/** Crops a rectangular sub-region out of an RGBA pixel buffer. */
export const cropRgbaBuffer = (
  rgba: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  crop: PixelBounds,
): { readonly rgba: Uint8ClampedArray; readonly width: number; readonly height: number } => {
  const left = Math.max(0, Math.min(sourceWidth - 1, Math.floor(crop.left)));
  const top = Math.max(0, Math.min(sourceHeight - 1, Math.floor(crop.top)));
  const right = Math.max(left + 1, Math.min(sourceWidth, Math.ceil(crop.right)));
  const bottom = Math.max(top + 1, Math.min(sourceHeight, Math.ceil(crop.bottom)));
  const width = right - left;
  const height = bottom - top;
  const out = new Uint8ClampedArray(width * height * 4);

  for (let row = 0; row < height; row++) {
    const srcStart = ((top + row) * sourceWidth + left) * 4;
    out.set(rgba.subarray(srcStart, srcStart + width * 4), row * width * 4);
  }
  return { rgba: out, width, height };
};
