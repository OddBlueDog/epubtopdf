/**
 * Pure, renderer-agnostic intermediate representation of an extracted PDF document.
 * All coordinates are expressed in top-left-origin PDF viewport points (72 pt = 1 in),
 * making downstream layout analysis, overlay projection and EPUB generation simple and testable.
 */

export type PdfGenericFont = "serif" | "sans-serif" | "monospace";

export type PdfTextItem = {
  readonly text: string;
  /** Left edge in viewport points (0 = left edge of page). */
  readonly x: number;
  /** Top edge of the glyph box in viewport points (0 = top edge of page). */
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly fontFamily: PdfGenericFont;
  readonly bold: boolean;
  readonly italic: boolean;
  /** CSS hex colour when non-black (e.g. `#334ccc`); `undefined` for default black. */
  readonly color: string | undefined;
  /** Rotation in radians clockwise from horizontal (0 for normal horizontal text). */
  readonly angleRad: number;
  readonly hasEol: boolean;
};

export type PdfLinkTarget =
  | { readonly kind: "external"; readonly url: string }
  | { readonly kind: "page"; readonly pageIndex: number };

export type PdfLink = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly target: PdfLinkTarget;
};

export type EncodedImageMediaType = "image/jpeg" | "image/png";

export type PdfFontMediaType = "font/ttf" | "font/otf";

export type PdfEmbeddedFont = {
  /** Stable CSS font-family & file stem (e.g. `pdf-f1`). */
  readonly id: string;
  readonly mediaType: PdfFontMediaType;
  readonly bytes: Uint8Array;
};

export type PlacedSvgImage = {
  /** Placeholder token inside `svgMarkup` replaced with the deduplicated EPUB image href. */
  readonly placeholder: string;
  readonly image: EncodedImage;
};

export type EncodedImage = {
  readonly bytes: Uint8Array;
  readonly mediaType: EncodedImageMediaType;
  readonly width: number;
  readonly height: number;
};

export type PdfEmbeddedImage = {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly image: EncodedImage;
};

export type ViewportRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type PlacedPageImage = {
  readonly image: EncodedImage;
  /**
   * Placement of `image` inside the page's `viewport` (in viewport-local PDF points), or
   * `undefined` when `image` covers the full `viewport` (`width:100%;height:100%`).
   */
  readonly placement: ViewportRect | undefined;
};

export type PdfRenderedPage = {
  /**
   * One or more encoded page/ink-band images to composite on the white page.
   * Empty when a page is rendered as vector SVG or is a blank white page storing 0 bytes.
   */
  readonly images: readonly PlacedPageImage[];
  /** Inline fixed-layout `<svg>` markup when the page was translated directly from PDF vectors. */
  readonly svgMarkup?: string | undefined;
  /** Embedded raster figures referenced by placeholders inside `svgMarkup`. */
  readonly svgImages?: readonly PlacedSvgImage[] | undefined;
  /** Embedded font ids from `PdfDocument.fonts` referenced by `svgMarkup`. */
  readonly usedFontIds?: readonly string[] | undefined;
  /** Visible viewport region of the page in uncropped PDF points. */
  readonly viewport: ViewportRect;
};

export type PdfPage = {
  /** Zero-based page index. */
  readonly index: number;
  /** Full uncropped page width in viewport points. */
  readonly width: number;
  /** Full uncropped page height in viewport points. */
  readonly height: number;
  readonly textItems: readonly PdfTextItem[];
  readonly links: readonly PdfLink[];
  readonly embeddedImages: readonly PdfEmbeddedImage[];
  readonly rendered: PdfRenderedPage | undefined;
};

export type PdfOutlineNode = {
  readonly title: string;
  /** Zero-based destination page index, or `undefined` if unresolved. */
  readonly pageIndex: number | undefined;
  readonly children: readonly PdfOutlineNode[];
};

export type PdfMetadata = {
  readonly title: string | undefined;
  readonly authors: readonly string[];
  readonly language: string | undefined;
  readonly subject: string | undefined;
  readonly creator: string | undefined;
};

export type PdfDocument = {
  readonly metadata: PdfMetadata;
  readonly outline: readonly PdfOutlineNode[];
  readonly pageLabels: readonly string[] | undefined;
  readonly pages: readonly PdfPage[];
  /** Embedded OpenType/TrueType fonts extracted for vector fixed-layout pages. */
  readonly fonts?: readonly PdfEmbeddedFont[] | undefined;
};
