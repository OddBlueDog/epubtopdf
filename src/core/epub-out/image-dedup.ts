/**
 * Exact content-based image deduplicator for EPUB archives.
 * Buckets images by `(mediaType, byteLength, FNV-1a-32)` and confirms byte-for-byte
 * equality before reusing an existing archive path, preventing hash collisions while
 * letting repeated pages or logos share one file in the EPUB.
 */
import type { EncodedImageMediaType } from "@/core/pdf-in/model";

export type RegisteredImage = {
  readonly id: string;
  readonly path: string;
  readonly mediaType: EncodedImageMediaType;
  /** `true` when this image must be written to the archive & OPF manifest; `false` when reused. */
  readonly isNew: boolean;
};

type StoredBucketEntry = {
  readonly id: string;
  readonly path: string;
  readonly mediaType: EncodedImageMediaType;
  readonly bytes: Uint8Array;
};

export type ImageDeduplicator = {
  readonly register: (
    bytes: Uint8Array,
    mediaType: EncodedImageMediaType,
    preferredId: string,
    preferredPath: string,
  ) => RegisteredImage;
};

const FNV_OFFSET_BASIS = 0x811c_9dc5;
const FNV_PRIME = 0x0100_0193;

const hashBytes = (bytes: Uint8Array): number => {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash;
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
};

/** Creates a stateful per-EPUB deduplicator instance. */
export const createImageDeduplicator = (): ImageDeduplicator => {
  const buckets = new Map<string, StoredBucketEntry[]>();

  return {
    register: (bytes, mediaType, preferredId, preferredPath) => {
      const key = `${mediaType}:${bytes.byteLength}:${hashBytes(bytes)}`;
      const bucket = buckets.get(key);
      if (bucket === undefined) {
        buckets.set(key, [{ id: preferredId, path: preferredPath, mediaType, bytes }]);
      } else {
        for (const existing of bucket) {
          if (bytesEqual(existing.bytes, bytes)) {
            return {
              id: existing.id,
              path: existing.path,
              mediaType: existing.mediaType,
              isNew: false,
            };
          }
        }
        bucket.push({ id: preferredId, path: preferredPath, mediaType, bytes });
      }
      return { id: preferredId, path: preferredPath, mediaType, isNew: true };
    },
  };
};
