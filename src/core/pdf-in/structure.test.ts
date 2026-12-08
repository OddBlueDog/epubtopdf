import { describe, expect, it } from "vitest";

import { buildReflowChapters, detectBodyFontSize, joinLineSpans } from "@/core/pdf-in/structure";
import type { StyledTextSpan, TextLine } from "@/core/pdf-in/text-layout";

const span = (text: string, extra: Partial<StyledTextSpan> = {}): StyledTextSpan => ({
  text,
  fontSize: 12,
  fontFamily: "serif",
  bold: false,
  italic: false,
  color: undefined,
  ...extra,
});

const line = (
  text: string,
  y: number,
  extra: Partial<TextLine & { fontFamily: StyledTextSpan["fontFamily"]; bold: boolean }> = {},
): TextLine => {
  const fontSize = extra.fontSize ?? 12;
  const x = extra.x ?? 72;
  const right = extra.right ?? x + text.length * 6;
  return {
    pageIndex: extra.pageIndex ?? 0,
    x,
    y,
    right,
    bottom: extra.bottom ?? y + fontSize,
    fontSize,
    spans: extra.spans ?? [
      span(text, {
        fontSize,
        fontFamily: extra.fontFamily ?? "serif",
        bold: extra.bold ?? false,
      }),
    ],
    text,
  };
};

describe("joinLineSpans", () => {
  it("rejoins hyphenated words when enabled and keeps them intact when disabled", () => {
    const joined = joinLineSpans([span("inter-")], [span("national")], true);
    expect(joined.map((s) => s.text).join("")).toBe("international");

    const preserved = joinLineSpans([span("inter-")], [span("national")], false);
    expect(preserved.map((s) => s.text).join("")).toBe("inter- national");
  });
});

describe("buildReflowChapters", () => {
  it("detects headings, paragraphs, lists, code blocks, and splits chapters by outline", () => {
    const page0 = {
      index: 0,
      width: 612,
      height: 792,
      images: [],
      lines: [
        line("Chapter One", 80, { fontSize: 22, bold: true }),
        line("First line of an inter-", 120, { right: 500 }),
        line("esting paragraph.", 136, { right: 240 }),
        line("- First item", 170),
        line("- Second item", 188),
        line("const x = 1;", 220, { fontFamily: "monospace" }),
      ],
    };
    const page1 = {
      index: 1,
      width: 612,
      height: 792,
      images: [],
      lines: [
        line("Chapter Two", 80, { fontSize: 22, bold: true, pageIndex: 1 }),
        line("Opening body text of chapter two.", 120, { pageIndex: 1 }),
      ],
    };

    expect(detectBodyFontSize([page0, page1])).toBe(12);

    const { chapters } = buildReflowChapters([page0, page1], {
      rejoinHyphens: true,
      splitChapters: true,
      includeImages: true,
      outline: [
        { title: "One", pageIndex: 0, children: [] },
        { title: "Two", pageIndex: 1, children: [] },
      ],
      fallbackTitle: "Untitled",
    });

    expect(chapters).toHaveLength(2);
    expect(chapters[0]?.title).toBe("One");
    expect(chapters[1]?.title).toBe("Two");

    const blocks0 = chapters[0]!.blocks;
    expect(blocks0.map((b) => b.kind)).toEqual(["heading", "paragraph", "list", "code"]);
    expect(blocks0[1]).toMatchObject({
      kind: "paragraph",
      spans: [{ text: "First line of an inter" }, { text: "esting paragraph." }],
    });
    expect(blocks0[2]).toMatchObject({
      kind: "list",
      ordered: false,
      items: [[{ text: "First item" }], [{ text: "Second item" }]],
    });
  });
});
