import { describe, expect, it } from "vitest";

import { normalizeRunningPattern, stripRunningChrome } from "@/core/pdf-in/running-chrome";
import type { TextLine } from "@/core/pdf-in/text-layout";

const makeLine = (text: string, y: number, pageIndex = 0): TextLine => ({
  pageIndex,
  x: 72,
  y,
  right: 500,
  bottom: y + 12,
  fontSize: 12,
  spans: [
    {
      text,
      fontSize: 12,
      fontFamily: "serif",
      bold: false,
      italic: false,
      color: undefined,
    },
  ],
  text,
});

describe("normalizeRunningPattern", () => {
  it("normalises page numbers and spacing into a stable template", () => {
    expect(normalizeRunningPattern("Chapter 1 — Page 14")).toBe("chapter # — page #");
    expect(normalizeRunningPattern("  CHAPTER  1 — Page 15 ")).toBe("chapter # — page #");
  });
});

describe("stripRunningChrome", () => {
  it("strips repeated running headers, running footers, and standalone page numbers", () => {
    const pages = [0, 1, 2, 3].map((index) => ({
      pageHeight: 800,
      lines: [
        makeLine(`Journal of Testing — Vol ${index + 1}`, 30, index),
        makeLine(`Unique body paragraph on page ${index + 1}.`, 200, index),
        makeLine(`${index + 1}`, 760, index),
      ],
    }));

    const cleaned = stripRunningChrome(pages);
    expect(cleaned.map((lines) => lines.map((line) => line.text))).toEqual([
      ["Unique body paragraph on page 1."],
      ["Unique body paragraph on page 2."],
      ["Unique body paragraph on page 3."],
      ["Unique body paragraph on page 4."],
    ]);
  });

  it("never strips unique titles near the top of page 1", () => {
    const pages = [
      { pageHeight: 800, lines: [makeLine("Book Title", 40, 0), makeLine("Body 1", 200, 0)] },
      { pageHeight: 800, lines: [makeLine("Body 2", 200, 1)] },
      { pageHeight: 800, lines: [makeLine("Body 3", 200, 2)] },
    ];
    const cleaned = stripRunningChrome(pages);
    expect(cleaned[0]?.map((line) => line.text)).toEqual(["Book Title", "Body 1"]);
  });
});
