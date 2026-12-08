/**
 * Renders one semantic reflowable EPUB 3 XHTML chapter from reconstructed PDF blocks.
 */
import type { TextAlign } from "@/core/document/ast";
import { escapeXmlAttr, escapeXmlText } from "@/core/epub-out/xml-writer";
import type { ReflowBlock, ReflowChapter } from "@/core/pdf-in/structure";
import type { StyledTextSpan } from "@/core/pdf-in/text-layout";

export type ReflowChapterXhtmlInput = {
  readonly chapter: ReflowChapter;
  readonly language: string;
  readonly stylesheetHref: string;
  readonly bodyFontSize: number;
  readonly preservePdfStyles: boolean;
  /** Maps an embedded `imageId` to its relative href from `chapters/chapter-N.xhtml`. */
  readonly imageHref: (imageId: string) => string | undefined;
};

const alignClass = (align: TextAlign | undefined, preservePdfStyles: boolean): string => {
  if (!preservePdfStyles || align === undefined || align === "justify") {
    return "";
  }
  return ` class="align-${align}"`;
};

const renderInlineSpan = (
  span: StyledTextSpan,
  bodyFontSize: number,
  preservePdfStyles: boolean,
): string => {
  let content = escapeXmlText(span.text);
  if (span.fontFamily === "monospace") {
    content = `<code>${content}</code>`;
  }
  if (span.italic) {
    content = `<em>${content}</em>`;
  }
  if (span.bold) {
    content = `<strong>${content}</strong>`;
  }

  if (!preservePdfStyles) {
    return content;
  }

  const styles: string[] = [];
  if (span.color !== undefined) {
    styles.push(`color:${span.color}`);
  }
  const ratio = bodyFontSize > 0 ? span.fontSize / bodyFontSize : 1;
  if (Math.abs(ratio - 1) >= 0.14 && ratio >= 0.65 && ratio <= 2.4) {
    styles.push(`font-size:${ratio.toFixed(2)}em`);
  }

  return styles.length > 0 ? `<span style="${styles.join(";")}">${content}</span>` : content;
};

const renderSpans = (
  spans: readonly StyledTextSpan[],
  bodyFontSize: number,
  preservePdfStyles: boolean,
  isHeading = false,
): string =>
  spans
    .map((span) =>
      renderInlineSpan(
        span,
        // Headings already size themselves via <h1>–<h6>; avoid doubling size inline.
        isHeading ? span.fontSize : bodyFontSize,
        preservePdfStyles,
      ),
    )
    .join("");

const renderBlock = (
  block: ReflowBlock,
  bodyFontSize: number,
  preservePdfStyles: boolean,
  imageHref: (imageId: string) => string | undefined,
): string => {
  switch (block.kind) {
    case "heading": {
      const tag = `h${block.level}`;
      const cls = alignClass(block.align, preservePdfStyles);
      const inner = renderSpans(block.spans, bodyFontSize, preservePdfStyles, true);
      return `  <${tag} id="${escapeXmlAttr(block.id)}"${cls}>${inner}</${tag}>`;
    }
    case "paragraph": {
      const cls = alignClass(block.align, preservePdfStyles);
      const indent =
        preservePdfStyles && block.indentPx > 0
          ? ` style="text-indent:${Math.min(3, block.indentPx / Math.max(10, bodyFontSize)).toFixed(2)}em"`
          : "";
      const inner = renderSpans(block.spans, bodyFontSize, preservePdfStyles);
      return `  <p${cls}${indent}>${inner}</p>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const items = block.items
        .map((item) => `    <li>${renderSpans(item, bodyFontSize, preservePdfStyles)}</li>`)
        .join("\n");
      return `  <${tag}>\n${items}\n  </${tag}>`;
    }
    case "quote": {
      const paragraphs = block.paragraphs
        .map((spans) => `    <p>${renderSpans(spans, bodyFontSize, preservePdfStyles)}</p>`)
        .join("\n");
      return `  <blockquote>\n${paragraphs}\n  </blockquote>`;
    }
    case "code":
      return `  <pre><code>${escapeXmlText(block.text)}</code></pre>`;
    case "image": {
      const href = imageHref(block.imageId);
      if (href === undefined) {
        return "";
      }
      return `  <figure><img src="${escapeXmlAttr(href)}" alt="${escapeXmlAttr(block.alt)}" width="${block.widthPx}" height="${block.heightPx}"/></figure>`;
    }
  }
};

export const renderReflowChapterXhtml = ({
  chapter,
  language,
  stylesheetHref,
  bodyFontSize,
  preservePdfStyles,
  imageHref,
}: ReflowChapterXhtmlInput): string => {
  const body = chapter.blocks
    .map((block) => renderBlock(block, bodyFontSize, preservePdfStyles, imageHref))
    .filter(Boolean)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXmlAttr(language)}" lang="${escapeXmlAttr(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXmlText(chapter.title)}</title>
  <link rel="stylesheet" type="text/css" href="${escapeXmlAttr(stylesheetHref)}"/>
</head>
<body>
${body || "  <p>&#160;</p>"}
</body>
</html>
`;
};
