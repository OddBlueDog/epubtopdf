/**
 * Generates EPUB stylesheets for both fixed-layout (exact PDF replica) and reflowable modes.
 */
import type { PdfFontMediaType } from "@/core/pdf-in/model";
import type { EpubFontFamilyId, PdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import { effectiveReflowTextPercent } from "@/core/pdf-to-epub-settings";

export type FixedStylesheetFont = {
  readonly family: string;
  /** Relative href from `styles/book.css`, e.g. `../fonts/pdf-f1.ttf`. */
  readonly href: string;
  readonly mediaType: PdfFontMediaType;
};

const FONT_STACKS: Readonly<Record<Exclude<EpubFontFamilyId, "reader">, string>> = {
  serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif',
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
};

const renderFontFaces = (fonts: readonly FixedStylesheetFont[]): string =>
  fonts
    .map((font) => {
      const format = font.mediaType === "font/otf" ? "opentype" : "truetype";
      return `@font-face {\n  font-family: "${font.family}";\n  src: url("${font.href}") format("${format}");\n}\n`;
    })
    .join("");

/** Fixed-layout CSS: zero margins, exact viewport fill, vector/image & selectable text/link layers. */
export const buildFixedStylesheet = (
  fonts: readonly FixedStylesheetFont[] = [],
): string => `${renderFontFaces(fonts)}html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #ffffff;
}
.page {
  position: relative;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: #ffffff;
}
.page-img,
.page-vector {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}
.text-layer {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  overflow: hidden;
  line-height: 1;
}
.text-layer span {
  position: absolute;
  color: transparent;
  white-space: pre;
  transform-origin: 0 0;
  cursor: text;
}
.text-layer ::selection {
  background: rgba(0, 102, 255, 0.28);
}
.link-layer {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
}
.link-layer a {
  position: absolute;
  display: block;
  pointer-events: auto;
  background: transparent;
  text-decoration: none;
}
`;

/** Reflowable CSS: respects margin, typography, alignment and e-reader dark/light adaptability. */
export const buildReflowStylesheet = (settings: PdfToEpubSettings): string => {
  const textPercent = effectiveReflowTextPercent(settings);
  const fontDecl =
    settings.fontFamily === "reader" ? "" : `  font-family: ${FONT_STACKS[settings.fontFamily]};\n`;
  const marginDecl = `${settings.marginMm}mm`;
  const padEm = `${(settings.marginMm / 10).toFixed(2)}em`;

  return `@page {
  margin: ${marginDecl};
}
body {
  margin: 0;
  padding: 0 ${padEm};
${fontDecl}  font-size: ${textPercent}%;
  line-height: ${settings.lineHeight.toFixed(2)};
  text-align: ${settings.textAlign};
  overflow-wrap: break-word;
}
h1, h2, h3, h4, h5, h6 {
  line-height: 1.25;
  text-align: left;
  page-break-after: avoid;
  break-after: avoid;
  margin-top: 1.25em;
  margin-bottom: 0.5em;
}
h1 { font-size: 1.75em; }
h2 { font-size: 1.45em; }
h3 { font-size: 1.22em; }
h4 { font-size: 1.08em; }
p {
  margin-top: 0;
  margin-bottom: 0.65em;
}
ul, ol {
  margin: 0.6em 0 0.8em;
  padding-left: 1.5em;
}
li {
  margin-bottom: 0.3em;
}
blockquote {
  margin: 0.8em 1.25em;
  padding-left: 0.85em;
  border-left: 2px solid currentColor;
  opacity: 0.88;
}
pre {
  font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  font-size: 0.88em;
  line-height: 1.4;
  white-space: pre-wrap;
  margin: 0.8em 0;
  padding: 0.65em 0.8em;
  background: rgba(127, 127, 127, 0.08);
  border-radius: 4px;
}
code {
  font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  font-size: 0.9em;
}
figure {
  margin: 1em 0;
  text-align: center;
  page-break-inside: avoid;
  break-inside: avoid;
}
figure img {
  max-width: 100%;
  height: auto;
  display: inline-block;
}
.align-center { text-align: center; }
.align-right { text-align: right; }
.align-left { text-align: left; }
nav ol {
  list-style: none;
  padding-left: 1.25em;
}
nav > ol {
  padding-left: 0;
}
`;
};
