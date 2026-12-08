/**
 * Loads a PDF file via PDF.js and extracts all data needed by both fixed-layout and
 * reflowable EPUB generators: metadata, outline, page text runs (with fonts & colours),
 * clickable links, embedded images, and rendered page images (with optional margin crop).
 *
 * Performance architecture:
 * - Skips `getOperatorList()` and `getTextContent()` whenever the active mode doesn't need them.
 * - Encodes rendered pages directly from `OffscreenCanvas` via native `convertToBlob()` (zero
 *   `getImageData` readback when not trimming margins; GPU `drawImage` crop when trimming).
 * - Uses a 2-slot ping-pong canvas pool in fixed-layout mode so page N encodes on the codec
 *   thread while PDF.js renders page N+1, and hardware acceleration stays enabled unless trimming.
 * - Runs reflowable page extraction through a bounded concurrency pool (4 pages in flight).
 */
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist/legacy/build/pdf.mjs";

import { ConversionError } from "@/core/errors";
import type { CanvasPool } from "@/core/pdf-in/canvas-pool";
import { createOffscreenCanvasPool } from "@/core/pdf-in/canvas-pool";
import { cropRgbaBuffer } from "@/core/pdf-in/crop-bounds";
import {
  encodeCanvasImage,
  encodeGrayscaleImage,
  encodeRgbaImage,
  normalizePdfImageToRgba,
} from "@/core/pdf-in/image-encode";
import type {
  PdfDocument,
  PdfEmbeddedImage,
  PdfGenericFont,
  PdfLink,
  PdfMetadata,
  PdfOutlineNode,
  PdfPage,
  PdfRenderedPage,
  PdfTextItem,
  PlacedPageImage,
  PlacedSvgImage,
  ViewportRect,
} from "@/core/pdf-in/model";
import type { PageEncodingFormat } from "@/core/pdf-in/page-analysis";
import { analyzeRgbaPage, choosePageEncoding, planPageRender } from "@/core/pdf-in/page-analysis";
import { openPdfDocument, OPS } from "@/core/pdf-in/pdfjs-runtime";
import type { VectorFontLike, VectorFontRegistry, VectorSvgImageRef } from "@/core/pdf-in/svg-page";
import { buildVectorPageSvg, createVectorFontRegistry } from "@/core/pdf-in/svg-page";
import type { ImageQualityId, ImageQualityProfile } from "@/core/settings";

export type LoadPdfOptions = {
  /** Render full raster page images (used for fixed-layout mode). */
  readonly renderPages: boolean;
  /** Always render page 1 for the EPUB cover thumbnail even when `renderPages` is false. */
  readonly renderCoverPage: boolean;
  /** Render scale factor relative to 72 pt/in (e.g. 3.0 = 216 DPI). */
  readonly renderScale: number;
  /** Automatically trim outer white margins from rendered pages (fixed-layout option). */
  readonly trimMargins: boolean;
  /** Padding kept around trimmed content, in PDF points. */
  readonly trimPaddingPt: number;
  /** Extract page text runs (default `true`; set `false` when fixed-layout text overlay is off). */
  readonly extractText?: boolean;
  /** Populate font bold/italic flags via PDF.js font objects (default `true`; unneeded in fixed mode). */
  readonly extractFontStyles?: boolean;
  /** Extract non-black text fill colours from the operator list (default `true`; unneeded in fixed mode). */
  readonly extractTextColors?: boolean;
  /** Extract clickable link annotations. */
  readonly extractLinks: boolean;
  /** Extract embedded raster figures (used for reflowable mode). */
  readonly extractEmbeddedImages: boolean;
  /** Output image quality profile for rendered pages and embedded figures. */
  readonly imageQuality: ImageQualityProfile;
  /** Symbolic quality preset (`original` / `balanced` / `compact`) for smart page encoding. */
  readonly imageQualityId?: ImageQualityId;
  /** Prefer JPEG over PNG for full rendered pages unless profile is lossless original. */
  readonly preferJpegForPages: boolean;
  /** Per-page format selection (`auto` uses grayscale PNG for B&W text and JPEG for colour). */
  readonly pageFormat?: PageEncodingFormat;
  /** Enable tight ink-box cropping, blank-page omission, and monochrome PNG optimisation. */
  readonly optimizeFileSize?: boolean;
  /** Pass `bytes` straight to PDF.js without cloning (only when caller exclusively owns buffer). */
  readonly transferOwnership?: boolean;
  readonly onProgress?: (fraction: number) => void;
};

const PDF_MAGIC = "%PDF-";
const MAX_HEADER_OFFSET = 1024;
const MIN_EMBEDDED_IMAGE_PX = 16;
const REFLOW_CONCURRENCY = 4;

/** Checks the PDF spec §7.5.2 header signature within the first 1024 bytes. */
export const hasPdfHeader = (bytes: Uint8Array): boolean => {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, MAX_HEADER_OFFSET));
  return head.includes(PDF_MAGIC);
};

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

const splitAuthors = (raw: string | undefined): readonly string[] =>
  raw === undefined
    ? []
    : raw
        .split(/[;,]+/u)
        .map((part) => part.trim())
        .filter(Boolean);

