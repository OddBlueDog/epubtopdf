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
      images: [{ href: "../images/page-0001.jpg" }],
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

  it("positions multiple ink-cropped band images at exact viewport-local CSS coordinates", () => {
    const markup = renderFixedPageXhtml({
      pageNumber: 2,
      title: "Book — Page 2",
      language: "en",
      width: 595,
      height: 842,
      images: [
        {
          href: "../images/page-0002-1.png",
          placement: { left: 70.125, top: 58.5, width: 454.75, height: 42.333 },
        },
        {
          href: "../images/page-0002-2.png",
          placement: { left: 70, top: 820, width: 455, height: 2 },
        },
      ],
      stylesheetHref: "../styles/book.css",
      textSpans: [],
      links: [],
      pageHref: (index) => `page-${index + 1}.xhtml`,
    });
    const doc = parseXhtml(markup);
    const imgs = findAll(doc, byLocalName("img"));
    expect(imgs).toHaveLength(2);
    expect(attr(imgs[0]!, "alt")).toBe("Page 2");
    expect(attr(imgs[0]!, "style")).toBe("left:70.13px;top:58.5px;width:454.75px;height:42.33px");
    expect(attr(imgs[1]!, "alt")).toBe("");
    expect(attr(imgs[1]!, "style")).toBe("left:70px;top:820px;width:455px;height:2px");
  });

  it("omits img elements entirely for blank pages", () => {
    const markup = renderFixedPageXhtml({
      pageNumber: 3,
      title: "Book — Page 3",
      language: "en",
      width: 595,
      height: 842,
      images: [],
      stylesheetHref: "../styles/book.css",
      textSpans: [],
      links: [],
      pageHref: (index) => `page-${index + 1}.xhtml`,
    });
    const doc = parseXhtml(markup);
    expect(findFirst(doc, byLocalName("img"))).toBeUndefined();
  });

  it("embeds inline SVG vector markup before the selectable text layer", () => {
    const markup = renderFixedPageXhtml({
      pageNumber: 4,
      title: "Book — Page 4",
      language: "en",
      width: 595,
      height: 842,
      images: [],
      svgMarkup:
        '<svg class="page-vector" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 842"><path fill="#000000" d="M10 10H100V20H10Z"/></svg>',
      stylesheetHref: "../styles/book.css",
      textSpans: [
        {
          text: "Vector heading",
          left: 10,
          top: 10,
          width: 90,
          height: 12,
          fontSize: 12,
          fontFamily: "sans-serif",
          angleDeg: 0,
        },
      ],
      links: [],
      pageHref: (index) => `page-${index + 1}.xhtml`,
    });
    const doc = parseXhtml(markup);
    const svg = findFirst(doc, byLocalName("svg"));
    expect(svg).toBeDefined();
    expect(attr(svg!, "class")).toBe("page-vector");
    expect(findFirst(doc, byLocalName("img"))).toBeUndefined();
    expect(findAll(doc, byLocalName("span"))).toHaveLength(1);
  });
});
