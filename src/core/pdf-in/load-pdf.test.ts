import { describe, expect, it } from "vitest";

import { ConversionError } from "@/core/errors";
import { hasPdfHeader, loadPdf } from "@/core/pdf-in/load-pdf";
import { IMAGE_QUALITIES } from "@/core/settings";
import { buildPdf } from "@/test/pdf-builder";

describe("hasPdfHeader", () => {
  it("detects %PDF- headers and rejects non-PDF bytes", () => {
    expect(hasPdfHeader(new TextEncoder().encode("%PDF-1.7\n"))).toBe(true);
    expect(hasPdfHeader(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
  });
});

describe("loadPdf", () => {
  it("extracts metadata, outline, styled text items, links and rendered pages", async () => {
    const pdfBytes = buildPdf({
      title: "Architecture Guide",
      author: "Ada Lovelace, Alan Turing",
      pages: [
        {
          texts: [
            { text: "Chapter One", x: 72, y: 720, fontSize: 22, font: "F2", rgb: [0.2, 0.3, 0.8] },
            { text: "Italic body text", x: 72, y: 680, fontSize: 12, font: "F3" },
          ],
          links: [
            { rect: [72, 650, 200, 670], url: "https://example.org" },
            { rect: [72, 620, 200, 640], targetPageIndex: 1 },
          ],
        },
        {
          texts: [{ text: "Chapter Two", x: 72, y: 720, fontSize: 22, font: "F2" }],
        },
      ],
      outline: [
        { title: "Chapter One", pageIndex: 0 },
        { title: "Chapter Two", pageIndex: 1 },
      ],
    });

    const doc = await loadPdf(pdfBytes, {
      renderPages: true,
      renderCoverPage: true,
      renderScale: 1,
      trimMargins: false,
      trimPaddingPt: 0,
      extractLinks: true,
      extractEmbeddedImages: false,
      imageQuality: IMAGE_QUALITIES.original,
      preferJpegForPages: false,
    });

    expect(doc.metadata.title).toBe("Architecture Guide");
    expect(doc.metadata.authors).toEqual(["Ada Lovelace", "Alan Turing"]);
    expect(doc.outline).toEqual([
      { title: "Chapter One", pageIndex: 0, children: [] },
      { title: "Chapter Two", pageIndex: 1, children: [] },
    ]);
    expect(doc.pages).toHaveLength(2);

    const page0 = doc.pages[0]!;
    expect(page0.width).toBe(612);
    expect(page0.height).toBe(792);
    expect(page0.textItems[0]).toMatchObject({
      text: "Chapter One",
      bold: true,
      fontFamily: "sans-serif",
      color: "#334ccc",
    });
    expect(page0.textItems[1]).toMatchObject({
      text: "Italic body text",
      italic: true,
      fontFamily: "serif",
    });
    expect(page0.links).toHaveLength(2);
    expect(page0.links[0]?.target).toEqual({ kind: "external", url: "https://example.org/" });
    expect(page0.links[1]?.target).toEqual({ kind: "page", pageIndex: 1 });
    expect(page0.rendered?.images[0]?.image.bytes.byteLength).toBeGreaterThan(100);
  });

  it("trims outer white margins when trimMargins is enabled", async () => {
    const pdfBytes = buildPdf({
      pages: [
        {
          width: 600,
          height: 800,
          texts: [{ text: "Centered Content", x: 220, y: 400, fontSize: 18, font: "F2" }],
        },
      ],
    });
    const doc = await loadPdf(pdfBytes, {
      renderPages: true,
      renderCoverPage: true,
      renderScale: 1,
      trimMargins: true,
      trimPaddingPt: 12,
      extractLinks: false,
      extractEmbeddedImages: false,
      imageQuality: IMAGE_QUALITIES.original,
      preferJpegForPages: false,
    });

    const viewport = doc.pages[0]?.rendered?.viewport;
    expect(viewport).toBeDefined();
    expect(viewport!.width).toBeLessThan(600);
    expect(viewport!.height).toBeLessThan(800);
    expect(viewport!.left).toBeGreaterThan(0);
    expect(viewport!.top).toBeGreaterThan(0);
  });

  it("skips text extraction when extractText is false and preserves order across concurrent reflowable pages", async () => {
    const multiPagePdf = buildPdf({
      pages: Array.from({ length: 8 }, (_, index) => ({
        texts: [{ text: `Page ${index + 1} content`, x: 72, y: 720, fontSize: 12, font: "F1" }],
      })),
    });

    const skippedText = await loadPdf(multiPagePdf, {
      renderPages: false,
      renderCoverPage: false,
      renderScale: 1,
      trimMargins: false,
      trimPaddingPt: 0,
      extractText: false,
      extractFontStyles: false,
      extractTextColors: false,
      extractLinks: false,
      extractEmbeddedImages: false,
      imageQuality: IMAGE_QUALITIES.original,
      preferJpegForPages: false,
    });
    expect(skippedText.pages).toHaveLength(8);
    expect(skippedText.pages.every((page) => page.textItems.length === 0)).toBe(true);

    const progress: number[] = [];
    const concurrent = await loadPdf(multiPagePdf, {
      renderPages: false,
      renderCoverPage: false,
      renderScale: 1,
      trimMargins: false,
      trimPaddingPt: 0,
      extractLinks: false,
      extractEmbeddedImages: false,
      imageQuality: IMAGE_QUALITIES.original,
      preferJpegForPages: false,
      onProgress: (fraction) => {
        progress.push(fraction);
      },
    });
    expect(concurrent.pages.map((p) => p.textItems[0]?.text)).toEqual([
      "Page 1 content",
      "Page 2 content",
      "Page 3 content",
      "Page 4 content",
      "Page 5 content",
      "Page 6 content",
      "Page 7 content",
      "Page 8 content",
    ]);
    expect(progress).toEqual(progress.toSorted((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);
  });

  it("rejects non-PDF bytes with invalid-pdf ConversionError", async () => {
    await expect(
      loadPdf(new Uint8Array([1, 2, 3, 4]), {
        renderPages: false,
        renderCoverPage: false,
        renderScale: 1,
        trimMargins: false,
        trimPaddingPt: 0,
        extractLinks: false,
        extractEmbeddedImages: false,
        imageQuality: IMAGE_QUALITIES.original,
        preferJpegForPages: false,
      }),
    ).rejects.toMatchObject({ code: "invalid-pdf" });
    await expect(
      loadPdf(new Uint8Array([1, 2, 3, 4]), {
        renderPages: false,
        renderCoverPage: false,
        renderScale: 1,
        trimMargins: false,
        trimPaddingPt: 0,
        extractLinks: false,
        extractEmbeddedImages: false,
        imageQuality: IMAGE_QUALITIES.original,
        preferJpegForPages: false,
      }),
    ).rejects.toBeInstanceOf(ConversionError);
  });
});
