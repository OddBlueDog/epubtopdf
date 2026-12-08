/**
 * Pure, zero-DOM translator from a PDF.js operator list into an inline fixed-layout EPUB 3 SVG.
 *
 * Designed with strict visual fidelity first: any page using unsupported PDF operators
 * (shadings, tiling patterns, non-normal blend modes, soft masks, Type3/vertical/remeasured
 * fonts, text clipping, non-standard unembedded fonts, excessive vector complexity, or
 * full-page scanned bitmaps) returns `undefined` so the caller seamlessly falls back to the
 * raster canvas pipeline for that page.
 */
import { escapeXmlAttr, escapeXmlText } from "@/core/epub-out/xml-writer";
import type { PdfEmbeddedFont, PdfFontMediaType, ViewportRect } from "@/core/pdf-in/model";
import { OPS } from "@/core/pdf-in/pdfjs-runtime";

/** Minimal PDF.js operator-list shape accepted by `buildVectorPageSvg`. */
export type VectorOperatorList = {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
};

/** Minimal PDF.js `commonObjs` font object shape needed for faithful SVG text rendering. */
export type VectorFontLike = {
  readonly loadedName?: string | undefined;
  readonly name?: string | undefined;
  readonly data?: Uint8Array | undefined;
  readonly missingFile?: boolean | undefined;
  readonly isType3Font?: boolean | undefined;
  readonly isInvalidPDFjsFont?: boolean | undefined;
  readonly vertical?: boolean | undefined;
  readonly remeasure?: boolean | undefined;
  readonly bold?: boolean | undefined;
  readonly black?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly ascent?: number | undefined;
  readonly descent?: number | undefined;
  readonly fontMatrix?: readonly number[] | undefined;
};

export type VectorSvgImageRef = {
  /** Unique token placed in `<image href="..."/>`, later replaced with deduplicated EPUB href. */
  readonly placeholder: string;
  /** PDF.js `page.objs` key for `paintImageXObject`, or `undefined` for inline images. */
  readonly objId: string | undefined;
  /** Inline image object payload for `paintInlineImageXObject`, if any. */
  readonly inlineData: unknown;
};

export type VectorPageSvgResult = {
  /** Inline `<svg ...>...</svg>` markup, or `undefined` when the page is completely blank. */
  readonly svgMarkup: string | undefined;
  /** Visible viewport (full page or ink-trimmed when `trimMargins` is enabled). */
  readonly viewport: ViewportRect;
  /** Embedded font ids from the document registry actually used on this page. */
  readonly usedFontIds: readonly string[];
  /** Embedded raster image references painted inside `svgMarkup` (e.g. small logos/figures). */
  readonly imageRefs: readonly VectorSvgImageRef[];
};

export type VectorFontRegistry = {
  /** Resolves or registers an embedded OpenType/TrueType font, returning its CSS family id. */
  readonly registerEmbedded: (
    sourceKey: string,
    bytes: Uint8Array,
    mediaType: PdfFontMediaType,
  ) => string;
  /** Returns all embedded fonts registered across the document. */
  readonly fonts: () => readonly PdfEmbeddedFont[];
};

export type BuildVectorPageSvgInput = {
  readonly opList: VectorOperatorList;
  readonly viewportTransform: readonly number[];
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly resolveFont: (fontId: string) => VectorFontLike | undefined;
  readonly fontRegistry: VectorFontRegistry;
  readonly trimMargins: boolean;
  readonly trimPaddingPt: number;
};

type Matrix2D = readonly [number, number, number, number, number, number];

type BoundsPt = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type ResolvedFontSpec = {
  readonly cssFamily: string;
  readonly embeddedFontId: string | undefined;
  readonly fontWeight: string | undefined;
  readonly fontStyle: string | undefined;
  readonly missingFile: boolean;
  readonly ascent: number;
  readonly descent: number;
  readonly fontMatrix: Matrix2D;
};

type GraphicsState = {
  ctm: Matrix2D;
  fill: string;
  stroke: string;
  fillAlpha: number;
  strokeAlpha: number;
  lineWidth: number;
  lineCap: "butt" | "round" | "square";
  lineJoin: "miter" | "round" | "bevel";
  miterLimit: number;
  dash: readonly number[] | undefined;
  dashOffset: number;
  font: ResolvedFontSpec | undefined;
  fontSize: number;
  fontDirection: 1 | -1;
  charSpacing: number;
  wordSpacing: number;
  textHScale: number;
  leading: number;
  textRise: number;
  textRenderingMode: number;
  textMatrix: Matrix2D | undefined;
  x: number;
  y: number;
  lineX: number;
  lineY: number;
  clipId: string | undefined;
};

type PdfGlyphLike = {
  readonly fontChar: string;
  readonly width: number;
  readonly isSpace: boolean;
  readonly isInFont: boolean;
  readonly accent: unknown;
};

const DRAW_OP_MOVE_TO = 0;
const DRAW_OP_LINE_TO = 1;
const DRAW_OP_CURVE_TO = 2;
const DRAW_OP_QUADRATIC_CURVE_TO = 3;
const DRAW_OP_CLOSE_PATH = 4;

const MAX_VECTOR_PATH_OPS = 2500;
const MAX_SVG_MARKUP_CHARS = 220_000;
const MAX_INLINE_IMAGES_PER_PAGE = 16;
const MAX_IMAGE_AREA_COVERAGE = 0.7;
const KERN_DRIFT_RATIO = 0.05;
const FONT_IDENTITY_MATRIX: Matrix2D = [0.001, 0, 0, 0.001, 0, 0];
const IMAGE_UNIT_FLIP: Matrix2D = [1, 0, 0, -1, 0, 1];
const LINE_CAPS = ["butt", "round", "square"] as const;
const LINE_JOINS = ["miter", "round", "bevel"] as const;

