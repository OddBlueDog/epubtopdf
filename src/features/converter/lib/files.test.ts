import { fc, test } from "@fast-check/vitest";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import type { ConversionDirection } from "@/core/conversion-direction";
import {
  epubFileName,
  formatBytes,
  formatDuration,
  isEpubFile,
  isFileForDirection,
  isPdfFile,
  outputFileName,
  pdfFileName,
  zipOutputs,
  zipPdfs,
} from "@/features/converter/lib/files";
import type { CompletedJob } from "@/features/converter/model/job";

const completed = (
  name: string,
  content: string,
  direction: ConversionDirection = "epub-to-pdf",
): CompletedJob => ({
  id: name,
  direction,
  file: new File(["src"], name),
  selected: true,
  status: {
    kind: "done",
    output: new Blob([content], {
      type: direction === "epub-to-pdf" ? "application/pdf" : "application/epub+zip",
    }),
    settingsKey: "",
    title: undefined,
    authors: [],
    durationMs: 0,
  },
});

describe("output file names", () => {
  it("swaps extensions for both directions", () => {
    expect(pdfFileName("My Book.EPUB")).toBe("My Book.pdf");
    expect(epubFileName("Paper.PDF")).toBe("Paper.epub");
    expect(outputFileName("A.epub", "epub-to-pdf")).toBe("A.pdf");
    expect(outputFileName("B.pdf", "pdf-to-epub")).toBe("B.epub");
  });

  it("never returns an empty base name", () => {
    expect(pdfFileName(".epub")).toBe("book.pdf");
    expect(epubFileName(".pdf")).toBe("book.epub");
  });

  test.prop([fc.string()])("is always a safe .pdf or .epub file name", (name) => {
    for (const [result, ext] of [
      [pdfFileName(name), ".pdf"],
      [epubFileName(name), ".epub"],
    ] as const) {
      expect(result.endsWith(ext)).toBe(true);
      expect(
        Array.from(result).some(
          (char) => '\\/:*?"<>|'.includes(char) || (char.codePointAt(0) ?? 0) < 0x20,
        ),
      ).toBe(false);
      expect(result.length).toBeGreaterThan(ext.length);
    }
  });
});

describe("file type guards", () => {
  it("accepts EPUB and PDF files by extension or MIME type", () => {
    expect(isEpubFile(new File([], "a.epub"))).toBe(true);
    expect(isEpubFile(new File([], "a", { type: "application/epub+zip" }))).toBe(true);
    expect(isEpubFile(new File([], "a.pdf"))).toBe(false);

    expect(isPdfFile(new File([], "a.pdf"))).toBe(true);
    expect(isPdfFile(new File([], "a", { type: "application/pdf" }))).toBe(true);
    expect(isPdfFile(new File([], "a.epub"))).toBe(false);

    expect(isFileForDirection(new File([], "a.pdf"), "pdf-to-epub")).toBe(true);
    expect(isFileForDirection(new File([], "a.pdf"), "epub-to-pdf")).toBe(false);
  });
});

describe("formatting", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1536, "1.5 KB"],
    [15 * 1024 * 1024, "15 MB"],
  ])("formatBytes(%d) = %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it("formats durations", () => {
    expect(formatDuration(420)).toBe("420 ms");
    expect(formatDuration(2345)).toBe("2.3 s");
  });
});

describe("zipOutputs / zipPdfs", () => {
  it("stores each PDF under a unique name", async () => {
    const zip = await zipPdfs([
      completed("a.epub", "one"),
      completed("A.epub", "two"),
      completed("b.epub", "three"),
    ]);
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(zip.type).toBe("application/zip");
    expect(Object.keys(entries)).toEqual(["a.pdf", "A (2).pdf", "b.pdf"]);
    expect(new TextDecoder().decode(entries["A (2).pdf"])).toBe("two");
  });

  it("stores each EPUB under a unique name", async () => {
    const zip = await zipOutputs(
      [completed("notes.pdf", "one", "pdf-to-epub"), completed("NOTES.pdf", "two", "pdf-to-epub")],
      "pdf-to-epub",
    );
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(["notes.epub", "NOTES (2).epub"]);
    expect(new TextDecoder().decode(entries["NOTES (2).epub"])).toBe("two");
  });

  test.prop([
    fc.array(fc.constantFrom("x.epub", "y.epub", "X.EPUB", "x (2).epub"), {
      minLength: 1,
      maxLength: 8,
    }),
  ])("never loses an entry to a name collision", async (names) => {
    const zip = await zipPdfs(names.map((name, index) => completed(name, String(index))));
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(entries)).toHaveLength(names.length);
  });
});
