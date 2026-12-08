import type { ConversionDirection } from "@/core/conversion-direction";
import type { ConversionStage } from "@/core/convert";
import type { ConversionErrorCode } from "@/core/errors";

export type JobId = string;

export type JobStatus<S = unknown> =
  | { readonly kind: "queued"; readonly settings: S }
  | {
      readonly kind: "converting";
      readonly settings: S;
      readonly stage: ConversionStage;
      readonly progress: number;
    }
  | {
      readonly kind: "done";
      readonly output: Blob;
      /** Fingerprint of the settings used, to flag results that are out of date. */
      readonly settingsKey: string;
      readonly title: string | undefined;
      readonly authors: readonly string[];
      readonly durationMs: number;
    }
  | {
      readonly kind: "failed";
      readonly code: ConversionErrorCode;
      readonly message: string;
    };

export type ConversionJob<S = unknown> = {
  readonly id: JobId;
  readonly direction: ConversionDirection;
  readonly file: File;
  readonly selected: boolean;
  readonly status: JobStatus<S>;
};

export type CompletedJob<S = unknown> = ConversionJob<S> & {
  readonly status: Extract<JobStatus<S>, { kind: "done" }>;
};

export const isCompleted = <S>(job: ConversionJob<S>): job is CompletedJob<S> =>
  job.status.kind === "done";

export const isActive = <S>(job: ConversionJob<S>): boolean =>
  job.status.kind === "queued" || job.status.kind === "converting";

export const STAGE_LABELS_BY_DIRECTION: Readonly<
  Record<ConversionDirection, Readonly<Record<ConversionStage, string>>>
> = {
  "epub-to-pdf": {
    reading: "Reading archive",
    parsing: "Parsing chapters",
    images: "Optimising images",
    rendering: "Typesetting PDF",
  },
  "pdf-to-epub": {
    reading: "Reading PDF",
    parsing: "Extracting pages & layout",
    images: "Preparing pages & figures",
    rendering: "Packaging EPUB 3",
  },
};

/** Failures that converting again cannot fix. */
export const isPermanentFailure = <S>(status: JobStatus<S>): boolean =>
  status.kind === "failed" &&
  (status.code === "drm-protected" ||
    status.code === "invalid-archive" ||
    status.code === "password-protected" ||
    status.code === "invalid-pdf");