const fmt = (value: number): string => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

/** Checks XML 1.0 Char production so SVG text never produces malformed XHTML. */
const hasOnlyValidXmlChars = (text: string): boolean => {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      return false;
    }
    const valid =
      cp === 0x09 ||
      cp === 0x0a ||
      cp === 0x0d ||
      (cp >= 0x20 && cp <= 0xd7ff) ||
      (cp >= 0xe000 && cp <= 0xfffd) ||
      (cp >= 0x10000 && cp <= 0x10ffff);
    if (!valid) {
      return false;
    }
  }
  return true;
};

/** Inspects OpenType/TrueType sfnt header bytes to determine EPUB 3 core font media type. */
export const detectEmbeddedFontMediaType = (bytes: Uint8Array): PdfFontMediaType | undefined => {
  if (bytes.length < 12) {
    return undefined;
  }
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];
  // CFF OpenType: "OTTO"
  if (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) {
    return "font/otf";
  }
  // TrueType: 0x00010000 or Apple "true"
  if (
    (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) ||
    (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65)
  ) {
    return "font/ttf";
  }
  return undefined;
};

/** Creates a document-scoped font registry that deduplicates embedded PDF fonts. */
export const createVectorFontRegistry = (): VectorFontRegistry => {
  const idByKey = new Map<string, string>();
  const collected: PdfEmbeddedFont[] = [];

  return {
    registerEmbedded: (sourceKey, bytes, mediaType) => {
      const existing = idByKey.get(sourceKey);
      if (existing !== undefined) {
        return existing;
      }
      const id = `pdf-f${collected.length + 1}`;
      idByKey.set(sourceKey, id);
      // Copy so PDF.js task teardown cannot detach or mutate retained font bytes.
      collected.push({ id, mediaType, bytes: new Uint8Array(bytes) });
      return id;
    },
    fonts: () => collected,
  };
};

const toMatrix = (values: readonly number[]): Matrix2D => [
  values[0] ?? 1,
  values[1] ?? 0,
  values[2] ?? 0,
  values[3] ?? 1,
  values[4] ?? 0,
  values[5] ?? 0,
];

const multiplyMatrix = (m1: Matrix2D, m2: Matrix2D): Matrix2D => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];

