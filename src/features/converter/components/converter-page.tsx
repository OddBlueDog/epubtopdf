import { InfoIcon, ShieldCheckIcon } from "lucide-react";
import { useCallback, useState } from "react";

import type { ConversionDirection } from "@/core/conversion-direction";
import { CONVERSION_DIRECTIONS } from "@/core/conversion-direction";
import { parsePdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import { parseSettings } from "@/core/settings";
import { DirectionSwitcher } from "@/features/converter/components/direction-switcher";
import { FileDropZone } from "@/features/converter/components/file-drop-zone";
import { JobListItem } from "@/features/converter/components/job-list-item";
import { JobListToolbar } from "@/features/converter/components/job-list-toolbar";
import { PdfToEpubSettingsPanel } from "@/features/converter/components/settings/pdf-to-epub-settings-panel";
import { SettingsPanel } from "@/features/converter/components/settings/settings-panel";
import { useConversionQueue } from "@/features/converter/hooks/use-conversion-queue";
import { EPUB_TO_PDF_ADAPTER, PDF_TO_EPUB_ADAPTER } from "@/features/converter/lib/adapters";
import { isFileForDirection } from "@/features/converter/lib/files";
import type { ConversionJob } from "@/features/converter/model/job";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";

const EPUB_SETTINGS_STORAGE_KEY = "epubtopdf:settings";
const PDF_SETTINGS_STORAGE_KEY = "epubtopdf:pdf-to-epub-settings";

const HERO_COPY: Readonly<
  Record<ConversionDirection, { readonly heading: string; readonly body: string }>
> = {
  "epub-to-pdf": {
    heading: "Turn e-books into beautiful PDFs",
    body: "Drop in one or many EPUB files, tune the layout, and download print-ready PDFs with a linked table of contents and bookmarks.",
  },
  "pdf-to-epub": {
    heading: "Turn PDFs into faithful EPUBs",
    body: "Drop in one or many PDF files, preserve the exact original page look or customise reflowable typography, and download standards-compliant EPUB 3 books.",
  },
};

type ConverterPageProps = {
  readonly direction: ConversionDirection;
  readonly onDirectionChange: (direction: ConversionDirection) => void;
};

const oppositeOf = (direction: ConversionDirection): ConversionDirection =>
  direction === "epub-to-pdf" ? "pdf-to-epub" : "epub-to-pdf";

/** Feature root: wires both conversion directions, queues, settings and presentational pieces. */
export const ConverterPage = ({ direction, onDirectionChange }: ConverterPageProps) => {
  const [epubSettings, setEpubSettings] = useLocalStorageState(
    EPUB_SETTINGS_STORAGE_KEY,
    parseSettings,
  );
  const [pdfSettings, setPdfSettings] = useLocalStorageState(
    PDF_SETTINGS_STORAGE_KEY,
    parsePdfToEpubSettings,
  );

  const epubQueue = useConversionQueue(epubSettings, EPUB_TO_PDF_ADAPTER);
  const pdfQueue = useConversionQueue(pdfSettings, PDF_TO_EPUB_ADAPTER);
  const activeQueue = direction === "epub-to-pdf" ? epubQueue : pdfQueue;

  const [notice, setNotice] = useState<string | undefined>(undefined);
  const outdatedIds = new Set(activeQueue.outdated.map((job) => job.id));

  const switchDirection = useCallback(
    (next: ConversionDirection) => {
      setNotice(undefined);
      onDirectionChange(next);
    },
    [onDirectionChange],
  );

  const addFiles = useCallback(
    (files: readonly File[]) => {
      const otherDirection = oppositeOf(direction);
      const forCurrent = files.filter((file) => isFileForDirection(file, direction));
      const forOther = files.filter((file) => isFileForDirection(file, otherDirection));
      const unknownCount = files.length - forCurrent.length - forOther.length;

      // If every recognised dropped file belongs to the opposite mode, switch automatically.
      if (forCurrent.length === 0 && forOther.length > 0) {
        const targetQueue = otherDirection === "epub-to-pdf" ? epubQueue : pdfQueue;
        targetQueue.addFiles(forOther);
        onDirectionChange(otherDirection);
        const otherInfo = CONVERSION_DIRECTIONS[otherDirection];
        setNotice(
          unknownCount > 0
            ? `Switched to ${otherInfo.label} for your ${otherInfo.inputFormat} ${forOther.length === 1 ? "file" : "files"} and skipped ${unknownCount} unsupported ${unknownCount === 1 ? "file" : "files"}.`
            : `Switched to ${otherInfo.label} to convert your ${otherInfo.inputFormat} ${forOther.length === 1 ? "file" : "files"}.`,
        );
        return;
      }

      if (forCurrent.length > 0) {
        activeQueue.addFiles(forCurrent);
      }
      if (forOther.length > 0) {
        const otherQueue = otherDirection === "epub-to-pdf" ? epubQueue : pdfQueue;
        otherQueue.addFiles(forOther);
      }

      const parts: string[] = [];
      if (forOther.length > 0) {
        const otherInfo = CONVERSION_DIRECTIONS[otherDirection];
        parts.push(
          `Added ${forOther.length} ${otherInfo.inputFormat} ${forOther.length === 1 ? "file" : "files"} to ${otherInfo.label}.`,
        );
      }
      if (unknownCount > 0) {
        const expected = CONVERSION_DIRECTIONS[direction].inputFormat;
        parts.push(
          `Skipped ${unknownCount} file${unknownCount === 1 ? "" : "s"} that ${unknownCount === 1 ? `isn't a ${expected}` : `aren't ${expected}s`}.`,
        );
      }
      setNotice(parts.length > 0 ? parts.join(" ") : undefined);
    },
    [activeQueue, direction, epubQueue, onDirectionChange, pdfQueue],
  );

  const printJob = useCallback(
    (job: ConversionJob) => {
      setNotice(undefined);
      import("@/features/converter/lib/print-exact")
        .then(({ printExactCopy }) => printExactCopy(job.file, epubSettings))
        .catch((error: unknown) => {
          setNotice(error instanceof Error ? error.message : "Printing failed.");
        });
    },
    [epubSettings],
  );

  const hero = HERO_COPY[direction];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-5">
        <DirectionSwitcher
          direction={direction}
          onChange={switchDirection}
          counts={{
            "epub-to-pdf": epubQueue.jobs.length,
            "pdf-to-epub": pdfQueue.jobs.length,
          }}
        />
        <div className="max-w-2xl space-y-3">
          <h1 className="font-heading text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {hero.heading}
          </h1>
          <p className="text-pretty text-muted-foreground">{hero.body}</p>
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <ShieldCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
            Everything runs in your browser — your books are never uploaded.
          </p>
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-label="Files" className="flex min-w-0 flex-col gap-4">
          <FileDropZone
            direction={direction}
            onFiles={addFiles}
            compact={activeQueue.jobs.length > 0}
          />
          {notice === undefined ? null : (
            <output className="flex items-center gap-2 text-sm text-muted-foreground">
              <InfoIcon className="size-4 shrink-0" />
              {notice}
            </output>
          )}
          {activeQueue.jobs.length > 0 ? (
            <>
              <JobListToolbar
                direction={direction}
                jobs={activeQueue.jobs}
                completed={activeQueue.completed}
                outdated={activeQueue.outdated}
                activeCount={activeQueue.activeCount}
                onSelectAll={activeQueue.setAllSelected}
                onReconvert={activeQueue.reconvert}
                onRemove={activeQueue.remove}
              />
              <ul className="flex flex-col gap-2">
                {activeQueue.jobs.map((job) => (
                  <li key={job.id}>
                    <JobListItem
                      job={job}
                      outdated={outdatedIds.has(job.id)}
                      onSelect={activeQueue.setSelected}
                      onRetry={activeQueue.reconvert}
                      onRemove={activeQueue.remove}
                      {...(direction === "epub-to-pdf" ? { onPrint: printJob } : {})}
                    />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
        <aside aria-label="Settings" className="lg:sticky lg:top-6">
          {direction === "epub-to-pdf" ? (
            <SettingsPanel settings={epubSettings} onChange={setEpubSettings} />
          ) : (
            <PdfToEpubSettingsPanel settings={pdfSettings} onChange={setPdfSettings} />
          )}
        </aside>
      </div>
    </div>
  );
};
