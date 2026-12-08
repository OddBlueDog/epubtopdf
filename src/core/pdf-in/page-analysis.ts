/**
 * Single-pass pixel analysis, horizontal ink-band splitting, and ink-box placement math
 * for fixed-layout PDF pages.
 *
 * Classifies rendered RGBA regions into blank, monochrome text/line-art, continuous-tone
 * monochrome photo, or colour — and splits pages across large blank vertical gaps into tight
 * positioned bands so empty whitespace stores zero bytes and repeated headers, footers, or
 * rules deduplicate to a single shared image across the entire EPUB.
 */
import type { GrayscaleBitDepth } from "@/core/images/png-encoder";
import type { PixelBounds } from "@/core/pdf-in/crop-bounds";
import { computeCropViewport, findRgbaContentBounds } from "@/core/pdf-in/crop-bounds";
import type { ViewportRect } from "@/core/pdf-in/model";
import type { ImageQualityId } from "@/core/settings";

export type PageColorProfile = "blank" | "monochrome-text" | "monochrome-photo" | "color";

export type PagePixelAnalysis = {
  /** Tight pixel bounds of non-white ink, or `undefined` when the page is blank white. */
  readonly inkBounds: PixelBounds | undefined;
  /** Colour and tonal classification of the content inside `inkBounds`. */
  readonly colorProfile: PageColorProfile;
};

export type PageEncodingFormat = "auto" | "jpeg" | "png";

export type ResolvedPageEncoding =
  | { readonly kind: "grayscale-png"; readonly bitDepth: GrayscaleBitDepth }
  | { readonly kind: "png" }
  | { readonly kind: "jpeg"; readonly quality: number };

const OPAQUE_WHITE_U32 = 0xffff_ffff;
const TRANSPARENT_U32 = 0x0000_0000;
const CHROMA_THRESHOLD = 10;
const WHITE_LUMA = 248;
const WHITE_CHANNEL = 248;
const MIDTONE_MIN = 24;
const MIDTONE_MAX = 232;
const SMOOTH_STEP_MAX = 24;
const MIN_PHOTO_PIXELS = 1000;
const SMOOTH_MIDTONE_RATIO = 0.25;
const INK_CROP_AREA_THRESHOLD = 0.95;
const MULTI_BAND_AREA_RATIO = 0.85;
const MAX_INK_BANDS = 8;

const JPEG_QUALITY_BY_PROFILE: Readonly<Record<ImageQualityId, number>> = {
  original: 0.94,
  balanced: 0.85,
  compact: 0.72,
};

type RowScanResult =
  | { readonly isColor: true }
  | {
      readonly isColor: false;
      readonly nonWhite: number;
      readonly smoothMidtones: number;
    };

const isMidtone = (luma: number): boolean => luma >= MIDTONE_MIN && luma <= MIDTONE_MAX;

const makePixels32 = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint32Array | undefined =>
  rgba.byteOffset % 4 === 0
    ? new Uint32Array(rgba.buffer, rgba.byteOffset, width * height)
    : undefined;

const isInkPixelAt = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  pixelIndex: number,
): boolean => {
  if (pixels32 !== undefined) {
    const packed = pixels32[pixelIndex];
    if (packed === OPAQUE_WHITE_U32 || packed === TRANSPARENT_U32) {
      return false;
    }
  }
  const offset = pixelIndex * 4;
  if ((rgba[offset + 3] ?? 255) < 10) {
    return false;
  }
  return (
    (rgba[offset] ?? 255) < WHITE_CHANNEL ||
    (rgba[offset + 1] ?? 255) < WHITE_CHANNEL ||
    (rgba[offset + 2] ?? 255) < WHITE_CHANNEL
  );
};

const rowHasInkInRange = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  y: number,
  left: number,
  right: number,
  width: number,
): boolean => {
  const rowBase = y * width;
  for (let x = left; x < right; x++) {
    if (isInkPixelAt(rgba, pixels32, rowBase + x)) {
      return true;
    }
  }
  return false;
};

const colHasInkInBand = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  x: number,
  top: number,
  bottom: number,
  width: number,
): boolean => {
  for (let y = top; y < bottom; y++) {
    if (isInkPixelAt(rgba, pixels32, y * width + x)) {
      return true;
    }
  }
  return false;
};

