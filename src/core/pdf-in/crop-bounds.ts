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

/**
 * Finds the tight pixel bounding box of non-white content in an RGBA buffer.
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

  let top = height;
  let bottom = -1;
  let left = width;
  let right = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (isContentPixel(rgba, rowOffset + x * 4, whiteThreshold)) {
        if (y < top) {
          top = y;
        }
        if (y > bottom) {
          bottom = y;
        }
        if (x < left) {
          left = x;
        }
        if (x > right) {
          right = x;
        }
      }
    }
  }

  if (bottom < top || right < left) {
    return undefined;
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