const applyMatrix = (m: Matrix2D, x: number, y: number): readonly [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

const includePoint = (bounds: BoundsPt | undefined, x: number, y: number): BoundsPt =>
  bounds === undefined
    ? { left: x, top: y, right: x, bottom: y }
    : {
        left: Math.min(bounds.left, x),
        top: Math.min(bounds.top, y),
        right: Math.max(bounds.right, x),
        bottom: Math.max(bounds.bottom, y),
      };

const includeRect = (
  bounds: BoundsPt | undefined,
  left: number,
  top: number,
  right: number,
  bottom: number,
): BoundsPt => {
  const next = includePoint(bounds, left, top);
  return includePoint(next, right, bottom);
};

const grayToHex = (value: number): string => {
  const channel = Math.round(Math.max(0, Math.min(1, value)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${channel}${channel}${channel}`;
};

const isTransparentColor = (color: string): boolean => color === "none" || color === "transparent";

const resolveStandardFont = (
  font: VectorFontLike,
):
  | { readonly cssFamily: string; readonly weight?: string; readonly style?: string }
  | undefined => {
  const rawName = (font.name ?? "").replace(/^[A-Z]{6}\+/u, "");
  const lower = rawName.toLowerCase();

  let cssFamily: string | undefined;
  if (/helvetica|arial/u.test(lower)) {
    cssFamily = "'Helvetica Neue', Helvetica, Arial, sans-serif";
  } else if (/times/u.test(lower)) {
    cssFamily = "'Times New Roman', Times, Georgia, serif";
  } else if (/courier/u.test(lower)) {
    cssFamily = "'Courier New', Courier, monospace";
  }

  if (cssFamily === undefined) {
    return undefined;
  }

  const bold =
    font.bold === true || font.black === true || /bold|black|heavy|demi|semibold/iu.test(rawName);
  const italic = font.italic === true || /italic|oblique|slant/iu.test(rawName);

  return {
    cssFamily,
    ...(bold ? { weight: "700" } : {}),
    ...(italic ? { style: "italic" } : {}),
  };
};

const resolveFontSpec = (
  fontId: string,
  font: VectorFontLike,
  registry: VectorFontRegistry,
): ResolvedFontSpec | undefined => {
  if (
    font.isType3Font === true ||
    font.isInvalidPDFjsFont === true ||
    font.vertical === true ||
    font.remeasure === true
  ) {
    return undefined;
  }

  const fontMatrix =
    font.fontMatrix !== undefined && font.fontMatrix.length >= 6
      ? toMatrix(font.fontMatrix)
      : FONT_IDENTITY_MATRIX;
  if (fontMatrix[0] === 0 || fontMatrix[3] === 0) {
    return undefined;
  }

  const ascent =
    typeof font.ascent === "number" && Number.isFinite(font.ascent) && font.ascent > 0
      ? font.ascent
      : 0.85;
  const descent =
    typeof font.descent === "number" && Number.isFinite(font.descent) && font.descent < 0
      ? font.descent
      : -0.22;

  if (font.missingFile === true || font.data === undefined) {
    const standard = resolveStandardFont(font);
    if (standard === undefined) {
      return undefined;
    }
    return {
      cssFamily: standard.cssFamily,
      embeddedFontId: undefined,
      fontWeight: standard.weight,
      fontStyle: standard.style,
      missingFile: true,
      ascent,
      descent,
      fontMatrix,
    };
  }

  const mediaType = detectEmbeddedFontMediaType(font.data);
  if (mediaType === undefined) {
    return undefined;
  }
  const sourceKey = font.loadedName ?? fontId;
  const embeddedFontId = registry.registerEmbedded(sourceKey, font.data, mediaType);
  return {
    cssFamily: embeddedFontId,
    embeddedFontId,
    fontWeight: undefined,
    fontStyle: undefined,
    missingFile: false,
    ascent,
    descent,
    fontMatrix,
  };
};

const formatMatrix = (m: Matrix2D): string => `matrix(${m.map((v) => fmt(v)).join(" ")})`;

const toNumberSequence = (value: unknown): readonly number[] | undefined => {
  if (Array.isArray(value)) {
    return value.map(Number);
  }
  if (
    value instanceof Float32Array ||
    value instanceof Float64Array ||
    value instanceof Int32Array ||
    value instanceof Uint32Array ||
    value instanceof Int16Array ||
    value instanceof Uint16Array ||
    value instanceof Int8Array ||
    value instanceof Uint8Array ||
    value instanceof Uint8ClampedArray
  ) {
    return Array.from(value);
  }
  return undefined;
};

type SerialisedPath = {
  readonly d: string;
  readonly bounds: BoundsPt | undefined;
};

const serialiseDrawOps = (ops: readonly number[], ctm: Matrix2D): SerialisedPath | undefined => {
  let d = "";
  let bounds: BoundsPt | undefined;
  let prevX = Number.NaN;
  let prevY = Number.NaN;
  let i = 0;

  while (i < ops.length) {
    const op = ops[i++];
    if (op === DRAW_OP_MOVE_TO) {
      const [x, y] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      d += `M${fmt(x)} ${fmt(y)}`;
      bounds = includePoint(bounds, x, y);
      prevX = x;
      prevY = y;
    } else if (op === DRAW_OP_LINE_TO) {
      const [x, y] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      if (Math.abs(y - prevY) < 0.005) {
        d += `H${fmt(x)}`;
      } else if (Math.abs(x - prevX) < 0.005) {
        d += `V${fmt(y)}`;
      } else {
        d += `L${fmt(x)} ${fmt(y)}`;
      }
      bounds = includePoint(bounds, x, y);
      prevX = x;
      prevY = y;
    } else if (op === DRAW_OP_CURVE_TO) {
      const [x1, y1] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      const [x2, y2] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      const [x3, y3] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      d += `C${fmt(x1)} ${fmt(y1)} ${fmt(x2)} ${fmt(y2)} ${fmt(x3)} ${fmt(y3)}`;
      bounds = includePoint(includePoint(includePoint(bounds, x1, y1), x2, y2), x3, y3);
      prevX = x3;
      prevY = y3;
    } else if (op === DRAW_OP_QUADRATIC_CURVE_TO) {
      const [x1, y1] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      const [x2, y2] = applyMatrix(ctm, ops[i++] ?? 0, ops[i++] ?? 0);
      d += `Q${fmt(x1)} ${fmt(y1)} ${fmt(x2)} ${fmt(y2)}`;
      bounds = includePoint(includePoint(bounds, x1, y1), x2, y2);
      prevX = x2;
      prevY = y2;
    } else if (op === DRAW_OP_CLOSE_PATH) {
      d += "Z";
    } else {
      return undefined;
    }
  }

  return { d, bounds };
};

const isFullPageRectClip = (
  bounds: BoundsPt | undefined,
  pageWidth: number,
  pageHeight: number,
  opCount: number,
): boolean =>
  bounds !== undefined &&
  opCount <= 14 &&
  bounds.left <= 0.5 &&
  bounds.top <= 0.5 &&
  bounds.right >= pageWidth - 0.5 &&
  bounds.bottom >= pageHeight - 0.5;

const isGlyphObject = (value: unknown): value is PdfGlyphLike =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "fontChar") === "string" &&
  typeof Reflect.get(value, "width") === "number";

const cloneState = (state: GraphicsState): GraphicsState => ({
  ...state,
  ctm: [...state.ctm],
  dash: state.dash === undefined ? undefined : [...state.dash],
  textMatrix: state.textMatrix === undefined ? undefined : [...state.textMatrix],
});

const initialState = (viewportTransform: Matrix2D): GraphicsState => ({
  ctm: viewportTransform,
  fill: "#000000",
  stroke: "#000000",
  fillAlpha: 1,
  strokeAlpha: 1,
  lineWidth: 1,
  lineCap: "butt",
  lineJoin: "miter",
  miterLimit: 10,
  dash: undefined,
  dashOffset: 0,
  font: undefined,
  fontSize: 1,
  fontDirection: 1,
  charSpacing: 0,
  wordSpacing: 0,
  textHScale: 1,
  leading: 0,
  textRise: 0,
  textRenderingMode: 0,
  textMatrix: undefined,
  x: 0,
  y: 0,
  lineX: 0,
  lineY: 0,
  clipId: undefined,
});

const isFillPaintOp = (paintOp: number): boolean =>
  paintOp === OPS.fill ||
  paintOp === OPS.eoFill ||
  paintOp === OPS.fillStroke ||
  paintOp === OPS.eoFillStroke ||
  paintOp === OPS.closeFillStroke ||
  paintOp === OPS.closeEOFillStroke;

const isStrokePaintOp = (paintOp: number): boolean =>
  paintOp === OPS.stroke ||
  paintOp === OPS.closeStroke ||
  paintOp === OPS.fillStroke ||
  paintOp === OPS.eoFillStroke ||
  paintOp === OPS.closeFillStroke ||
  paintOp === OPS.closeEOFillStroke;

const isClosePaintOp = (paintOp: number): boolean =>
  paintOp === OPS.closeStroke ||
  paintOp === OPS.closeFillStroke ||
  paintOp === OPS.closeEOFillStroke;

const isEvenOddPaintOp = (paintOp: number): boolean =>
  paintOp === OPS.eoFill || paintOp === OPS.eoFillStroke || paintOp === OPS.closeEOFillStroke;

const buildPathAttrs = (
  state: GraphicsState,
  paintOp: number,
  doFill: boolean,
  doStroke: boolean,
  strokeScale: number,
): string => {
  let attrs = "";
  if (doFill) {
    attrs += ` fill="${escapeXmlAttr(state.fill)}"`;
    if (state.fillAlpha < 1) {
      attrs += ` fill-opacity="${fmt(state.fillAlpha)}"`;
    }
    if (isEvenOddPaintOp(paintOp)) {
      attrs += ' fill-rule="evenodd"';
    }
  } else {
    attrs += ' fill="none"';
  }
  if (doStroke) {
    const scaledWidth = Math.max(0.1, state.lineWidth * strokeScale);
    attrs += ` stroke="${escapeXmlAttr(state.stroke)}" stroke-width="${fmt(scaledWidth)}"`;
    if (state.strokeAlpha < 1) {
      attrs += ` stroke-opacity="${fmt(state.strokeAlpha)}"`;
    }
    if (state.lineCap !== "butt") {
      attrs += ` stroke-linecap="${state.lineCap}"`;
    }
    if (state.lineJoin !== "miter") {
      attrs += ` stroke-linejoin="${state.lineJoin}"`;
    }
    if (state.lineJoin === "miter" && Math.abs(state.miterLimit - 10) > 0.1) {
      attrs += ` stroke-miterlimit="${fmt(state.miterLimit)}"`;
    }
    if (state.dash !== undefined && state.dash.length > 0) {
      attrs += ` stroke-dasharray="${state.dash.map((v) => fmt(v * strokeScale)).join(" ")}"`;
      if (state.dashOffset !== 0) {
        attrs += ` stroke-dashoffset="${fmt(state.dashOffset * strokeScale)}"`;
      }
    }
  }
  if (state.clipId !== undefined) {
    attrs += ` clip-path="url(#${state.clipId})"`;
  }
  return attrs;
};

const applyGStateEntry = (
  state: GraphicsState,
  entry: unknown,
  applyFont: (fontId: string, size: number) => boolean,
): boolean => {
  if (!Array.isArray(entry) || entry.length < 2) {
    return true;
  }
  const key: unknown = entry[0];
  const val: unknown = entry[1];
  if (key === "CA") {
    state.strokeAlpha = Number(val ?? 1);
    return true;
  }
  if (key === "ca") {
    state.fillAlpha = Number(val ?? 1);
    return true;
  }
  if (key === "LW") {
    state.lineWidth = Number(val ?? 1);
    return true;
  }
  if (key === "LC") {
    state.lineCap = LINE_CAPS[Number(val ?? 0)] ?? "butt";
    return true;
  }
  if (key === "LJ") {
    state.lineJoin = LINE_JOINS[Number(val ?? 0)] ?? "miter";
    return true;
  }
  if (key === "ML") {
    state.miterLimit = Number(val ?? 10);
    return true;
  }
  if (key === "D" && Array.isArray(val)) {
    const dashArr = toNumberSequence(val[0]);
    state.dash = dashArr !== undefined && dashArr.length > 0 ? dashArr : undefined;
    state.dashOffset = Number(val[1] ?? 0);
    return true;
  }
  if (key === "Font" && Array.isArray(val) && typeof val[0] === "string") {
    return applyFont(val[0], Number(val[1] ?? 1));
  }
  if (key === "BM") {
    return val === "source-over" || val === "Normal";
  }
  if (key === "SMask") {
    return val === false || val === null;
  }
  return key === "RI" || key === "FL";
};

const buildTrimmedViewport = (
  pageWidth: number,
  pageHeight: number,
  inkBounds: BoundsPt | undefined,
  trimMargins: boolean,
  trimPaddingPt: number,
): ViewportRect => {
  if (!trimMargins || inkBounds === undefined) {
    return { left: 0, top: 0, width: pageWidth, height: pageHeight };
  }
  const left = Math.max(0, Math.floor(inkBounds.left - trimPaddingPt));
  const top = Math.max(0, Math.floor(inkBounds.top - trimPaddingPt));
  const right = Math.min(pageWidth, Math.ceil(inkBounds.right + trimPaddingPt));
  const bottom = Math.min(pageHeight, Math.ceil(inkBounds.bottom + trimPaddingPt));
  const width = right - left;
  const height = bottom - top;
  if (width <= 1 || height <= 1) {
    return { left: 0, top: 0, width: pageWidth, height: pageHeight };
  }
  return { left, top, width, height };
};

/**
 * Translates a PDF page's operator list into an inline fixed-layout EPUB 3 `<svg>`.
 * Returns `undefined` whenever any feature cannot be guaranteed 100% visually faithful,
 * signalling the caller to render that page through the raster pipeline instead.
 */
export const buildVectorPageSvg = ({
  opList,
  viewportTransform,
  pageWidth,
  pageHeight,
  resolveFont,
  fontRegistry,
  trimMargins,
  trimPaddingPt,
}: BuildVectorPageSvgInput): VectorPageSvgResult | undefined => {
  if (pageWidth <= 0 || pageHeight <= 0 || viewportTransform.length < 6) {
    return undefined;
  }

  const rootMatrix = toMatrix(viewportTransform);
  const stack: GraphicsState[] = [];
  let state = initialState(rootMatrix);
  let pendingClip: "nonzero" | "evenodd" | undefined;

  const defs: string[] = [];
  const body: string[] = [];
  const usedFontIds = new Set<string>();
  const imageRefs: VectorSvgImageRef[] = [];
  let clipCounter = 0;
  let pathOpCount = 0;
  let totalImageArea = 0;
  let inkBounds: BoundsPt | undefined;
  let estimatedChars = 0;

  // Coalesce consecutive identical-style fill-only paths (e.g. dotted hyperlink underlines).
  let batchAttrs: string | undefined;
  let batchD = "";

  const pushBody = (fragment: string): boolean => {
    body.push(fragment);
    estimatedChars += fragment.length;
    return estimatedChars <= MAX_SVG_MARKUP_CHARS;
  };

  const flushBatch = (): boolean => {
    if (batchAttrs === undefined) {
      return true;
    }
    const fragment = `<path${batchAttrs} d="${batchD}"/>`;
    batchAttrs = undefined;
    batchD = "";
    return pushBody(fragment);
  };

  const addClipPath = (d: string, rule: "nonzero" | "evenodd"): void => {
    clipCounter += 1;
    const id = `c${clipCounter}`;
    const ruleAttr = rule === "evenodd" ? ' clip-rule="evenodd"' : "";
    const parentAttr = state.clipId === undefined ? "" : ` clip-path="url(#${state.clipId})"`;
    const def = `<clipPath id="${id}"${parentAttr}><path${ruleAttr} d="${d}"/></clipPath>`;
    defs.push(def);
    estimatedChars += def.length;
    state.clipId = id;
  };

  const applyFont = (fontId: string, rawSize: number): boolean => {
    const fontObj = resolveFont(fontId);
    if (fontObj === undefined) {
      return false;
    }
    const spec = resolveFontSpec(fontId, fontObj, fontRegistry);
    if (spec === undefined) {
      return false;
    }
    if (rawSize < 0) {
      state.fontSize = -rawSize;
      state.fontDirection = -1;
    } else {
      state.fontSize = rawSize;
      state.fontDirection = 1;
    }
    state.font = spec;
    return true;
  };

  const emitShowText = (rawGlyphs: unknown): boolean => {
    if (!flushBatch()) {
      return false;
    }
    if (!Array.isArray(rawGlyphs) || state.font === undefined || state.fontSize === 0) {
      return true;
    }
    const font = state.font;
    const textHScale = state.textHScale * state.fontDirection;
    const widthAdvanceScale = state.fontSize * font.fontMatrix[0];

    let textM =
      state.textMatrix === undefined ? state.ctm : multiplyMatrix(state.ctm, state.textMatrix);
    textM = multiplyMatrix(textM, [1, 0, 0, 1, state.x, state.y + state.textRise]);
    textM = multiplyMatrix(textM, [textHScale, 0, 0, state.fontDirection > 0 ? -1 : 1, 0, 0]);

    const spans: { readonly x: number; readonly text: string }[] = [];
    let gx = 0;
    let curText = "";
    let curStartX = 0;
    let expectedNextX = 0;
    const driftLimit = Math.max(0.05, KERN_DRIFT_RATIO * state.fontSize);

    const flushSpan = (): void => {
      if (curText.length > 0) {
        spans.push({ x: curStartX, text: curText });
        curText = "";
      }
    };

    for (const item of rawGlyphs) {
      if (typeof item === "number") {
        gx += (-item * state.fontSize) / 1000;
        continue;
      }
      if (!isGlyphObject(item)) {
        continue;
      }
      if (item.accent !== null && item.accent !== undefined) {
        return false;
      }
      const spacing = (item.isSpace ? state.wordSpacing : 0) + state.charSpacing;
      const advance = item.width * widthAdvanceScale + spacing * state.fontDirection;
      const charAdvance = item.width * widthAdvanceScale + state.charSpacing * state.fontDirection;
      const visible = item.isInFont || font.missingFile;

      if (visible && !item.isSpace && item.fontChar.length > 0) {
        if (!hasOnlyValidXmlChars(item.fontChar)) {
          return false;
        }
        if (curText.length === 0) {
          curStartX = gx;
          curText = item.fontChar;
          expectedNextX = gx + charAdvance;
        } else if (Math.abs(gx - expectedNextX) > driftLimit) {
          flushSpan();
          curStartX = gx;
          curText = item.fontChar;
          expectedNextX = gx + charAdvance;
        } else {
          curText += item.fontChar;
          expectedNextX += charAdvance;
        }
      } else {
        flushSpan();
      }
      gx += advance;
    }
    flushSpan();

    state.x += gx * textHScale;

    if (spans.length === 0 || state.textRenderingMode === 3) {
      return true;
    }

    const doFill = state.textRenderingMode === 0 || state.textRenderingMode === 2;
    const doStroke = state.textRenderingMode === 1 || state.textRenderingMode === 2;
    const fillVisible = doFill && !isTransparentColor(state.fill) && state.fillAlpha > 0;
    const strokeVisible = doStroke && !isTransparentColor(state.stroke) && state.strokeAlpha > 0;
    if (!fillVisible && !strokeVisible) {
      return true;
    }

    if (font.embeddedFontId !== undefined) {
      usedFontIds.add(font.embeddedFontId);
    }

    // Update vector ink bounds from run start/end + font ascent/descent.
    const firstSpan = spans[0];
    if (firstSpan !== undefined) {
      const topY = -font.ascent * state.fontSize;
      const bottomY = -font.descent * state.fontSize;
      const p0 = applyMatrix(textM, firstSpan.x, topY);
      const p1 = applyMatrix(textM, gx, topY);
      const p2 = applyMatrix(textM, firstSpan.x, bottomY);
      const p3 = applyMatrix(textM, gx, bottomY);
      inkBounds = includePoint(inkBounds, p0[0], p0[1]);
      inkBounds = includePoint(inkBounds, p1[0], p1[1]);
      inkBounds = includePoint(inkBounds, p2[0], p2[1]);
      inkBounds = includePoint(inkBounds, p3[0], p3[1]);
    }

    const axisAligned =
      Math.abs(textM[1]) < 1e-4 &&
      Math.abs(textM[2]) < 1e-4 &&
      textM[0] > 0 &&
      textM[3] > 0 &&
      Math.abs(textM[0] - textM[3]) < 1e-3;

    let styleAttrs = ` font-family="${escapeXmlAttr(font.cssFamily)}"`;
    if (font.fontWeight !== undefined) {
      styleAttrs += ` font-weight="${font.fontWeight}"`;
    }
    if (font.fontStyle !== undefined) {
      styleAttrs += ` font-style="${font.fontStyle}"`;
    }
    if (fillVisible) {
      if (state.fill !== "#000000") {
        styleAttrs += ` fill="${escapeXmlAttr(state.fill)}"`;
      }
      if (state.fillAlpha < 1) {
        styleAttrs += ` fill-opacity="${fmt(state.fillAlpha)}"`;
      }
    } else {
      styleAttrs += ' fill="none"';
    }
    if (strokeVisible) {
      const strokeScale = axisAligned ? textM[0] : 1;
      const strokeWidth = Math.max(0.1, state.lineWidth * strokeScale);
      styleAttrs += ` stroke="${escapeXmlAttr(state.stroke)}" stroke-width="${fmt(strokeWidth)}"`;
      if (state.strokeAlpha < 1) {
        styleAttrs += ` stroke-opacity="${fmt(state.strokeAlpha)}"`;
      }
    }
    if (state.clipId !== undefined) {
      styleAttrs += ` clip-path="url(#${state.clipId})"`;
    }

    if (axisAligned) {
      const scale = textM[0];
      const effSize = state.fontSize * scale;
      const ls = state.charSpacing * state.fontDirection * scale;
      const lsAttr = Math.abs(ls) > 1e-3 ? ` letter-spacing="${fmt(ls)}"` : "";
      const yAttr = fmt(textM[5]);

      if (spans.length === 1 && firstSpan !== undefined) {
        const xAttr = fmt(textM[4] + firstSpan.x * scale);
        return pushBody(
          `<text x="${xAttr}" y="${yAttr}" font-size="${fmt(effSize)}"${styleAttrs}${lsAttr}>${escapeXmlText(firstSpan.text)}</text>`,
        );
      }
      const inner = spans
        .map(
          (span) =>
            `<tspan x="${fmt(textM[4] + span.x * scale)}">${escapeXmlText(span.text)}</tspan>`,
        )
        .join("");
      return pushBody(
        `<text y="${yAttr}" font-size="${fmt(effSize)}"${styleAttrs}${lsAttr}>${inner}</text>`,
      );
    }

    const transformAttr = formatMatrix(textM);
    const ls = state.charSpacing * state.fontDirection;
    const lsAttr = Math.abs(ls) > 1e-3 ? ` letter-spacing="${fmt(ls)}"` : "";
    if (spans.length === 1 && firstSpan !== undefined) {
      return pushBody(
        `<text transform="${transformAttr}" x="${fmt(firstSpan.x)}" y="0" font-size="${fmt(state.fontSize)}"${styleAttrs}${lsAttr}>${escapeXmlText(firstSpan.text)}</text>`,
      );
    }
    const inner = spans
      .map((span) => `<tspan x="${fmt(span.x)}">${escapeXmlText(span.text)}</tspan>`)
      .join("");
    return pushBody(
      `<text transform="${transformAttr}" y="0" font-size="${fmt(state.fontSize)}"${styleAttrs}${lsAttr}>${inner}</text>`,
    );
  };

  const emitImage = (objId: string | undefined, inlineData: unknown): boolean => {
    if (!flushBatch()) {
      return false;
    }
    if (imageRefs.length >= MAX_INLINE_IMAGES_PER_PAGE) {
      return false;
    }
    const imgM = multiplyMatrix(state.ctm, IMAGE_UNIT_FLIP);
    const p0 = applyMatrix(imgM, 0, 0);
    const p1 = applyMatrix(imgM, 1, 0);
    const p2 = applyMatrix(imgM, 0, 1);
    const p3 = applyMatrix(imgM, 1, 1);
    const left = Math.min(p0[0], p1[0], p2[0], p3[0]);
    const top = Math.min(p0[1], p1[1], p2[1], p3[1]);
    const right = Math.max(p0[0], p1[0], p2[0], p3[0]);
    const bottom = Math.max(p0[1], p1[1], p2[1], p3[1]);
    const area = Math.max(0, right - left) * Math.max(0, bottom - top);
    totalImageArea += area;
    if (totalImageArea >= pageWidth * pageHeight * MAX_IMAGE_AREA_COVERAGE) {
      return false;
    }

    const placeholder = `__SVG_IMG_${imageRefs.length}__`;
    imageRefs.push({ placeholder, objId, inlineData });
    inkBounds = includeRect(inkBounds, left, top, right, bottom);

    const alphaAttr = state.fillAlpha < 1 ? ` opacity="${fmt(state.fillAlpha)}"` : "";
    const clipAttr = state.clipId === undefined ? "" : ` clip-path="url(#${state.clipId})"`;
    const axisAligned =
      Math.abs(imgM[1]) < 1e-4 && Math.abs(imgM[2]) < 1e-4 && imgM[0] > 0 && imgM[3] > 0;
    if (axisAligned) {
      return pushBody(
        `<image x="${fmt(imgM[4])}" y="${fmt(imgM[5])}" width="${fmt(imgM[0])}" height="${fmt(imgM[3])}" preserveAspectRatio="none"${alphaAttr}${clipAttr} href="${placeholder}"/>`,
      );
    }
    return pushBody(
      `<image x="0" y="0" width="1" height="1" preserveAspectRatio="none" transform="${formatMatrix(imgM)}"${alphaAttr}${clipAttr} href="${placeholder}"/>`,
    );
  };

  const applyFormXObjectBegin = (argList: readonly unknown[]): boolean => {
    stack.push(cloneState(state));
    const mat = toNumberSequence(argList[0]);
    if (mat !== undefined && mat.length >= 6) {
      state.ctm = multiplyMatrix(state.ctm, toMatrix(mat));
    }
    const bbox = toNumberSequence(argList[1]);
    if (bbox === undefined || bbox.length < 4) {
      return true;
    }
    const [x0, y0, x1, y1] = [bbox[0] ?? 0, bbox[1] ?? 0, bbox[2] ?? 0, bbox[3] ?? 0];
    const p0 = applyMatrix(state.ctm, x0, y0);
    const p1 = applyMatrix(state.ctm, x1, y0);
    const p2 = applyMatrix(state.ctm, x1, y1);
    const p3 = applyMatrix(state.ctm, x0, y1);
    const rectBounds: BoundsPt = {
      left: Math.min(p0[0], p1[0], p2[0], p3[0]),
      top: Math.min(p0[1], p1[1], p2[1], p3[1]),
      right: Math.max(p0[0], p1[0], p2[0], p3[0]),
      bottom: Math.max(p0[1], p1[1], p2[1], p3[1]),
    };
    if (state.clipId === undefined && isFullPageRectClip(rectBounds, pageWidth, pageHeight, 4)) {
      return true;
    }
    if (!flushBatch()) {
      return false;
    }
    const d = `M${fmt(p0[0])} ${fmt(p0[1])}L${fmt(p1[0])} ${fmt(p1[1])}L${fmt(p2[0])} ${fmt(p2[1])}L${fmt(p3[0])} ${fmt(p3[1])}Z`;
    addClipPath(d, "nonzero");
    return true;
  };

  const applyConstructPath = (argList: readonly unknown[]): boolean => {
    const paintOp = Number(argList[0] ?? OPS.endPath);
    const pathDataContainer = argList[1];
    const rawOps = Array.isArray(pathDataContainer)
      ? toNumberSequence(pathDataContainer[0])
      : undefined;
    if (rawOps === undefined || rawOps.length === 0) {
      pendingClip = undefined;
      return true;
    }
    pathOpCount += 1;
    if (pathOpCount > MAX_VECTOR_PATH_OPS) {
      return false;
    }

    const serialised = serialiseDrawOps(rawOps, state.ctm);
    if (serialised === undefined || serialised.d === "") {
      return false;
    }
    const finalD =
      isClosePaintOp(paintOp) && !serialised.d.endsWith("Z") ? `${serialised.d}Z` : serialised.d;

    const doFill = isFillPaintOp(paintOp) && !isTransparentColor(state.fill) && state.fillAlpha > 0;
    const doStroke =
      isStrokePaintOp(paintOp) && !isTransparentColor(state.stroke) && state.strokeAlpha > 0;

    if (doFill || doStroke) {
      const strokeScale = Math.hypot(state.ctm[0], state.ctm[1]);
      const attrs = buildPathAttrs(state, paintOp, doFill, doStroke, strokeScale);
      if (doFill && !doStroke) {
        if (batchAttrs === attrs) {
          batchD += finalD;
          if (estimatedChars + batchD.length > MAX_SVG_MARKUP_CHARS) {
            return false;
          }
        } else {
          if (!flushBatch()) {
            return false;
          }
          batchAttrs = attrs;
          batchD = finalD;
        }
      } else if (!flushBatch() || !pushBody(`<path${attrs} d="${finalD}"/>`)) {
        return false;
      }

      if (serialised.bounds !== undefined) {
        const pad = doStroke ? (state.lineWidth * strokeScale) / 2 : 0;
        inkBounds = includeRect(
          inkBounds,
          serialised.bounds.left - pad,
          serialised.bounds.top - pad,
          serialised.bounds.right + pad,
          serialised.bounds.bottom + pad,
        );
      }
    }

    if (pendingClip !== undefined) {
      const rule = pendingClip;
      pendingClip = undefined;
      const skipClip =
        state.clipId === undefined &&
        isFullPageRectClip(serialised.bounds, pageWidth, pageHeight, rawOps.length);
      if (!skipClip) {
        if (!flushBatch()) {
          return false;
        }
        addClipPath(finalD, rule);
      }
    }
    return true;
  };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    const argList: readonly unknown[] = Array.isArray(args) ? args : [];

    switch (fn) {
      case OPS.dependency:
      case OPS.markPoint:
      case OPS.markPointProps:
      case OPS.beginMarkedContent:
      case OPS.beginMarkedContentProps:
      case OPS.endMarkedContent:
      case OPS.beginCompat:
      case OPS.endCompat:
      case OPS.setRenderingIntent:
      case OPS.setFlatness:
        break;

      case OPS.save:
        stack.push(cloneState(state));
        break;

      case OPS.restore:
        pendingClip = undefined;
        state = stack.pop() ?? initialState(rootMatrix);
        break;

      case OPS.transform: {
        const m = toNumberSequence(argList);
        if (m === undefined || m.length < 6) {
          return undefined;
        }
        state.ctm = multiplyMatrix(state.ctm, toMatrix(m));
        break;
      }

      case OPS.paintFormXObjectBegin:
        if (!applyFormXObjectBegin(argList)) {
          return undefined;
        }
        break;

      case OPS.paintFormXObjectEnd:
        pendingClip = undefined;
        state = stack.pop() ?? initialState(rootMatrix);
        break;

      case OPS.setFillRGBColor:
        if (typeof argList[0] !== "string") {
          return undefined;
        }
        state.fill = argList[0];
        break;

      case OPS.setStrokeRGBColor:
        if (typeof argList[0] !== "string") {
          return undefined;
        }
        state.stroke = argList[0];
        break;

      case OPS.setFillGray:
        state.fill = grayToHex(Number(argList[0] ?? 0));
        break;

      case OPS.setStrokeGray:
        state.stroke = grayToHex(Number(argList[0] ?? 0));
        break;

      case OPS.setFillTransparent:
        state.fill = "none";
        break;

      case OPS.setStrokeTransparent:
        state.stroke = "none";
        break;

      case OPS.setLineWidth:
        state.lineWidth = Number(argList[0] ?? 1);
        break;

      case OPS.setLineCap:
        state.lineCap = LINE_CAPS[Number(argList[0] ?? 0)] ?? "butt";
        break;

      case OPS.setLineJoin:
        state.lineJoin = LINE_JOINS[Number(argList[0] ?? 0)] ?? "miter";
        break;

      case OPS.setMiterLimit:
        state.miterLimit = Number(argList[0] ?? 10);
        break;

      case OPS.setDash: {
        const dashArr = toNumberSequence(argList[0]);
        state.dash = dashArr !== undefined && dashArr.length > 0 ? dashArr : undefined;
        state.dashOffset = Number(argList[1] ?? 0);
        break;
      }

      case OPS.setGState: {
        const entries = argList[0];
        if (!Array.isArray(entries)) {
          return undefined;
        }
        for (const entry of entries) {
          if (!applyGStateEntry(state, entry, applyFont)) {
            return undefined;
          }
        }
        break;
      }

      case OPS.clip:
        pendingClip = "nonzero";
        break;

      case OPS.eoClip:
        pendingClip = "evenodd";
        break;

      case OPS.constructPath:
        if (!applyConstructPath(argList)) {
          return undefined;
        }
        break;

      case OPS.beginText:
        state.textMatrix = undefined;
        state.x = 0;
        state.y = 0;
        state.lineX = 0;
        state.lineY = 0;
        break;

      case OPS.endText:
        break;

      case OPS.setCharSpacing:
        state.charSpacing = Number(argList[0] ?? 0);
        break;

      case OPS.setWordSpacing:
        state.wordSpacing = Number(argList[0] ?? 0);
        break;

      case OPS.setHScale:
        state.textHScale = Number(argList[0] ?? 100) / 100;
        break;

      case OPS.setLeading:
        state.leading = -Number(argList[0] ?? 0);
        break;

      case OPS.setTextRise:
        state.textRise = Number(argList[0] ?? 0);
        break;

      case OPS.setTextRenderingMode: {
        const mode = Number(argList[0] ?? 0);
        if (mode < 0 || mode > 3) {
          return undefined;
        }
        state.textRenderingMode = mode;
        break;
      }

      case OPS.setFont: {
        if (typeof argList[0] !== "string" || !applyFont(argList[0], Number(argList[1] ?? 1))) {
          return undefined;
        }
        break;
      }

      case OPS.setTextMatrix: {
        const m = toNumberSequence(argList[0]) ?? toNumberSequence(argList);
        if (m === undefined || m.length < 6) {
          return undefined;
        }
        state.textMatrix = toMatrix(m);
        state.x = 0;
        state.y = 0;
        state.lineX = 0;
        state.lineY = 0;
        break;
      }

      case OPS.moveText: {
        const tx = Number(argList[0] ?? 0);
        const ty = Number(argList[1] ?? 0);
        state.lineX += tx;
        state.lineY += ty;
        state.x = state.lineX;
        state.y = state.lineY;
        break;
      }

      case OPS.setLeadingMoveText: {
        const tx = Number(argList[0] ?? 0);
        const ty = Number(argList[1] ?? 0);
        // Matches PDF.js: setLeading(-ty) sets leading = -(-ty) = ty.
        state.leading = ty;
        state.lineX += tx;
        state.lineY += ty;
        state.x = state.lineX;
        state.y = state.lineY;
        break;
      }

      case OPS.nextLine:
        state.lineY += state.leading;
        state.x = state.lineX;
        state.y = state.lineY;
        break;

      case OPS.showText:
      case OPS.showSpacedText:
        if (!emitShowText(argList[0])) {
          return undefined;
        }
        break;

      case OPS.nextLineShowText:
        state.lineY += state.leading;
        state.x = state.lineX;
        state.y = state.lineY;
        if (!emitShowText(argList[0])) {
          return undefined;
        }
        break;

      case OPS.nextLineSetSpacingShowText:
        state.wordSpacing = Number(argList[0] ?? 0);
        state.charSpacing = Number(argList[1] ?? 0);
        state.lineY += state.leading;
        state.x = state.lineX;
        state.y = state.lineY;
        if (!emitShowText(argList[2])) {
          return undefined;
        }
        break;

      case OPS.paintImageXObject:
        if (typeof argList[0] !== "string" || !emitImage(argList[0], undefined)) {
          return undefined;
        }
        break;

      case OPS.paintInlineImageXObject:
        if (argList[0] === undefined || !emitImage(undefined, argList[0])) {
          return undefined;
        }
        break;

      default:
        return undefined;
    }

    if (estimatedChars > MAX_SVG_MARKUP_CHARS) {
      return undefined;
    }
  }

  if (!flushBatch()) {
    return undefined;
  }

  const viewport = buildTrimmedViewport(
    pageWidth,
    pageHeight,
    inkBounds,
    trimMargins,
    trimPaddingPt,
  );

  if (body.length === 0) {
    return {
      svgMarkup: undefined,
      viewport,
      usedFontIds: [],
      imageRefs: [],
    };
  }

  const defsBlock = defs.length > 0 ? `<defs>${defs.join("")}</defs>` : "";
  const svgMarkup = `<svg class="page-vector" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(viewport.left)} ${fmt(viewport.top)} ${fmt(viewport.width)} ${fmt(viewport.height)}">${defsBlock}${body.join("")}</svg>`;

  return {
    svgMarkup,
    viewport,
    usedFontIds: [...usedFontIds],
    imageRefs,
  };
};
