import { describe, expect, it } from "vitest";

import { renderPackageOpf } from "@/core/epub-out/package-opf";
import { attr, byLocalName, findAll, findFirst, parseXml, text } from "@/core/xml/dom";

describe("renderPackageOpf", () => {
  it("writes fixed-layout rendition metadata and cover references", () => {
    const opf = renderPackageOpf({
      bookId: "urn:uuid:abc",
      title: "Visual Atlas",
      authors: ["Jane Doe"],
      language: "en",
      subject: "Cartography",
      modifiedIso: "2026-12-08T12:00:00Z",
      fixedLayout: true,
      renditionSpread: "landscape",
      coverImageId: "page-img-0001",
      manifest: [
        { id: "nav", href: "nav.xhtml", mediaType: "application/xhtml+xml", properties: ["nav"] },
        {
          id: "page-img-0001",
          href: "images/page-0001.jpg",
          mediaType: "image/jpeg",
          properties: ["cover-image"],
        },
        { id: "page-0001", href: "pages/page-0001.xhtml", mediaType: "application/xhtml+xml" },
      ],
      spine: [{ idref: "page-0001", properties: ["rendition:page-spread-center"] }],
      ncxId: "ncx",
    });

    const doc = parseXml(opf);
    const metas = findAll(doc, byLocalName("meta"));
    const byProp = (prop: string): string => text(metas.find((m) => attr(m, "property") === prop)!);
    expect(byProp("rendition:layout")).toBe("pre-paginated");
    expect(byProp("rendition:spread")).toBe("landscape");
    expect(metas.find((m) => attr(m, "name") === "cover")).toBeDefined();
    expect(attr(findFirst(doc, byLocalName("itemref"))!, "properties")).toBe(
      "rendition:page-spread-center",
    );
  });

  it("writes reflowable rendition metadata when fixedLayout is false", () => {
    const opf = renderPackageOpf({
      bookId: "urn:uuid:def",
      title: "Novel",
      authors: [],
      language: "en",
      modifiedIso: "2026-12-08T12:00:00Z",
      fixedLayout: false,
      renditionSpread: "auto",
      manifest: [
        { id: "ch1", href: "chapters/chapter-1.xhtml", mediaType: "application/xhtml+xml" },
      ],
      spine: [{ idref: "ch1" }],
    });
    expect(opf).toContain('<meta property="rendition:layout">reflowable</meta>');
    expect(opf).not.toContain("pre-paginated");
  });
});
