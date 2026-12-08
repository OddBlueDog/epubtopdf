import { describe, expect, it } from "vitest";

import { renderReflowChapterXhtml } from "@/core/epub-out/xhtml-reflow";
import type { ReflowChapter } from "@/core/pdf-in/structure";
import { attr, byLocalName, findAll, findFirst, parseXhtml, text } from "@/core/xml/dom";

const chapter: ReflowChapter = {
  id: "chapter-1",
  title: "Introduction",
  startPageIndex: 0,
  blocks: [
    {
      kind: "heading",
      level: 1,
      id: "h-1",
      align: "center",
      spans: [
        {
          text: "Introduction",
          fontSize: 22,
          fontFamily: "serif",
          bold: true,
          italic: false,
          color: "#1122aa",
        },
      ],
    },
    {
      kind: "paragraph",
      align: undefined,
      indentPx: 18,
      spans: [
        {
          text: "Hello ",
          fontSize: 12,
          fontFamily: "serif",
          bold: false,
          italic: false,
          color: undefined,
        },
        {
          text: "world",
          fontSize: 12,
          fontFamily: "serif",
          bold: false,
          italic: true,
          color: "#cc0000",
        },
      ],
    },
    { kind: "image", imageId: "fig-1", alt: "Diagram", widthPx: 300, heightPx: 200 },
  ],
};

describe("renderReflowChapterXhtml", () => {
  it("preserves PDF inline colours, alignment and indentation when preservePdfStyles is true", () => {
    const xhtml = renderReflowChapterXhtml({
      chapter,
      language: "en",
      stylesheetHref: "../styles/book.css",
      bodyFontSize: 12,
      preservePdfStyles: true,
      imageHref: (id) => `../images/${id}.png`,
    });
    const doc = parseXhtml(xhtml);
    const h1 = findFirst(doc, byLocalName("h1"));
    expect(attr(h1!, "class")).toBe("align-center");
    expect(text(h1!)).toBe("Introduction");

    const p = findFirst(doc, byLocalName("p"));
    expect(attr(p!, "style")).toContain("text-indent:");
    expect(xhtml).toContain("color:#cc0000");

    const img = findFirst(doc, byLocalName("img"));
    expect(attr(img!, "src")).toBe("../images/fig-1.png");
  });

  it("omits PDF inline colour/alignment overrides when preservePdfStyles is false", () => {
    const xhtml = renderReflowChapterXhtml({
      chapter,
      language: "en",
      stylesheetHref: "../styles/book.css",
      bodyFontSize: 12,
      preservePdfStyles: false,
      imageHref: () => undefined,
    });
    const doc = parseXhtml(xhtml);
    expect(xhtml).not.toContain("color:#cc0000");
    expect(xhtml).not.toContain("align-center");
    expect(findAll(doc, byLocalName("em"))).toHaveLength(1);
    expect(findAll(doc, byLocalName("img"))).toHaveLength(0);
  });
});
