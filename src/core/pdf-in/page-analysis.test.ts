import { describe, expect, it } from "vitest";

import {
  analyzeRgbaPage,
  choosePageEncoding,
  computeInkPlacement,
  findRgbaInkBands,
  padPixelBounds,
  planPageRender,
} from "@/core/pdf-in/page-analysis";

const whiteBuffer = (width: number, height: number): Uint8ClampedArray =>
  new Uint8ClampedArray(width * height * 4).fill(255);

const setPixel = (
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): void => {
  const offset = (y * width + x) * 4;
  rgba[offset] = r;
  rgba[offset + 1] = g;
  rgba[offset + 2] = b;
  rgba[offset + 3] = a;
};

const fillRect = (
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number,
): void => {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      setPixel(rgba, width, x, y, r, g, b);
    }
  }
};

describe("analyzeRgbaPage", () => {
  it("classifies completely white pages as blank with no ink bounds", () => {
    const result = analyzeRgbaPage(whiteBuffer(40, 60), 40, 60);
    expect(result).toEqual({ inkBounds: undefined, colorProfile: "blank" });
  });

  it("classifies black text with anti-aliased grey edges and flat grey rules as monochrome-text", () => {
    const width = 100;
    const height = 80;
    const rgba = whiteBuffer(width, height);
    for (let x = 10; x < 70; x++) {
      setPixel(rgba, width, x, 20, 140, 140, 140);
      setPixel(rgba, width, x, 21, 0, 0, 0);
      setPixel(rgba, width, x, 22, 0, 0, 0);
      setPixel(rgba, width, x, 23, 180, 180, 180);
    }
    fillRect(rgba, width, 10, 40, 90, 55, 210, 210, 210);

    const result = analyzeRgbaPage(rgba, width, height);
    expect(result.colorProfile).toBe("monochrome-text");
    expect(result.inkBounds).toEqual({ left: 10, top: 20, right: 90, bottom: 55 });
  });

  it("classifies continuous-tone greyscale gradients/photos as monochrome-photo", () => {
    const width = 80;
    const height = 60;
    const rgba = whiteBuffer(width, height);
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 60; x++) {
        const shade = 40 + (x - 10) * 3;
        setPixel(rgba, width, x, y, shade, shade, shade);
      }
    }

    const result = analyzeRgbaPage(rgba, width, height);
    expect(result.colorProfile).toBe("monochrome-photo");
    expect(result.inkBounds).toEqual({ left: 10, top: 10, right: 60, bottom: 50 });
  });

  it("immediately classifies pages with coloured ink as color", () => {
    const width = 40;
    const height = 40;
    const rgba = whiteBuffer(width, height);
    setPixel(rgba, width, 15, 15, 0, 0, 0);
    setPixel(rgba, width, 25, 25, 30, 80, 200);

    const result = analyzeRgbaPage(rgba, width, height);
    expect(result.colorProfile).toBe("color");
    expect(result.inkBounds).toEqual({ left: 15, top: 15, right: 26, bottom: 26 });
  });
});

describe("findRgbaInkBands", () => {
  it("splits header rule, heading, and bottom footer rule into 3 tight bands skipping blank middle", () => {
    const width = 200;
    const height = 400;
    const rgba = whiteBuffer(width, height);
    // Top rule across full width
    fillRect(rgba, width, 10, 10, 190, 12, 0, 0, 0);
    // Short heading on left half
    fillRect(rgba, width, 10, 35, 90, 55, 0, 0, 0);
    // Bottom rule across full width
    fillRect(rgba, width, 10, 390, 190, 392, 0, 0, 0);

    const bands = findRgbaInkBands(
      rgba,
      width,
      height,
      { left: 10, top: 10, right: 190, bottom: 392 },
      16,
    );
    expect(bands).toEqual([
      { left: 10, top: 10, right: 190, bottom: 12 },
      { left: 10, top: 35, right: 90, bottom: 55 },
      { left: 10, top: 390, right: 190, bottom: 392 },
    ]);
  });

  it("keeps closely spaced body lines in a single contiguous band", () => {
    const width = 100;
    const height = 100;
    const rgba = whiteBuffer(width, height);
    for (let row = 10; row <= 70; row += 10) {
      fillRect(rgba, width, 10, row, 90, row + 4, 0, 0, 0);
    }

    const bands = findRgbaInkBands(
      rgba,
      width,
      height,
      { left: 10, top: 10, right: 90, bottom: 74 },
      16,
    );
    expect(bands).toEqual([{ left: 10, top: 10, right: 90, bottom: 74 }]);
  });
});

