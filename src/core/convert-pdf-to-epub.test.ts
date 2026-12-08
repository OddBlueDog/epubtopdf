/**
 * End-to-end tests: real PDF bytes in → real EPUB 3 archive out → verified by our own `loadEpub`
 * and `buildBookDocument` parsers! Covers both fixed-layout ("original" look priority) and
 * reflowable modes, custom settings, monotonic progress, and invalid PDF rejection.
 */
import { describe, expect, it } from "vitest";

import type { ConversionProgress } from "@/core/convert";
import { convertPdfToEpub } from "@/core/convert-pdf-to-epub";
import { buildBookDocument } from "@/core/document/build-book";
import { loadEpub } from "@/core/epub/load-epub";
import { ConversionError } from "@/core/errors";
import { DEFAULT_PDF_TO_EPUB_SETTINGS } from "@/core/pdf-to-epub-settings";
import { buildPdf } from "@/test/pdf-builder";

const samplePdf = buildPdf({
  title: "Faithful Book",
  author: "Grace Hopper",
  subject: "Computing",
  pages: [
    {
      width: 595,
      height: 842,
      texts: [
        { text: "Chapter One", x: 72, y: 740, fontSize: 22, font: "F2", rgb: [0.1, 0.2, 0.7] },
        {
          text: "This PDF keeps its exact original look.",
          x: 72,
          y: 700,
          fontSize: 12,
          font: "F1",
        },
      ],
      links: [{ rect: [72, 660, 200, 680], targetPageIndex: 1 }],
    },
    {
      width: 595,
      height: 842,
      texts: [
        { text: "Chapter Two", x: 72, y: 740, fontSize: 22, font: "F2" },
        { text: "Second page content with italic note.", x: 72, y: 700, fontSize: 12, font: "F3" },
      ],
    },
  ],
  outline: [
    { title: "Chapter One", pageIndex: 0 },
    { title: "Chapter Two", pageIndex: 1 },
  ],
});