const scanRowTones = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  y: number,
  left: number,
  right: number,
  width: number,
): RowScanResult => {
  let nonWhite = 0;
  let smoothMidtones = 0;
  let prevLuma = -1;
  const rowBase = y * width;

  for (let x = left; x < right; x++) {
    const pixelIndex = rowBase + x;
    if (pixels32 !== undefined) {
      const packed = pixels32[pixelIndex];
      if (packed === OPAQUE_WHITE_U32 || packed === TRANSPARENT_U32) {
        prevLuma = -1;
        continue;
      }
    }

    const offset = pixelIndex * 4;
    const alpha = rgba[offset + 3] ?? 255;
    if (alpha < 10) {
      prevLuma = -1;
      continue;
    }

    const r = rgba[offset] ?? 255;
    const g = rgba[offset + 1] ?? 255;
    const b = rgba[offset + 2] ?? 255;
    const maxChannel = Math.max(r, g, b);
    const minChannel = Math.min(r, g, b);
    if (maxChannel - minChannel > CHROMA_THRESHOLD) {
      return { isColor: true };
    }

    const luma = (r * 77 + g * 150 + b * 29) >> 8;
    if (luma < WHITE_LUMA) {
      nonWhite += 1;
    }
    const delta = prevLuma >= 0 ? Math.abs(luma - prevLuma) : 0;
    if (isMidtone(luma) && isMidtone(prevLuma) && delta >= 1 && delta <= SMOOTH_STEP_MAX) {
      smoothMidtones += 1;
    }
    prevLuma = luma;
  }

  return { isColor: false, nonWhite, smoothMidtones };
};

/** Classifies the colour and tonal profile inside a specific pixel region. */
export const classifyRgbaRegion = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  region: PixelBounds,
): Exclude<PageColorProfile, "blank"> => {
  const pixels32 = makePixels32(rgba, width, height);
  let nonWhite = 0;
  let smoothMidtones = 0;

  const top = Math.max(0, Math.floor(region.top));
  const bottom = Math.min(height, Math.ceil(region.bottom));
  const left = Math.max(0, Math.floor(region.left));
  const right = Math.min(width, Math.ceil(region.right));

  for (let y = top; y < bottom; y++) {
    const row = scanRowTones(rgba, pixels32, y, left, right, width);
    if (row.isColor) {
      return "color";
    }
    nonWhite += row.nonWhite;
    smoothMidtones += row.smoothMidtones;
  }

  const isContinuousTone =
    nonWhite >= MIN_PHOTO_PIXELS && smoothMidtones / nonWhite >= SMOOTH_MIDTONE_RATIO;
  return isContinuousTone ? "monochrome-photo" : "monochrome-text";
};

/**
 * Analyses a rendered RGBA page buffer to find its tight ink bounding box and classify
 * its colour/tonal profile. Only pixels inside the ink box are inspected for chroma/tones,
 * and colour detection short-circuits on the first saturated pixel.
 */
export const analyzeRgbaPage = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): PagePixelAnalysis => {
  const inkBounds = findRgbaContentBounds(rgba, width, height);
  if (inkBounds === undefined) {
    return { inkBounds: undefined, colorProfile: "blank" };
  }
  return {
    inkBounds,
    colorProfile: classifyRgbaRegion(rgba, width, height, inkBounds),
  };
};

const tightenBandX = (
  rgba: Uint8ClampedArray,
  pixels32: Uint32Array | undefined,
  outerLeft: number,
  outerRight: number,
  top: number,
  bottom: number,
  width: number,
): PixelBounds => {
  let left = outerLeft;
  for (let x = outerLeft; x < outerRight; x++) {
    if (colHasInkInBand(rgba, pixels32, x, top, bottom, width)) {
      left = x;
      break;
    }
  }
  let right = left + 1;
  for (let x = outerRight - 1; x > left; x--) {
    if (colHasInkInBand(rgba, pixels32, x, top, bottom, width)) {
      right = x + 1;
      break;
    }
  }
  return { left, top, right, bottom };
};

const mergeClosestBands = (bands: PixelBounds[], maxBands: number): PixelBounds[] => {
  const merged = [...bands];
  while (merged.length > maxBands) {
    let bestIndex = 0;
    let smallestGap = Number.POSITIVE_INFINITY;
    for (let i = 0; i < merged.length - 1; i++) {
      const current = merged[i];
      const next = merged[i + 1];
      if (current !== undefined && next !== undefined) {
        const gap = next.top - current.bottom;
        if (gap < smallestGap) {
          smallestGap = gap;
          bestIndex = i;
        }
      }
    }
    const first = merged[bestIndex];
    const second = merged[bestIndex + 1];
    if (first === undefined || second === undefined) {
      break;
    }
    merged.splice(bestIndex, 2, {
      left: Math.min(first.left, second.left),
      top: first.top,
      right: Math.max(first.right, second.right),
      bottom: second.bottom,
    });
  }
  return merged;
};

const boundsArea = (bounds: PixelBounds): number =>
  Math.max(0, bounds.right - bounds.left) * Math.max(0, bounds.bottom - bounds.top);