describe("padPixelBounds and computeInkPlacement", () => {
  it("pads ink bounds while staying clamped inside the clip rectangle", () => {
    expect(
      padPixelBounds(
        { left: 1, top: 10, right: 99, bottom: 40 },
        { left: 0, top: 0, right: 100, bottom: 100 },
        2,
      ),
    ).toEqual({ left: 0, top: 8, right: 100, bottom: 42 });
  });

  it("projects a sparse ink crop into exact viewport-local points", () => {
    const placement = computeInkPlacement(
      600,
      800,
      1200,
      1600,
      { left: 0, top: 0, width: 600, height: 800 },
      { left: 120, top: 160, right: 1080, bottom: 320 },
    );
    expect(placement).toEqual({ left: 60, top: 80, width: 480, height: 80 });
  });

  it("returns undefined for full-bleed pages saving less than 5% area", () => {
    const placement = computeInkPlacement(
      600,
      800,
      1200,
      1600,
      { left: 0, top: 0, width: 600, height: 800 },
      { left: 10, top: 10, right: 1190, bottom: 1590 },
    );
    expect(placement).toBeUndefined();
  });

  it("computes viewport-local coordinates relative to a margin-trimmed viewport", () => {
    const placement = computeInkPlacement(
      600,
      800,
      600,
      800,
      { left: 50, top: 100, width: 500, height: 600 },
      { left: 70, top: 120, right: 370, bottom: 220 },
    );
    expect(placement).toEqual({ left: 20, top: 20, width: 300, height: 100 });
  });
});

describe("choosePageEncoding", () => {
  it("selects 4-bit grayscale PNG for monochrome text in auto balanced/compact modes", () => {
    expect(choosePageEncoding("monochrome-text", "auto", "balanced")).toEqual({
      kind: "grayscale-png",
      bitDepth: 4,
    });
    expect(choosePageEncoding("monochrome-text", "auto", "compact")).toEqual({
      kind: "grayscale-png",
      bitDepth: 4,
    });
  });

  it("selects lossless 8-bit grayscale PNG for monochrome in original or explicit png modes", () => {
    expect(choosePageEncoding("monochrome-text", "auto", "original")).toEqual({
      kind: "grayscale-png",
      bitDepth: 8,
    });
    expect(choosePageEncoding("monochrome-photo", "png", "balanced")).toEqual({
      kind: "grayscale-png",
      bitDepth: 8,
    });
  });

  it("selects JPEG for colour pages and continuous-tone B&W photos in auto balanced/compact", () => {
    expect(choosePageEncoding("color", "auto", "balanced")).toEqual({
      kind: "jpeg",
      quality: 0.85,
    });
    expect(choosePageEncoding("monochrome-photo", "auto", "compact")).toEqual({
      kind: "jpeg",
      quality: 0.72,
    });
  });

  it("respects explicit jpeg and png format overrides", () => {
    expect(choosePageEncoding("monochrome-text", "jpeg", "original")).toEqual({
      kind: "jpeg",
      quality: 0.94,
    });
    expect(choosePageEncoding("color", "png", "compact")).toEqual({ kind: "png" });
  });
});

describe("planPageRender", () => {
  it("omits all image bands for blank pages when optimizeFileSize is on and keepFullFrame is false", () => {
    const plan = planPageRender({
      rgba: whiteBuffer(60, 80),
      baseWidth: 595,
      baseHeight: 842,
      pixelWidth: 60,
      pixelHeight: 80,
      trimMargins: false,
      trimPaddingPt: 0,
      optimizeFileSize: true,
      keepFullFrame: false,
      pageFormat: "auto",
      imageQualityId: "balanced",
    });
    expect(plan).toEqual({
      viewport: { left: 0, top: 0, width: 595, height: 842 },
      bands: [],
    });
  });

  it("keeps full-frame image for page 1 cover thumbnail even when sparse", () => {
    const rgba = whiteBuffer(120, 160);
    fillRect(rgba, 120, 10, 10, 50, 20, 0, 0, 0);
    const plan = planPageRender({
      rgba,
      baseWidth: 600,
      baseHeight: 800,
      pixelWidth: 120,
      pixelHeight: 160,
      trimMargins: false,
      trimPaddingPt: 0,
      optimizeFileSize: true,
      keepFullFrame: true,
      pageFormat: "auto",
      imageQualityId: "balanced",
    });
    expect(plan).toEqual({
      viewport: { left: 0, top: 0, width: 600, height: 800 },
      bands: [
        {
          cropPixels: undefined,
          placement: undefined,
          encoding: { kind: "grayscale-png", bitDepth: 4 },
        },
      ],
    });
  });

  it("classifies monochrome text bands and coloured diagram bands independently on the same page", () => {
    const rgba = whiteBuffer(200, 400);
    // Monochrome black heading at top
    fillRect(rgba, 200, 20, 20, 120, 40, 0, 0, 0);
    // Coloured blue chart separated by a huge blank gap at bottom
    fillRect(rgba, 200, 40, 250, 160, 320, 30, 100, 220);

    const plan = planPageRender({
      rgba,
      baseWidth: 200,
      baseHeight: 400,
      pixelWidth: 200,
      pixelHeight: 400,
      trimMargins: false,
      trimPaddingPt: 0,
      optimizeFileSize: true,
      keepFullFrame: false,
      pageFormat: "auto",
      imageQualityId: "balanced",
    });

    expect(plan.bands).toHaveLength(2);
    expect(plan.bands[0]?.encoding).toEqual({ kind: "grayscale-png", bitDepth: 4 });
    expect(plan.bands[1]?.encoding).toEqual({ kind: "jpeg", quality: 0.85 });
  });
});
