/**
 * Packs OEBPS files into a standards-compliant EPUB Open Container Format (OCF 3.3) ZIP archive:
 * `mimetype` is written as the very first entry, uncompressed (level 0), followed by
 * `META-INF/container.xml` and all `OEBPS/` resources.
 */
import type { Zippable } from "fflate";
import { strToU8, zipSync } from "fflate";

export type EpubArchiveFile = {
  /** Path inside `OEBPS/`, e.g. `content.opf`, `pages/page-0001.xhtml`, `images/page-0001.jpg`. */
  readonly path: string;
  readonly content: string | Uint8Array;
  /** Already-compressed binaries (JPEG/PNG) should be stored uncompressed (`false`). */
  readonly compress?: boolean;
};

const MIMETYPE = "application/epub+zip";
const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;

const isPrecompressedPath = (path: string): boolean => /\.(?:jpe?g|png|webp|woff2)$/iu.test(path);

/** Assembles a valid `.epub` archive backed by its own exact-size `ArrayBuffer`. */
export const packEpub = (oebpsFiles: readonly EpubArchiveFile[]): Uint8Array<ArrayBuffer> => {
  // Insertion order guarantees `mimetype` is entry 0 (OCF requirement).
  const entries: Zippable = {
    mimetype: [strToU8(MIMETYPE), { level: 0 }],
    "META-INF/container.xml": [strToU8(CONTAINER_XML), { level: 6 }],
  };

  for (const file of oebpsFiles) {
    const cleanPath = file.path.replace(/^\/+/u, "");
    const bytes = typeof file.content === "string" ? strToU8(file.content) : file.content;
    const shouldCompress = file.compress ?? !isPrecompressedPath(cleanPath);
    entries[`OEBPS/${cleanPath}`] = [bytes, { level: shouldCompress ? 6 : 0 }];
  }

  const packed = zipSync(entries);
  if (
    packed.buffer instanceof ArrayBuffer &&
    packed.byteOffset === 0 &&
    packed.byteLength === packed.buffer.byteLength
  ) {
    // Zero-copy view backed directly by zipSync's exact-size ArrayBuffer.
    return new Uint8Array(packed.buffer);
  }
  return new Uint8Array(packed);
};
