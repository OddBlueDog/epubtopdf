import { ArrowRightIcon, BookOpenIcon, FileTextIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import type { ConversionDirection } from "@/core/conversion-direction";
import { CONVERSION_DIRECTIONS } from "@/core/conversion-direction";
import { cn } from "@/lib/utils";

type DirectionSwitcherProps = {
  readonly direction: ConversionDirection;
  readonly onChange: (direction: ConversionDirection) => void;
  readonly counts: Readonly<Record<ConversionDirection, number>>;
};

const DIRECTIONS: readonly ConversionDirection[] = ["epub-to-pdf", "pdf-to-epub"];

/**
 * High-contrast, unmistakable mode switcher between EPUB → PDF and PDF → EPUB.
 * Shows live queue counts per direction so users know their files stay preserved when switching.
 */
export const DirectionSwitcher = ({ direction, onChange, counts }: DirectionSwitcherProps) => (
  <div
    role="tablist"
    aria-label="Conversion direction"
    className="grid w-full max-w-2xl grid-cols-1 gap-2 rounded-2xl border bg-muted/60 p-1.5 sm:grid-cols-2"
  >
    {DIRECTIONS.map((id) => {
      const info = CONVERSION_DIRECTIONS[id];
      const active = direction === id;
      const count = counts[id];
      const FromIcon = info.inputFormat === "EPUB" ? BookOpenIcon : FileTextIcon;
      const ToIcon = info.outputFormat === "PDF" ? FileTextIcon : BookOpenIcon;

      return (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={active}
          onClick={() => {
            onChange(id);
          }}
          className={cn(
            "group flex items-center gap-3 rounded-xl px-4 py-3 text-left transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            active
              ? "bg-card text-foreground shadow-sm ring-1 ring-border"
              : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
          )}
        >
          <span
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors",
              active
                ? "bg-primary text-primary-foreground"
                : "bg-background text-muted-foreground ring-1 ring-border/70 group-hover:text-foreground",
            )}
          >
            <FromIcon className="size-3.5" />
            <ArrowRightIcon className="size-3 opacity-75" />
            <ToIcon className="size-3.5" />
          </span>

          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="font-heading text-sm font-semibold tracking-tight">
                {info.label}
              </span>
              {count > 0 ? (
                <Badge variant={active ? "secondary" : "outline"} className="h-5 px-1.5 text-xs">
                  {count}
                </Badge>
              ) : null}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{info.description}</span>
          </span>
        </button>
      );
    })}
  </div>
);
