/**
 * Encodes rendered PDF pages and extracted PDF images into EPUB-ready JPEG or PNG bytes,
 * respecting the chosen `ImageQualityProfile` and flattening alpha onto white paper.
 */
import { encodeRgbPng } from "@/core/images/png-encoder";
import type { EncodedImage } from "@/core/pdf-in/model";
import type { ImageQualityProfile } from "@/core/settings";

const MAX_EDGE = 4096;

/** Normalises PDF.js raw image bytes (1bpp greyscale, 24bpp RGB, or 32bpp RGBA) to opaque RGBA. */
export const normalizePdfImageToRgba = (
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  kind: number,
): Uint8ClampedArray => {
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);

  if (kind === 3 && data.length >= pixelCount * 4) {
    // RGBA_32BPP: composite over opaque white.
    for (let i = 0; i < pixelCount; i++) {
      const offset = i * 4;
      const alpha = (data[offset + 3] ?? 255) / 255;
      const inv = 1 - alpha;
      out[offset] = Math.round((data[offset] ?? 255) * alpha + 255 * inv);
      out[offset + 1] = Math.round((data[offset + 1] ?? 255) * alpha + 255 * inv);
      out[offset + 2] = Math.round((data[offset + 2] ?? 255) * alpha + 255 * inv);
      out[offset + 3] = 255;
    }
    return out;
  }

  if (kind === 2 && data.length >= pixelCount * 3) {
    // RGB_24BPP
    for (let i = 0; i < pixelCount; i++) {
      const src = i * 3;
      const dst = i * 4;
      out[dst] = data[src] ?? 255;
      out[dst + 1] = data[src + 1] ?? 255;
      out[dst + 2] = data[src + 2] ?? 255;
      out[dst + 3] = 255;
    }
    return out;
  }

  // GRAYSCALE_1BPP (packed 8 pixels per byte, MSB first, padded per row)
  const rowBytes = Math.ceil(width / 8);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = data[y * rowBytes + (x >> 3)] ?? 0;
      const bit = (byte >> (7 - (x & 7))) & 1;
      const value = bit === 1 ? 255 : 0;
      const dst = (y * width + x) * 4;
      out[dst] = value;
      out[dst + 1] = value;
      out[dst + 2] = value;
      out[dst + 3] = 255;
    }
  }
  return out;
};

/** Computes target dimensions capped by `maxDimension` while keeping aspect ratio intact. */
export const fitDimensions = (
  width: number,
  height: number,
  maxDimension: number | undefined,
): { readonly width: number; readonly height: number } => {
  const longest = Math.max(width, height, 1);
  const limit = Math.min(maxDimension ?? MAX_EDGE, MAX_EDGE);
  if (longest <= limit) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = limit / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

/**
 * Encodes an RGBA pixel buffer as JPEG or lossless RGB PNG according to `profile`.
 * Uses `OffscreenCanvas` for JPEG compression and high-quality downscaling when available
 * (browsers & Web Workers), and falls back cleanly to lossless RGB PNG in Node tests.
 */
export const encodeRgbaImage = async (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  profile: ImageQualityProfile,
  preferJpeg = false,
): Promise<EncodedImage> => {
  const target = fitDimensions(width, height, profile.maxDimension);
  const wantJpeg = profile.jpegQuality !== undefined || preferJpeg;
  const needsResize = target.width !== width || target.height !== height;

  if (typeof OffscreenCanvas !== "undefined" && (wantJpeg || needsResize)) {
    const source = new OffscreenCanvas(width, height);
    const sourceCtx = source.getContext("2d");
    if (sourceCtx !== null) {
      const imageData = sourceCtx.createImageData(width, height);
      imageData.data.set(rgba);
      sourceCtx.putImageData(imageData, 0, 0);

      let outputCanvas = source;
      if (needsResize) {
        outputCanvas = new OffscreenCanvas(target.width, target.height);
        const targetCtx = outputCanvas.getContext("2d");
        if (targetCtx !== null) {
          targetCtx.fillStyle = "#ffffff";
          targetCtx.fillRect(0, 0, target.width, target.height);
          targetCtx.imageSmoothingQuality = "high";
          targetCtx.drawImage(source, 0, 0, target.width, target.height);
        }
      }

      if (wantJpeg) {
        const blob = await outputCanvas.convertToBlob({
          type: "image/jpeg",
          quality: profile.jpegQuality ?? 0.88,
        });
        return {
          bytes: new Uint8Array(await blob.arrayBuffer()),
          mediaType: "image/jpeg",
          width: outputCanvas.width,
          height: outputCanvas.height,
        };
      }

      const finalCtx = outputCanvas.getContext("2d");
      if (finalCtx !== null) {
        const resized = finalCtx.getImageData(0, 0, outputCanvas.width, outputCanvas.height).data;
        return {
          bytes: encodeRgbPng(outputCanvas.width, outputCanvas.height, resized),
          mediaType: "image/png",
          width: outputCanvas.width,
          height: outputCanvas.height,
        };
      }
    }
  }

  return {
    bytes: encodeRgbPng(width, height, rgba),
    mediaType: "image/png",
    width,
    height,
  };
};
