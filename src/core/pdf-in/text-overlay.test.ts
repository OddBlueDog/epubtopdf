import { describe, expect, it } from "vitest";

import type { PdfLink, PdfTextItem } from "@/core/pdf-in/model";
import { projectLinkOverlay, projectTextOverlay } from "@/core/pdf-in/text-overlay";

const makeText = (overrides: Partial<PdfTextItem> = {}): PdfTextItem => ({
  text: "Sample",
  x: 100,
  y: 200,
  width: 60,
  height: 12,
  fontSize: 12,
  fontFamily: "serif",
  bold: false,
  italic: false,
  color: undefined,
  angleRad: 0,
  hasEol: false,
  ...overrides,
});

describe("projectTextOverlay", () => {
  it("shifts coordinates by the crop viewport origin and skips whitespace-only runs", () => {
    const spans = projectTextOverlay(
      [makeText({ text: "   " }), makeText({ x: 120, y: 240, text: "Hello" })],
      { left: 50, top: 100, width: 400, height: 600 },
    );
    expect(spans).toEqual([
      {
        text: "Hello",
        left: 70,
        top: 140,
        width: 60,
        height: 12,
        fontSize: 12,
        fontFamily: "serif",
        angleDeg: 0,
      },
    ]);
  });

  it("drops runs entirely outside the cropped viewport and converts rotation to degrees", () => {
    const spans = projectTextOverlay(
      [
        makeText({ x: 5, y: 5, width: 10, height: 10, text: "Outside" }),
        makeText({ x: 100, y: 150, angleRad: Math.PI / 2, text: "Vertical" }),
      ],
      { left: 50, top: 50, width: 300, height: 300 },
    );
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ text: "Vertical", angleDeg: 90 });
  });
});

describe("projectLinkOverlay", () => {
  it("clamps link rectangles to the cropped viewport and preserves targets", () => {
    const links: PdfLink[] = [
      {
        x: 40,
        y: 90,
        width: 80,
        height: 20,
        target: { kind: "external", url: "https://example.com" },
      },
      { x: 500, y: 500, width: 30, height: 15, target: { kind: "page", pageIndex: 2 } },
    ];
    const boxes = projectLinkOverlay(links, { left: 50, top: 100, width: 300, height: 300 });
    expect(boxes).toEqual([
      {
        left: 0,
        top: 0,
        width: 70,
        height: 10,
        target: { kind: "external", url: "https://example.com" },
      },
    ]);
  });
});