/**
 * Splits a page's outer ink box vertically across contiguous blank-white gaps of at least
 * `minGapPx` rows and tightens each band's horizontal X bounds. Returns `[outerBounds]` when
 * splitting does not reduce total ink area by at least 15%.
 */
export const findRgbaInkBands = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  outerBounds: PixelBounds,
  minGapPx?: number,
): readonly PixelBounds[] => {
  const gapThreshold = minGapPx ?? Math.max(16, Math.round(height * 0.015));
  const pixels32 = makePixels32(rgba, width, height);

  const verticalSpans: { readonly top: number; readonly bottom: number }[] = [];
  let y = outerBounds.top;
  while (y < outerBounds.bottom) {
    while (
      y < outerBounds.bottom &&
      !rowHasInkInRange(rgba, pixels32, y, outerBounds.left, outerBounds.right, width)
    ) {
      y += 1;
    }
    if (y >= outerBounds.bottom) {
      break;
    }
    const top = y;
    let bottom = y + 1;
    let blankRun = 0;
    y += 1;
    while (y < outerBounds.bottom) {
      if (rowHasInkInRange(rgba, pixels32, y, outerBounds.left, outerBounds.right, width)) {
        bottom = y + 1;
        blankRun = 0;
      } else {
        blankRun += 1;
        if (blankRun >= gapThreshold) {
          break;
        }
      }
      y += 1;
    }
    verticalSpans.push({ top, bottom });
  }

  if (verticalSpans.length <= 1) {
    return [outerBounds];
  }

  const tightened = verticalSpans.map((span) =>
    tightenBandX(rgba, pixels32, outerBounds.left, outerBounds.right, span.top, span.bottom, width),
  );
  const capped = mergeClosestBands(tightened, MAX_INK_BANDS);
  const splitArea = capped.reduce((sum, band) => sum + boundsArea(band), 0);
  if (splitArea >= boundsArea(outerBounds) * MULTI_BAND_AREA_RATIO) {
    return [outerBounds];
  }
  return capped;
};

/**
 * Expands `bounds` by `padPx` on every side and clamps to `clip`, ensuring anti-aliased
 * edge pixels are preserved cleanly when cropping.
 */
export const padPixelBounds = (bounds: PixelBounds, clip: PixelBounds, padPx = 2): PixelBounds => {
  const left = Math.max(clip.left, Math.floor(bounds.left) - padPx);
  const top = Math.max(clip.top, Math.floor(bounds.top) - padPx);
  const right = Math.min(clip.right, Math.ceil(bounds.right) + padPx);
  const bottom = Math.min(clip.bottom, Math.ceil(bounds.bottom) + padPx);
  return {
    left,
    top,
    right: Math.max(left + 1, right),
    bottom: Math.max(top + 1, bottom),
  };
};

/**
 * Computes the viewport-local CSS placement rectangle (in PDF points) for a cropped ink
 * region inside `viewport`. Returns `undefined` when the ink crop covers at least 95% of
 * the viewport area, indicating full-bleed placement is just as small and simpler.
 */
export const computeInkPlacement = (
  baseWidth: number,
  baseHeight: number,
  pixelWidth: number,
  pixelHeight: number,
  viewport: ViewportRect,
  inkCrop: PixelBounds,
): ViewportRect | undefined => {
  if (pixelWidth <= 0 || pixelHeight <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return undefined;
  }

  const ptPerPxX = baseWidth / pixelWidth;
  const ptPerPxY = baseHeight / pixelHeight;
  const left = Math.max(0, inkCrop.left * ptPerPxX - viewport.left);
  const top = Math.max(0, inkCrop.top * ptPerPxY - viewport.top);
  const right = Math.min(viewport.width, inkCrop.right * ptPerPxX - viewport.left);
  const bottom = Math.min(viewport.height, inkCrop.bottom * ptPerPxY - viewport.top);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);

  if (width <= 0 || height <= 0) {
    return undefined;
  }

  const areaRatio = (width * height) / (viewport.width * viewport.height);
  if (areaRatio >= INK_CROP_AREA_THRESHOLD) {
    return undefined;
  }

  return { left, top, width, height };
};

/**
 * Selects the optimal page image encoding for a region's colour profile, chosen format,
 * and quality preset:
 * - `auto`: 4-bit grayscale PNG for crisp B&W text/line-art (8-bit lossless in `original`),
 *   JPEG for colour regions and continuous-tone B&W photos (lossless PNG in `original`).
 * - `png`: always lossless PNG (8-bit grayscale for monochrome, full RGB/RGBA for colour).
 * - `jpeg`: always JPEG with quality derived from the quality preset.
 */
