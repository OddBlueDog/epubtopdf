import { describe, expect, it } from "vitest";

import { pngInfo, sniffImageFormat } from "@/core/images/image-format";
import {
  encodeRgbaImage,
  fitDimensions,
  normalizePdfImageToRgba,
} from "@/core/pdf-in/image-encode";
import { IMAGE_QUALITIES } from "@/core/settings";

describe("normalizePdfImageToRgba", () => {
  it("converts RGB 24bpp into opaque RGBA", () => {
    const rgba = normalizePdfImageToRgba(new Uint8Array([10, 20, 30, 40, 50, 60]), 2, 1, 2);
    expect([...rgba]).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
  });

  it("composites translucent RGBA onto white paper", () => {
    const rgba = normalizePdfImageToRgba(new Uint8Array([0, 0, 0, 0]), 1, 1, 3);
    expect([...rgba]).toEqual([255, 255, 255, 255]);
  });

  it("expands 1bpp greyscale rows into RGBA", () => {
    // MSB=1 (white), next bit=0 (black)
    const rgba = normalizePdfImageToRgba(new Uint8Array([0b1000_0000]), 2, 1, 1);
    expect([...rgba]).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
  });
});

describe("fitDimensions", () => {
  it("preserves aspect ratio when capping the longest edge", () => {
    expect(fitDimensions(2000, 1000, 1000)).toEqual({ width: 1000, height: 500 });
    expect(fitDimensions(400, 800, 1600)).toEqual({ width: 400, height: 800 });
  });
});

describe("encodeRgbaImage", () => {
  it("produces a valid PNG in Node environments", async () => {
    const rgba = new Uint8ClampedArray(4 * 3 * 4).fill(180);
    const encoded = await encodeRgbaImage(rgba, 4, 3, IMAGE_QUALITIES.original);
    expect(encoded.mediaType).toBe("image/png");
    expect(sniffImageFormat(encoded.bytes)).toBe("png");
    expect(pngInfo(encoded.bytes)).toMatchObject({ width: 4, height: 3 });
  });
});
