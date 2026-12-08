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

const naiveBounds = (rgba: Uint8ClampedArray, width: number, height: number) => {
  let top = height;
  let bottom = -1;
  let left = width;
  let right = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const a = rgba[offset + 3] ?? 255;
      const ink =
        a >= 10 &&
        ((rgba[offset] ?? 255) < 248 ||
          (rgba[offset + 1] ?? 255) < 248 ||
          (rgba[offset + 2] ?? 255) < 248);
      if (ink) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
  }
  return bottom < top || right < left
    ? undefined
    : { left, top, right: right + 1, bottom: bottom + 1 };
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

  it("handles unaligned byteOffset views cleanly", () => {
    const backing = new Uint8ClampedArray(1 + 10 * 10 * 4).fill(255);
    const unaligned = backing.subarray(1);
    paintRect(unaligned, 10, 2, 3, 7, 8);
    expect(findRgbaContentBounds(unaligned, 10, 10)).toEqual({
      left: 2,
      top: 3,
      right: 7,
      bottom: 8,
    });
  });

  test.prop([
    fc.integer({ min: 1, max: 24 }),
    fc.integer({ min: 1, max: 24 }),
    fc.array(
      fc.record({
        x: fc.integer({ min: 0, max: 23 }),
        y: fc.integer({ min: 0, max: 23 }),
        r: fc.constantFrom(0, 120, 247, 248, 255),
        g: fc.constantFrom(0, 200, 248, 255),
        b: fc.constantFrom(0, 247, 255),
        a: fc.constantFrom(0, 9, 10, 255),
      }),
      { maxLength: 30 },
    ),
  ])("edge-inward 32-bit scan matches naive full scan on arbitrary RGBA images", (w, h, dots) => {
    const rgba = whiteBuffer(w, h);
    for (const dot of dots) {
      const offset = ((dot.y % h) * w + (dot.x % w)) * 4;
      rgba[offset] = dot.r;
      rgba[offset + 1] = dot.g;
      rgba[offset + 2] = dot.b;
      rgba[offset + 3] = dot.a;
    }
    expect(findRgbaContentBounds(rgba, w, h)).toEqual(naiveBounds(rgba, w, h));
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
