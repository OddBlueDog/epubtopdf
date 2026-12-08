/**
 * Projects PDF text items and link annotations into fixed-layout EPUB overlay coordinates,
 * accounting for optional page cropping so selectable text and links line up pixel-for-pixel.
 */
import type { PdfLink, PdfLinkTarget, PdfTextItem, ViewportRect } from "@/core/pdf-in/model";

export type OverlayTextSpan = {
  readonly text: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly fontFamily: PdfTextItem["fontFamily"];
  readonly angleDeg: number;
};

export type OverlayLinkBox = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly target: PdfLinkTarget;
};

const RAD_TO_DEG = 180 / Math.PI;
const ROTATION_EPSILON_DEG = 0.25;

const round2 = (value: number): number => Math.round(value * 100) / 100;

const intersectsViewport = (
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: ViewportRect,
): boolean =>
  x + width > viewport.left &&
  x < viewport.left + viewport.width &&
  y + height > viewport.top &&
  y < viewport.top + viewport.height;

/** Projects PDF text runs into transparent selectable spans positioned inside `viewport`. */
export const projectTextOverlay = (
  items: readonly PdfTextItem[],
  viewport: ViewportRect,
): readonly OverlayTextSpan[] => {
  const spans: OverlayTextSpan[] = [];
  for (const item of items) {
    if (item.text.trim() === "") {
      continue;
    }
    const width = Math.max(0.5, item.width);
    const height = Math.max(0.5, item.height);
    if (!intersectsViewport(item.x, item.y, width, height, viewport)) {
      continue;
    }
    const rawDeg = item.angleRad * RAD_TO_DEG;
    const angleDeg = Math.abs(rawDeg) < ROTATION_EPSILON_DEG ? 0 : round2(rawDeg);
    spans.push({
      text: item.text,
      left: round2(item.x - viewport.left),
      top: round2(item.y - viewport.top),
      width: round2(width),
      height: round2(height),
      fontSize: round2(Math.max(1, item.fontSize)),
      fontFamily: item.fontFamily,
      angleDeg,
    });
  }
  return spans;
};

/** Projects PDF link annotations into clickable overlay rectangles clamped to `viewport`. */
export const projectLinkOverlay = (
  links: readonly PdfLink[],
  viewport: ViewportRect,
): readonly OverlayLinkBox[] => {
  const boxes: OverlayLinkBox[] = [];
  for (const link of links) {
    if (link.width <= 0 || link.height <= 0) {
      continue;
    }
    if (!intersectsViewport(link.x, link.y, link.width, link.height, viewport)) {
      continue;
    }
    const left = Math.max(0, link.x - viewport.left);
    const top = Math.max(0, link.y - viewport.top);
    const right = Math.min(viewport.width, link.x + link.width - viewport.left);
    const bottom = Math.min(viewport.height, link.y + link.height - viewport.top);
    if (right <= left || bottom <= top) {
      continue;
    }
    boxes.push({
      left: round2(left),
      top: round2(top),
      width: round2(right - left),
      height: round2(bottom - top),
      target: link.target,
    });
  }
  return boxes;
};
