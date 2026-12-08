/**
 * Detects repeated running headers, running footers and standalone page numbers
 * across a multi-page PDF so reflowable output stays clean and uninterrupted.
 */
import type { TextLine } from "@/core/pdf-in/text-layout";

export type PageLinesInput = {
  readonly pageHeight: number;
  readonly lines: readonly TextLine[];
};

const HEADER_BAND_RATIO = 0.12;
const FOOTER_BAND_RATIO = 0.88;
const STANDALONE_PAGE_NUMBER = /^(?:page\s*)?(?:\d+|[ivxlcdm]{1,7}|-\s*\d+\s*-)$/iu;

/** Normalises digits and whitespace so "Chapter 3 — 14" and "Chapter 3 — 15" match as one template. */
export const normalizeRunningPattern = (text: string): string =>
  text.trim().toLowerCase().replaceAll(/\d+/gu, "#").replaceAll(/\s+/gu, " ");

const isInHeaderBand = (line: TextLine, pageHeight: number): boolean =>
  pageHeight > 0 && line.y <= pageHeight * HEADER_BAND_RATIO;

const isInFooterBand = (line: TextLine, pageHeight: number): boolean =>
  pageHeight > 0 && line.bottom >= pageHeight * FOOTER_BAND_RATIO;

/**
 * Returns the filtered lines for each page with detected running headers, running footers
 * and margin page numbers removed. Short documents (under 3 pages) only strip obvious standalone
 * margin page numbers to avoid removing genuine titles or captions.
 */
export const stripRunningChrome = (
  pages: readonly PageLinesInput[],
): readonly (readonly TextLine[])[] => {
  const headerCounts = new Map<string, number>();
  const footerCounts = new Map<string, number>();

  for (const page of pages) {
    const seenHeaders = new Set<string>();
    const seenFooters = new Set<string>();
    for (const line of page.lines) {
      const key = normalizeRunningPattern(line.text);
      if (key === "") {
        continue;
      }
      if (isInHeaderBand(line, page.pageHeight) && !seenHeaders.has(key)) {
        seenHeaders.add(key);
        headerCounts.set(key, (headerCounts.get(key) ?? 0) + 1);
      }
      if (isInFooterBand(line, page.pageHeight) && !seenFooters.has(key)) {
        seenFooters.add(key);
        footerCounts.set(key, (footerCounts.get(key) ?? 0) + 1);
      }
    }
  }

  // A running header/footer must appear on at least 3 pages (or >= 40% of pages for 3-5 page docs).
  const minRepeats = pages.length >= 3 ? Math.max(2, Math.ceil(pages.length * 0.4)) : Infinity;

  return pages.map((page) =>
    page.lines.filter((line) => {
      const trimmed = line.text.trim();
      const key = normalizeRunningPattern(trimmed);
      const inHeader = isInHeaderBand(line, page.pageHeight);
      const inFooter = isInFooterBand(line, page.pageHeight);
      if (!inHeader && !inFooter) {
        return true;
      }
      if (STANDALONE_PAGE_NUMBER.test(trimmed)) {
        return false;
      }
      if (inHeader && (headerCounts.get(key) ?? 0) >= minRepeats) {
        return false;
      }
      if (inFooter && (footerCounts.get(key) ?? 0) >= minRepeats) {
        return false;
      }
      return true;
    }),
  );
};
