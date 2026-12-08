/**
 * Reconstructs visual text lines and reading order from raw PDF text runs.
 * Handles PDF glyph fragmentation, inter-word space recovery, and two-column pages
 * (such as academic papers or magazines) so reflowable output reads naturally.
 */
import type { PdfGenericFont, PdfTextItem } from "@/core/pdf-in/model";

export type StyledTextSpan = {
  readonly text: string;
  readonly fontSize: number;
  readonly fontFamily: PdfGenericFont;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly color: string | undefined;
};

export type TextLine = {
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly bottom: number;
  readonly fontSize: number;
  readonly spans: readonly StyledTextSpan[];
  readonly text: string;
};

const sameStyle = (a: StyledTextSpan, b: StyledTextSpan): boolean =>
  Math.abs(a.fontSize - b.fontSize) < 0.4 &&
  a.fontFamily === b.fontFamily &&
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.color === b.color;

const pushSpan = (target: StyledTextSpan[], next: StyledTextSpan): void => {
  const prev = target.at(-1);
  if (prev !== undefined && sameStyle(prev, next)) {
    target[target.length - 1] = { ...prev, text: prev.text + next.text };
    return;
  }
  target.push(next);
};

/** Groups horizontally aligned PDF runs into lines, recovering spaces between adjacent fragments. */
const groupIntoLines = (items: readonly PdfTextItem[], pageIndex: number): TextLine[] => {
  const visible = items
    .filter((item) => item.text.length > 0 && Math.abs(item.angleRad) < Math.PI / 6)
    .toSorted((a, b) => a.y - b.y || a.x - b.x);

  const buckets: PdfTextItem[][] = [];
  for (const item of visible) {
    // Since `visible` is sorted ascending by `y` and every tolerance is bounded by
    // `max(2, item.fontSize * 0.45)`, scanning backward from the tail stops immediately
    // once `anchor.y` falls outside `maxTolerance` — O(L) instead of O(L^2) while
    // preserving earliest-bucket tie-breaking.
    const maxTolerance = Math.max(2, item.fontSize * 0.45);
    let match: PdfTextItem[] | undefined;
    for (let i = buckets.length - 1; i >= 0; i--) {
      const bucket = buckets[i];
      const anchor = bucket?.[0];
      if (bucket === undefined || anchor === undefined) {
        continue;
      }
      const deltaY = item.y - anchor.y;
      if (deltaY > maxTolerance) {
        break;
      }
      const tolerance = Math.max(2, Math.min(anchor.fontSize, item.fontSize) * 0.45);
      if (deltaY <= tolerance) {
        match = bucket;
      }
    }
    if (match === undefined) {
      buckets.push([item]);
    } else {
      match.push(item);
    }
  }

  return buckets
    .map((bucket) => buildLineFromBucket(bucket, pageIndex))
    .filter((line) => line.text.trim().length > 0)
    .toSorted((a, b) => a.y - b.y || a.x - b.x);
};

const buildLineFromBucket = (bucket: readonly PdfTextItem[], pageIndex: number): TextLine => {
  const sorted = bucket.toSorted((a, b) => a.x - b.x);
  const spans: StyledTextSpan[] = [];
  let prevRight: number | undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxRight = 0;
  let maxBottom = 0;
  let weightedFontSize = 0;
  let totalChars = 0;

  for (const item of sorted) {
    const gap = prevRight === undefined ? 0 : item.x - prevRight;
    const spaceThreshold = Math.max(1.2, item.fontSize * 0.18);
    const prevSpan = spans.at(-1);
    const needsSpace =
      prevRight !== undefined &&
      gap > spaceThreshold &&
      !(prevSpan?.text.endsWith(" ") ?? false) &&
      !item.text.startsWith(" ");

    const spanText = needsSpace ? ` ${item.text}` : item.text;
    pushSpan(spans, {
      text: spanText,
      fontSize: item.fontSize,
      fontFamily: item.fontFamily,
      bold: item.bold,
      italic: item.italic,
      color: item.color,
    });

    minX = Math.min(minX, item.x);
    minY = Math.min(minY, item.y);
    maxRight = Math.max(maxRight, item.x + item.width);
    maxBottom = Math.max(maxBottom, item.y + Math.max(item.height, item.fontSize));
    const charWeight = item.text.trim().length;
    weightedFontSize += item.fontSize * charWeight;
    totalChars += charWeight;
    prevRight = Math.max(prevRight ?? item.x, item.x + item.width);
  }

  const text = spans.map((span) => span.text).join("");
  const fontSize = totalChars > 0 ? weightedFontSize / totalChars : (sorted[0]?.fontSize ?? 12);

  return {
    pageIndex,
    x: Number.isFinite(minX) ? minX : 0,
    y: Number.isFinite(minY) ? minY : 0,
    right: maxRight,
    bottom: maxBottom,
    fontSize,
    spans,
    text,
  };
};

