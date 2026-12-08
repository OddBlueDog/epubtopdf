/**
 * Generates both the EPUB 3 Navigation Document (`nav.xhtml`, with `toc` and optional `page-list`)
 * and the EPUB 2 compatibility Navigation Center eXtended (`toc.ncx`).
 */
import { escapeXmlAttr, escapeXmlText } from "@/core/epub-out/xml-writer";

export type NavTocItem = {
  readonly title: string;
  /** Path relative to `OEBPS/`, e.g. `pages/page-0001.xhtml` or `chapters/chapter-1.xhtml#h-1`. */
  readonly href: string;
  readonly children: readonly NavTocItem[];
};

export type PageListItem = {
  readonly label: string;
  readonly href: string;
};

export type NavDocumentInput = {
  readonly title: string;
  readonly language: string;
  readonly toc: readonly NavTocItem[];
  readonly pageList?: readonly PageListItem[];
  readonly stylesheetHref?: string;
};

export type NcxDocumentInput = {
  readonly bookId: string;
  readonly title: string;
  readonly toc: readonly NavTocItem[];
};

const renderNavItems = (items: readonly NavTocItem[], indent: string): string =>
  items
    .map((item) => {
      const nested =
        item.children.length > 0
          ? `\n${indent}  <ol>\n${renderNavItems(item.children, `${indent}    `)}\n${indent}  </ol>\n${indent}`
          : "";
      return `${indent}<li><a href="${escapeXmlAttr(item.href)}">${escapeXmlText(item.title)}</a>${nested}</li>`;
    })
    .join("\n");

/** Builds the EPUB 3 `OEBPS/nav.xhtml` document. */
export const renderNavXhtml = ({
  title,
  language,
  toc,
  pageList = [],
  stylesheetHref,
}: NavDocumentInput): string => {
  const linkTag =
    stylesheetHref === undefined
      ? ""
      : `\n  <link rel="stylesheet" type="text/css" href="${escapeXmlAttr(stylesheetHref)}"/>`;

  const tocItems =
    toc.length > 0
      ? renderNavItems(toc, "      ")
      : `      <li><a href="#">${escapeXmlText(title)}</a></li>`;

  const pageListNav =
    pageList.length === 0
      ? ""
      : `\n  <nav epub:type="page-list" hidden="hidden">
    <h2>Pages</h2>
    <ol>
${pageList
  .map(
    (entry) =>
      `      <li><a href="${escapeXmlAttr(entry.href)}">${escapeXmlText(entry.label)}</a></li>`,
  )
  .join("\n")}
    </ol>
  </nav>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXmlAttr(language)}" lang="${escapeXmlAttr(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>Contents — ${escapeXmlText(title)}</title>${linkTag}
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
${tocItems}
    </ol>
  </nav>${pageListNav}
</body>
</html>
`;
};

const computeDepth = (items: readonly NavTocItem[]): number => {
  let max = 0;
  for (const item of items) {
    max = Math.max(max, 1 + computeDepth(item.children));
  }
  return max;
};

/** Builds the EPUB 2 `OEBPS/toc.ncx` document for legacy reader compatibility. */
export const renderTocNcx = ({ bookId, title, toc }: NcxDocumentInput): string => {
  let playOrder = 0;

  const renderPoints = (items: readonly NavTocItem[], indent: string): string =>
    items
      .map((item) => {
        playOrder += 1;
        const order = playOrder;
        const id = `navPoint-${order}`;
        const children =
          item.children.length > 0 ? `\n${renderPoints(item.children, `${indent}  `)}` : "";
        return `${indent}<navPoint id="${id}" playOrder="${order}">
${indent}  <navLabel><text>${escapeXmlText(item.title)}</text></navLabel>
${indent}  <content src="${escapeXmlAttr(item.href)}"/>${children}
${indent}</navPoint>`;
      })
      .join("\n");

  const depth = Math.max(1, computeDepth(toc));
  const points =
    toc.length > 0
      ? renderPoints(toc, "    ")
      : `    <navPoint id="navPoint-1" playOrder="1">
      <navLabel><text>${escapeXmlText(title)}</text></navLabel>
      <content src="nav.xhtml"/>
    </navPoint>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXmlAttr(bookId)}"/>
    <meta name="dtb:depth" content="${depth}"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXmlText(title)}</text></docTitle>
  <navMap>
${points}
  </navMap>
</ncx>
`;
};