const readMetadata = async (doc: PDFDocumentProxy): Promise<PdfMetadata> => {
  try {
    const raw = await doc.getMetadata();
    const rawInfo: unknown = raw.info;
    const record: Record<string, unknown> =
      typeof rawInfo === "object" && rawInfo !== null ? { ...rawInfo } : {};
    const rawMeta: unknown = raw.metadata;
    const xmpGet = (key: string): string | undefined => {
      if (typeof rawMeta === "object" && rawMeta !== null) {
        const getter: unknown = Reflect.get(rawMeta, "get");
        if (typeof getter === "function") {
          return nonEmptyString(Reflect.apply(getter, rawMeta, [key]));
        }
      }
      return undefined;
    };

    const title = nonEmptyString(record["Title"]) ?? xmpGet("dc:title");
    const author = nonEmptyString(record["Author"]) ?? xmpGet("dc:creator");
    const language = nonEmptyString(record["Language"]) ?? xmpGet("dc:language");
    const subject = nonEmptyString(record["Subject"]) ?? xmpGet("dc:description");
    const creator = nonEmptyString(record["Creator"]);
    return {
      title,
      authors: splitAuthors(author),
      language,
      subject,
      creator,
    };
  } catch {
    return {
      title: undefined,
      authors: [],
      language: undefined,
      subject: undefined,
      creator: undefined,
    };
  }
};

type RawRef = Parameters<PDFDocumentProxy["getPageIndex"]>[0];

const isRefObject = (value: unknown): value is RawRef =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "num") === "number" &&
  typeof Reflect.get(value, "gen") === "number";

const resolveDestinationPage = async (
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<number | undefined> => {
  try {
    const resolved: unknown = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || resolved.length === 0) {
      return undefined;
    }
    const target: unknown = resolved[0];
    if (typeof target === "number" && Number.isInteger(target) && target >= 0) {
      return target < doc.numPages ? target : undefined;
    }
    if (isRefObject(target)) {
      const index = await doc.getPageIndex(target);
      return index >= 0 && index < doc.numPages ? index : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

type RawOutlineNode = {
  readonly title: string;
  readonly dest: unknown;
  readonly items: readonly RawOutlineNode[];
};

const convertOutline = async (
  doc: PDFDocumentProxy,
  nodes: readonly RawOutlineNode[],
): Promise<readonly PdfOutlineNode[]> => {
  const result: PdfOutlineNode[] = [];
  for (const node of nodes) {
    const title = node.title.trim();
    // Outlines are typically small; sequential resolution keeps destination cache coherent.
    // oxlint-disable-next-line no-await-in-loop
    const pageIndex = await resolveDestinationPage(doc, node.dest);
    // oxlint-disable-next-line no-await-in-loop
    const children = node.items.length > 0 ? await convertOutline(doc, node.items) : [];
    if (title === "") {
      result.push(...children);
    } else {
      result.push({ title, pageIndex, children });
    }
  }
  return result;
};

const classifyFontFamily = (
  family: string | undefined,
  name: string | undefined,
): PdfGenericFont => {
  const combined = `${family ?? ""} ${name ?? ""}`.toLowerCase();
  if (/mono|courier|consolas|menlo|code|fixed|typewriter/u.test(combined)) {
    return "monospace";
  }
  if (
    /sans|helvetica|arial|inter|gothic|verdana|calibri|roboto|futura|gill|frutiger/u.test(combined)
  ) {
    return "sans-serif";
  }
  return "serif";
};

const normalizeHexColor = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const lower = value.trim().toLowerCase();
  if (!/^#[\da-f]{6}$/u.test(lower)) {
    return undefined;
  }
  // Treat near-black as default body ink so styles remain clean and dark-mode friendly.
  const r = Number.parseInt(lower.slice(1, 3), 16);
  const g = Number.parseInt(lower.slice(3, 5), 16);
  const b = Number.parseInt(lower.slice(5, 7), 16);
  return r < 30 && g < 30 && b < 30 ? undefined : lower;
};

type OperatorListData = {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
};

/** Collects text fill colours in showText order from a page's operator list. */
const extractTextColors = (opList: OperatorListData): readonly (string | undefined)[] => {
  const colors: (string | undefined)[] = [];
  let currentColor: string | undefined;

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.setFillRGBColor && Array.isArray(args)) {
      currentColor = normalizeHexColor(args[0]);
    } else if (fn === OPS.setFillGray && Array.isArray(args) && typeof args[0] === "number") {
      const channel = Math.round(Math.max(0, Math.min(1, args[0])) * 255);
      const hex = channel.toString(16).padStart(2, "0");
      currentColor = normalizeHexColor(`#${hex}${hex}${hex}`);
    } else if (fn === OPS.showText || fn === OPS.showSpacedText) {
      colors.push(currentColor);
    }
  }
  return colors;
};

type Matrix2D = readonly [number, number, number, number, number, number];

const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];

const multiplyMatrix = (m1: Matrix2D, m2: Matrix2D): Matrix2D => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];

