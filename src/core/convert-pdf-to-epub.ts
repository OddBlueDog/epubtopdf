/**
 * The complete PDF-to-EPUB pipeline, composed from independent modular bricks:
 * load PDF → (fixed-layout exact pages OR reflowable layout + chrome stripping + structure)
 * → XHTML + CSS + NAV/NCX + OPF → OCF EPUB 3 archive.
 */
import type { ConversionProgress, ConversionStage } from "@/core/convert";
import { createImageDeduplicator } from "@/core/epub-out/image-dedup";
import type { NavTocItem, PageListItem } from "@/core/epub-out/nav";
import { renderNavXhtml, renderTocNcx } from "@/core/epub-out/nav";
import type { EpubArchiveFile } from "@/core/epub-out/pack-epub";
import { packEpub } from "@/core/epub-out/pack-epub";
import type { OpfManifestEntry, OpfSpineEntry } from "@/core/epub-out/package-opf";
import { renderPackageOpf } from "@/core/epub-out/package-opf";
import type { FixedStylesheetFont } from "@/core/epub-out/stylesheet";
import { buildFixedStylesheet, buildReflowStylesheet } from "@/core/epub-out/stylesheet";
import type { FixedPageImageLayer } from "@/core/epub-out/xhtml-fixed";
import { renderFixedPageXhtml } from "@/core/epub-out/xhtml-fixed";
import { renderReflowChapterXhtml } from "@/core/epub-out/xhtml-reflow";
import { fontMediaTypeExtension, mediaTypeExtension } from "@/core/epub-out/xml-writer";
import { ConversionError } from "@/core/errors";
import { loadPdf } from "@/core/pdf-in/load-pdf";
import type { PdfDocument, PdfOutlineNode } from "@/core/pdf-in/model";
import { stripRunningChrome } from "@/core/pdf-in/running-chrome";
import type { ReflowChapter } from "@/core/pdf-in/structure";
import { buildReflowChapters } from "@/core/pdf-in/structure";
import { extractPageLines } from "@/core/pdf-in/text-layout";
import { projectLinkOverlay, projectTextOverlay } from "@/core/pdf-in/text-overlay";
import type { PdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import { PAGE_SPREADS, renderScale } from "@/core/pdf-to-epub-settings";
import { IMAGE_QUALITIES, mmToPoints } from "@/core/settings";

export type PdfToEpubInput = {
  readonly pdf: Uint8Array;
  readonly fileName: string;
  readonly settings: PdfToEpubSettings;
  /** Allows PDF.js to consume `pdf` without cloning (safe when worker owns the buffer). */
  readonly transferOwnership?: boolean;
  readonly onProgress?: (progress: ConversionProgress) => void;
};

export type PdfToEpubOutput = {
  /** Backed by its own exact-size ArrayBuffer, so it can be transferred. */
  readonly epub: Uint8Array<ArrayBuffer>;
  readonly title: string | undefined;
  readonly authors: readonly string[];
};

const STAGE_SPANS: Readonly<Record<ConversionStage, readonly [start: number, end: number]>> = {
  reading: [0, 0.05],
  parsing: [0.05, 0.72],
  images: [0.72, 0.88],
  rendering: [0.88, 1],
};

const stageReporter =
  (onProgress: PdfToEpubInput["onProgress"], stage: ConversionStage) =>
  (fraction: number): void => {
    const [start, end] = STAGE_SPANS[stage];
    onProgress?.({ stage, fraction: start + (end - start) * Math.min(1, Math.max(0, fraction)) });
  };

const baseName = (fileName: string): string => {
  const cleaned = fileName.replace(/\.pdf$/iu, "").trim();
  return cleaned === "" ? "Untitled Document" : cleaned;
};

const padPage = (pageNumber: number): string => String(pageNumber).padStart(4, "0");

const fixedPageHref = (pageIndex: number): string => `pages/page-${padPage(pageIndex + 1)}.xhtml`;
const fixedPageLocalHref = (pageIndex: number): string => `page-${padPage(pageIndex + 1)}.xhtml`;
const chapterHrefByIndex = (chapterIndex: number): string =>
  `chapters/chapter-${chapterIndex + 1}.xhtml`;

const mapOutlineToToc = (
  nodes: readonly PdfOutlineNode[],
  hrefForPage: (pageIndex: number) => string,
  fallbackHref: string,
): readonly NavTocItem[] =>
  nodes.map((node) => ({
    title: node.title,
    href: node.pageIndex === undefined ? fallbackHref : hrefForPage(node.pageIndex),
    children: mapOutlineToToc(node.children, hrefForPage, fallbackHref),
  }));

const createBookId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `urn:uuid:${crypto.randomUUID()}`
    : `urn:uuid:00000000-0000-4000-8000-000000000000`;

const isoModifiedNow = (): string => `${new Date().toISOString().slice(0, 19)}Z`;

type BuiltPackage = {
  readonly files: readonly EpubArchiveFile[];
  readonly manifest: readonly OpfManifestEntry[];
  readonly spine: readonly OpfSpineEntry[];
  readonly toc: readonly NavTocItem[];
  readonly pageList: readonly PageListItem[];
  readonly coverImageId: string | undefined;
};

const buildFixedLayoutPackage = (
  doc: PdfDocument,
  title: string,
  language: string,
  settings: PdfToEpubSettings,
  reportImages: (fraction: number) => void,
): BuiltPackage => {
  const usedFontIds = new Set<string>();
  for (const page of doc.pages) {
    for (const fontId of page.rendered?.usedFontIds ?? []) {
      usedFontIds.add(fontId);
    }
  }

  const stylesheetFonts: FixedStylesheetFont[] = [];
  const fontFiles: EpubArchiveFile[] = [];
  const fontManifest: OpfManifestEntry[] = [];
  for (const font of doc.fonts ?? []) {
    if (!usedFontIds.has(font.id)) {
      continue;
    }
    const ext = fontMediaTypeExtension(font.mediaType);
    const fontPath = `fonts/${font.id}.${ext}`;
    fontFiles.push({ path: fontPath, content: font.bytes, compress: true });
    fontManifest.push({ id: `font-${font.id}`, href: fontPath, mediaType: font.mediaType });
    stylesheetFonts.push({
      family: font.id,
      href: `../${fontPath}`,
      mediaType: font.mediaType,
    });
  }

  const files: EpubArchiveFile[] = [
    { path: "styles/book.css", content: buildFixedStylesheet(stylesheetFonts) },
    ...fontFiles,
  ];
  const manifest: OpfManifestEntry[] = [
    { id: "css", href: "styles/book.css", mediaType: "text/css" },
    ...fontManifest,
  ];
  const spine: OpfSpineEntry[] = [];
  const pageList: PageListItem[] = [];
  const dedup = settings.optimizeFileSize ? createImageDeduplicator() : undefined;
  let coverImageId: string | undefined;

  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages[i];
    if (page === undefined) {
      continue;
    }
    const pageNumber = i + 1;
    const rendered = page.rendered;
    if (rendered === undefined) {
      throw new ConversionError(
        "render-failed",
        `Could not render PDF page ${pageNumber} in this environment.`,
      );
    }

    const isCover = settings.includeCover && i === 0;
    const imageLayers: FixedPageImageLayer[] = [];
    let resolvedSvg = rendered.svgMarkup;

    if (resolvedSvg !== undefined && rendered.svgImages !== undefined) {
      for (let imgIndex = 0; imgIndex < rendered.svgImages.length; imgIndex++) {
        const placedSvgImg = rendered.svgImages[imgIndex];
        if (placedSvgImg === undefined) {
          continue;
        }
        const ext = mediaTypeExtension(placedSvgImg.image.mediaType);
        const preferredId = `page-svg-img-${padPage(pageNumber)}-${imgIndex + 1}`;
        const preferredPath = `images/page-${padPage(pageNumber)}-fig-${imgIndex + 1}.${ext}`;
        const registered =
          dedup === undefined
            ? {
                id: preferredId,
                path: preferredPath,
                mediaType: placedSvgImg.image.mediaType,
                isNew: true,
              }
            : dedup.register(
                placedSvgImg.image.bytes,
                placedSvgImg.image.mediaType,
                preferredId,
                preferredPath,
              );
        if (registered.isNew) {
          files.push({ path: registered.path, content: placedSvgImg.image.bytes, compress: false });
          manifest.push({
            id: registered.id,
            href: registered.path,
            mediaType: registered.mediaType,
          });
        }
        resolvedSvg = resolvedSvg.replaceAll(placedSvgImg.placeholder, `../${registered.path}`);
      }
    }

    const multiBand = rendered.images.length > 1;
    for (let bandIndex = 0; bandIndex < rendered.images.length; bandIndex++) {
      const placed = rendered.images[bandIndex];
      if (placed === undefined) {
        continue;
      }
      const ext = mediaTypeExtension(placed.image.mediaType);
      const suffix = multiBand ? `-${bandIndex + 1}` : "";
      const preferredId = `page-img-${padPage(pageNumber)}${suffix}`;
      const preferredPath = `images/page-${padPage(pageNumber)}${suffix}.${ext}`;
      const registered =
        dedup === undefined
          ? {
              id: preferredId,
              path: preferredPath,
              mediaType: placed.image.mediaType,
              isNew: true,
            }
          : dedup.register(placed.image.bytes, placed.image.mediaType, preferredId, preferredPath);

      const markAsCover = isCover && bandIndex === 0;
      if (markAsCover) {
        coverImageId = registered.id;
      }
      if (registered.isNew) {
        files.push({ path: registered.path, content: placed.image.bytes, compress: false });
        manifest.push({
          id: registered.id,
          href: registered.path,
          mediaType: registered.mediaType,
          ...(markAsCover ? { properties: ["cover-image"] } : {}),
        });
      }
      imageLayers.push({ href: `../${registered.path}`, placement: placed.placement });
    }

    const textSpans = settings.selectableText
      ? projectTextOverlay(page.textItems, rendered.viewport)
      : [];
    const links = settings.preserveLinks ? projectLinkOverlay(page.links, rendered.viewport) : [];

    const pageId = `page-${padPage(pageNumber)}`;
    const pagePath = fixedPageHref(i);
    const label = doc.pageLabels?.[i] ?? `Page ${pageNumber}`;

    files.push({
      path: pagePath,
      content: renderFixedPageXhtml({
        pageNumber,
        title: `${title} — ${label}`,
        language,
        width: rendered.viewport.width,
        height: rendered.viewport.height,
        images: imageLayers,
        svgMarkup: resolvedSvg,
        stylesheetHref: "../styles/book.css",
        textSpans,
        links,
        pageHref: fixedPageLocalHref,
      }),
    });
    manifest.push({
      id: pageId,
      href: pagePath,
      mediaType: "application/xhtml+xml",
      ...(resolvedSvg === undefined ? {} : { properties: ["svg"] }),
    });
    const spreadProps =
      isCover && settings.spread === "spread" ? ["rendition:page-spread-center"] : undefined;
    spine.push({
      idref: pageId,
      ...(spreadProps === undefined ? {} : { properties: spreadProps }),
    });
    pageList.push({ label: doc.pageLabels?.[i] ?? String(pageNumber), href: pagePath });

    reportImages(pageNumber / doc.pages.length);
  }

  const toc: readonly NavTocItem[] =
    doc.outline.length > 0
      ? mapOutlineToToc(doc.outline, fixedPageHref, fixedPageHref(0))
      : doc.pages.map((page, index) => ({
          title: doc.pageLabels?.[index] ?? `Page ${page.index + 1}`,
          href: fixedPageHref(index),
          children: [],
        }));

  return { files, manifest, spine, toc, pageList, coverImageId };
};

