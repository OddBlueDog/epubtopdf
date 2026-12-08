/**
 * PDF-to-EPUB conversion settings: the single source of truth shared by the UI and the worker.
 * Every option is a closed union or a bounded number so it can be validated at the boundary.
 */
import type { ImageQualityId, NumericRange, TextAlignId } from "@/core/settings";
import {
  CSS_MEDIUM_PT,
  FONT_SIZE_RANGE,
  IMAGE_QUALITIES,
  LINE_HEIGHT_RANGE,
  MARGIN_RANGE,
  TEXT_ALIGNMENTS,
} from "@/core/settings";

export const PDF_EPUB_LAYOUT_MODES = {
  original: {
    label: "Original",
    description: "Exact PDF look (fixed layout) with selectable text",
  },
  reflowable: {
    label: "Reflowable",
    description: "Re-flows text and figures for any screen size",
  },
} as const satisfies Record<string, { readonly label: string; readonly description: string }>;

export type PdfEpubLayoutModeId = keyof typeof PDF_EPUB_LAYOUT_MODES;

export type RenderResolutionProfile = {
  readonly label: string;
  readonly description: string;
  /** Target rasterisation density in dots per inch (PDF points are 72 DPI). */
  readonly dpi: number;
};

export const RENDER_RESOLUTIONS = {
  standard: {
    label: "Standard",
    description: "150 DPI · smaller file",
    dpi: 150,
  },
  high: {
    label: "High",
    description: "216 DPI · crisp on e-readers",
    dpi: 216,
  },
  sharp: {
    label: "Sharp",
    description: "300 DPI · print sharpness",
    dpi: 300,
  },
} as const satisfies Record<string, RenderResolutionProfile>;

export type RenderResolutionId = keyof typeof RENDER_RESOLUTIONS;

export const PAGE_SPREADS = {
  auto: {
    label: "Auto",
    description: "Reader decides",
    renditionSpread: "auto",
  },
  single: {
    label: "Single",
    description: "One page at a time",
    renditionSpread: "none",
  },
  spread: {
    label: "Two-page",
    description: "Side-by-side in landscape",
    renditionSpread: "landscape",
  },
} as const satisfies Record<
  string,
  { readonly label: string; readonly description: string; readonly renditionSpread: string }
>;

export type PageSpreadId = keyof typeof PAGE_SPREADS;

export const PAGE_IMAGE_FORMATS = {
  auto: {
    label: "Auto",
    description: "Crisp vector pages with embedded fonts; compact PNG/JPEG for scans & photos",
  },
  jpeg: {
    label: "JPEG",
    description: "Rasterize every page as JPEG (maximum reader compatibility)",
  },
  png: {
    label: "PNG",
    description: "Lossless PNG for every page (largest file)",
  },
} as const satisfies Record<string, { readonly label: string; readonly description: string }>;

export type PageImageFormatId = keyof typeof PAGE_IMAGE_FORMATS;

export const EPUB_FONT_FAMILIES = {
  reader: { label: "Reader", description: "Use the e-reader's own font" },
  serif: { label: "Serif", description: "Classic book serif" },
  sans: { label: "Sans", description: "Clean modern sans-serif" },
} as const satisfies Record<string, { readonly label: string; readonly description: string }>;

export type EpubFontFamilyId = keyof typeof EPUB_FONT_FAMILIES;

export const TRIM_PADDING_RANGE = { min: 0, max: 20, step: 1 } as const satisfies NumericRange;

export type PdfToEpubSettings = {
  readonly layout: PdfEpubLayoutModeId;
  // Fixed-layout ("original") customisations
  readonly resolution: RenderResolutionId;
  readonly pageFormat: PageImageFormatId;
  readonly spread: PageSpreadId;
  readonly trimMargins: boolean;
  readonly trimPaddingMm: number;
  readonly selectableText: boolean;
  readonly preserveLinks: boolean;
  // Reflowable customisations
  readonly preservePdfStyles: boolean;
  readonly overrideTextSize: boolean;
  readonly fontFamily: EpubFontFamilyId;
  readonly fontSizePt: number;
  readonly lineHeight: number;
  readonly textAlign: TextAlignId;
  readonly marginMm: number;
  readonly removeHeadersFooters: boolean;
  readonly rejoinHyphens: boolean;
  readonly splitChapters: boolean;
  // Content customisations (shared with EPUB → PDF mental model)
  readonly includeImages: boolean;
  readonly imageQuality: ImageQualityId;
  readonly optimizeFileSize: boolean;
  readonly includeCover: boolean;
  readonly includeToc: boolean;
};

