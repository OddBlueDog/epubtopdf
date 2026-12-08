import { describe, expect, it } from "vitest";

import { renderNavXhtml, renderTocNcx } from "@/core/epub-out/nav";
import { attr, byLocalName, findAll, parseXhtml, parseXml, text } from "@/core/xml/dom";

const toc = [
  {
    title: "Part I",
    href: "pages/page-0001.xhtml",
    children: [{ title: "Chapter 1", href: "pages/page-0002.xhtml", children: [] }],
  },
  { title: "Part II", href: "pages/page-0010.xhtml", children: [] },
];

describe("renderNavXhtml", () => {
  it("renders nested EPUB 3 TOC and optional page-list", () => {
    const xhtml = renderNavXhtml({
      title: "Sample Book",
      language: "en",
      toc,
      pageList: [
        { label: "1", href: "pages/page-0001.xhtml" },
        { label: "2", href: "pages/page-0002.xhtml" },
      ],
    });
    const doc = parseXhtml(xhtml);
    const navs = findAll(doc, byLocalName("nav"));
    expect(navs).toHaveLength(2);
    expect(attr(navs[0]!, "epub:type")).toBe("toc");
    expect(attr(navs[1]!, "epub:type")).toBe("page-list");
    expect(findAll(navs[0]!, byLocalName("a")).map((a) => text(a))).toEqual([
      "Part I",
      "Chapter 1",
      "Part II",
    ]);
  });
});

describe("renderTocNcx", () => {
  it("emits sequential playOrder and accurate depth", () => {
    const ncx = renderTocNcx({ bookId: "urn:uuid:123", title: "Sample Book", toc });
    const doc = parseXml(ncx);
    const points = findAll(doc, byLocalName("navpoint"));
    expect(points.map((p) => attr(p, "playOrder"))).toEqual(["1", "2", "3"]);
    expect(ncx).toContain('<meta name="dtb:depth" content="2"/>');
  });
});
