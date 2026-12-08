import { ChevronDownIcon, RotateCcwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  FieldDescription,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
} from "@/components/ui/field";
import type { PdfToEpubSettings } from "@/core/pdf-to-epub-settings";
import {
  DEFAULT_PDF_TO_EPUB_SETTINGS,
  EPUB_FONT_FAMILIES,
  PAGE_IMAGE_FORMATS,
  PAGE_SPREADS,
  PDF_EPUB_LAYOUT_MODES,
  pdfToEpubSettingsKey,
  RENDER_RESOLUTIONS,
  TRIM_PADDING_RANGE,
} from "@/core/pdf-to-epub-settings";
import {
  CSS_MEDIUM_PT,
  FONT_SIZE_RANGE,
  IMAGE_QUALITIES,
  LINE_HEIGHT_RANGE,
  MARGIN_RANGE,
  TEXT_ALIGNMENTS,
} from "@/core/settings";
import { EpubPreview } from "@/features/converter/components/settings/epub-preview";
import {
  optionsFrom,
  SegmentedSetting,
  SelectSetting,
  SliderSetting,
  SwitchSetting,
} from "@/features/converter/components/settings/setting-controls";

const LAYOUT_OPTIONS = optionsFrom(PDF_EPUB_LAYOUT_MODES);
const RESOLUTION_OPTIONS = optionsFrom(RENDER_RESOLUTIONS);
const PAGE_FORMAT_OPTIONS = optionsFrom(PAGE_IMAGE_FORMATS);
const SPREAD_OPTIONS = optionsFrom(PAGE_SPREADS);
const FONT_OPTIONS = optionsFrom(EPUB_FONT_FAMILIES);
const ALIGN_OPTIONS = optionsFrom(TEXT_ALIGNMENTS);
const IMAGE_OPTIONS = optionsFrom(IMAGE_QUALITIES);

type PdfToEpubSettingsPanelProps = {
  readonly settings: PdfToEpubSettings;
  readonly onChange: (update: (previous: PdfToEpubSettings) => PdfToEpubSettings) => void;
};

