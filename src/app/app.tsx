import { ArrowLeftRightIcon, BookTextIcon } from "lucide-react";

import { ThemeToggle } from "@/app/theme-toggle";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CONVERSION_DIRECTIONS, parseDirection } from "@/core/conversion-direction";
import { ConverterPage } from "@/features/converter/components/converter-page";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";

const DIRECTION_STORAGE_KEY = "epubtopdf:direction";
const GITHUB_URL = "https://github.com/OddBlueDog/epubtopdf";

const GitHubMark = () => (
  <svg viewBox="0 0 24 24" className="size-4 fill-current" aria-hidden="true">
    <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
  </svg>
);

export const App = () => {
  const [direction, setDirection] = useLocalStorageState(DIRECTION_STORAGE_KEY, parseDirection);
  const nextDirection = direction === "epub-to-pdf" ? "pdf-to-epub" : "epub-to-pdf";

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-svh flex-col bg-background">
        <header className="sticky top-0 z-20 border-b bg-background/80 backdrop-blur supports-backdrop-filter:bg-background/60">
          <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-4 sm:px-6">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <BookTextIcon className="size-4" />
            </div>
            <span className="font-heading font-semibold tracking-tight">EPUB ⇄ PDF</span>
            <div className="ml-auto flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setDirection(nextDirection);
                }}
              >
                <ArrowLeftRightIcon />
                <span className="hidden sm:inline">Switch to</span>{" "}
                {CONVERSION_DIRECTIONS[nextDirection].label}
              </Button>
              <ThemeToggle />
            </div>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-10">
          <ConverterPage direction={direction} onDirectionChange={setDirection} />
        </main>

        <footer className="border-t">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-4 text-sm text-muted-foreground sm:px-6">
            <span>Open source · runs entirely in your browser</span>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 transition-colors hover:text-foreground"
            >
              <GitHubMark />
              <span>GitHub</span>
            </a>
          </div>
        </footer>
      </div>
    </TooltipProvider>
  );
};
