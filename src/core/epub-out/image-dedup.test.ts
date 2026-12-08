import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import { createImageDeduplicator } from "@/core/epub-out/image-dedup";

describe("createImageDeduplicator", () => {
  it("reuses the first registration for byte-identical images of the same media type", () => {
    const dedup = createImageDeduplicator();
    const imgA = new Uint8Array([1, 2, 3, 4, 5]);
    const imgACopy = new Uint8Array([1, 2, 3, 4, 5]);
    const imgB = new Uint8Array([1, 2, 3, 4, 6]);

    expect(dedup.register(imgA, "image/png", "img-1", "images/page-0001.png")).toEqual({
      id: "img-1",
      path: "images/page-0001.png",
      mediaType: "image/png",
      isNew: true,
    });

    expect(dedup.register(imgACopy, "image/png", "img-2", "images/page-0002.png")).toEqual({
      id: "img-1",
      path: "images/page-0001.png",
      mediaType: "image/png",
      isNew: false,
    });

    expect(dedup.register(imgB, "image/png", "img-3", "images/page-0003.png")).toEqual({
      id: "img-3",
      path: "images/page-0003.png",
      mediaType: "image/png",
      isNew: true,
    });
  });

  it("never conflates identical bytes registered under different media types", () => {
    const dedup = createImageDeduplicator();
    const bytes = new Uint8Array([10, 20, 30]);

    const first = dedup.register(bytes, "image/png", "img-1", "images/1.png");
    const second = dedup.register(bytes, "image/jpeg", "img-2", "images/2.jpg");

    expect(first.isNew).toBe(true);
    expect(second.isNew).toBe(true);
    expect(second.path).toBe("images/2.jpg");
  });

  test.prop([fc.array(fc.uint8Array({ minLength: 0, maxLength: 32 }), { maxLength: 30 })])(
    "produces exactly one new entry per distinct byte sequence",
    (blobs) => {
      const dedup = createImageDeduplicator();
      const distinct = new Set(blobs.map((b) => Array.from(b).join(",")));
      let newCount = 0;

      for (let i = 0; i < blobs.length; i++) {
        const blob = blobs[i] ?? new Uint8Array();
        const entry = dedup.register(blob, "image/png", `img-${i}`, `images/${i}.png`);
        newCount += Number(entry.isNew);
      }

      expect(newCount).toBe(distinct.size);
    },
  );
});
