import { ArrowLeftRightIcon, BookTextIcon } from "lucide-react";

import { ThemeToggle } from "@/app/theme-toggle";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CONVERSION_DIRECTIONS, parseDirection } from "@/core/conversion-direction";
import { ConverterPage } from "@/features/converter/components/converter-page";
import { useLocalStorageState } from "@/hooks/use-local-storage-state";

const DIRECTION_STORAGE_KEY = "epubtopdf:direction";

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
      </div>
    </TooltipProvider>
  );
};
