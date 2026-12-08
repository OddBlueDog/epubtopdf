/**
 * Modular conversion adapters: each brick plugs a specific pipeline (file filter, settings key,
 * and worker runner) into the shared format-agnostic queue hook.
 */
import type { ConversionDirection } from "@/core/conversion-direction";
import type { ConversionProgress } from "@/core/convert";
import type { PdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import { pdfToEpubSettingsKey } from "@/core/pdf-to-epub-settings";
import type { ConversionSettings } from "@/core/settings";
import { settingsKey } from "@/core/settings";
import type { ConversionTask } from "@/features/converter/lib/convert-in-worker";
import {
  convertEpubInWorker,
  convertPdfInWorker,
} from "@/features/converter/lib/convert-in-worker";
import { isEpubFile, isPdfFile } from "@/features/converter/lib/files";

export type ConversionAdapter<S> = {
  readonly direction: ConversionDirection;
  readonly isAcceptedFile: (file: File) => boolean;
  readonly settingsKey: (settings: S) => string;
  readonly runInWorker: (
    file: File,
    settings: S,
    onProgress: (progress: ConversionProgress) => void,
  ) => ConversionTask;
};

export const EPUB_TO_PDF_ADAPTER: ConversionAdapter<ConversionSettings> = {
  direction: "epub-to-pdf",
  isAcceptedFile: isEpubFile,
  settingsKey,
  runInWorker: convertEpubInWorker,
};

export const PDF_TO_EPUB_ADAPTER: ConversionAdapter<PdfToEpubSettings> = {
  direction: "pdf-to-epub",
  isAcceptedFile: isPdfFile,
  settingsKey: pdfToEpubSettingsKey,
  runInWorker: convertPdfInWorker,
};
