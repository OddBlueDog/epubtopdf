/**
 * Safe XML/XHTML escaping utilities for EPUB 3 document serialisation.
 * Strips characters forbidden in XML 1.0 so PDF control glyphs never produce malformed XHTML.
 */

// XML 1.0 forbids C0 control chars except HT (\x09), LF (\x0A), CR (\x0D), plus U+FFFE/U+FFFF.
// oxlint-disable-next-line no-control-regex
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu;

export const stripInvalidXmlChars = (value: string): string =>
  value.replaceAll(INVALID_XML_CHARS, "");

export const escapeXmlText = (value: string): string =>
  stripInvalidXmlChars(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

export const escapeXmlAttr = (value: string): string =>
  escapeXmlText(value).replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export const mediaTypeExtension = (mediaType: "image/jpeg" | "image/png"): "jpg" | "png" =>
  mediaType === "image/jpeg" ? "jpg" : "png";

export const fontMediaTypeExtension = (mediaType: "font/ttf" | "font/otf"): "ttf" | "otf" =>
  mediaType === "font/otf" ? "otf" : "ttf";