const transformPoint = (m: Matrix2D, x: number, y: number): readonly [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

const toMatrix = (value: readonly number[]): Matrix2D => [
  value[0] ?? 1,
  value[1] ?? 0,
  value[2] ?? 0,
  value[3] ?? 1,
  value[4] ?? 0,
  value[5] ?? 0,
];

const readFontFlags = (
  page: PDFPageProxy,
  fontName: string,
  styleFamily: string | undefined,
  readCommonObjs: boolean,
): { readonly fontFamily: PdfGenericFont; readonly bold: boolean; readonly italic: boolean } => {
  let bold = false;
  let italic = false;
  let rawName: string | undefined;

  if (readCommonObjs && page.commonObjs.has(fontName)) {
    const fontObj: unknown = page.commonObjs.get(fontName);
    if (typeof fontObj === "object" && fontObj !== null) {
      bold = Reflect.get(fontObj, "bold") === true || Reflect.get(fontObj, "black") === true;
      italic = Reflect.get(fontObj, "italic") === true;
      const nameProp: unknown = Reflect.get(fontObj, "name");
      if (typeof nameProp === "string") {
        rawName = nameProp;
      }
    }
  }

  if (rawName !== undefined) {
    if (!bold && /bold|black|heavy|demi|semibold/iu.test(rawName)) {
      bold = true;
    }
    if (!italic && /italic|oblique|slant/iu.test(rawName)) {
      italic = true;
    }
  }

  return {
    fontFamily: classifyFontFamily(styleFamily, rawName),
    bold,
    italic,
  };
};

type RawTextContent = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;

const buildTextItems = (
  page: PDFPageProxy,
  viewport: PageViewport,
  content: RawTextContent,
  opList: OperatorListData | undefined,
  readCommonObjs: boolean,
  extractColors: boolean,
): readonly PdfTextItem[] => {
  const colors = extractColors && opList !== undefined ? extractTextColors(opList) : [];
  const viewportMatrix = toMatrix(viewport.transform);
  const items: PdfTextItem[] = [];
  let colorIndex = 0;

  for (const rawItem of content.items) {
    if (!("str" in rawItem)) {
      continue;
    }
    const text = rawItem.str;
    const itemColor = colors[colorIndex];
    if (text.length > 0) {
      colorIndex += 1;
    }
    if (text === "") {
      continue;
    }

    const itemMatrix = toMatrix(rawItem.transform);
    const tx = multiplyMatrix(viewportMatrix, itemMatrix);
    const fontSize = Math.hypot(tx[0], tx[1]) || Math.abs(rawItem.height) || 12;
    const angleRad = Math.atan2(tx[1], tx[0]);
    const style = content.styles[rawItem.fontName];
    const ascent = style?.ascent && style.ascent > 0 ? style.ascent : 0.85;
    const height = Math.max(rawItem.height > 0 ? rawItem.height : fontSize, fontSize);
    const x = tx[4];
    const y = tx[5] - fontSize * ascent;
    const width = Math.max(0, rawItem.width * viewport.scale);
    const flags = readFontFlags(page, rawItem.fontName, style?.fontFamily, readCommonObjs);

    items.push({
      text,
      x,
      y,
      width,
      height,
      fontSize,
      fontFamily: flags.fontFamily,
      bold: flags.bold,
      italic: flags.italic,
      color: itemColor,
      angleRad,
      hasEol: rawItem.hasEOL,
    });
  }

  return items;
};

const extractLinks = async (
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  viewport: PageViewport,
): Promise<readonly PdfLink[]> => {
  const annotations: readonly unknown[] = await page.getAnnotations();
  const links: PdfLink[] = [];
  const viewportMatrix = toMatrix(viewport.transform);

  for (const raw of annotations) {
    if (typeof raw !== "object" || raw === null || Reflect.get(raw, "subtype") !== "Link") {
      continue;
    }
    const rect: unknown = Reflect.get(raw, "rect");
    if (!Array.isArray(rect) || rect.length < 4) {
      continue;
    }
    const [x1, y1] = transformPoint(viewportMatrix, Number(rect[0]), Number(rect[1]));
    const [x2, y2] = transformPoint(viewportMatrix, Number(rect[2]), Number(rect[3]));
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    if (width <= 0 || height <= 0) {
      continue;
    }

    const url = nonEmptyString(Reflect.get(raw, "url"));
    if (url !== undefined && /^https?:|^mailto:/iu.test(url)) {
      links.push({ x: left, y: top, width, height, target: { kind: "external", url } });
      continue;
    }
    const dest: unknown = Reflect.get(raw, "dest");
    if (dest !== null && dest !== undefined) {
      // oxlint-disable-next-line no-await-in-loop
      const pageIndex = await resolveDestinationPage(doc, dest);
      if (pageIndex !== undefined) {
        links.push({ x: left, y: top, width, height, target: { kind: "page", pageIndex } });
      }
    }
  }

  return links;
};

const getPageObject = (page: PDFPageProxy, id: string): Promise<unknown> =>
  new Promise((resolve) => {
    try {
      const store = id.startsWith("g_") ? page.commonObjs : page.objs;
      if (store.has(id)) {
        resolve(store.get(id));
        return;
      }
      store.get(id, (data: unknown) => {
        resolve(data);
      });
    } catch {
      resolve(undefined);
    }
  });

const bitmapToRgba = (
  bitmap: ImageBitmap,
  width: number,
  height: number,
  fillWhite: boolean,
): Uint8ClampedArray | undefined => {
  if (typeof OffscreenCanvas === "undefined") {
    return undefined;
  }
  const canvas = new OffscreenCanvas(width, height);
  try {
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      return undefined;
    }
    if (fillWhite) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};

const hasTransparency = (rgba: Uint8ClampedArray): boolean => {
  for (let i = 3; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 255) < 250) {
      return true;
    }
  }
  return false;
};

