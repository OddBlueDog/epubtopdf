/**
 * Reconstructs semantic reflowable chapters and blocks (headings, paragraphs, lists,
 * blockquotes, code blocks, figures) from ordered PDF text lines, embedded images and outlines.
 */
import type { HeadingLevel, TextAlign } from "@/core/document/ast";
import type { PdfEmbeddedImage, PdfOutlineNode } from "@/core/pdf-in/model";
import type { StyledTextSpan, TextLine } from "@/core/pdf-in/text-layout";

export type ReflowHeadingBlock = {
  readonly kind: "heading";
  readonly level: HeadingLevel;
  readonly id: string;
  readonly spans: readonly StyledTextSpan[];
  readonly align: TextAlign | undefined;
};

export type ReflowParagraphBlock = {
  readonly kind: "paragraph";
  readonly spans: readonly StyledTextSpan[];
  readonly align: TextAlign | undefined;
  readonly indentPx: number;
};

export type ReflowListBlock = {
  readonly kind: "list";
  readonly ordered: boolean;
  readonly items: readonly (readonly StyledTextSpan[])[];
};

export type ReflowQuoteBlock = {
  readonly kind: "quote";
  readonly paragraphs: readonly (readonly StyledTextSpan[])[];
};

export type ReflowCodeBlock = {
  readonly kind: "code";
  readonly text: string;
};

export type ReflowImageBlock = {
  readonly kind: "image";
  readonly imageId: string;
  readonly alt: string;
  readonly widthPx: number;
  readonly heightPx: number;
};

export type ReflowBlock =
  | ReflowHeadingBlock
  | ReflowParagraphBlock
  | ReflowListBlock
  | ReflowQuoteBlock
  | ReflowCodeBlock
  | ReflowImageBlock;

export type ReflowChapter = {
  readonly id: string;
  readonly title: string;
  /** Zero-based first PDF page contributing to this chapter. */
  readonly startPageIndex: number;
  readonly blocks: readonly ReflowBlock[];
};

export type PageFlowInput = {
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly lines: readonly TextLine[];
  readonly images: readonly PdfEmbeddedImage[];
};

export type StructureOptions = {
  readonly rejoinHyphens: boolean;
  readonly splitChapters: boolean;
  readonly includeImages: boolean;
  readonly outline: readonly PdfOutlineNode[];
  readonly fallbackTitle: string;
};

const UNORDERED_BULLET = /^([•●◦▪▫–—*-])\s+/u;
const ORDERED_BULLET = /^(\d{1,3}[.)]|[a-z][.)])\s+/iu;
const SOFT_HYPHEN_END = /([A-Za-zÀ-ÖØ-öø-ÿ]{2,})-$/u;
const CONTINUATION_START = /^[a-zà-öø-ÿ]/u;

/** Estimates the body font size of the document via character-weighted median. */
export const detectBodyFontSize = (pages: readonly PageFlowInput[]): number => {
  const counts = new Map<number, number>();
  let total = 0;

  for (const page of pages) {
    for (const line of page.lines) {
      const bucket = Math.round(line.fontSize * 2) / 2;
      const weight = Math.max(1, line.text.trim().length);
      counts.set(bucket, (counts.get(bucket) ?? 0) + weight);
      total += weight;
    }
  }

  if (total === 0) {
    return 12;
  }
  const sorted = [...counts.entries()].toSorted(([a], [b]) => a - b);
  let seen = 0;
  for (const [size, weight] of sorted) {
    seen += weight;
    if (seen >= total / 2) {
      return size;
    }
  }
  return 12;
};

const estimatePageLeftMargin = (lines: readonly TextLine[]): number => {
  if (lines.length === 0) {
    return 0;
  }
  const xs = lines.map((line) => line.x).toSorted((a, b) => a - b);
  // 20th percentile ignores occasional outdented notes while capturing main body left edge.
  return xs[Math.floor(xs.length * 0.2)] ?? 0;
};

