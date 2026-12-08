import { describe, expect, it, vi } from "vitest";

import { pngInfo, sniffImageFormat } from "@/core/images/image-format";
import type { CanvasDrawTarget, EncodableCanvas } from "@/core/pdf-in/image-encode";
import {
  encodeCanvasWithFactory,
  encodeGrayscaleImage,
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

describe("encodeCanvasImage", () => {
  it("encodes directly via convertToBlob with zero intermediate canvas when uncropped", async () => {
    const convertToBlob = vi.fn<EncodableCanvas["convertToBlob"]>(() =>
      Promise.resolve(new Blob([new Uint8Array([0xff, 0xd8, 0xff])])),
    );
    const createCanvas = vi.fn<(w: number, h: number) => CanvasDrawTarget<EncodableCanvas>>();
    const fakeSource: EncodableCanvas = { width: 800, height: 1200, convertToBlob };

    const result = await encodeCanvasWithFactory(
      fakeSource,
      IMAGE_QUALITIES.balanced,
      true,
      createCanvas,
    );

    expect(createCanvas).not.toHaveBeenCalled();
    expect(convertToBlob).toHaveBeenCalledWith({ type: "image/jpeg", quality: 0.88 });
    expect(result).toMatchObject({ mediaType: "image/jpeg", width: 800, height: 1200 });
  });

  it("uses native lossless PNG encoding when preferJpeg is false and profile has no jpegQuality", async () => {
    const convertToBlob = vi.fn<EncodableCanvas["convertToBlob"]>(() =>
      Promise.resolve(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])])),
    );
    const fakeSource: EncodableCanvas = { width: 600, height: 800, convertToBlob };

    const createCanvas = vi.fn<(w: number, h: number) => CanvasDrawTarget<EncodableCanvas>>();
    const result = await encodeCanvasWithFactory(
      fakeSource,
      IMAGE_QUALITIES.original,
      false,
      createCanvas,
    );
    expect(convertToBlob).toHaveBeenCalledWith({ type: "image/png" });
    expect(result).toMatchObject({ mediaType: "image/png", width: 600, height: 800 });
  });

  it("crops via drawImage onto a single temporary canvas and resets it afterwards", async () => {
    const drawImage =
      vi.fn<
        (
          image: EncodableCanvas,
          sx: number,
          sy: number,
          sw: number,
          sh: number,
          dx: number,
          dy: number,
          dw: number,
          dh: number,
        ) => void
      >();
    const fillRect = vi.fn<(x: number, y: number, w: number, h: number) => void>();
    const destConvert = vi.fn<EncodableCanvas["convertToBlob"]>(() =>
      Promise.resolve(new Blob([new Uint8Array([1, 2, 3])])),
    );
    const destCanvas: CanvasDrawTarget<EncodableCanvas> = {
      width: 0,
      height: 0,
      convertToBlob: destConvert,
      getContext: () => ({
        fillStyle: "",
        fillRect,
        imageSmoothingQuality: "high",
        drawImage,
      }),
    };
    const createCanvas = vi.fn<(w: number, h: number) => CanvasDrawTarget<EncodableCanvas>>(
      (w, h) => {
        destCanvas.width = w;
        destCanvas.height = h;
        return destCanvas;
      },
    );
    const fakeSource: EncodableCanvas = {
      width: 1000,
      height: 1000,
      convertToBlob: vi.fn<EncodableCanvas["convertToBlob"]>(),
    };

    const result = await encodeCanvasWithFactory(
      fakeSource,
      IMAGE_QUALITIES.compact,
      true,
      createCanvas,
      { left: 100, top: 200, right: 600, bottom: 700 },
    );

    expect(createCanvas).toHaveBeenCalledWith(500, 500);
    expect(drawImage).toHaveBeenCalledWith(fakeSource, 100, 200, 500, 500, 0, 0, 500, 500);
    expect(destConvert).toHaveBeenCalledWith({ type: "image/jpeg", quality: 0.72 });
    expect(result).toMatchObject({ mediaType: "image/jpeg", width: 500, height: 500 });
    // Temporary canvas must be freed in `finally`.
    expect(destCanvas.width).toBe(0);
    expect(destCanvas.height).toBe(0);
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

describe("encodeGrayscaleImage", () => {
  it("encodes a cropped sub-region as a 4-bit grayscale PNG with exact cropped dimensions", () => {
    const rgba = new Uint8ClampedArray(10 * 8 * 4).fill(255);
    const encoded = encodeGrayscaleImage(rgba, 10, 8, 4, {
      left: 2,
      top: 1,
      right: 8,
      bottom: 6,
    });
    expect(encoded.mediaType).toBe("image/png");
    expect(encoded.width).toBe(6);
    expect(encoded.height).toBe(5);
    expect(pngInfo(encoded.bytes)).toMatchObject({
      width: 6,
      height: 5,
      colorType: 0,
      bitDepth: 4,
    });
  });
});
