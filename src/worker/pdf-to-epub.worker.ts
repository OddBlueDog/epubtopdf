/// <reference lib="webworker" />
/**
 * Dedicated PDF-to-EPUB conversion worker: one instance per job, terminated afterwards
 * so PDF.js canvases, fonts and page buffers are released and jobs cancel instantaneously.
 */
import type { ConversionProgress, ConversionStage } from "@/core/convert";
import { convertPdfToEpub } from "@/core/convert-pdf-to-epub";
import { describeError } from "@/core/errors";
import { parsePdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import type {
  PdfToEpubConvertRequest,
  PdfToEpubWorkerResponse,
} from "@/worker/pdf-to-epub-protocol";

declare const self: DedicatedWorkerGlobalScope;

const post = (message: PdfToEpubWorkerResponse, transfer: Transferable[] = []): void => {
  self.postMessage(message, transfer);
};

const isPdfConvertRequest = (data: unknown): data is PdfToEpubConvertRequest =>
  typeof data === "object" &&
  data !== null &&
  Reflect.get(data, "type") === "convert-pdf" &&
  Reflect.get(data, "pdf") instanceof ArrayBuffer &&
  typeof Reflect.get(data, "fileName") === "string";

const PROGRESS_STEP = 0.01;
let lastReported: { stage: ConversionStage; fraction: number } | undefined;

const reportProgress = ({ stage, fraction }: ConversionProgress): void => {
  if (lastReported?.stage === stage && fraction - lastReported.fraction < PROGRESS_STEP) {
    return;
  }
  lastReported = { stage, fraction };
  post({ type: "progress", stage, fraction });
};

const handle = async (request: PdfToEpubConvertRequest): Promise<void> => {
  try {
    const result = await convertPdfToEpub({
      pdf: new Uint8Array(request.pdf),
      fileName: request.fileName,
      settings: parsePdfToEpubSettings(request.settings),
      // The worker exclusively owns the transferred ArrayBuffer, so PDF.js can skip cloning it.
      transferOwnership: true,
      onProgress: reportProgress,
    });
    const epub = result.epub.buffer;
    post({ type: "done", epub, title: result.title, authors: result.authors }, [epub]);
  } catch (error) {
    post({ type: "error", ...describeError(error) });
  }
};

self.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (isPdfConvertRequest(event.data)) {
    void handle(event.data);
  }
});
