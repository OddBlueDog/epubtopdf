import { describe, expect, it } from "vitest";

import { CONVERSION_DIRECTIONS, parseDirection } from "@/core/conversion-direction";

describe("conversion-direction", () => {
  it("parses valid directions and defaults safely to epub-to-pdf", () => {
    expect(parseDirection("pdf-to-epub")).toBe("pdf-to-epub");
    expect(parseDirection("epub-to-pdf")).toBe("epub-to-pdf");
    expect(parseDirection("anything-else")).toBe("epub-to-pdf");
    expect(parseDirection(null)).toBe("epub-to-pdf");
  });

  it("describes symmetric formats for both directions", () => {
    expect(CONVERSION_DIRECTIONS["epub-to-pdf"]).toMatchObject({
      inputFormat: "EPUB",
      outputFormat: "PDF",
      outputMimeType: "application/pdf",
    });
    expect(CONVERSION_DIRECTIONS["pdf-to-epub"]).toMatchObject({
      inputFormat: "PDF",
      outputFormat: "EPUB",
      outputMimeType: "application/epub+zip",
    });
  });
});
