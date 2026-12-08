/**
 * Loads a PDF file via PDF.js and extracts all data needed by both fixed-layout and
 * reflowable EPUB generators: metadata, outline, page text runs (with fonts & colours),
 * clickable links, embedded images, and rendered page images (with optional margin crop).
 */
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist/legacy/build/pdf.mjs";

import { ConversionError } from "@/core/errors";
import {
  computeCropViewport,
  cropRgbaBuffer,
  findRgbaContentBounds,
} from "@/core/pdf-in/crop-bounds";
import { encodeRgbaImage, normalizePdfImageToRgba } from "@/core/pdf-in/image-encode";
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
  ViewportRect,
} from "@/core/pdf-in/model";
import { openPdfDocument, OPS } from "@/core/pdf-in/pdfjs-runtime";
import type { ImageQualityProfile } from "@/core/settings";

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
  /** Extract clickable link annotations. */
  readonly extractLinks: boolean;
  /** Extract embedded raster figures (used for reflowable mode). */
  readonly extractEmbeddedImages: boolean;
  /** Output image quality profile for rendered pages and embedded figures. */
  readonly imageQuality: ImageQualityProfile;
  /** Prefer JPEG over PNG for full rendered pages unless profile is lossless original. */
  readonly preferJpegForPages: boolean;
  readonly onProgress?: (fraction: number) => void;
};

const PDF_MAGIC = "%PDF-";
const MAX_HEADER_OFFSET = 1024;
const MIN_EMBEDDED_IMAGE_PX = 16;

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
): { readonly fontFamily: PdfGenericFont; readonly bold: boolean; readonly italic: boolean } => {
  let bold = false;
  let italic = false;
  let rawName: string | undefined;

  if (page.commonObjs.has(fontName)) {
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

const extractTextItems = async (
  page: PDFPageProxy,
  viewport: PageViewport,
  opList: OperatorListData,
): Promise<readonly PdfTextItem[]> => {
  const content = await page.getTextContent();
  const colors = extractTextColors(opList);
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
    const flags = readFontFlags(page, rawItem.fontName, style?.fontFamily);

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

  for (const raw of annotations) {
    if (typeof raw !== "object" || raw === null || Reflect.get(raw, "subtype") !== "Link") {
      continue;
    }
    const rect: unknown = Reflect.get(raw, "rect");
    if (!Array.isArray(rect) || rect.length < 4) {
      continue;
    }
    const viewportMatrix = toMatrix(viewport.transform);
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
      if (page.objs.has(id)) {
        resolve(page.objs.get(id));
        return;
      }
      page.objs.get(id, (data: unknown) => {
        resolve(data);
      });
    } catch {
      resolve(undefined);
    }
  });

const extractEmbeddedImages = async (
  page: PDFPageProxy,
  viewport: PageViewport,
  opList: OperatorListData,
  pageIndex: number,
  profile: ImageQualityProfile,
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
      } else if (
        typeof ImageBitmap !== "undefined" &&
        bitmap instanceof ImageBitmap &&
        typeof OffscreenCanvas !== "undefined"
      ) {
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext("2d");
        if (ctx !== null) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(bitmap, 0, 0, width, height);
          rgba = ctx.getImageData(0, 0, width, height).data;
        }
      }
      if (rgba === undefined) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop
      const encoded = await encodeRgbaImage(rgba, width, height, profile, false);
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

type RenderSurface = {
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

const createRenderSurface = (
  doc: PDFDocumentProxy,
  width: number,
  height: number,
): RenderSurface | undefined => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) {
      return undefined;
    }
    return {
      canvas,
      context,
      destroy: () => {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  }

  const factory: unknown = doc.canvasFactory;
  if (typeof factory === "object" && factory !== null) {
    const createFn: unknown = Reflect.get(factory, "create");
    const destroyFn: unknown = Reflect.get(factory, "destroy");
    if (typeof createFn === "function") {
      const pair: unknown = Reflect.apply(createFn, factory, [width, height]);
      if (typeof pair === "object" && pair !== null) {
        const canvas: unknown = Reflect.get(pair, "canvas");
        const context: unknown = Reflect.get(pair, "context");
        if (
          canvas !== null &&
          canvas !== undefined &&
          typeof context === "object" &&
          context !== null
        ) {
          return {
            canvas,
            // Runtime-verified 2D canvas context returned by PDF.js's own CanvasFactory.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            context: context as RenderSurface["context"],
            destroy: () => {
              if (typeof destroyFn === "function") {
                Reflect.apply(destroyFn, factory, [pair]);
              }
            },
          };
        }
      }
    }
  }

  return undefined;
};

