import { describe, expect, it } from "vitest";

import { buildFixedStylesheet, buildReflowStylesheet } from "@/core/epub-out/stylesheet";
import { DEFAULT_PDF_TO_EPUB_SETTINGS } from "@/core/pdf-to-epub-settings";

describe("EPUB stylesheets", () => {
  it("builds a zero-margin fixed-layout stylesheet with selectable text, vector and link layers", () => {
    const css = buildFixedStylesheet([
      { family: "pdf-f1", href: "../fonts/pdf-f1.ttf", mediaType: "font/ttf" },
      { family: "pdf-f2", href: "../fonts/pdf-f2.otf", mediaType: "font/otf" },
    ]);
    expect(css).toContain('font-family: "pdf-f1"');
    expect(css).toContain('url("../fonts/pdf-f1.ttf") format("truetype")');
    expect(css).toContain('url("../fonts/pdf-f2.otf") format("opentype")');
    expect(css).toContain(".page-img");
    expect(css).toContain(".page-vector");
    expect(css).toContain(".text-layer span");
    expect(css).toContain("color: transparent");
    expect(css).toContain(".link-layer a");
  });

  it("applies typography, alignment, margins and omits font-family in reader font mode", () => {
    const customCss = buildReflowStylesheet({
      ...DEFAULT_PDF_TO_EPUB_SETTINGS,
      layout: "reflowable",
      preservePdfStyles: false,
      fontFamily: "sans",
      fontSizePt: 15,
      lineHeight: 1.6,
      textAlign: "left",
      marginMm: 14,
    });
    expect(customCss).toContain("margin: 14mm");
    expect(customCss).toContain("font-size: 125%");
    expect(customCss).toContain("line-height: 1.60");
    expect(customCss).toContain("text-align: left");
    expect(customCss).toContain("sans-serif");

    const readerCss = buildReflowStylesheet({
      ...DEFAULT_PDF_TO_EPUB_SETTINGS,
      layout: "reflowable",
      fontFamily: "reader",
    });
    expect(readerCss).not.toContain("font-family: Georgia");
    expect(readerCss).not.toContain("font-family: -apple-system");
  });
});
