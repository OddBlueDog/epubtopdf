import { describe, expect, it } from "vitest";

import { renderFixedPageXhtml } from "@/core/epub-out/xhtml-fixed";
import { attr, byLocalName, findAll, findFirst, parseXhtml, text } from "@/core/xml/dom";

describe("renderFixedPageXhtml", () => {
  it("renders valid XHTML with exact viewport, full-bleed image, text overlay and links", () => {
    const markup = renderFixedPageXhtml({
      pageNumber: 1,
      title: "Book — Page 1",
      language: "en",
      width: 595.28,
      height: 841.89,
      imageHref: "../images/page-0001.jpg",
      stylesheetHref: "../styles/book.css",
      textSpans: [
        {
          text: "Hello & welcome",
          left: 72,
          top: 90,
          width: 120,
          height: 14,
          fontSize: 14,
          fontFamily: "serif",
          angleDeg: 0,
        },
        {
          text: "Rotated",
          left: 20,
          top: 200,
          width: 40,
          height: 10,
          fontSize: 10,
          fontFamily: "sans-serif",
          angleDeg: -90,
        },
      ],
      links: [
        { left: 72, top: 120, width: 100, height: 16, target: { kind: "page", pageIndex: 2 } },
        {
          left: 72,
          top: 150,
          width: 100,
          height: 16,
          target: { kind: "external", url: "https://example.org" },
        },
      ],
      pageHref: (index) => `page-${String(index + 1).padStart(4, "0")}.xhtml`,
    });

    const doc = parseXhtml(markup);
    const viewport = findAll(doc, byLocalName("meta")).find(
      (meta) => attr(meta, "name") === "viewport",
    );
    expect(attr(viewport!, "content")).toBe("width=595, height=842");

    const img = findFirst(doc, byLocalName("img"));
    expect(attr(img!, "src")).toBe("../images/page-0001.jpg");

    const spans = findAll(doc, byLocalName("span"));
    expect(spans).toHaveLength(2);
    expect(text(spans[0]!)).toBe("Hello & welcome");
    expect(attr(spans[1]!, "style")).toContain("transform:rotate(-90deg)");

    const anchors = findAll(doc, byLocalName("a"));
    expect(anchors.map((a) => attr(a, "href"))).toEqual(["page-0003.xhtml", "https://example.org"]);
  });
});