export const choosePageEncoding = (
  colorProfile: Exclude<PageColorProfile, "blank">,
  format: PageEncodingFormat,
  qualityId: ImageQualityId,
): ResolvedPageEncoding => {
  if (format === "jpeg") {
    return { kind: "jpeg", quality: JPEG_QUALITY_BY_PROFILE[qualityId] };
  }
  if (format === "png") {
    return colorProfile === "color" ? { kind: "png" } : { kind: "grayscale-png", bitDepth: 8 };
  }

  if (qualityId === "original") {
    return colorProfile === "color" ? { kind: "png" } : { kind: "grayscale-png", bitDepth: 8 };
  }
  if (colorProfile === "monochrome-text") {
    return { kind: "grayscale-png", bitDepth: 4 };
  }
  return { kind: "jpeg", quality: JPEG_QUALITY_BY_PROFILE[qualityId] };
};

export type PlannedImageBand = {
  readonly cropPixels: PixelBounds | undefined;
  readonly placement: ViewportRect | undefined;
  readonly encoding: ResolvedPageEncoding;
};

export type PageRenderPlan = {
  readonly viewport: ViewportRect;
  /** Empty for blank omitted pages; 1+ bands for encoded pages. */
  readonly bands: readonly PlannedImageBand[];
};

export type PageRenderPlanInput = {
  readonly rgba: Uint8ClampedArray;
  readonly baseWidth: number;
  readonly baseHeight: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly trimMargins: boolean;
  readonly trimPaddingPt: number;
  readonly optimizeFileSize: boolean;
  /** Keeps the full page rectangle intact (e.g. cover page thumbnail). */
  readonly keepFullFrame: boolean;
  readonly pageFormat: PageEncodingFormat;
  readonly imageQualityId: ImageQualityId;
};

/**
 * Pure planner shared by both browser/Worker and Node page renderers: detects ink bounds,
 * splits large blank gaps into tight horizontal bands, classifies each band independently,
 * and chooses the optimal encoding for every band.
 */
export const planPageRender = ({
  rgba,
  baseWidth,
  baseHeight,
  pixelWidth,
  pixelHeight,
  trimMargins,
  trimPaddingPt,
  optimizeFileSize,
  keepFullFrame,
  pageFormat,
  imageQualityId,
}: PageRenderPlanInput): PageRenderPlan => {
  const outerInk = findRgbaContentBounds(rgba, pixelWidth, pixelHeight);
  const viewport: ViewportRect = trimMargins
    ? computeCropViewport(baseWidth, baseHeight, pixelWidth, pixelHeight, outerInk, trimPaddingPt)
    : { left: 0, top: 0, width: baseWidth, height: baseHeight };

  if (outerInk === undefined) {
    if (optimizeFileSize && !keepFullFrame) {
      return { viewport, bands: [] };
    }
    return {
      viewport,
      bands: [
        {
          cropPixels: undefined,
          placement: undefined,
          encoding: choosePageEncoding("monochrome-text", pageFormat, imageQualityId),
        },
      ],
    };
  }

  const scaleX = pixelWidth / baseWidth;
  const scaleY = pixelHeight / baseHeight;
  const vpClip: PixelBounds = trimMargins
    ? {
        left: Math.max(0, Math.floor(viewport.left * scaleX)),
        top: Math.max(0, Math.floor(viewport.top * scaleY)),
        right: Math.min(pixelWidth, Math.ceil((viewport.left + viewport.width) * scaleX)),
        bottom: Math.min(pixelHeight, Math.ceil((viewport.top + viewport.height) * scaleY)),
      }
    : { left: 0, top: 0, right: pixelWidth, bottom: pixelHeight };

  if (!optimizeFileSize || keepFullFrame) {
    const profile = classifyRgbaRegion(rgba, pixelWidth, pixelHeight, outerInk);
    return {
      viewport,
      bands: [
        {
          cropPixels: trimMargins ? vpClip : undefined,
          placement: undefined,
          encoding: choosePageEncoding(profile, pageFormat, imageQualityId),
        },
      ],
    };
  }

  const rawBands = findRgbaInkBands(rgba, pixelWidth, pixelHeight, outerInk);
  const bands: PlannedImageBand[] = rawBands.map((band) => {
    const padded = padPixelBounds(band, vpClip, 2);
    const placement = computeInkPlacement(
      baseWidth,
      baseHeight,
      pixelWidth,
      pixelHeight,
      viewport,
      padded,
    );
    const profile = classifyRgbaRegion(rgba, pixelWidth, pixelHeight, band);
    const cropPixels = placement === undefined ? (trimMargins ? vpClip : undefined) : padded;
    return {
      cropPixels,
      placement,
      encoding: choosePageEncoding(profile, pageFormat, imageQualityId),
    };
  });

  return { viewport, bands };
};