describe("convertPdfToEpub", () => {
  it("produces a valid fixed-layout EPUB 3 maintaining the original PDF look by default", async () => {
    const progress: ConversionProgress[] = [];
    const result = await convertPdfToEpub({
      pdf: samplePdf,
      fileName: "faithful.pdf",
      settings: { ...DEFAULT_PDF_TO_EPUB_SETTINGS, resolution: "standard" },
      onProgress: (update) => {
        progress.push(update);
      },
    });

    expect(result.title).toBe("Faithful Book");
    expect(result.authors).toEqual(["Grace Hopper"]);

    // Parse the produced EPUB using our own EPUB parser to verify full standards compliance.
    const parsed = loadEpub(result.epub);
    expect(parsed.pkg.metadata.title).toBe("Faithful Book");
    expect(parsed.pkg.metadata.creators).toEqual(["Grace Hopper"]);
    expect(parsed.pkg.cover).toBeDefined();
    expect(parsed.pkg.spine).toHaveLength(2);
    expect(parsed.toc.map((entry) => entry.title)).toEqual(["Chapter One", "Chapter Two"]);

    const opf = parsed.archive.text("OEBPS/content.opf")!;
    expect(opf).toContain('<meta property="rendition:layout">pre-paginated</meta>');

    const page1 = parsed.archive.text("OEBPS/pages/page-0001.xhtml")!;
    expect(page1).toContain('<meta name="viewport" content="width=595, height=842"/>');
    expect(page1).toContain('class="page-img"');
    expect(page1).toContain('class="text-layer"');
    expect(page1).toContain("Chapter One");
    expect(page1).toContain('href="page-0002.xhtml"');

    // Progress must be monotonic and finish at 1.
    const fractions = progress.map((update) => update.fraction);
    expect(fractions).toEqual(fractions.toSorted((a, b) => a - b));
    expect(fractions.at(-1)).toBeCloseTo(1);
    expect(new Set(progress.map((update) => update.stage))).toEqual(
      new Set(["reading", "parsing", "images", "rendering"]),
    );
  });

  it("respects fixed-layout customisations (no selectable text, no links, no cover, two-page spread)", async () => {
    const result = await convertPdfToEpub({
      pdf: samplePdf,
      fileName: "custom-fixed.pdf",
      settings: {
        ...DEFAULT_PDF_TO_EPUB_SETTINGS,
        resolution: "standard",
        spread: "spread",
        selectableText: false,
        preserveLinks: false,
        includeCover: false,
        includeToc: false,
      },
    });

    const parsed = loadEpub(result.epub);
    expect(parsed.pkg.cover).toBeUndefined();
    const opf = parsed.archive.text("OEBPS/content.opf")!;
    expect(opf).toContain('<meta property="rendition:spread">landscape</meta>');
    const page1 = parsed.archive.text("OEBPS/pages/page-0001.xhtml")!;
    expect(page1).not.toContain('class="text-layer"');
    expect(page1).not.toContain('class="link-layer"');
  });

  it("produces a clean semantic reflowable EPUB with custom typography and chapter splitting", async () => {
    const result = await convertPdfToEpub({
      pdf: samplePdf,
      fileName: "reflow.pdf",
      settings: {
        ...DEFAULT_PDF_TO_EPUB_SETTINGS,
        layout: "reflowable",
        preservePdfStyles: false,
        fontFamily: "sans",
        fontSizePt: 14,
        lineHeight: 1.55,
        textAlign: "left",
        marginMm: 12,
        includeCover: true,
        splitChapters: true,
      },
    });

    const parsed = loadEpub(result.epub);
    const book = buildBookDocument(parsed, {
      includeImages: true,
      baseFontSize: 12,
      defaultFontFamily: "sans-serif",
    });

    expect(book.metadata.title).toBe("Faithful Book");
    expect(book.coverPath).toBe("OEBPS/images/cover.png");
    expect(parsed.toc.map((entry) => entry.title)).toEqual(["Chapter One", "Chapter Two"]);

    const opf = parsed.archive.text("OEBPS/content.opf")!;
    expect(opf).toContain('<meta property="rendition:layout">reflowable</meta>');

    const css = parsed.archive.text("OEBPS/styles/book.css")!;
    expect(css).toContain("margin: 12mm");
    expect(css).toContain("line-height: 1.55");
    expect(css).toContain("text-align: left");

    const ch1 = parsed.archive.text("OEBPS/chapters/chapter-1.xhtml")!;
    expect(ch1).toContain("<h1");
    expect(ch1).toContain("Chapter One");
    expect(ch1).toContain("exact original look.");
  });

  it("supports fixed-layout margin trimming while keeping selectable text aligned", async () => {
    const result = await convertPdfToEpub({
      pdf: samplePdf,
      fileName: "trimmed.pdf",
      settings: {
        ...DEFAULT_PDF_TO_EPUB_SETTINGS,
        resolution: "standard",
        trimMargins: true,
        trimPaddingMm: 4,
      },
    });
    const parsed = loadEpub(result.epub);
    const page1 = parsed.archive.text("OEBPS/pages/page-0001.xhtml")!;
    const match = /content="width=(\d+), height=(\d+)"/u.exec(page1);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeLessThan(595);
    expect(Number(match?.[2])).toBeLessThan(842);
    expect(page1).toContain("Chapter One");
  });

  it("preserves PDF inline styles in reflowable mode when preservePdfStyles is enabled", async () => {
    const result = await convertPdfToEpub({
      pdf: samplePdf,
      fileName: "styled-reflow.pdf",
      settings: {
        ...DEFAULT_PDF_TO_EPUB_SETTINGS,
        layout: "reflowable",
        preservePdfStyles: true,
        includeCover: false,
      },
    });
    const parsed = loadEpub(result.epub);
    const ch1 = parsed.archive.text("OEBPS/chapters/chapter-1.xhtml")!;
    expect(ch1).toContain("color:#1a33b2");
  });

  it("rejects non-PDF bytes with a typed ConversionError", async () => {
    await expect(
      convertPdfToEpub({
        pdf: new Uint8Array([0, 1, 2, 3]),
        fileName: "not-a-pdf.pdf",
        settings: DEFAULT_PDF_TO_EPUB_SETTINGS,
      }),
    ).rejects.toBeInstanceOf(ConversionError);
  });
});
