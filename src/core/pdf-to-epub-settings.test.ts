import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_PDF_TO_EPUB_SETTINGS,
  effectiveReflowTextPercent,
  EPUB_FONT_FAMILIES,
  PAGE_IMAGE_FORMATS,
  PAGE_SPREADS,
  parsePdfToEpubSettings,
  PDF_EPUB_LAYOUT_MODES,
  pdfToEpubSettingsKey,
  RENDER_RESOLUTIONS,
  renderScale,
  TRIM_PADDING_RANGE,
} from "@/core/pdf-to-epub-settings";
import {
  FONT_SIZE_RANGE,
  IMAGE_QUALITIES,
  LINE_HEIGHT_RANGE,
  MARGIN_RANGE,
  TEXT_ALIGNMENTS,
} from "@/core/settings";

const keysOf = (record: object): string[] => Object.keys(record);

const settingsLike = fc.record(
  {
    layout: fc.oneof(fc.constantFrom(...keysOf(PDF_EPUB_LAYOUT_MODES)), fc.anything()),
    resolution: fc.oneof(fc.constantFrom(...keysOf(RENDER_RESOLUTIONS)), fc.anything()),
    pageFormat: fc.oneof(fc.constantFrom(...keysOf(PAGE_IMAGE_FORMATS)), fc.anything()),
    spread: fc.oneof(fc.constantFrom(...keysOf(PAGE_SPREADS)), fc.anything()),
    trimMargins: fc.anything(),
    trimPaddingMm: fc.oneof(fc.double(), fc.anything()),
    selectableText: fc.anything(),
    preserveLinks: fc.anything(),
    preservePdfStyles: fc.anything(),
    overrideTextSize: fc.anything(),
    fontFamily: fc.oneof(fc.constantFrom(...keysOf(EPUB_FONT_FAMILIES)), fc.string()),
    fontSizePt: fc.oneof(fc.double(), fc.anything()),
    lineHeight: fc.double(),
    textAlign: fc.oneof(fc.constantFrom(...keysOf(TEXT_ALIGNMENTS)), fc.string()),
    marginMm: fc.oneof(fc.double(), fc.anything()),
    removeHeadersFooters: fc.anything(),
    rejoinHyphens: fc.anything(),
    splitChapters: fc.anything(),
    includeImages: fc.anything(),
    imageQuality: fc.oneof(fc.constantFrom(...keysOf(IMAGE_QUALITIES)), fc.string()),
    optimizeFileSize: fc.anything(),
    includeCover: fc.boolean(),
    includeToc: fc.anything(),
  },
  { requiredKeys: [] },
);

describe("parsePdfToEpubSettings", () => {
  it("defaults to preserving the original PDF look", () => {
    expect(DEFAULT_PDF_TO_EPUB_SETTINGS).toMatchObject({
      layout: "original",
      pageFormat: "auto",
      optimizeFileSize: true,
      selectableText: true,
      preserveLinks: true,
      trimMargins: false,
      includeCover: true,
      includeToc: true,
    });
  });

  it("returns defaults for non-objects", () => {
    expect(parsePdfToEpubSettings(undefined)).toEqual(DEFAULT_PDF_TO_EPUB_SETTINGS);
    expect(parsePdfToEpubSettings("nope")).toEqual(DEFAULT_PDF_TO_EPUB_SETTINGS);
    expect(parsePdfToEpubSettings(null)).toEqual(DEFAULT_PDF_TO_EPUB_SETTINGS);
  });

  it("ignores prototype keys such as toString", () => {
    expect(parsePdfToEpubSettings({ layout: "toString", spread: "__proto__" })).toMatchObject({
      layout: DEFAULT_PDF_TO_EPUB_SETTINGS.layout,
      spread: DEFAULT_PDF_TO_EPUB_SETTINGS.spread,
    });
  });

  test.prop([fc.oneof(settingsLike, fc.anything())])("always produces valid settings", (input) => {
    const settings = parsePdfToEpubSettings(input);
    expect(keysOf(PDF_EPUB_LAYOUT_MODES)).toContain(settings.layout);
    expect(keysOf(RENDER_RESOLUTIONS)).toContain(settings.resolution);
    expect(keysOf(PAGE_IMAGE_FORMATS)).toContain(settings.pageFormat);
    expect(keysOf(PAGE_SPREADS)).toContain(settings.spread);
    expect(keysOf(EPUB_FONT_FAMILIES)).toContain(settings.fontFamily);
    expect(keysOf(TEXT_ALIGNMENTS)).toContain(settings.textAlign);
    expect(keysOf(IMAGE_QUALITIES)).toContain(settings.imageQuality);

    for (const [value, range] of [
      [settings.trimPaddingMm, TRIM_PADDING_RANGE],
      [settings.fontSizePt, FONT_SIZE_RANGE],
      [settings.lineHeight, LINE_HEIGHT_RANGE],
      [settings.marginMm, MARGIN_RANGE],
    ] as const) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(range.min);
      expect(value).toBeLessThanOrEqual(range.max);
    }
  });

  test.prop([fc.anything()])("is idempotent", (input) => {
    const once = parsePdfToEpubSettings(input);
    expect(parsePdfToEpubSettings(once)).toEqual(once);
  });

  test.prop([fc.anything()])("survives a JSON round trip", (input) => {
    const settings = parsePdfToEpubSettings(input);
    expect(parsePdfToEpubSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });
});

describe("pdfToEpubSettingsKey", () => {
  it("is insensitive to key order", () => {
    const reversed = Object.fromEntries(Object.entries(DEFAULT_PDF_TO_EPUB_SETTINGS).toReversed());
    expect(pdfToEpubSettingsKey(parsePdfToEpubSettings(reversed))).toBe(
      pdfToEpubSettingsKey(DEFAULT_PDF_TO_EPUB_SETTINGS),
    );
  });

  it("changes when any setting changes", () => {
    expect(
      pdfToEpubSettingsKey({ ...DEFAULT_PDF_TO_EPUB_SETTINGS, layout: "reflowable" }),
    ).not.toBe(pdfToEpubSettingsKey(DEFAULT_PDF_TO_EPUB_SETTINGS));
  });
});

describe("renderScale and effectiveReflowTextPercent", () => {
  it("computes scale relative to 72 DPI", () => {
    expect(renderScale("standard")).toBeCloseTo(150 / 72);
    expect(renderScale("high")).toBeCloseTo(3);
    expect(renderScale("sharp")).toBeCloseTo(300 / 72);
  });

  it.each([
    [{ preservePdfStyles: true, overrideTextSize: false, fontSizePt: 15 }, 100],
    [{ preservePdfStyles: true, overrideTextSize: true, fontSizePt: 15 }, 125],
    [{ preservePdfStyles: false, overrideTextSize: false, fontSizePt: 15 }, 125],
  ] as const)("effectiveReflowTextPercent(%j) = %d", (settings, expected) => {
    expect(effectiveReflowTextPercent(settings)).toBe(expected);
  });
});