const extractEmbeddedImages = async (
  page: PDFPageProxy,
  viewport: PageViewport,
  opList: OperatorListData,
  pageIndex: number,
  profile: ImageQualityProfile,
  imageQualityId: ImageQualityId,
  optimizeFileSize: boolean,
): Promise<readonly PdfEmbeddedImage[]> => {
  const viewportMatrix = toMatrix(viewport.transform);
  const stack: Matrix2D[] = [];
  let ctm: Matrix2D = IDENTITY_MATRIX;
  const placements: {
    readonly id: string;
    readonly matrix: Matrix2D;
    readonly inlineData?: unknown;
  }[] = [];

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.save) {
      stack.push(ctm);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() ?? IDENTITY_MATRIX;
    } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiplyMatrix(ctm, toMatrix(args.slice(0, 6).map(Number)));
    } else if (fn === OPS.paintImageXObject && Array.isArray(args) && typeof args[0] === "string") {
      placements.push({ id: args[0], matrix: ctm });
    } else if (fn === OPS.paintInlineImageXObject && Array.isArray(args) && args[0] !== undefined) {
      placements.push({ id: `inline-${i}`, matrix: ctm, inlineData: args[0] });
    }
  }

  const images: PdfEmbeddedImage[] = [];
  let counter = 0;

  for (const placement of placements) {
    // oxlint-disable-next-line no-await-in-loop
    const raw = placement.inlineData ?? (await getPageObject(page, placement.id));
    if (typeof raw !== "object" || raw === null) {
      continue;
    }
    const width = Number(Reflect.get(raw, "width") ?? 0);
    const height = Number(Reflect.get(raw, "height") ?? 0);
    if (width < MIN_EMBEDDED_IMAGE_PX || height < MIN_EMBEDDED_IMAGE_PX) {
      continue;
    }

    const totalMatrix = multiplyMatrix(viewportMatrix, placement.matrix);
    const p0 = transformPoint(totalMatrix, 0, 0);
    const p1 = transformPoint(totalMatrix, 1, 0);
    const p2 = transformPoint(totalMatrix, 0, 1);
    const p3 = transformPoint(totalMatrix, 1, 1);
    const xs = [p0[0], p1[0], p2[0], p3[0]];
    const ys = [p0[1], p1[1], p2[1], p3[1]];
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const boxWidth = Math.max(...xs) - left;
    const boxHeight = Math.max(...ys) - top;
    if (boxWidth < MIN_EMBEDDED_IMAGE_PX || boxHeight < MIN_EMBEDDED_IMAGE_PX) {
      continue;
    }

    const data: unknown = Reflect.get(raw, "data");
    const kind = Number(Reflect.get(raw, "kind") ?? 3);
    const bitmap: unknown = Reflect.get(raw, "bitmap");

    try {
      let rgba: Uint8ClampedArray | undefined;
      if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
        rgba = normalizePdfImageToRgba(data, width, height, kind);
      } else if (typeof ImageBitmap !== "undefined" && bitmap instanceof ImageBitmap) {
        rgba = bitmapToRgba(bitmap, width, height, true);
      }
      if (rgba === undefined) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop
      const encoded = await encodeEmbeddedRgba(
        rgba,
        width,
        height,
        profile,
        imageQualityId,
        optimizeFileSize,
      );
      if (encoded === undefined) {
        continue;
      }
      counter += 1;
      images.push({
        id: `p${pageIndex + 1}-img-${counter}`,
        x: left,
        y: top,
        width: boxWidth,
        height: boxHeight,
        image: encoded,
      });
    } catch {
      // Skip malformed embedded image rather than failing the whole PDF.
    }
  }

  return images;
};

type NodeRenderSurface = {
  readonly canvas: unknown;
  readonly context: {
    fillStyle: string | CanvasGradient | CanvasPattern;
    fillRect: (x: number, y: number, w: number, h: number) => void;
    getImageData: (
      x: number,
      y: number,
      w: number,
      h: number,
    ) => { readonly data: Uint8ClampedArray };
  };
  readonly destroy: () => void;
};

const createNodeRenderSurface = (
  doc: PDFDocumentProxy,
  width: number,
  height: number,
): NodeRenderSurface | undefined => {
  const factory: unknown = doc.canvasFactory;
  if (typeof factory !== "object" || factory === null) {
    return undefined;
  }
  const createFn: unknown = Reflect.get(factory, "create");
  const destroyFn: unknown = Reflect.get(factory, "destroy");
  if (typeof createFn !== "function") {
    return undefined;
  }
  const pair: unknown = Reflect.apply(createFn, factory, [width, height]);
  if (typeof pair !== "object" || pair === null) {
    return undefined;
  }
  const canvas: unknown = Reflect.get(pair, "canvas");
  const context: unknown = Reflect.get(pair, "context");
  if (canvas === null || canvas === undefined || typeof context !== "object" || context === null) {
    return undefined;
  }
  return {
    canvas,
    // Runtime-verified 2D canvas context returned by PDF.js's own CanvasFactory.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    context: context as NodeRenderSurface["context"],
    destroy: () => {
      if (typeof destroyFn === "function") {
        Reflect.apply(destroyFn, factory, [pair]);
      }
    },
  };
};

type RenderOptions = {
  readonly renderScale: number;
  readonly trimMargins: boolean;
  readonly trimPaddingPt: number;
  readonly imageQuality: ImageQualityProfile;
  readonly imageQualityId: ImageQualityId;
  readonly pageFormat: PageEncodingFormat;
  readonly optimizeFileSize: boolean;
  readonly keepFullFrame: boolean;
};

