import type { ConversionProgress } from "@/core/convert";
import { ConversionError } from "@/core/errors";
import type { PdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import type { ConversionSettings } from "@/core/settings";
import type {
  PdfToEpubConvertRequest,
  PdfToEpubWorkerResponse,
} from "@/worker/pdf-to-epub-protocol";
import type { ConvertRequest, WorkerResponse } from "@/worker/protocol";

export type WorkerResult = {
  readonly output: Blob;
  readonly title: string | undefined;
  readonly authors: readonly string[];
};

export type ConversionTask = {
  readonly result: Promise<WorkerResult>;
  readonly cancel: () => void;
};

/**
 * Equivalent of `Promise.withResolvers`, which is missing in Safari < 17.4, Firefox < 121 and
 * Chrome < 119. Calling it there throws inside a React effect and unmounts the whole app.
 */
const createDeferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/**
 * Runs one EPUB-to-PDF conversion in a dedicated worker. The worker is terminated when the task
 * settles or is cancelled, which frees all of its memory immediately.
 */
export const convertEpubInWorker = (
  file: File,
  settings: ConversionSettings,
  onProgress: (progress: ConversionProgress) => void,
): ConversionTask => {
  const worker = new Worker(new URL("../../../worker/convert.worker.ts", import.meta.url), {
    type: "module",
    name: `epub-to-pdf:${file.name}`,
  });
  const { promise, resolve, reject } = createDeferred<WorkerResult>();

  worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
    const message = event.data;
    switch (message.type) {
      case "progress":
        onProgress({ stage: message.stage, fraction: message.fraction });
        break;
      case "done":
        resolve({
          output: new Blob([message.pdf], { type: "application/pdf" }),
          title: message.title,
          authors: message.authors,
        });
        break;
      case "error":
        reject(new ConversionError(message.code, message.message));
        break;
    }
  });
  worker.addEventListener("error", (event) => {
    reject(new ConversionError("render-failed", event.message || "The conversion worker crashed."));
  });

  const start = async (): Promise<void> => {
    try {
      const epub = await file.arrayBuffer();
      const request: ConvertRequest = { type: "convert", fileName: file.name, epub, settings };
      worker.postMessage(request, [epub]);
    } catch (error) {
      reject(
        new ConversionError("invalid-archive", "The file could not be read.", { cause: error }),
      );
    }
  };
  void start();

  const result = promise.finally(() => {
    worker.terminate();
  });

  return {
    result,
    cancel: () => {
      worker.terminate();
      reject(new ConversionError("cancelled", "Conversion cancelled."));
    },
  };
};

/**
 * Runs one PDF-to-EPUB conversion in a dedicated worker. Terminates on completion or cancellation
 * so PDF.js canvases, fonts and buffers are released immediately.
 */
export const convertPdfInWorker = (
  file: File,
  settings: PdfToEpubSettings,
  onProgress: (progress: ConversionProgress) => void,
): ConversionTask => {
  const worker = new Worker(new URL("../../../worker/pdf-to-epub.worker.ts", import.meta.url), {
    type: "module",
    name: `pdf-to-epub:${file.name}`,
  });
  const { promise, resolve, reject } = createDeferred<WorkerResult>();

  worker.addEventListener("message", (event: MessageEvent<PdfToEpubWorkerResponse>) => {
    const message = event.data;
    switch (message.type) {
      case "progress":
        onProgress({ stage: message.stage, fraction: message.fraction });
        break;
      case "done":
        resolve({
          output: new Blob([message.epub], { type: "application/epub+zip" }),
          title: message.title,
          authors: message.authors,
        });
        break;
      case "error":
        reject(new ConversionError(message.code, message.message));
        break;
    }
  });
  worker.addEventListener("error", (event) => {
    reject(new ConversionError("render-failed", event.message || "The conversion worker crashed."));
  });

  const start = async (): Promise<void> => {
    try {
      const pdf = await file.arrayBuffer();
      const request: PdfToEpubConvertRequest = {
        type: "convert-pdf",
        fileName: file.name,
        pdf,
        settings,
      };
      worker.postMessage(request, [pdf]);
    } catch (error) {
      reject(new ConversionError("invalid-pdf", "The file could not be read.", { cause: error }));
    }
  };
  void start();

  const result = promise.finally(() => {
    worker.terminate();
  });

  return {
    result,
    cancel: () => {
      worker.terminate();
      reject(new ConversionError("cancelled", "Conversion cancelled."));
    },
  };
};