const renderPageToImage = async (
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  baseViewport: PageViewport,
  options: Pick<
    LoadPdfOptions,
    "renderScale" | "trimMargins" | "trimPaddingPt" | "imageQuality" | "preferJpegForPages"
  >,
): Promise<PdfRenderedPage | undefined> => {
  const maxEdge = options.imageQuality.maxDimension ?? 4096;
  const longestBase = Math.max(baseViewport.width, baseViewport.height, 1);
  const clampedScale = Math.min(options.renderScale, maxEdge / longestBase);
  const renderViewport = page.getViewport({ scale: Math.max(0.5, clampedScale) });
  const pixelWidth = Math.max(1, Math.round(renderViewport.width));
  const pixelHeight = Math.max(1, Math.round(renderViewport.height));

  const surface = createRenderSurface(doc, pixelWidth, pixelHeight);
  if (surface === undefined) {
    return undefined;
  }

  try {
    surface.context.fillStyle = "#ffffff";
    surface.context.fillRect(0, 0, pixelWidth, pixelHeight);

    const renderParams = {
      // PDF.js accepts both HTMLCanvasElement and OffscreenCanvas at runtime.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      canvas: surface.canvas as HTMLCanvasElement,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      canvasContext: surface.context as CanvasRenderingContext2D,
      viewport: renderViewport,
      background: "rgb(255, 255, 255)",
    };
    await page.render(renderParams).promise;

    const fullRgba = surface.context.getImageData(0, 0, pixelWidth, pixelHeight).data;
    let finalRgba = fullRgba;
    let finalWidth = pixelWidth;
    let finalHeight = pixelHeight;
    let viewportRect: ViewportRect = {
      left: 0,
      top: 0,
      width: baseViewport.width,
      height: baseViewport.height,
    };

    if (options.trimMargins) {
      const contentBounds = findRgbaContentBounds(fullRgba, pixelWidth, pixelHeight);
      const croppedViewport = computeCropViewport(
        baseViewport.width,
        baseViewport.height,
        pixelWidth,
        pixelHeight,
        contentBounds,
        options.trimPaddingPt,
      );
      const scaleX = pixelWidth / baseViewport.width;
      const scaleY = pixelHeight / baseViewport.height;
      const cropped = cropRgbaBuffer(fullRgba, pixelWidth, pixelHeight, {
        left: croppedViewport.left * scaleX,
        top: croppedViewport.top * scaleY,
        right: (croppedViewport.left + croppedViewport.width) * scaleX,
        bottom: (croppedViewport.top + croppedViewport.height) * scaleY,
      });
      finalRgba = cropped.rgba;
      finalWidth = cropped.width;
      finalHeight = cropped.height;
      viewportRect = croppedViewport;
    }

    const image = await encodeRgbaImage(
      finalRgba,
      finalWidth,
      finalHeight,
      options.imageQuality,
      options.preferJpegForPages,
    );
    return { image, viewport: viewportRect };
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

/** Loads and extracts a PDF into our pure `PdfDocument` model. */
export const loadPdf = async (bytes: Uint8Array, options: LoadPdfOptions): Promise<PdfDocument> => {
  if (!hasPdfHeader(bytes)) {
    throw new ConversionError("invalid-pdf", "This file is not a valid PDF document.");
  }

  const task = openPdfDocument(bytes);
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => undefined);
    throw classifyLoadError(error);
  }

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

    const pages: PdfPage[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      // Sequential page processing bounds peak canvas memory on large books.
      // oxlint-disable-next-line no-await-in-loop
      const page = await doc.getPage(pageNumber);
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        // oxlint-disable-next-line no-await-in-loop
        const opList = await page.getOperatorList();
        // oxlint-disable-next-line no-await-in-loop
        const textItems = await extractTextItems(page, baseViewport, opList);
        const links = options.extractLinks
          ? // oxlint-disable-next-line no-await-in-loop
            await extractLinks(doc, page, baseViewport)
          : [];
        const embeddedImages = options.extractEmbeddedImages
          ? // oxlint-disable-next-line no-await-in-loop
            await extractEmbeddedImages(
              page,
              baseViewport,
              opList,
              pageNumber - 1,
              options.imageQuality,
            )
          : [];
        const shouldRender = options.renderPages || (options.renderCoverPage && pageNumber === 1);
        const rendered = shouldRender
          ? // oxlint-disable-next-line no-await-in-loop
            await renderPageToImage(doc, page, baseViewport, options)
          : undefined;

        pages.push({
          index: pageNumber - 1,
          width: baseViewport.width,
          height: baseViewport.height,
          textItems,
          links,
          embeddedImages,
          rendered,
        });
      } finally {
        page.cleanup();
      }
      options.onProgress?.(pageNumber / doc.numPages);
    }

    return { metadata, outline, pageLabels, pages };
  } finally {
    await task.destroy().catch(() => undefined);
  }
};