const encodeEmbeddedRgba = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  profile: ImageQualityProfile,
  imageQualityId: ImageQualityId,
  optimizeFileSize: boolean,
  skipBlank = true,
) => {
  if (optimizeFileSize && Math.max(width, height) <= (profile.maxDimension ?? 4096)) {
    const analysis = analyzeRgbaPage(rgba, width, height);
    if (analysis.colorProfile === "blank") {
      if (skipBlank) {
        return Promise.resolve(undefined);
      }
      const bitDepth = imageQualityId === "original" ? 8 : 4;
      return Promise.resolve(encodeGrayscaleImage(rgba, width, height, bitDepth));
    }
    if (
      analysis.colorProfile === "monochrome-text" ||
      (analysis.colorProfile === "monochrome-photo" && imageQualityId === "original")
    ) {
      const bitDepth = imageQualityId === "original" ? 8 : 4;
      return Promise.resolve(encodeGrayscaleImage(rgba, width, height, bitDepth));
    }
  }
  return encodeRgbaImage(rgba, width, height, profile, false);
};

const resolveOneVectorSvgImage = async (
  page: PDFPageProxy,
  ref: VectorSvgImageRef,
  profile: ImageQualityProfile,
  imageQualityId: ImageQualityId,
  optimizeFileSize: boolean,
): Promise<PlacedSvgImage | undefined> => {
  const raw =
    ref.inlineData ?? (ref.objId === undefined ? undefined : await getPageObject(page, ref.objId));
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const width = Number(Reflect.get(raw, "width") ?? 0);
  const height = Number(Reflect.get(raw, "height") ?? 0);
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  const data: unknown = Reflect.get(raw, "data");
  const kind = Number(Reflect.get(raw, "kind") ?? 3);
  const bitmap: unknown = Reflect.get(raw, "bitmap");

  let rgba: Uint8ClampedArray | undefined;
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
    rgba = normalizePdfImageToRgba(data, width, height, kind);
  } else if (typeof ImageBitmap !== "undefined" && bitmap instanceof ImageBitmap) {
    rgba = bitmapToRgba(bitmap, width, height, false);
  }
  if (rgba === undefined || hasTransparency(rgba)) {
    // Transparent images (e.g. masked crests over colour fills) fall back to raster for exact compositing.
    return undefined;
  }
  const encoded = await encodeEmbeddedRgba(
    rgba,
    width,
    height,
    profile,
    imageQualityId,
    optimizeFileSize,
    false,
  );
  return encoded === undefined ? undefined : { placeholder: ref.placeholder, image: encoded };
};

const resolveVectorSvgImages = async (
  page: PDFPageProxy,
  refs: readonly VectorSvgImageRef[],
  profile: ImageQualityProfile,
  imageQualityId: ImageQualityId,
  optimizeFileSize: boolean,
): Promise<readonly PlacedSvgImage[] | undefined> => {
  const resolved = await Promise.all(
    refs.map((ref) =>
      resolveOneVectorSvgImage(page, ref, profile, imageQualityId, optimizeFileSize),
    ),
  );
  const placed: PlacedSvgImage[] = [];
  for (const item of resolved) {
    if (item === undefined) {
      return undefined;
    }
    placed.push(item);
  }
  return placed;
};

const readVectorFontLike = (raw: unknown): VectorFontLike | undefined => {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const dataVal: unknown = Reflect.get(raw, "data");
  const fmVal: unknown = Reflect.get(raw, "fontMatrix");
  const readStr = (key: string): string | undefined => {
    const v: unknown = Reflect.get(raw, key);
    return typeof v === "string" ? v : undefined;
  };
  const readBool = (key: string): boolean | undefined => {
    const v: unknown = Reflect.get(raw, key);
    return typeof v === "boolean" ? v : undefined;
  };
  const readNum = (key: string): number | undefined => {
    const v: unknown = Reflect.get(raw, key);
    return typeof v === "number" ? v : undefined;
  };
  return {
    loadedName: readStr("loadedName"),
    name: readStr("name"),
    data: dataVal instanceof Uint8Array ? dataVal : undefined,
    missingFile: readBool("missingFile"),
    isType3Font: readBool("isType3Font"),
    isInvalidPDFjsFont: readBool("isInvalidPDFjsFont"),
    vertical: readBool("vertical"),
    remeasure: readBool("remeasure"),
    bold: readBool("bold"),
    black: readBool("black"),
    italic: readBool("italic"),
    ascent: readNum("ascent"),
    descent: readNum("descent"),
    fontMatrix: Array.isArray(fmVal) ? fmVal.map(Number) : undefined,
  };
};

const tryBuildVectorRenderedPage = async (
  page: PDFPageProxy,
  baseViewport: PageViewport,
  opList: OperatorListData,
  fontRegistry: VectorFontRegistry,
  options: RenderOptions,
): Promise<PdfRenderedPage | undefined> => {
  const vector = buildVectorPageSvg({
    opList,
    viewportTransform: baseViewport.transform,
    pageWidth: baseViewport.width,
    pageHeight: baseViewport.height,
    resolveFont: (fontId): VectorFontLike | undefined =>
      page.commonObjs.has(fontId) ? readVectorFontLike(page.commonObjs.get(fontId)) : undefined,
    fontRegistry,
    trimMargins: options.trimMargins,
    trimPaddingPt: options.trimPaddingPt,
  });

  if (vector === undefined) {
    return undefined;
  }
  if (vector.svgMarkup === undefined) {
    return { images: [], viewport: vector.viewport };
  }

  const svgImages =
    vector.imageRefs.length === 0
      ? []
      : await resolveVectorSvgImages(
          page,
          vector.imageRefs,
          options.imageQuality,
          options.imageQualityId,
          options.optimizeFileSize,
        );
  if (svgImages === undefined) {
    return undefined;
  }

  return {
    images: [],
    svgMarkup: vector.svgMarkup,
    svgImages,
    usedFontIds: vector.usedFontIds,
    viewport: vector.viewport,
  };
};