export const DEFAULT_PDF_TO_EPUB_SETTINGS: PdfToEpubSettings = {
  layout: "original",
  resolution: "high",
  pageFormat: "auto",
  spread: "auto",
  trimMargins: false,
  trimPaddingMm: 5,
  selectableText: true,
  preserveLinks: true,
  preservePdfStyles: true,
  overrideTextSize: false,
  fontFamily: "serif",
  fontSizePt: 11,
  lineHeight: 1.45,
  textAlign: "justify",
  marginMm: 10,
  removeHeadersFooters: true,
  rejoinHyphens: true,
  splitChapters: true,
  includeImages: true,
  imageQuality: "balanced",
  optimizeFileSize: true,
  includeCover: true,
  includeToc: true,
};

// ---------------------------------------------------------------------------
// Validation: settings cross trust boundaries (localStorage, postMessage).
// ---------------------------------------------------------------------------

const isKeyOf = <T extends object>(record: T, value: unknown): value is keyof T =>
  typeof value === "string" && Object.hasOwn(record, value);

const clampToRange = (value: unknown, range: NumericRange, fallback: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(range.max, Math.max(range.min, value));
};

const booleanOr = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const pick = <T extends object>(record: T, value: unknown, fallback: keyof T): keyof T =>
  isKeyOf(record, value) ? value : fallback;

/** Coerces arbitrary input into valid PDF-to-EPUB settings, falling back to defaults per field. */
export const parsePdfToEpubSettings = (input: unknown): PdfToEpubSettings => {
  const source: Readonly<Record<string, unknown>> =
    typeof input === "object" && input !== null ? { ...input } : {};
  const defaults = DEFAULT_PDF_TO_EPUB_SETTINGS;

  return {
    layout: pick(PDF_EPUB_LAYOUT_MODES, source["layout"], defaults.layout),
    resolution: pick(RENDER_RESOLUTIONS, source["resolution"], defaults.resolution),
    pageFormat: pick(PAGE_IMAGE_FORMATS, source["pageFormat"], defaults.pageFormat),
    spread: pick(PAGE_SPREADS, source["spread"], defaults.spread),
    trimMargins: booleanOr(source["trimMargins"], defaults.trimMargins),
    trimPaddingMm: clampToRange(
      source["trimPaddingMm"],
      TRIM_PADDING_RANGE,
      defaults.trimPaddingMm,
    ),
    selectableText: booleanOr(source["selectableText"], defaults.selectableText),
    preserveLinks: booleanOr(source["preserveLinks"], defaults.preserveLinks),
    preservePdfStyles: booleanOr(source["preservePdfStyles"], defaults.preservePdfStyles),
    overrideTextSize: booleanOr(source["overrideTextSize"], defaults.overrideTextSize),
    fontFamily: pick(EPUB_FONT_FAMILIES, source["fontFamily"], defaults.fontFamily),
    fontSizePt: clampToRange(source["fontSizePt"], FONT_SIZE_RANGE, defaults.fontSizePt),
    lineHeight: clampToRange(source["lineHeight"], LINE_HEIGHT_RANGE, defaults.lineHeight),
    textAlign: pick(TEXT_ALIGNMENTS, source["textAlign"], defaults.textAlign),
    marginMm: clampToRange(source["marginMm"], MARGIN_RANGE, defaults.marginMm),
    removeHeadersFooters: booleanOr(source["removeHeadersFooters"], defaults.removeHeadersFooters),
    rejoinHyphens: booleanOr(source["rejoinHyphens"], defaults.rejoinHyphens),
    splitChapters: booleanOr(source["splitChapters"], defaults.splitChapters),
    includeImages: booleanOr(source["includeImages"], defaults.includeImages),
    imageQuality: pick(IMAGE_QUALITIES, source["imageQuality"], defaults.imageQuality),
    optimizeFileSize: booleanOr(source["optimizeFileSize"], defaults.optimizeFileSize),
    includeCover: booleanOr(source["includeCover"], defaults.includeCover),
    includeToc: booleanOr(source["includeToc"], defaults.includeToc),
  };
};

/** Stable fingerprint, used to detect results produced with outdated settings. */
export const pdfToEpubSettingsKey = (settings: PdfToEpubSettings): string =>
  JSON.stringify(parsePdfToEpubSettings(settings));

/** Render scale factor relative to PDF's 72 pt/in coordinate space. */
export const renderScale = (resolution: RenderResolutionId): number =>
  RENDER_RESOLUTIONS[resolution].dpi / 72;

/** Effective reflowable body text scale percentage relative to CSS medium (12 pt). */
export const effectiveReflowTextPercent = (
  settings: Pick<PdfToEpubSettings, "preservePdfStyles" | "overrideTextSize" | "fontSizePt">,
): number => {
  const pt =
    !settings.preservePdfStyles || settings.overrideTextSize ? settings.fontSizePt : CSS_MEDIUM_PT;
  return Math.round((pt / CSS_MEDIUM_PT) * 100);
};
