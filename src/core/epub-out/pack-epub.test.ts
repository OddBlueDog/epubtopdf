import { describe, expect, it } from "vitest";

import { packEpub } from "@/core/epub-out/pack-epub";

describe("packEpub", () => {
  it("stores uncompressed mimetype as the very first ZIP entry per EPUB OCF 3.3", () => {
    const bytes = packEpub([
      { path: "content.opf", content: "<package/>" },
      { path: "images/cover.png", content: new Uint8Array([1, 2, 3, 4]) },
    ]);

    // ZIP local file header starts with PK\x03\x04; bytes 8-9 are compression method (0 = store),
    // bytes 26-27 are filename length (8 = "mimetype"), bytes 30..37 are "mimetype",
    // followed immediately by the uncompressed 20-byte string "application/epub+zip".
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, false)).toBe(0x504b0304);
    expect(view.getUint16(8, true)).toBe(0); // uncompressed!
    const nameLen = view.getUint16(26, true);
    const extraLen = view.getUint16(28, true);
    const name = new TextDecoder().decode(bytes.subarray(30, 30 + nameLen));
    const payload = new TextDecoder().decode(
      bytes.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + 20),
    );
    expect(name).toBe("mimetype");
    expect(payload).toBe("application/epub+zip");
    // Exact-size transferable ArrayBuffer with no extra padding.
    expect(bytes.byteOffset).toBe(0);
    expect(bytes.buffer.byteLength).toBe(bytes.byteLength);
  });
});