const resolveImageQualityId = (options: LoadPdfOptions): ImageQualityId =>
  options.imageQualityId ?? (options.preferJpegForPages ? "balanced" : "original");

const resolvePageFormat = (options: LoadPdfOptions): PageEncodingFormat =>
  options.pageFormat ?? "auto";

const resolveOptimizeFileSize = (options: LoadPdfOptions): boolean =>
  options.optimizeFileSize ?? true;

type PendingPageRender = {
  readonly rendered: Promise<PdfRenderedPage>;
};

/**
 * Renders a page onto a pooled `OffscreenCanvas` and encodes it with either compact grayscale
 * PNG (sync zero-copy from the tight ink region) or async native `convertToBlob()` JPEG/PNG.
 * Returns the encoding promise wrapped in an object so `await` does not flatten/block on it,
 * allowing the caller to render the next page onto the other ping-pong slot immediately.
 */
const startPooledPageRender = async (
  page: PDFPageProxy,
  baseViewport: PageViewport,
  pool: CanvasPool,
  options: RenderOptions,
): Promise<PendingPageRender | undefined> => {
  const maxEdge = options.imageQuality.maxDimension ?? 4096;
  const longestBase = Math.max(baseViewport.width, baseViewport.height, 1);
  const clampedScale = Math.min(options.renderScale, maxEdge / longestBase);
  const renderViewport = page.getViewport({ scale: Math.max(0.5, clampedScale) });
  const pixelWidth = Math.max(1, Math.round(renderViewport.width));
  const pixelHeight = Math.max(1, Math.round(renderViewport.height));

  const slot = await pool.acquire(pixelWidth, pixelHeight);
  if (slot === undefined) {
    return undefined;
  }

  slot.context.fillStyle = "#ffffff";
  slot.context.fillRect(0, 0, pixelWidth, pixelHeight);

  const renderParams = {
    // PDF.js accepts OffscreenCanvas + OffscreenCanvasRenderingContext2D at runtime.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    canvas: slot.canvas as unknown as HTMLCanvasElement,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    canvasContext: slot.context as unknown as CanvasRenderingContext2D,
    viewport: renderViewport,
    background: "rgb(255, 255, 255)",
  };
  await page.render(renderParams).promise;

  const fullViewport: ViewportRect = {
    left: 0,
    top: 0,
    width: baseViewport.width,
    height: baseViewport.height,
  };
  const needsPixelRead =
    options.trimMargins || options.optimizeFileSize || options.pageFormat === "auto";

  if (!needsPixelRead) {
    const encoding = choosePageEncoding("color", options.pageFormat, options.imageQualityId);
    const encodePromise = encodeCanvasImage(
      slot.canvas,
      options.imageQuality,
      encoding.kind === "jpeg",
      undefined,
      encoding.kind === "jpeg" ? encoding.quality : undefined,
    ).then((image): PdfRenderedPage => ({
      images: [{ image, placement: undefined }],
      viewport: fullViewport,
    }));
    slot.trackEncode(encodePromise);
    return { rendered: encodePromise };
  }

  const fullRgba = slot.context.getImageData(0, 0, pixelWidth, pixelHeight).data;
  const plan = planPageRender({
    rgba: fullRgba,
    baseWidth: baseViewport.width,
    baseHeight: baseViewport.height,
    pixelWidth,
    pixelHeight,
    trimMargins: options.trimMargins,
    trimPaddingPt: options.trimPaddingPt,
    optimizeFileSize: options.optimizeFileSize,
    keepFullFrame: options.keepFullFrame,
    pageFormat: options.pageFormat,
    imageQualityId: options.imageQualityId,
  });

  if (plan.bands.length === 0) {
    return { rendered: Promise.resolve({ images: [], viewport: plan.viewport }) };
  }

  const hasAsyncBand = plan.bands.some((band) => band.encoding.kind !== "grayscale-png");
  if (!hasAsyncBand) {
    const images: PlacedPageImage[] = plan.bands.map((band) => {
      const bitDepth = band.encoding.kind === "grayscale-png" ? band.encoding.bitDepth : 8;
      return {
        image: encodeGrayscaleImage(fullRgba, pixelWidth, pixelHeight, bitDepth, band.cropPixels),
        placement: band.placement,
      };
    });
    return { rendered: Promise.resolve({ images, viewport: plan.viewport }) };
  }

  // Starts native C++ JPEG/PNG encoding on the codec thread while the next page renders.
  const encodePromise = Promise.all(
    plan.bands.map(async (band): Promise<PlacedPageImage> => {
      if (band.encoding.kind === "grayscale-png") {
        return {
          image: encodeGrayscaleImage(
            fullRgba,
            pixelWidth,
            pixelHeight,
            band.encoding.bitDepth,
            band.cropPixels,
          ),
          placement: band.placement,
        };
      }
      const image = await encodeCanvasImage(
        slot.canvas,
        options.imageQuality,
        band.encoding.kind === "jpeg",
        band.cropPixels,
        band.encoding.kind === "jpeg" ? band.encoding.quality : undefined,
      );
      return { image, placement: band.placement };
    }),
  ).then((images): PdfRenderedPage => ({ images, viewport: plan.viewport }));
  slot.trackEncode(encodePromise);
  return { rendered: encodePromise };
};

