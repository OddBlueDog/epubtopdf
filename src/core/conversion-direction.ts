/**
 * Top-level conversion direction: the two symmetric pipelines the app supports.
 */
export type ConversionDirection = "epub-to-pdf" | "pdf-to-epub";

export type DirectionDescriptor = {
  readonly label: string;
  readonly shortLabel: string;
  readonly inputFormat: "EPUB" | "PDF";
  readonly outputFormat: "PDF" | "EPUB";
  readonly outputMimeType: string;
  readonly description: string;
};

export const CONVERSION_DIRECTIONS = {
  "epub-to-pdf": {
    label: "EPUB → PDF",
    shortLabel: "EPUB to PDF",
    inputFormat: "EPUB",
    outputFormat: "PDF",
    outputMimeType: "application/pdf",
    description: "Turn e-books into print-ready PDFs",
  },
  "pdf-to-epub": {
    label: "PDF → EPUB",
    shortLabel: "PDF to EPUB",
    inputFormat: "PDF",
    outputFormat: "EPUB",
    outputMimeType: "application/epub+zip",
    description: "Turn PDFs into faithful EPUB 3 books",
  },
} as const satisfies Record<ConversionDirection, DirectionDescriptor>;

export const parseDirection = (value: unknown): ConversionDirection =>
  value === "pdf-to-epub" ? "pdf-to-epub" : "epub-to-pdf";
