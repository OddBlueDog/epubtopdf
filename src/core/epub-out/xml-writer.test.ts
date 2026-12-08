import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import {
  escapeXmlAttr,
  escapeXmlText,
  mediaTypeExtension,
  stripInvalidXmlChars,
} from "@/core/epub-out/xml-writer";

describe("xml-writer", () => {
  it("strips forbidden XML 1.0 control characters while preserving tabs and newlines", () => {
    expect(stripInvalidXmlChars("a\u0000b\u0007c\td\ne\u001Ff")).toBe("abc\td\nef");
  });

  it("escapes special XML text and attribute characters", () => {
    expect(escapeXmlText("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
    expect(escapeXmlAttr(`"quoted" & 'single'`)).toBe("&quot;quoted&quot; &amp; &#39;single&#39;");
  });

  test.prop([fc.string()])("escaped attribute text never contains raw <, >, or quotes", (input) => {
    const out = escapeXmlAttr(input);
    expect(out).not.toMatch(/[<>"']/u);
  });

  it("maps image media types to extensions", () => {
    expect(mediaTypeExtension("image/jpeg")).toBe("jpg");
    expect(mediaTypeExtension("image/png")).toBe("png");
  });
});