/**
 * Splits lines at an interior wide whitespace gap when two columns sit on the same y baseline.
 * For example, a 2-column academic paper often puts left and right column items at identical y.
 */
const splitLineAtGutter = (
  items: readonly PdfTextItem[],
  gutterX: number,
  pageIndex: number,
): { readonly left: readonly PdfTextItem[]; readonly right: readonly PdfTextItem[] } => {
  const left: PdfTextItem[] = [];
  const right: PdfTextItem[] = [];
  for (const item of items) {
    if (item.x + item.width * 0.5 < gutterX) {
      left.push(item);
    } else {
      right.push(item);
    }
  }
  void pageIndex;
  return { left, right };
};

/**
 * Detects a clear central vertical gutter indicating a two-column layout.
 * Returns the gutter x-coordinate when found, or `undefined` for single-column pages.
 */
export const detectTwoColumnGutter = (
  items: readonly PdfTextItem[],
  pageWidth: number,
): number | undefined => {
  if (pageWidth <= 0 || items.length < 10) {
    return undefined;
  }
  const usable = items.filter(
    (item) => item.text.trim().length > 0 && item.width < pageWidth * 0.52,
  );
  if (usable.length < 10) {
    return undefined;
  }

  const searchMin = pageWidth * 0.38;
  const searchMax = pageWidth * 0.62;
  const steps = 24;
  const stepWidth = (searchMax - searchMin) / steps;
  const minGutterWidth = Math.max(8, pageWidth * 0.015);

  let bestX: number | undefined;
  let bestScore = 0;

  for (let index = 0; index <= steps; index++) {
    const candidate = searchMin + index * stepWidth;
    let leftCount = 0;
    let rightCount = 0;
    let crossing = 0;

    for (const item of usable) {
      const itemRight = item.x + item.width;
      if (itemRight <= candidate - minGutterWidth / 2) {
        leftCount += 1;
      } else if (item.x >= candidate + minGutterWidth / 2) {
        rightCount += 1;
      } else {
        crossing += 1;
      }
    }

    const balanced = leftCount >= 4 && rightCount >= 4;
    const cleanGutter = crossing <= Math.max(1, Math.floor(usable.length * 0.04));
    if (balanced && cleanGutter) {
      // Break ties toward the visual centre of the gutter (closest to page midpoint).
      const centerBonus = 1 - Math.abs(candidate - pageWidth / 2) / pageWidth;
      const score = Math.min(leftCount, rightCount) - crossing * 3 + centerBonus * 0.5;
      if (score > bestScore) {
        bestScore = score;
        bestX = candidate;
      }
    }
  }

  return bestX;
};

/**
 * Extracts lines in natural reading order for one PDF page.
 * Handles full-width headers/abstracts above or below two-column regions cleanly.
 */
export const extractPageLines = (
  items: readonly PdfTextItem[],
  pageWidth: number,
  pageIndex: number,
): readonly TextLine[] => {
  const gutterX = detectTwoColumnGutter(items, pageWidth);
  if (gutterX === undefined) {
    return groupIntoLines(items, pageIndex);
  }

  const fullWidthItems: PdfTextItem[] = [];
  const columnItems: PdfTextItem[] = [];
  for (const item of items) {
    const crossesGutter = item.x < gutterX && item.x + item.width > gutterX;
    if (crossesGutter || item.width >= pageWidth * 0.55) {
      fullWidthItems.push(item);
    } else {
      columnItems.push(item);
    }
  }

  const { left, right } = splitLineAtGutter(columnItems, gutterX, pageIndex);
  const leftLines = groupIntoLines(left, pageIndex);
  const rightLines = groupIntoLines(right, pageIndex);
  const fullLines = groupIntoLines(fullWidthItems, pageIndex);

  const columnTop = Math.min(
    leftLines[0]?.y ?? Number.POSITIVE_INFINITY,
    rightLines[0]?.y ?? Number.POSITIVE_INFINITY,
  );
  const columnBottom = Math.max(leftLines.at(-1)?.bottom ?? 0, rightLines.at(-1)?.bottom ?? 0);

  const topFull = fullLines.filter((line) => line.y < columnTop);
  const bottomFull = fullLines.filter((line) => line.y >= columnBottom);
  const middleFull = fullLines.filter((line) => line.y >= columnTop && line.y < columnBottom);

  return [...topFull, ...middleFull, ...leftLines, ...rightLines, ...bottomFull];
};
