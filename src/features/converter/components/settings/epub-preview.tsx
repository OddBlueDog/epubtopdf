import { memo } from "react";

import type { PdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import {
  effectiveReflowTextPercent,
  PAGE_IMAGE_FORMATS,
  PAGE_SPREADS,
  RENDER_RESOLUTIONS,
} from "@/core/pdf-to-epub-settings";

const PARAGRAPH_LINES = [5, 3, 5, 4, 4] as const;
const raggedWidth = (index: number): number => 0.8 + ((index * 37) % 18) / 100;

/** One schematic fixed-layout PDF page showing preserved header, figure, two columns & text layer. */
const FixedPageGraphic = ({
  x,
  width,
  height,
  trimMargins,
  trimPaddingMm,
  selectableText,
}: {
  readonly x: number;
  readonly width: number;
  readonly height: number;
  readonly trimMargins: boolean;
  readonly trimPaddingMm: number;
  readonly selectableText: boolean;
}) => {
  // Base PDF has generous margins; trimming shrinks outer whitespace proportionally.
  const inset = trimMargins ? 4 + (trimPaddingMm / 20) * 14 : 18;
  const contentW = width - inset * 2;
  const contentH = height - inset * 2;
  const colGap = 8;
  const colW = (contentW - colGap) / 2;

  return (
    <g transform={`translate(${x}, 0)`}>
      <rect
        x={0}
        y={0}
        width={width}
        height={height}
        rx={2}
        className="fill-white dark:fill-zinc-100"
      />
      <rect
        x={inset}
        y={inset}
        width={contentW}
        height={contentH}
        className="fill-none stroke-sky-500/40"
        strokeDasharray="3 3"
        strokeWidth={1}
      />
      {/* Preserved PDF title block */}
      <rect
        x={inset + 4}
        y={inset + 6}
        width={contentW * 0.68}
        height={8}
        rx={2}
        className="fill-zinc-800"
      />
      <rect
        x={inset + 4}
        y={inset + 18}
        width={contentW * 0.42}
        height={4}
        rx={1.5}
        className="fill-zinc-400"
      />
      {/* Preserved vector diagram / figure box */}
      <rect
        x={inset + 4}
        y={inset + 30}
        width={contentW - 8}
        height={contentH * 0.28}
        rx={3}
        className="fill-zinc-200 stroke-zinc-300"
        strokeWidth={1}
      />
      <circle
        cx={inset + contentW * 0.35}
        cy={inset + 30 + contentH * 0.14}
        r={10}
        className="fill-sky-500/35"
      />
      <rect
        x={inset + contentW * 0.54}
        y={inset + 30 + contentH * 0.08}
        width={contentW * 0.28}
        height={contentH * 0.12}
        rx={2}
        className="fill-zinc-400/70"
      />
      {/* Preserved two-column body lines */}
      {[0, 1, 2, 3, 4, 5, 6].map((row) => {
        const y = inset + 38 + contentH * 0.3 + row * 9;
        if (y + 4 > inset + contentH - 4) {
          return null;
        }
        return (
          <g key={row}>
            <rect
              x={inset + 4}
              y={y}
              width={row === 6 ? colW * 0.6 : colW - 4}
              height={3.5}
              rx={1.5}
              className="fill-zinc-400"
            />
            <rect
              x={inset + 4 + colW + colGap}
              y={y}
              width={row === 5 ? colW * 0.72 : colW - 4}
              height={3.5}
              rx={1.5}
              className="fill-zinc-400"
            />
          </g>
        );
      })}
      {/* Visual cue for selectable transparent text overlay */}
      {selectableText ? (
        <rect
          x={inset + 3}
          y={inset + 36 + contentH * 0.3}
          width={colW - 2}
          height={7}
          rx={1.5}
          className="fill-sky-500/25"
        />
      ) : null}
    </g>
  );
};

const FixedPreview = ({ settings }: { readonly settings: PdfToEpubSettings }) => {
  const spread = settings.spread === "spread";
  const pageW = 148;
  const pageH = 210;
  const gap = 4;
  const totalW = spread ? pageW * 2 + gap : pageW;
  const resolution = RENDER_RESOLUTIONS[settings.resolution];

  return (
    <figure className="flex flex-col items-center gap-2">
      <svg
        viewBox={`0 0 ${totalW} ${pageH}`}
        className="h-52 w-auto max-w-full rounded-sm shadow-md ring-1 ring-black/10"
        aria-hidden="true"
      >
        <FixedPageGraphic
          x={0}
          width={pageW}
          height={pageH}
          trimMargins={settings.trimMargins}
          trimPaddingMm={settings.trimPaddingMm}
          selectableText={settings.selectableText}
        />
        {spread ? (
          <>
            <rect x={pageW} y={0} width={gap} height={pageH} className="fill-zinc-300" />
            <FixedPageGraphic
              x={pageW + gap}
              width={pageW}
              height={pageH}
              trimMargins={settings.trimMargins}
              trimPaddingMm={settings.trimPaddingMm}
              selectableText={settings.selectableText}
            />
          </>
        ) : null}
      </svg>
      <figcaption className="text-center text-xs text-muted-foreground">
        Fixed layout · {resolution.dpi} DPI · {PAGE_SPREADS[settings.spread].label}
        {settings.pageFormat === "auto"
          ? null
          : ` · ${PAGE_IMAGE_FORMATS[settings.pageFormat].label}`}
        {settings.trimMargins ? " · trimmed" : null}
      </figcaption>
    </figure>
  );
};

const ReflowPreview = ({ settings }: { readonly settings: PdfToEpubSettings }) => {
  const width = 160;
  const height = 220;
  const margin = 8 + (settings.marginMm / 40) * 24;
  const contentWidth = width - margin * 2;
  const contentHeight = height - margin * 2;
  const percent = effectiveReflowTextPercent(settings);
  const scale = percent / 100;
  const barHeight = Math.max(2.5, 4.2 * scale);
  const lineStep = barHeight * 1.45 * settings.lineHeight;

  const bars: { readonly y: number; readonly width: number }[] = [];
  let y = margin + 20;
  let paragraph = 0;
  let lineInPara = 0;

  if (settings.includeImages) {
    y += 42;
  }

  while (y + barHeight <= margin + contentHeight && bars.length < 40) {
    const count = PARAGRAPH_LINES[paragraph % PARAGRAPH_LINES.length] ?? 4;
    const isLast = lineInPara === count - 1;
    const lineW = isLast
      ? contentWidth * (0.4 + ((paragraph * 19) % 35) / 100)
      : settings.textAlign === "justify"
        ? contentWidth
        : contentWidth * raggedWidth(bars.length);
    bars.push({ y, width: lineW });
    y += lineStep;
    lineInPara += 1;
    if (isLast) {
      paragraph += 1;
      lineInPara = 0;
      y += barHeight * 1.4;
    }
  }

  return (
    <figure className="flex flex-col items-center gap-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-52 w-auto max-w-full rounded-lg bg-white shadow-md ring-4 ring-zinc-800/80 dark:bg-zinc-100 dark:ring-zinc-600/80"
        aria-hidden="true"
      >
        <rect
          x={margin}
          y={margin}
          width={contentWidth}
          height={contentHeight}
          className="fill-none stroke-sky-500/40"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        <rect
          x={margin}
          y={margin + 2}
          width={contentWidth * 0.6}
          height={7 * scale}
          rx={2}
          className="fill-zinc-800"
        />
        {settings.includeImages ? (
          <rect
            x={margin}
            y={margin + 18}
            width={contentWidth}
            height={34}
            rx={3}
            className="fill-zinc-200 stroke-zinc-300"
            strokeWidth={1}
          />
        ) : null}
        {bars.map((bar) => (
          <rect
            key={bar.y}
            x={margin}
            y={bar.y}
            width={bar.width}
            height={barHeight}
            rx={barHeight / 2}
            className="fill-zinc-400"
          />
        ))}
      </svg>
      <figcaption className="text-center text-xs text-muted-foreground">
        Reflowable EPUB 3 · {percent}% text ·{" "}
        {settings.preservePdfStyles ? "PDF styles kept" : `${settings.lineHeight.toFixed(2)}×`}
      </figcaption>
    </figure>
  );
};

/** Live to-scale schematic of the resulting EPUB 3 book for PDF-to-EPUB settings. */
export const EpubPreview = memo(({ settings }: { readonly settings: PdfToEpubSettings }) =>
  settings.layout === "original" ? (
    <FixedPreview settings={settings} />
  ) : (
    <ReflowPreview settings={settings} />
  ),
);
EpubPreview.displayName = "EpubPreview";