/** Fallback page renderer for Node.js tests where `OffscreenCanvas` is absent. */
const renderPageWithNodeFactory = async (
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  baseViewport: PageViewport,
  options: RenderOptions,
): Promise<PdfRenderedPage | undefined> => {
  const maxEdge = options.imageQuality.maxDimension ?? 4096;
  const longestBase = Math.max(baseViewport.width, baseViewport.height, 1);
  const clampedScale = Math.min(options.renderScale, maxEdge / longestBase);
  const renderViewport = page.getViewport({ scale: Math.max(0.5, clampedScale) });
  const pixelWidth = Math.max(1, Math.round(renderViewport.width));
  const pixelHeight = Math.max(1, Math.round(renderViewport.height));

  const surface = createNodeRenderSurface(doc, pixelWidth, pixelHeight);
  if (surface === undefined) {
    return undefined;
  }

  try {
    surface.context.fillStyle = "#ffffff";
    surface.context.fillRect(0, 0, pixelWidth, pixelHeight);
    await page.render({
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      canvas: surface.canvas as HTMLCanvasElement,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      canvasContext: surface.context as CanvasRenderingContext2D,
      viewport: renderViewport,
      background: "rgb(255, 255, 255)",
    }).promise;

    const fullRgba = surface.context.getImageData(0, 0, pixelWidth, pixelHeight).data;
    const plan = planPageRender({
      rgba: fullRgba,
      baseWidth: baseViewport.width,
      baseHeight: baseViewport.height,
      pixelWidth,
      pixelHeight,
      trimMargins: options.trimMargins,
      trimPaddingPt: options.trimPaddingPt,
      optimizeFileSize: options.optimizeFileSize,
      keepFullFrame: options.keepFullFrame,
      pageFormat: options.pageFormat,
      imageQualityId: options.imageQualityId,
    });

    const images = await Promise.all(
      plan.bands.map(async (band): Promise<PlacedPageImage> => {
        if (band.encoding.kind === "grayscale-png") {
          return {
            image: encodeGrayscaleImage(
              fullRgba,
              pixelWidth,
              pixelHeight,
              band.encoding.bitDepth,
              band.cropPixels,
            ),
            placement: band.placement,
          };
        }
        const cropped =
          band.cropPixels === undefined
            ? { rgba: fullRgba, width: pixelWidth, height: pixelHeight }
            : cropRgbaBuffer(fullRgba, pixelWidth, pixelHeight, band.cropPixels);
        const image = await encodeRgbaImage(
          cropped.rgba,
          cropped.width,
          cropped.height,
          options.imageQuality,
          band.encoding.kind === "jpeg",
        );
        return { image, placement: band.placement };
      }),
    );
    return { images, viewport: plan.viewport };
  } finally {
    surface.destroy();
  }
};

