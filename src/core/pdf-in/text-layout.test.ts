import { describe, expect, it } from "vitest";

import type { PdfTextItem } from "@/core/pdf-in/model";
import { detectTwoColumnGutter, extractPageLines } from "@/core/pdf-in/text-layout";

const item = (
  text: string,
  x: number,
  y: number,
  width = text.length * 6,
  extra: Partial<PdfTextItem> = {},
): PdfTextItem => ({
  text,
  x,
  y,
  width,
  height: 12,
  fontSize: 12,
  fontFamily: "serif",
  bold: false,
  italic: false,
  color: undefined,
  angleRad: 0,
  hasEol: false,
  ...extra,
});

describe("extractPageLines", () => {
  it("joins adjacent fragments into lines and inserts spaces across word gaps", () => {
    const lines = extractPageLines(
      [
        item("World", 120, 100, 32),
        item("Hel", 72, 100, 18),
        item("lo", 90.5, 100, 11),
        item("Second line", 72, 120, 66),
      ],
      612,
      0,
    );
    expect(lines.map((line) => line.text)).toEqual(["Hello World", "Second line"]);
  });

  it("preserves distinct inline styles on the same line", () => {
    const lines = extractPageLines(
      [
        item("Normal", 72, 100, 36),
        item("Bold", 114, 100, 26, { bold: true }),
        item("Italic", 146, 100, 30, { italic: true, color: "#cc2200" }),
      ],
      612,
      0,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]?.spans).toHaveLength(3);
    expect(lines[0]?.spans[1]?.bold).toBe(true);
    expect(lines[0]?.spans[2]).toMatchObject({ italic: true, color: "#cc2200" });
  });

  it("detects two-column pages and reads left column top-to-bottom before right column", () => {
    const twoColumnItems: PdfTextItem[] = [
      // Full-width paper title spanning the central gutter
      item("A Two-Column Academic Paper Title Across The Top", 80, 40, 440, {
        fontSize: 18,
        bold: true,
      }),
      // Left column (x = 60..270) and right column (x = 330..540) on matching y baselines
      ...Array.from({ length: 6 }, (_, row) =>
        item(`Left row ${row + 1}`, 60, 100 + row * 18, 180),
      ),
      ...Array.from({ length: 6 }, (_, row) =>
        item(`Right row ${row + 1}`, 330, 100 + row * 18, 180),
      ),
    ];

    const gutter = detectTwoColumnGutter(twoColumnItems, 600);
    expect(gutter).toBeDefined();
    expect(gutter).toBeGreaterThan(250);
    expect(gutter).toBeLessThan(350);

    const lines = extractPageLines(twoColumnItems, 600, 0);
    expect(lines.map((line) => line.text)).toEqual([
      "A Two-Column Academic Paper Title Across The Top",
      "Left row 1",
      "Left row 2",
      "Left row 3",
      "Left row 4",
      "Left row 5",
      "Left row 6",
      "Right row 1",
      "Right row 2",
      "Right row 3",
      "Right row 4",
      "Right row 5",
      "Right row 6",
    ]);
  });
});
