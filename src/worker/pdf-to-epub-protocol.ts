/** Message contract between the UI thread and the PDF-to-EPUB conversion worker. */
import type { ConversionStage } from "@/core/convert";
import type { ConversionErrorCode } from "@/core/errors";
import type { PdfToEpubSettings } from "@/core/pdf-to-epub-settings";

export type PdfToEpubConvertRequest = {
  readonly type: "convert-pdf";
  readonly fileName: string;
  /** Transferred, not copied. */
  readonly pdf: ArrayBuffer;
  readonly settings: PdfToEpubSettings;
};

export type PdfToEpubWorkerResponse =
  | { readonly type: "progress"; readonly stage: ConversionStage; readonly fraction: number }
  | {
      readonly type: "done";
      /** Transferred, not copied. */
      readonly epub: ArrayBuffer;
      readonly title: string | undefined;
      readonly authors: readonly string[];
    }
  | { readonly type: "error"; readonly code: ConversionErrorCode; readonly message: string };