const detectAlignment = (
  line: TextLine,
  pageWidth: number,
  leftMargin: number,
): TextAlign | undefined => {
  if (pageWidth <= 0) {
    return undefined;
  }
  const lineWidth = line.right - line.x;
  if (lineWidth >= pageWidth * 0.72) {
    return undefined;
  }
  const leftSpace = line.x;
  const rightSpace = pageWidth - line.right;
  if (
    leftSpace > leftMargin + 20 &&
    rightSpace > 20 &&
    Math.abs(leftSpace - rightSpace) <= Math.max(18, pageWidth * 0.05)
  ) {
    return "center";
  }
  if (leftSpace > pageWidth * 0.45 && rightSpace <= Math.max(leftMargin + 12, pageWidth * 0.16)) {
    return "right";
  }
  return undefined;
};

const headingLevelFor = (line: TextLine, bodySize: number): HeadingLevel | undefined => {
  const trimmed = line.text.trim();
  if (trimmed.length === 0 || trimmed.length > 160) {
    return undefined;
  }
  const ratio = line.fontSize / bodySize;
  const allBold = line.spans
    .filter((span) => span.text.trim().length > 0)
    .every((span) => span.bold);

  if (ratio >= 1.65) {
    return 1;
  }
  if (ratio >= 1.35) {
    return 2;
  }
  if (ratio >= 1.16) {
    return 3;
  }
  if (allBold && ratio >= 1.05 && trimmed.length <= 90 && !/[.,;:]$/u.test(trimmed)) {
    return 4;
  }
  return undefined;
};

const isMonospaceLine = (line: TextLine): boolean => {
  const nonEmpty = line.spans.filter((span) => span.text.trim().length > 0);
  return nonEmpty.length > 0 && nonEmpty.every((span) => span.fontFamily === "monospace");
};

const stripLeadingPattern = (
  spans: readonly StyledTextSpan[],
  pattern: RegExp,
): readonly StyledTextSpan[] => {
  let remaining = true;
  const result: StyledTextSpan[] = [];
  for (const span of spans) {
    if (!remaining) {
      result.push(span);
      continue;
    }
    const stripped = span.text.replace(pattern, "");
    if (stripped !== span.text) {
      remaining = false;
      if (stripped.length > 0) {
        result.push({ ...span, text: stripped });
      }
    } else if (span.text.trim().length > 0) {
      remaining = false;
      result.push(span);
    }
  }
  return result;
};

/** Joins two span arrays, optionally stitching soft-hyphenated line endings cleanly. */
export const joinLineSpans = (
  first: readonly StyledTextSpan[],
  second: readonly StyledTextSpan[],
  rejoinHyphens: boolean,
): readonly StyledTextSpan[] => {
  if (first.length === 0) {
    return second;
  }
  if (second.length === 0) {
    return first;
  }
  const lastFirst = first.at(-1);
  const firstSecond = second[0];
  if (lastFirst === undefined || firstSecond === undefined) {
    return [...first, ...second];
  }

  if (
    rejoinHyphens &&
    SOFT_HYPHEN_END.test(lastFirst.text.trimEnd()) &&
    CONTINUATION_START.test(firstSecond.text.trimStart())
  ) {
    const trimmedLeft = lastFirst.text.trimEnd().slice(0, -1);
    const trimmedRight = firstSecond.text.trimStart();
    return [
      ...first.slice(0, -1),
      { ...lastFirst, text: trimmedLeft },
      { ...firstSecond, text: trimmedRight },
      ...second.slice(1),
    ];
  }

  const needsSpace = !lastFirst.text.endsWith(" ") && !firstSecond.text.startsWith(" ");
  if (!needsSpace) {
    return [...first, ...second];
  }
  return [...first, { ...firstSecond, text: ` ${firstSecond.text}` }, ...second.slice(1)];
};

