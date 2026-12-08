/**
 * Renders one fixed-layout (pre-paginated) EPUB 3 XHTML page:
 * exact PDF viewport + one or more full-bleed / ink-boxed page image layers + optional
 * selectable text & link overlays.
 */
import { escapeXmlAttr, escapeXmlText } from "@/core/epub-out/xml-writer";
import type { ViewportRect } from "@/core/pdf-in/model";
import type { OverlayLinkBox, OverlayTextSpan } from "@/core/pdf-in/text-overlay";

export type FixedPageImageLayer = {
  /** Relative href from `pages/page-XXXX.xhtml`, e.g. `../images/page-0001.png`. */
  readonly href: string;
  /**
   * Viewport-local CSS placement when cropped to a tight ink box/band, or `undefined`
   * for full-bleed (`width:100%;height:100%`).
   */
  readonly placement?: ViewportRect | undefined;
};

export type FixedPageXhtmlInput = {
  /** 1-based page number. */
  readonly pageNumber: number;
  readonly title: string;
  readonly language: string;
  /** Exact viewport width in CSS pixels (PDF points). */
  readonly width: number;
  /** Exact viewport height in CSS pixels (PDF points). */
  readonly height: number;
  /** Encoded image layers to composite onto the white page (empty for blank or vector pages). */
  readonly images: readonly FixedPageImageLayer[];
  /** Optional inline `<svg class="page-vector" ...>` rendered directly from PDF vector ops. */
  readonly svgMarkup?: string | undefined;
  readonly stylesheetHref: string;
  readonly textSpans: readonly OverlayTextSpan[];
  readonly links: readonly OverlayLinkBox[];
  /** Maps a 0-based PDF target page index to a relative page filename (e.g. `page-0005.xhtml`). */
  readonly pageHref: (pageIndex: number) => string;
};

const roundPx = (value: number): number => Math.round(value * 100) / 100;

const renderPageImages = (pageNumber: number, images: readonly FixedPageImageLayer[]): string =>
  images
    .map((layer, index) => {
      const alt = index === 0 ? `Page ${pageNumber}` : "";
      const styleAttr =
        layer.placement === undefined
          ? ""
          : ` style="left:${roundPx(layer.placement.left)}px;top:${roundPx(layer.placement.top)}px;width:${roundPx(layer.placement.width)}px;height:${roundPx(layer.placement.height)}px"`;
      return `\n    <img class="page-img" src="${escapeXmlAttr(layer.href)}" alt="${alt}"${styleAttr}/>`;
    })
    .join("");

const renderTextSpan = (span: OverlayTextSpan): string => {
  const parts = [
    `left:${span.left}px`,
    `top:${span.top}px`,
    `font-size:${span.fontSize}px`,
    `font-family:${span.fontFamily}`,
  ];
  if (span.angleDeg !== 0) {
    parts.push(`transform:rotate(${span.angleDeg}deg)`);
  }
  return `      <span style="${parts.join(";")}">${escapeXmlText(span.text)}</span>`;
};

const renderLinkBox = (link: OverlayLinkBox, pageHref: (pageIndex: number) => string): string => {
  const href = link.target.kind === "external" ? link.target.url : pageHref(link.target.pageIndex);
  const style = `left:${link.left}px;top:${link.top}px;width:${link.width}px;height:${link.height}px`;
  const label =
    link.target.kind === "external"
      ? `External link to ${link.target.url}`
      : `Go to page ${link.target.pageIndex + 1}`;
  return `      <a href="${escapeXmlAttr(href)}" style="${style}" aria-label="${escapeXmlAttr(label)}">&#160;</a>`;
};

export const renderFixedPageXhtml = ({
  pageNumber,
  title,
  language,
  width,
  height,
  images,
  svgMarkup,
  stylesheetHref,
  textSpans,
  links,
  pageHref,
}: FixedPageXhtmlInput): string => {
  const vpW = Math.max(1, Math.round(width));
  const vpH = Math.max(1, Math.round(height));

  const svgTag = svgMarkup === undefined ? "" : `\n    ${svgMarkup}`;
  const imageTags = renderPageImages(pageNumber, images);

  const textLayer =
    textSpans.length === 0
      ? ""
      : `\n    <div class="text-layer" aria-label="Page ${pageNumber} text">\n${textSpans.map((span) => renderTextSpan(span)).join("\n")}\n    </div>`;

  const linkLayer =
    links.length === 0
      ? ""
      : `\n    <div class="link-layer">\n${links.map((link) => renderLinkBox(link, pageHref)).join("\n")}\n    </div>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXmlAttr(language)}" lang="${escapeXmlAttr(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXmlText(title)}</title>
  <meta name="viewport" content="width=${vpW}, height=${vpH}"/>
  <link rel="stylesheet" type="text/css" href="${escapeXmlAttr(stylesheetHref)}"/>
</head>
<body style="width:${vpW}px;height:${vpH}px">
  <div class="page" style="width:${vpW}px;height:${vpH}px">${svgTag}${imageTags}${textLayer}${linkLayer}
  </div>
</body>
</html>
`;
};
