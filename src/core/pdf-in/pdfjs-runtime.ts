/**
 * Isolated runtime adapter over `pdfjs-dist` (legacy ESM build).
 *
 * Registers the PDF.js worker handler in-process so PDF parsing works identically inside our
 * dedicated conversion Web Worker (without spawning nested workers or violating strict CSP)
 * and inside Node.js for tests. Also supplies OffscreenCanvas & filter factories when running
 * in a browser worker where `document` is absent.
 */
import type { PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { getDocument, OPS, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";

import { WorkerFilterFactory } from "@/core/pdf-in/worker-filter-factory";

export { OPS };

let workerRegistered = false;

const ensurePdfWorkerHandler = (): void => {
  if (workerRegistered) {
    return;
  }
  if (Reflect.get(globalThis, "pdfjsWorker") === undefined) {
    Reflect.set(globalThis, "pdfjsWorker", { WorkerMessageHandler });
  }
  workerRegistered = true;
};

type CanvasAndContext = {
  canvas: OffscreenCanvas | null;
  context: OffscreenCanvasRenderingContext2D | null;
};

/** Canvas factory for browser Web Workers (where `document` does not exist). */
class WorkerOffscreenCanvasFactory {
  public create(width: number, height: number): CanvasAndContext {
    if (width <= 0 || height <= 0) {
      throw new Error("Invalid canvas size");
    }
    const canvas = new OffscreenCanvas(width, height);
    return {
      canvas,
      context: canvas.getContext("2d", { willReadFrequently: true }),
    };
  }

  public reset(pair: CanvasAndContext, width: number, height: number): void {
    if (pair.canvas === null || width <= 0 || height <= 0) {
      return;
    }
    pair.canvas.width = width;
    pair.canvas.height = height;
  }

  public destroy(pair: CanvasAndContext): void {
    if (pair.canvas !== null) {
      pair.canvas.width = 0;
      pair.canvas.height = 0;
    }
    pair.canvas = null;
    pair.context = null;
  }

  public getNoAlphaContext(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D | null {
    return canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  }
}

const isBrowserWorker = (): boolean =>
  typeof document === "undefined" && typeof OffscreenCanvas !== "undefined";

/** Opens a PDF byte buffer with CSP-safe, local-only PDF.js options. */
export const openPdfDocument = (bytes: Uint8Array): PDFDocumentLoadingTask => {
  ensurePdfWorkerHandler();

  // Pass a copy so PDF.js cannot detach a caller-owned buffer.
  const baseParams: Record<string, unknown> = {
    data: new Uint8Array(bytes),
    useWasm: false,
    useWorkerFetch: false,
    verbosity: VerbosityLevel.ERRORS,
  };

  if (isBrowserWorker()) {
    const workerFonts: unknown = Reflect.get(globalThis, "fonts");
    baseParams["CanvasFactory"] = WorkerOffscreenCanvasFactory;
    baseParams["FilterFactory"] = WorkerFilterFactory;
    if (workerFonts === undefined) {
      baseParams["disableFontFace"] = true;
    } else {
      // Allows PDF.js FontLoader to load embedded PDF fonts natively via `self.fonts`.
      baseParams["ownerDocument"] = { fonts: workerFonts };
      baseParams["disableFontFace"] = false;
      baseParams["useSystemFonts"] = true;
    }
  } else if (typeof document === "undefined") {
    // Node.js test environment: PDF.js's built-in NodeCanvasFactory handles rendering.
    baseParams["disableFontFace"] = true;
  }

  return getDocument(baseParams);
};