const buildReflowablePackage = (
  doc: PdfDocument,
  title: string,
  language: string,
  settings: PdfToEpubSettings,
  reportImages: (fraction: number) => void,
): BuiltPackage => {
  const files: EpubArchiveFile[] = [
    { path: "styles/book.css", content: buildReflowStylesheet(settings) },
  ];
  const manifest: OpfManifestEntry[] = [
    { id: "css", href: "styles/book.css", mediaType: "text/css" },
  ];
  const spine: OpfSpineEntry[] = [];
  let coverImageId: string | undefined;

  // Optional cover page rendered from page 1.
  const coverImage = doc.pages[0]?.rendered?.images[0]?.image;
  if (settings.includeCover && coverImage !== undefined) {
    const ext = mediaTypeExtension(coverImage.mediaType);
    const coverImgPath = `images/cover.${ext}`;
    coverImageId = "cover-image";
    files.push({ path: coverImgPath, content: coverImage.bytes, compress: false });
    manifest.push({
      id: coverImageId,
      href: coverImgPath,
      mediaType: coverImage.mediaType,
      properties: ["cover-image"],
    });
    const coverPagePath = "chapters/cover.xhtml";
    files.push({
      path: coverPagePath,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${language}" lang="${language}">
<head>
  <meta charset="UTF-8"/>
  <title>Cover</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body style="margin:0;padding:0;text-align:center">
  <figure style="margin:0"><img src="../${coverImgPath}" alt="Cover" style="max-width:100%;max-height:100vh"/></figure>
</body>
</html>
`,
    });
    manifest.push({ id: "cover-page", href: coverPagePath, mediaType: "application/xhtml+xml" });
    spine.push({ idref: "cover-page" });
  }

  // Register extracted embedded images (deduplicating repeated logos/ornaments when optimising).
  const imageHrefById = new Map<string, string>();
  const dedup = settings.optimizeFileSize ? createImageDeduplicator() : undefined;
  if (settings.includeImages) {
    for (const page of doc.pages) {
      for (const embedded of page.embeddedImages) {
        const ext = mediaTypeExtension(embedded.image.mediaType);
        const preferredId = `img-${embedded.id}`;
        const preferredPath = `images/${embedded.id}.${ext}`;
        const registered =
          dedup === undefined
            ? {
                id: preferredId,
                path: preferredPath,
                mediaType: embedded.image.mediaType,
                isNew: true,
              }
            : dedup.register(
                embedded.image.bytes,
                embedded.image.mediaType,
                preferredId,
                preferredPath,
              );
        if (registered.isNew) {
          files.push({ path: registered.path, content: embedded.image.bytes, compress: false });
          manifest.push({
            id: registered.id,
            href: registered.path,
            mediaType: registered.mediaType,
          });
        }
        imageHrefById.set(embedded.id, `../${registered.path}`);
      }
    }
  }
  reportImages(0.5);

  const rawPageLines = doc.pages.map((page) => ({
    pageHeight: page.height,
    lines: extractPageLines(page.textItems, page.width, page.index),
  }));
  const cleanedLines = settings.removeHeadersFooters
    ? stripRunningChrome(rawPageLines)
    : rawPageLines.map((entry) => entry.lines);

  const flowPages = doc.pages.map((page, idx) => ({
    index: page.index,
    width: page.width,
    height: page.height,
    lines: cleanedLines[idx] ?? [],
    images: page.embeddedImages,
  }));

  const { bodyFontSize, chapters } = buildReflowChapters(flowPages, {
    rejoinHyphens: settings.rejoinHyphens,
    splitChapters: settings.splitChapters,
    includeImages: settings.includeImages,
    outline: doc.outline,
    fallbackTitle: title,
  });

  const chapterHrefForPage = (pageIndex: number): string => {
    let best = 0;
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i];
      if (ch !== undefined && ch.startPageIndex <= pageIndex) {
        best = i;
      }
    }
    return chapterHrefByIndex(best);
  };

  for (let i = 0; i < chapters.length; i++) {
    const chapter: ReflowChapter | undefined = chapters[i];
    if (chapter === undefined) {
      continue;
    }
    const chapterPath = chapterHrefByIndex(i);
    files.push({
      path: chapterPath,
      content: renderReflowChapterXhtml({
        chapter,
        language,
        stylesheetHref: "../styles/book.css",
        bodyFontSize,
        preservePdfStyles: settings.preservePdfStyles,
        imageHref: (id) => imageHrefById.get(id),
      }),
    });
    manifest.push({ id: chapter.id, href: chapterPath, mediaType: "application/xhtml+xml" });
    spine.push({ idref: chapter.id });
  }
  reportImages(1);

  const toc: readonly NavTocItem[] =
    doc.outline.length > 0
      ? mapOutlineToToc(doc.outline, chapterHrefForPage, chapterHrefByIndex(0))
      : chapters.map((chapter, index) => ({
          title: chapter.title,
          href: chapterHrefByIndex(index),
          children: [],
        }));

  return { files, manifest, spine, toc, pageList: [], coverImageId };
};

/** Converts PDF bytes into a standards-compliant EPUB 3 archive. */
export const convertPdfToEpub = async ({
  pdf,
  fileName,
  settings,
  transferOwnership,
  onProgress,
}: PdfToEpubInput): Promise<PdfToEpubOutput> => {
  stageReporter(onProgress, "reading")(0);
  const fixed = settings.layout === "original";
  const baseImageQuality = IMAGE_QUALITIES[settings.imageQuality];
  // In fixed-layout mode, `Render sharpness` explicitly controls page DPI (only `compact` caps edge).
  const pageImageQuality =
    fixed && settings.imageQuality !== "compact"
      ? { ...baseImageQuality, maxDimension: undefined }
      : baseImageQuality;

  const doc = await loadPdf(pdf, {
    renderPages: fixed,
    renderCoverPage: settings.includeCover,
    renderScale: renderScale(settings.resolution),
    trimMargins: fixed && settings.trimMargins,
    trimPaddingPt: mmToPoints(settings.trimPaddingMm),
    // Fixed-layout overlay only needs text when selectableText is enabled, and never needs
    // PDF operator-list bold/italic/colour parsing.
    extractText: !fixed || settings.selectableText,
    extractFontStyles: !fixed,
    extractTextColors: !fixed && settings.preservePdfStyles,
    extractLinks: fixed && settings.preserveLinks,
    extractEmbeddedImages: !fixed && settings.includeImages,
    imageQuality: pageImageQuality,
    imageQualityId: settings.imageQuality,
    // Keep PNG lossless for "original" quality; use crisp JPEG for "balanced" and "compact".
    preferJpegForPages: settings.imageQuality !== "original",
    pageFormat: settings.pageFormat,
    optimizeFileSize: settings.optimizeFileSize,
    ...(transferOwnership === undefined ? {} : { transferOwnership }),
    onProgress: stageReporter(onProgress, "parsing"),
  });

  const title = doc.metadata.title ?? baseName(fileName);
  const language = doc.metadata.language ?? "en";
  const bookId = createBookId();
  const reportImages = stageReporter(onProgress, "images");
  const reportRender = stageReporter(onProgress, "rendering");

  const built = fixed
    ? buildFixedLayoutPackage(doc, title, language, settings, reportImages)
    : buildReflowablePackage(doc, title, language, settings, reportImages);

  reportRender(0.2);

  const firstSpineHref =
    built.manifest.find((entry) => entry.id === built.spine[0]?.idref)?.href ?? "nav.xhtml";

  const navXhtml = renderNavXhtml({
    title,
    language,
    toc: settings.includeToc ? built.toc : [{ title, href: firstSpineHref, children: [] }],
    pageList: built.pageList,
    stylesheetHref: "styles/book.css",
  });
  const tocNcx = renderTocNcx({
    bookId,
    title,
    toc: settings.includeToc ? built.toc : [{ title, href: firstSpineHref, children: [] }],
  });

  const manifest: OpfManifestEntry[] = [
    { id: "nav", href: "nav.xhtml", mediaType: "application/xhtml+xml", properties: ["nav"] },
    { id: "ncx", href: "toc.ncx", mediaType: "application/x-dtbncx+xml" },
    ...built.manifest,
  ];
  const insertLinearNav = !fixed && settings.includeToc && built.toc.length > 1;
  const firstSpine = built.spine[0];
  const hasCoverPageFirst = firstSpine?.idref === "cover-page";
  const spine: OpfSpineEntry[] = insertLinearNav
    ? hasCoverPageFirst
      ? [firstSpine, { idref: "nav", linear: true }, ...built.spine.slice(1)]
      : [{ idref: "nav", linear: true }, ...built.spine]
    : [...built.spine];

  const opf = renderPackageOpf({
    bookId,
    title,
    authors: doc.metadata.authors,
    language,
    subject: doc.metadata.subject,
    modifiedIso: isoModifiedNow(),
    fixedLayout: fixed,
    renditionSpread: PAGE_SPREADS[settings.spread].renditionSpread,
    coverImageId: built.coverImageId,
    manifest,
    spine,
    ncxId: "ncx",
  });

  reportRender(0.6);

  const epub = packEpub([
    { path: "content.opf", content: opf },
    { path: "nav.xhtml", content: navXhtml },
    { path: "toc.ncx", content: tocNcx },
    ...built.files,
  ]);

  reportRender(1);

  return {
    epub,
    title: doc.metadata.title,
    authors: doc.metadata.authors,
  };
};