export const PdfToEpubSettingsPanel = ({ settings, onChange }: PdfToEpubSettingsPanelProps) => {
  const set =
    <K extends keyof PdfToEpubSettings>(key: K) =>
    (value: PdfToEpubSettings[K]): void => {
      onChange((previous) => ({ ...previous, [key]: value }));
    };

  const isDefault =
    pdfToEpubSettingsKey(settings) === pdfToEpubSettingsKey(DEFAULT_PDF_TO_EPUB_SETTINGS);
  const original = settings.layout === "original";

  const typeface = (
    <SegmentedSetting
      label="Typeface"
      value={settings.fontFamily}
      options={FONT_OPTIONS}
      description={EPUB_FONT_FAMILIES[settings.fontFamily].description}
      onChange={set("fontFamily")}
    />
  );
  const lineSpacing = (
    <SliderSetting
      label="Line spacing"
      value={settings.lineHeight}
      range={LINE_HEIGHT_RANGE}
      format={(ratio) => `${ratio.toFixed(2)}×`}
      onChange={set("lineHeight")}
    />
  );
  const alignment = (
    <SegmentedSetting
      label="Alignment"
      value={settings.textAlign}
      options={ALIGN_OPTIONS}
      onChange={set("textAlign")}
    />
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>EPUB output settings</CardTitle>
        <CardDescription>Applied to new conversions.</CardDescription>
        <CardAction>
          <Button
            variant="ghost"
            size="sm"
            disabled={isDefault}
            onClick={() => {
              onChange(() => DEFAULT_PDF_TO_EPUB_SETTINGS);
            }}
          >
            <RotateCcwIcon />
            Reset
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <SegmentedSetting
            label="Layout"
            value={settings.layout}
            options={LAYOUT_OPTIONS}
            description={PDF_EPUB_LAYOUT_MODES[settings.layout].description}
            onChange={set("layout")}
          />

          <EpubPreview settings={settings} />

          {original ? (
            <>
              <FieldSet>
                <FieldLegend>Page fidelity</FieldLegend>
                <FieldGroup>
                  <SelectSetting
                    label="Render sharpness"
                    value={settings.resolution}
                    options={RESOLUTION_OPTIONS}
                    onChange={set("resolution")}
                  />
                  <SegmentedSetting
                    label="Page spread"
                    value={settings.spread}
                    options={SPREAD_OPTIONS}
                    description={PAGE_SPREADS[settings.spread].description}
                    onChange={set("spread")}
                  />
                  <SwitchSetting
                    label="Trim page margins"
                    description={
                      settings.trimMargins
                        ? "Removes outer blank margins so pages fill smaller screens."
                        : "Keeps the PDF's exact original page dimensions and margins."
                    }
                    checked={settings.trimMargins}
                    onChange={set("trimMargins")}
                  />
                  {settings.trimMargins ? (
                    <SliderSetting
                      label="Margin padding"
                      value={settings.trimPaddingMm}
                      range={TRIM_PADDING_RANGE}
                      format={(mm) => `${mm} mm`}
                      onChange={set("trimPaddingMm")}
                    />
                  ) : null}
                </FieldGroup>
              </FieldSet>

              <FieldSeparator />

              <FieldSet>
                <FieldLegend>Interactive layer</FieldLegend>
                <FieldGroup>
                  <SwitchSetting
                    label="Selectable text"
                    description="Overlays searchable, highlightable text while keeping the exact PDF look."
                    checked={settings.selectableText}
                    onChange={set("selectableText")}
                  />
                  <SwitchSetting
                    label="Preserve links"
                    description="Keeps internal page jumps and web links clickable."
                    checked={settings.preserveLinks}
                    onChange={set("preserveLinks")}
                  />
                </FieldGroup>
              </FieldSet>
            </>
          ) : (
            <>
              <FieldSet>
                <FieldLegend>Page &amp; structure</FieldLegend>
                <FieldGroup>
                  <SliderSetting
                    label="Margins"
                    value={settings.marginMm}
                    range={MARGIN_RANGE}
                    format={(mm) => `${mm} mm`}
                    onChange={set("marginMm")}
                  />
                  <SwitchSetting
                    label="Remove headers &amp; footers"
                    description="Strips repeated running headers and page numbers."
                    checked={settings.removeHeadersFooters}
                    onChange={set("removeHeadersFooters")}
                  />
                  <SwitchSetting
                    label="Rejoin hyphenated words"
                    description="Stitches words split across PDF line breaks."
                    checked={settings.rejoinHyphens}
                    onChange={set("rejoinHyphens")}
                  />
                  <SwitchSetting
                    label="Split into chapters"
                    description="Starts a new EPUB chapter for each bookmark or major heading."
                    checked={settings.splitChapters}
                    onChange={set("splitChapters")}
                  />
                </FieldGroup>
              </FieldSet>

              <FieldSeparator />

              <FieldSet>
                <FieldLegend>Typography</FieldLegend>
                <FieldDescription>
                  {settings.preservePdfStyles
                    ? "Keeps relative heading sizes, colours, alignment and indents from the PDF."
                    : "Re-typesets the book cleanly with your own typography."}
                </FieldDescription>
                <FieldGroup>
                  <SwitchSetting
                    label="Keep PDF styling"
                    checked={settings.preservePdfStyles}
                    onChange={set("preservePdfStyles")}
                  />
                  {settings.preservePdfStyles ? (
                    <>
                      <SwitchSetting
                        label="Adjust text size"
                        description={
                          settings.overrideTextSize
                            ? "Scales all text proportionally."
                            : "Uses the e-reader's default base size (100%)."
                        }
                        checked={settings.overrideTextSize}
                        onChange={set("overrideTextSize")}
                      />
                      {settings.overrideTextSize ? (
                        <SliderSetting
                          label="Text scale"
                          value={settings.fontSizePt}
                          range={FONT_SIZE_RANGE}
                          format={(pt) => `${Math.round((pt / CSS_MEDIUM_PT) * 100)}%`}
                          onChange={set("fontSizePt")}
                        />
                      ) : null}
                      <Collapsible>
                        <CollapsibleTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="-mx-2 w-[calc(100%+1rem)] justify-between text-muted-foreground [&[data-state=open]>svg]:rotate-180"
                          >
                            Fallbacks for unstyled text
                            <ChevronDownIcon className="transition-transform" />
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <FieldGroup className="pt-3">
                            <FieldDescription>
                              Used as base defaults across reflowed paragraphs.
                            </FieldDescription>
                            {typeface}
                            {lineSpacing}
                            {alignment}
                          </FieldGroup>
                        </CollapsibleContent>
                      </Collapsible>
                    </>
                  ) : (
                    <>
                      {typeface}
                      <SliderSetting
                        label="Text size"
                        value={settings.fontSizePt}
                        range={FONT_SIZE_RANGE}
                        format={(pt) => `${pt} pt`}
                        onChange={set("fontSizePt")}
                      />
                      {lineSpacing}
                      {alignment}
                    </>
                  )}
                </FieldGroup>
              </FieldSet>
            </>
          )}

          <FieldSeparator />

          <FieldSet>
            <FieldLegend>Content</FieldLegend>
            <FieldGroup>
              {original ? (
                <SegmentedSetting
                  label="Page format"
                  value={settings.pageFormat}
                  options={PAGE_FORMAT_OPTIONS}
                  description={PAGE_IMAGE_FORMATS[settings.pageFormat].description}
                  onChange={set("pageFormat")}
                />
              ) : (
                <SwitchSetting
                  label="Images"
                  description="Extract embedded figures and illustrations from PDF pages."
                  checked={settings.includeImages}
                  onChange={set("includeImages")}
                />
              )}
              <SelectSetting
                label="Image quality"
                value={settings.imageQuality}
                options={IMAGE_OPTIONS}
                disabled={!original && !settings.includeImages && !settings.includeCover}
                onChange={set("imageQuality")}
              />
              <SwitchSetting
                label="Optimize file size"
                description={
                  original
                    ? "Preserves vector text & graphics where possible, trims blank whitespace, and shares duplicate assets."
                    : "Compresses monochrome diagrams as compact PNG and shares repeated figures."
                }
                checked={settings.optimizeFileSize}
                onChange={set("optimizeFileSize")}
              />
              <SwitchSetting
                label="Cover image"
                description="Uses page 1 as the EPUB cover thumbnail."
                checked={settings.includeCover}
                onChange={set("includeCover")}
              />
              <SwitchSetting
                label="Table of contents"
                description="Preserves PDF bookmarks as EPUB navigation."
                checked={settings.includeToc}
                onChange={set("includeToc")}
              />
            </FieldGroup>
          </FieldSet>
        </FieldGroup>
      </CardContent>
    </Card>
  );
};
