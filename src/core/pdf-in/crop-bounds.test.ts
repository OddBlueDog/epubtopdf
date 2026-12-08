import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import {
  computeCropViewport,
  cropRgbaBuffer,
  findRgbaContentBounds,
} from "@/core/pdf-in/crop-bounds";

const whiteBuffer = (width: number, height: number): Uint8ClampedArray =>
  new Uint8ClampedArray(width * height * 4).fill(255);

const paintRect = (
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void => {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const offset = (y * width + x) * 4;
      rgba[offset] = 20;
      rgba[offset + 1] = 20;
      rgba[offset + 2] = 20;
      rgba[offset + 3] = 255;
    }
  }
};

describe("findRgbaContentBounds", () => {
  it("returns undefined for completely blank white pages", () => {
    expect(findRgbaContentBounds(whiteBuffer(40, 60), 40, 60)).toBeUndefined();
  });

  it("finds the exact tight bounding box of dark ink", () => {
    const rgba = whiteBuffer(100, 120);
    paintRect(rgba, 100, 15, 22, 85, 98);
    expect(findRgbaContentBounds(rgba, 100, 120)).toEqual({
      left: 15,
      top: 22,
      right: 85,
      bottom: 98,
    });
  });

  it("ignores transparent pixels", () => {
    const rgba = new Uint8ClampedArray(20 * 20 * 4); // all 0 (alpha 0)
    expect(findRgbaContentBounds(rgba, 20, 20)).toBeUndefined();
  });
});

describe("computeCropViewport", () => {
  it("falls back to full page when bounds are absent", () => {
    expect(computeCropViewport(600, 800, 1200, 1600, undefined, 10)).toEqual({
      left: 0,
      top: 0,
      width: 600,
      height: 800,
    });
  });

  it("adds padding and clamps cleanly within page bounds", () => {
    const rect = computeCropViewport(
      600,
      800,
      1200,
      1600,
      { left: 200, top: 300, right: 1000, bottom: 1300 },
      10,
    );
    expect(rect).toEqual({ left: 90, top: 140, width: 420, height: 520 });
  });

  test.prop([
    fc.integer({ min: 100, max: 1000 }),
    fc.integer({ min: 100, max: 1200 }),
    fc.integer({ min: 0, max: 50 }),
    fc.integer({ min: 0, max: 50 }),
    fc.integer({ min: 1, max: 40 }),
  ])("always returns a valid viewport inside the original page", (w, h, x, y, pad) => {
    const rect = computeCropViewport(
      w,
      h,
      w,
      h,
      { left: x, top: y, right: Math.min(w, x + 20), bottom: Math.min(h, y + 20) },
      pad,
    );
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.left + rect.width).toBeLessThanOrEqual(w + 0.001);
    expect(rect.top + rect.height).toBeLessThanOrEqual(h + 0.001);
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
  });
});

describe("cropRgbaBuffer", () => {
  it("extracts the exact pixel rectangle", () => {
    const rgba = whiteBuffer(10, 10);
    paintRect(rgba, 10, 3, 4, 6, 8);
    const cropped = cropRgbaBuffer(rgba, 10, 10, { left: 3, top: 4, right: 6, bottom: 8 });
    expect(cropped.width).toBe(3);
    expect(cropped.height).toBe(4);
    expect(cropped.rgba[0]).toBe(20);
    expect(cropped.rgba[3]).toBe(255);
  });
});