const classifyLoadError = (error: unknown): ConversionError => {
  if (error instanceof ConversionError) {
    return error;
  }
  const name =
    typeof error === "object" && error !== null && typeof Reflect.get(error, "name") === "string"
      ? String(Reflect.get(error, "name"))
      : "";
  if (name === "PasswordException") {
    return new ConversionError(
      "password-protected",
      "This PDF is password-protected and cannot be converted.",
      { cause: error },
    );
  }
  if (name === "InvalidPDFException" || name === "FormatError") {
    return new ConversionError("invalid-pdf", "This file is not a valid PDF document.", {
      cause: error,
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new ConversionError("invalid-pdf", `Could not read PDF: ${message}`, { cause: error });
};

type ExtractedPageDraft = {
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly textItems: readonly PdfTextItem[];
  readonly links: readonly PdfLink[];
  readonly embeddedImages: readonly PdfEmbeddedImage[];
  readonly renderedPromise: Promise<PdfRenderedPage | undefined>;
};

const extractOnePage = async (
  doc: PDFDocumentProxy,
  pageNumber: number,
  options: LoadPdfOptions,
  pool: CanvasPool | undefined,
  fontRegistry: VectorFontRegistry | undefined,
): Promise<ExtractedPageDraft> => {
  const extractText = options.extractText ?? true;
  const extractFontStyles = options.extractFontStyles ?? true;
  const extractTextColorsFlag = options.extractTextColors ?? true;
  const imageQualityId = resolveImageQualityId(options);
  const pageFormat = resolvePageFormat(options);
  const optimizeFileSize = resolveOptimizeFileSize(options);
  const needsRasterCover = options.renderCoverPage && pageNumber === 1;
  const tryVector =
    fontRegistry !== undefined &&
    options.renderPages &&
    optimizeFileSize &&
    pageFormat === "auto" &&
    !needsRasterCover;
  const needOpList =
    tryVector ||
    (extractText && (extractFontStyles || extractTextColorsFlag)) ||
    options.extractEmbeddedImages;

  const page = await doc.getPage(pageNumber);
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const [opList, rawText, links] = await Promise.all([
      needOpList ? page.getOperatorList() : Promise.resolve(undefined),
      extractText ? page.getTextContent() : Promise.resolve(undefined),
      options.extractLinks ? extractLinks(doc, page, baseViewport) : Promise.resolve([]),
    ]);

    const textItems =
      rawText === undefined
        ? []
        : buildTextItems(
            page,
            baseViewport,
            rawText,
            opList,
            extractFontStyles,
            extractTextColorsFlag,
          );

    const embeddedImages =
      options.extractEmbeddedImages && opList !== undefined
        ? await extractEmbeddedImages(
            page,
            baseViewport,
            opList,
            pageNumber - 1,
            options.imageQuality,
            imageQualityId,
            optimizeFileSize,
          )
        : [];

    const shouldRender = options.renderPages || needsRasterCover;
    let renderedPromise: Promise<PdfRenderedPage | undefined> = Promise.resolve(undefined);
    if (shouldRender) {
      const renderOptions: RenderOptions = {
        renderScale: options.renderScale,
        trimMargins: options.trimMargins,
        trimPaddingPt: options.trimPaddingPt,
        imageQuality: options.imageQuality,
        imageQualityId,
        pageFormat,
        optimizeFileSize,
        keepFullFrame: needsRasterCover && !options.trimMargins,
      };

      const vectorRendered =
        tryVector && opList !== undefined
          ? await tryBuildVectorRenderedPage(
              page,
              baseViewport,
              opList,
              fontRegistry,
              renderOptions,
            )
          : undefined;

      if (vectorRendered !== undefined) {
        renderedPromise = Promise.resolve(vectorRendered);
      } else if (pool === undefined) {
        const rendered = await renderPageWithNodeFactory(doc, page, baseViewport, renderOptions);
        renderedPromise = Promise.resolve(rendered);
      } else {
        const pending = await startPooledPageRender(page, baseViewport, pool, renderOptions);
        renderedPromise = pending === undefined ? Promise.resolve(undefined) : pending.rendered;
      }
    }

    return {
      index: pageNumber - 1,
      width: baseViewport.width,
      height: baseViewport.height,
      textItems,
      links,
      embeddedImages,
      renderedPromise,
    };
  } finally {
    page.cleanup();
  }
};

/** Loads and extracts a PDF into our pure `PdfDocument` model. */
export const loadPdf = async (bytes: Uint8Array, options: LoadPdfOptions): Promise<PdfDocument> => {
  if (!hasPdfHeader(bytes)) {
    throw new ConversionError("invalid-pdf", "This file is not a valid PDF document.");
  }

  const useVectorPages =
    options.renderPages &&
    resolveOptimizeFileSize(options) &&
    resolvePageFormat(options) === "auto";

  const task = openPdfDocument(bytes, {
    ...(options.transferOwnership === undefined
      ? {}
      : { transferOwnership: options.transferOwnership }),
    extractFonts: useVectorPages,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => undefined);
    throw classifyLoadError(error);
  }

  const needsCanvas =
    typeof OffscreenCanvas !== "undefined" && (options.renderPages || options.renderCoverPage);
  const needsPixelRead =
    options.trimMargins ||
    resolveOptimizeFileSize(options) ||
    resolvePageFormat(options) === "auto";
  const pool = needsCanvas
    ? createOffscreenCanvasPool(options.renderPages ? 2 : 1, needsPixelRead)
    : undefined;
  const fontRegistry = useVectorPages ? createVectorFontRegistry() : undefined;

  try {
    if (doc.numPages === 0) {
      throw new ConversionError("empty-pdf", "This PDF has no pages to convert.");
    }

    const [metadata, rawOutline, rawLabels] = await Promise.all([
      readMetadata(doc),
      doc.getOutline().catch(() => null),
      doc.getPageLabels().catch(() => null),
    ]);
    const outline = rawOutline === null ? [] : await convertOutline(doc, rawOutline);
    const pageLabels =
      rawLabels !== null && rawLabels.length === doc.numPages ? rawLabels : undefined;

    const drafts: (ExtractedPageDraft | undefined)[] = Array.from({ length: doc.numPages });

    if (options.renderPages) {
      // Fixed-layout mode: sequential render with 2-slot ping-pong async encoding overlap.
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
        // oxlint-disable-next-line no-await-in-loop
        drafts[pageNumber - 1] = await extractOnePage(doc, pageNumber, options, pool, fontRegistry);
        options.onProgress?.(pageNumber / doc.numPages);
      }
    } else {
      // Reflowable mode: bounded worker pool keeps CPU saturated while bounding memory.
      let nextPage = 1;
      let completed = 0;
      const worker = async (): Promise<void> => {
        while (nextPage <= doc.numPages) {
          const current = nextPage;
          nextPage += 1;
          // oxlint-disable-next-line no-await-in-loop
          drafts[current - 1] = await extractOnePage(doc, current, options, pool, fontRegistry);
          completed += 1;
          options.onProgress?.(completed / doc.numPages);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(REFLOW_CONCURRENCY, doc.numPages) }, () => worker()),
      );
    }

    const pages: PdfPage[] = await Promise.all(
      drafts.map(async (draft, index): Promise<PdfPage> => {
        if (draft === undefined) {
          return {
            index,
            width: 1,
            height: 1,
            textItems: [],
            links: [],
            embeddedImages: [],
            rendered: undefined,
          };
        }
        return {
          index: draft.index,
          width: draft.width,
          height: draft.height,
          textItems: draft.textItems,
          links: draft.links,
          embeddedImages: draft.embeddedImages,
          rendered: await draft.renderedPromise,
        };
      }),
    );

    const fonts = fontRegistry?.fonts();
    return {
      metadata,
      outline,
      pageLabels,
      pages,
      ...(fonts !== undefined && fonts.length > 0 ? { fonts } : {}),
    };
  } finally {
    await pool?.drain().catch(() => undefined);
    pool?.destroy();
    await task.destroy().catch(() => undefined);
  }
};
