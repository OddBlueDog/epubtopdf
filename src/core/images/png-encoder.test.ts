import { fc, test } from "@fast-check/vitest";
import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";

import { isDirectlyEmbeddablePng, pngInfo, sniffImageFormat } from "@/core/images/image-format";
import { crc32, encodeGrayscalePng, encodeRgbPng } from "@/core/images/png-encoder";

/** Pulls the (single) IDAT payload out of a PNG produced by the encoder. */
const idatOf = (png: Uint8Array): Uint8Array => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  while (offset < png.length) {
    const length = view.getUint32(offset);
    const type = String.fromCodePoint(...png.subarray(offset + 4, offset + 8));
    if (type === "IDAT") {
      return png.subarray(offset + 8, offset + 8 + length);
    }
    offset += 12 + length;
  }
  throw new Error("no IDAT");
};

const image = fc
  .record({ width: fc.integer({ min: 1, max: 24 }), height: fc.integer({ min: 1, max: 24 }) })
  .chain(({ width, height }) =>
    fc
      .uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 })
      .map((rgba) => ({ width, height, rgba })),
  );

describe("crc32", () => {
  it("matches the well-known IEND checksum", () => {
    expect(crc32(new TextEncoder().encode("IEND"))).toBe(0xae426082);
  });
});

describe("encodeRgbPng", () => {
  test.prop([image])(
    "produces a directly embeddable RGB PNG with the right size",
    ({ width, height, rgba }) => {
      const png = encodeRgbPng(width, height, rgba);
      expect(sniffImageFormat(png)).toBe("png");
      const info = pngInfo(png);
      expect(info).toMatchObject({ width, height, colorType: 2, bitDepth: 8 });
      expect(info !== undefined && isDirectlyEmbeddablePng(info)).toBe(true);
    },
  );

  test.prop([image])("stores every pixel's RGB values losslessly", ({ width, height, rgba }) => {
    const raw = unzlibSync(idatOf(encodeRgbPng(width, height, rgba)));
    const stride = width * 3 + 1;
    expect(raw.length).toBe(stride * height);
    for (let y = 0; y < height; y++) {
      expect(raw[y * stride]).toBe(0);
      for (let x = 0; x < width; x++) {
        for (let channel = 0; channel < 3; channel++) {
          expect(raw[y * stride + 1 + x * 3 + channel]).toBe(rgba[(y * width + x) * 4 + channel]);
        }
      }
    }
  });

  it("rejects pixel buffers of the wrong size", () => {
    expect(() => encodeRgbPng(2, 2, new Uint8Array(3))).toThrow(RangeError);
  });
});

const monochromeImage = fc
  .record({ width: fc.integer({ min: 1, max: 25 }), height: fc.integer({ min: 1, max: 25 }) })
  .chain(({ width, height }) =>
    fc.uint8Array({ minLength: width * height, maxLength: width * height }).map((grays) => {
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < grays.length; i++) {
        const value = grays[i] ?? 0;
        rgba[i * 4] = value;
        rgba[i * 4 + 1] = value;
        rgba[i * 4 + 2] = value;
        rgba[i * 4 + 3] = 255;
      }
      return { width, height, grays, rgba };
    }),
  );

describe("encodeGrayscalePng", () => {
  test.prop([monochromeImage])(
    "encodes 8-bit grayscale PNG losslessly for every monochrome pixel",
    ({ width, height, grays, rgba }) => {
      const png = encodeGrayscalePng(width, height, rgba, 8);
      expect(sniffImageFormat(png)).toBe("png");
      const info = pngInfo(png);
      expect(info).toMatchObject({ width, height, colorType: 0, bitDepth: 8 });
      expect(info !== undefined && isDirectlyEmbeddablePng(info)).toBe(true);

      const raw = unzlibSync(idatOf(png));
      const stride = width + 1;
      expect(raw.length).toBe(stride * height);
      for (let y = 0; y < height; y++) {
        expect(raw[y * stride]).toBe(0);
        for (let x = 0; x < width; x++) {
          expect(raw[y * stride + 1 + x]).toBe(grays[y * width + x]);
        }
      }
    },
  );

  test.prop([monochromeImage])(
    "encodes 4-bit grayscale PNG with exact 16-level quantisation and odd/even width packing",
    ({ width, height, grays, rgba }) => {
      const png = encodeGrayscalePng(width, height, rgba, 4);
      expect(sniffImageFormat(png)).toBe("png");
      const info = pngInfo(png);
      expect(info).toMatchObject({ width, height, colorType: 0, bitDepth: 4 });
      expect(info !== undefined && isDirectlyEmbeddablePng(info)).toBe(true);

      const raw = unzlibSync(idatOf(png));
      const rowBytes = Math.ceil(width / 2);
      const stride = rowBytes + 1;
      expect(raw.length).toBe(stride * height);
      for (let y = 0; y < height; y++) {
        expect(raw[y * stride]).toBe(0);
        for (let x = 0; x < width; x++) {
          const packed = raw[y * stride + 1 + (x >> 1)] ?? 0;
          const shift = (1 - (x & 1)) * 4;
          const decodedNibble = (packed >> shift) & 0x0f;
          expect(decodedNibble).toBe(Math.round((grays[y * width + x] ?? 0) / 17));
        }
      }
    },
  );

  it("encodes a cropped pixel region identically to cropping before encoding", () => {
    const width = 10;
    const height = 8;
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 2; y < 6; y++) {
      for (let x = 3; x < 8; x++) {
        const shade = (y * 23 + x * 17) & 0xff;
        const offset = (y * width + x) * 4;
        rgba[offset] = shade;
        rgba[offset + 1] = shade;
        rgba[offset + 2] = shade;
      }
    }
    const region = { left: 3, top: 2, right: 8, bottom: 6 };
    const regionPng = encodeGrayscalePng(width, height, rgba, 4, region);
    expect(pngInfo(regionPng)).toMatchObject({ width: 5, height: 4, colorType: 0, bitDepth: 4 });

    const croppedRgba = new Uint8ClampedArray(5 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      const srcStart = ((2 + y) * width + 3) * 4;
      croppedRgba.set(rgba.subarray(srcStart, srcStart + 5 * 4), y * 5 * 4);
    }
    expect(regionPng).toEqual(encodeGrayscalePng(5, 4, croppedRgba, 4));
  });

  it("rejects mismatched RGBA buffer lengths", () => {
    expect(() => encodeGrayscalePng(3, 3, new Uint8Array(8), 4)).toThrow(RangeError);
  });
});