const shouldStartNewParagraph = (
  prev: TextLine,
  next: TextLine,
  leftMargin: number,
  bodySize: number,
): boolean => {
  const verticalGap = next.y - prev.bottom;
  if (verticalGap > Math.max(prev.fontSize, next.fontSize) * 0.65) {
    return true;
  }
  const nextIndented =
    next.x - leftMargin >= bodySize * 0.9 && prev.x - leftMargin < bodySize * 0.5;
  if (nextIndented) {
    return true;
  }
  const prevEndedSentence = /[.!?:”"')\]…]$/u.test(prev.text.trimEnd());
  const prevMuchShorter = prev.right < next.right - bodySize * 5;
  return prevEndedSentence && prevMuchShorter;
};

type TaggedBlock = {
  readonly pageIndex: number;
  readonly block: ReflowBlock;
};

const buildPageBlocks = (
  page: PageFlowInput,
  bodySize: number,
  options: Pick<StructureOptions, "rejoinHyphens" | "includeImages">,
  nextHeadingId: () => string,
): readonly TaggedBlock[] => {
  type FlowItem =
    | { readonly kind: "line"; readonly y: number; readonly line: TextLine }
    | { readonly kind: "image"; readonly y: number; readonly image: PdfEmbeddedImage };

  const flow: FlowItem[] = [
    ...page.lines.map((line): FlowItem => ({ kind: "line", y: line.y, line })),
    ...(options.includeImages
      ? page.images.map((image): FlowItem => ({ kind: "image", y: image.y, image }))
      : []),
  ].toSorted((a, b) => a.y - b.y);

  const leftMargin = estimatePageLeftMargin(page.lines);
  const blocks: TaggedBlock[] = [];
  let pendingParagraph:
    | {
        spans: readonly StyledTextSpan[];
        lastLine: TextLine;
        align: TextAlign | undefined;
        indentPx: number;
      }
    | undefined;
  let pendingList: { ordered: boolean; items: (readonly StyledTextSpan[])[] } | undefined;
  let pendingCode: string[] | undefined;

  const flushParagraph = (): void => {
    if (pendingParagraph !== undefined) {
      blocks.push({
        pageIndex: page.index,
        block: {
          kind: "paragraph",
          spans: pendingParagraph.spans,
          align: pendingParagraph.align,
          indentPx: pendingParagraph.indentPx,
        },
      });
      pendingParagraph = undefined;
    }
  };

  const flushList = (): void => {
    if (pendingList !== undefined) {
      blocks.push({
        pageIndex: page.index,
        block: { kind: "list", ordered: pendingList.ordered, items: pendingList.items },
      });
      pendingList = undefined;
    }
  };

  const flushCode = (): void => {
    if (pendingCode !== undefined) {
      blocks.push({
        pageIndex: page.index,
        block: { kind: "code", text: pendingCode.join("\n") },
      });
      pendingCode = undefined;
    }
  };

  const flushAll = (): void => {
    flushParagraph();
    flushList();
    flushCode();
  };

  for (const item of flow) {
    if (item.kind === "image") {
      flushAll();
      blocks.push({
        pageIndex: page.index,
        block: {
          kind: "image",
          imageId: item.image.id,
          alt: `Figure from page ${page.index + 1}`,
          widthPx: Math.max(1, Math.round(item.image.width)),
          heightPx: Math.max(1, Math.round(item.image.height)),
        },
      });
      continue;
    }

    const { line } = item;
    const trimmed = line.text.trim();
    if (trimmed === "") {
      continue;
    }

    if (isMonospaceLine(line)) {
      flushParagraph();
      flushList();
      pendingCode = [...(pendingCode ?? []), line.text];
      continue;
    }
    flushCode();

    const headingLevel = headingLevelFor(line, bodySize);
    if (headingLevel !== undefined) {
      flushAll();
      blocks.push({
        pageIndex: page.index,
        block: {
          kind: "heading",
          level: headingLevel,
          id: nextHeadingId(),
          spans: line.spans,
          align: detectAlignment(line, page.width, leftMargin),
        },
      });
      continue;
    }

    const unordered = UNORDERED_BULLET.test(trimmed);
    const ordered = !unordered && ORDERED_BULLET.test(trimmed);
    if (unordered || ordered) {
      flushParagraph();
      const itemSpans = stripLeadingPattern(
        line.spans,
        unordered ? UNORDERED_BULLET : ORDERED_BULLET,
      );
      if (pendingList?.ordered === ordered) {
        pendingList.items.push(itemSpans);
      } else {
        flushList();
        pendingList = { ordered, items: [itemSpans] };
      }
      continue;
    }
    flushList();

    const align = detectAlignment(line, page.width, leftMargin);
    const indentPx = Math.max(0, Math.round(line.x - leftMargin));

    if (
      pendingParagraph !== undefined &&
      !shouldStartNewParagraph(pendingParagraph.lastLine, line, leftMargin, bodySize) &&
      pendingParagraph.align === align
    ) {
      pendingParagraph = {
        ...pendingParagraph,
        spans: joinLineSpans(pendingParagraph.spans, line.spans, options.rejoinHyphens),
        lastLine: line,
      };
    } else {
      flushParagraph();
      pendingParagraph = {
        spans: line.spans,
        lastLine: line,
        align,
        indentPx: indentPx >= bodySize * 0.9 ? indentPx : 0,
      };
    }
  }

  flushAll();
  return blocks;
};

const plainText = (spans: readonly StyledTextSpan[]): string =>
  spans
    .map((span) => span.text)
    .join("")
    .trim();

/** Groups tagged blocks into one or more EPUB chapters based on PDF outline or top-level headings. */
const groupIntoChapters = (
  tagged: readonly TaggedBlock[],
  options: Pick<StructureOptions, "splitChapters" | "outline" | "fallbackTitle">,
): readonly ReflowChapter[] => {
  if (tagged.length === 0) {
    return [
      {
        id: "chapter-1",
        title: options.fallbackTitle,
        startPageIndex: 0,
        blocks: [],
      },
    ];
  }

  if (!options.splitChapters) {
    return [
      {
        id: "chapter-1",
        title: options.fallbackTitle,
        startPageIndex: tagged[0]?.pageIndex ?? 0,
        blocks: tagged.map((entry) => entry.block),
      },
    ];
  }

  // Prefer top-level PDF outline page starts when available.
  const outlineSplits = new Map<number, string>();
  for (const node of options.outline) {
    if (node.pageIndex !== undefined && !outlineSplits.has(node.pageIndex)) {
      outlineSplits.set(node.pageIndex, node.title);
    }
  }

  const chapters: { title: string; startPageIndex: number; blocks: ReflowBlock[] }[] = [];
  const startedOutlinePages = new Set<number>();

  for (const { pageIndex, block } of tagged) {
    const outlineTitle = outlineSplits.get(pageIndex);
    const shouldSplitOutline =
      outlineTitle !== undefined && !startedOutlinePages.has(pageIndex) && chapters.length > 0;
    const shouldSplitHeading =
      outlineSplits.size === 0 &&
      block.kind === "heading" &&
      block.level <= 2 &&
      chapters.length > 0 &&
      (chapters.at(-1)?.blocks.length ?? 0) > 0;

    if (chapters.length === 0) {
      const initialTitle =
        outlineTitle ?? (block.kind === "heading" ? plainText(block.spans) : options.fallbackTitle);
      if (outlineTitle !== undefined) {
        startedOutlinePages.add(pageIndex);
      }
      chapters.push({
        title: initialTitle || options.fallbackTitle,
        startPageIndex: pageIndex,
        blocks: [block],
      });
    } else if (shouldSplitOutline) {
      startedOutlinePages.add(pageIndex);
      chapters.push({ title: outlineTitle, startPageIndex: pageIndex, blocks: [block] });
    } else if (shouldSplitHeading) {
      chapters.push({
        title: plainText(block.spans) || `Section ${chapters.length + 1}`,
        startPageIndex: pageIndex,
        blocks: [block],
      });
    } else {
      chapters.at(-1)?.blocks.push(block);
    }
  }

  return chapters.map((chapter, index) => ({
    id: `chapter-${index + 1}`,
    title: chapter.title,
    startPageIndex: chapter.startPageIndex,
    blocks: chapter.blocks,
  }));
};

/** Full semantic reconstruction pass: PDF pages → structured EPUB chapters. */
export const buildReflowChapters = (
  pages: readonly PageFlowInput[],
  options: StructureOptions,
): { readonly bodyFontSize: number; readonly chapters: readonly ReflowChapter[] } => {
  const bodyFontSize = detectBodyFontSize(pages);
  let headingCounter = 0;
  const nextHeadingId = (): string => {
    headingCounter += 1;
    return `h-${headingCounter}`;
  };

  const tagged = pages.flatMap((page) =>
    buildPageBlocks(page, bodyFontSize, options, nextHeadingId),
  );
  const chapters = groupIntoChapters(tagged, options);
  return { bodyFontSize, chapters };
};
