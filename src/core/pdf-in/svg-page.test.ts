import { describe, expect, it } from "vitest";

import { OPS } from "@/core/pdf-in/pdfjs-runtime";
import type { VectorFontLike, VectorOperatorList } from "@/core/pdf-in/svg-page";
import {
  buildVectorPageSvg,
  createVectorFontRegistry,
  detectEmbeddedFontMediaType,
} from "@/core/pdf-in/svg-page";
import { attr, byLocalName, findAll, findFirst, parseXhtml } from "@/core/xml/dom";

const PAGE_W = 595;
const PAGE_H = 842;
/** Standard unrotated PDF viewport transform mapping bottom-left PDF space → top-left CSS space. */
const TOP_LEFT_TRANSFORM = [1, 0, 0, -1, 0, PAGE_H] as const;

const FAKE_TTF = new Uint8Array([
  0x00, 0x01, 0x00, 0x00, 0x00, 0x0d, 0x00, 0x80, 0x00, 0x03, 0x00, 0x50,
]);
const FAKE_OTF = new Uint8Array([
  0x4f, 0x54, 0x54, 0x4f, 0x00, 0x09, 0x00, 0x80, 0x00, 0x03, 0x00, 0x10,
]);

const glyph = (fontChar: string, width = 500, isSpace = false) => ({
  fontChar,
  unicode: fontChar,
  width,
  isSpace,
  isInFont: !isSpace,
  accent: null,
});

const rectDrawOps = (x: number, y: number, w: number, h: number): readonly number[] => [
  0,
  x,
  y,
  1,
  x + w,
  y,
  1,
  x + w,
  y + h,
  1,
  x,
  y + h,
  4,
];

describe("detectEmbeddedFontMediaType & createVectorFontRegistry", () => {
  it("identifies TrueType and OpenType headers and rejects invalid buffers", () => {
    expect(detectEmbeddedFontMediaType(FAKE_TTF)).toBe("font/ttf");
    expect(detectEmbeddedFontMediaType(FAKE_OTF)).toBe("font/otf");
    expect(
      detectEmbeddedFontMediaType(new Uint8Array([0x74, 0x72, 0x75, 0x65, 0, 0, 0, 0, 0, 0, 0, 0])),
    ).toBe("font/ttf");
    expect(detectEmbeddedFontMediaType(new Uint8Array([1, 2, 3]))).toBeUndefined();
    expect(detectEmbeddedFontMediaType(new Uint8Array(16))).toBeUndefined();
  });

  it("deduplicates registered fonts by source key and defensively copies bytes", () => {
    const registry = createVectorFontRegistry();
    const mutable = new Uint8Array(FAKE_TTF);
    const id1 = registry.registerEmbedded("g_d0_f1", mutable, "font/ttf");
    const id2 = registry.registerEmbedded("g_d0_f1", mutable, "font/ttf");
    const id3 = registry.registerEmbedded("g_d0_f2", FAKE_OTF, "font/otf");
    mutable.fill(0xff);

    expect(id1).toBe("pdf-f1");
    expect(id2).toBe("pdf-f1");
    expect(id3).toBe("pdf-f2");
    expect(registry.fonts()).toHaveLength(2);
    expect(registry.fonts()[0]?.bytes[1]).toBe(0x01);
  });
});

describe("buildVectorPageSvg", () => {
  it("renders embedded-font text with downward leading, kerning snaps, and coalesced paths", () => {
    const fontRegistry = createVectorFontRegistry();
    const fonts: Record<string, VectorFontLike> = {
      f1: {
        loadedName: "g_d0_f1",
        name: "ABC+ArialMT",
        data: FAKE_TTF,
        missingFile: false,
        ascent: 0.9,
        descent: -0.2,
      },
    };
    const opList: VectorOperatorList = {
      fnArray: [
        OPS.setFillRGBColor,
        OPS.constructPath,
        OPS.constructPath,
        OPS.beginText,
        OPS.setFillRGBColor,
        OPS.setFont,
        OPS.setTextMatrix,
        OPS.showText,
        OPS.setLeadingMoveText,
        OPS.showText,
        OPS.nextLine,
        OPS.showText,
        OPS.endText,
      ],
      argsArray: [
        ["#e9531c"],
        [OPS.eoFill, [rectDrawOps(55, 774, 485, 2)]],
        [OPS.eoFill, [rectDrawOps(55, 760, 10, 1)]],
        null,
        ["#395b73"],
        ["f1", 1],
        [[12, 0, 0, 12, 72, 700]],
        [[glyph("\uE015", 722), glyph(" ", 278, true), glyph("\uE024", 667)]],
        [0, -1.2],
        [[glyph("\uE015", 500), -200, glyph("\uE024", 500)]],
        null,
        [[glyph("\uE015", 500)]],
        null,
      ],
    };

    const result = buildVectorPageSvg({
      opList,
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: (id) => fonts[id],
      fontRegistry,
      trimMargins: false,
      trimPaddingPt: 0,
    });

    expect(result).toBeDefined();
    expect(result!.usedFontIds).toEqual(["pdf-f1"]);
    expect(result!.svgMarkup).toBeDefined();

    const doc = parseXhtml(result!.svgMarkup!);
    // Both fill-only paths share identical orange eoFill attributes and coalesce into one <path>.
    const paths = findAll(doc, byLocalName("path"));
    expect(paths).toHaveLength(1);
    expect(attr(paths[0]!, "fill")).toBe("#e9531c");

    const texts = findAll(doc, byLocalName("text"));
    expect(texts).toHaveLength(3);
    expect(attr(texts[0]!, "font-family")).toBe("pdf-f1");
    expect(attr(texts[0]!, "font-weight")).toBeUndefined();

    // Line 1 at y = 842 - 700 = 142; Line 2 moves down by 1.2 * 12 = 14.4 -> 156.4; Line 3 -> 170.8.
    const ys = texts.map((el) => Number(attr(el, "y")));
    expect(ys[0]).toBeCloseTo(142, 2);
    expect(ys[1]).toBeCloseTo(156.4, 2);
    expect(ys[2]).toBeCloseTo(170.8, 2);

    // Line 1 has 2 words separated by space -> 2 <tspan> elements with exact x coordinates.
    const line1Tspans = findAll(texts[0]!, byLocalName("tspan"));
    expect(line1Tspans).toHaveLength(2);
    expect(Number(attr(line1Tspans[0]!, "x"))).toBeCloseTo(72, 2);
    expect(Number(attr(line1Tspans[1]!, "x"))).toBeCloseTo(72 + (0.722 + 0.278) * 12, 2);

    // Line 2 has a large kerning jump (-200 -> +0.2 * 12 = +2.4pt) -> splits into 2 <tspan>s.
    const line2Tspans = findAll(texts[1]!, byLocalName("tspan"));
    expect(line2Tspans).toHaveLength(2);
    expect(Number(attr(line2Tspans[1]!, "x"))).toBeCloseTo(72 + (0.5 + 0.2) * 12, 2);
  });

  it("maps standard unembedded Base-14 fonts with bold/italic flags and rejects unknown missing fonts", () => {
    const fontRegistry = createVectorFontRegistry();
    const stdOps: VectorOperatorList = {
      fnArray: [OPS.beginText, OPS.setFont, OPS.moveText, OPS.showText, OPS.endText],
      argsArray: [null, ["hb", 18], [50, 750], [[glyph("H", 722), glyph("i", 278)]], null],
    };

    const ok = buildVectorPageSvg({
      opList: stdOps,
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: () => ({ name: "Helvetica-BoldOblique", missingFile: true }),
      fontRegistry,
      trimMargins: false,
      trimPaddingPt: 0,
    });
    expect(ok?.usedFontIds).toEqual([]);
    const textEl = findFirst(parseXhtml(ok!.svgMarkup!), byLocalName("text"))!;
    expect(attr(textEl, "font-family")).toContain("Helvetica");
    expect(attr(textEl, "font-weight")).toBe("700");
    expect(attr(textEl, "font-style")).toBe("italic");

    // Non-standard unembedded font must return undefined so the page falls back to raster.
    const rejected = buildVectorPageSvg({
      opList: stdOps,
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: () => ({ name: "ZapfDingbats", missingFile: true }),
      fontRegistry,
      trimMargins: false,
      trimPaddingPt: 0,
    });
    expect(rejected).toBeUndefined();
  });

  it("supports Form XObjects, clip paths, and small inline images, while rejecting full-page scans", () => {
    const fontRegistry = createVectorFontRegistry();
    const logoOps: VectorOperatorList = {
      fnArray: [
        OPS.paintFormXObjectBegin,
        OPS.save,
        OPS.clip,
        OPS.constructPath,
        OPS.transform,
        OPS.paintImageXObject,
        OPS.restore,
        OPS.paintFormXObjectEnd,
      ],
      argsArray: [
        [
          [1, 0, 0, 1, 0, 0],
          [10, 10, 200, 200],
        ],
        null,
        null,
        [OPS.endPath, [rectDrawOps(20, 20, 100, 100)]],
        [52, 0, 0, 21, 36, 274],
        ["img_logo"],
        null,
        [],
      ],
    };

    const ok = buildVectorPageSvg({
      opList: logoOps,
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: () => undefined,
      fontRegistry,
      trimMargins: false,
      trimPaddingPt: 0,
    });
    expect(ok).toBeDefined();
    expect(ok!.imageRefs).toEqual([
      { placeholder: "__SVG_IMG_0__", objId: "img_logo", inlineData: undefined },
    ]);
    const doc = parseXhtml(ok!.svgMarkup!);
    expect(findAll(doc, byLocalName("clippath"))).toHaveLength(2);
    const imageEl = findFirst(doc, byLocalName("image"))!;
    expect(attr(imageEl, "href")).toBe("__SVG_IMG_0__");
    expect(Number(attr(imageEl, "width"))).toBeCloseTo(52, 1);
    expect(Number(attr(imageEl, "height"))).toBeCloseTo(21, 1);

    // Full-page scanned image (>= 70% area) returns undefined -> raster pipeline.
    const scanOps: VectorOperatorList = {
      fnArray: [OPS.transform, OPS.paintImageXObject],
      argsArray: [[PAGE_W, 0, 0, PAGE_H, 0, 0], ["img_scan"]],
    };
    const scan = buildVectorPageSvg({
      opList: scanOps,
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: () => undefined,
      fontRegistry,
      trimMargins: false,
      trimPaddingPt: 0,
    });
    expect(scan).toBeUndefined();
  });

  it("falls back to raster on unsupported operators, blend modes, SMasks, Type3 fonts, and illegal XML chars", () => {
    const fontRegistry = createVectorFontRegistry();
    const run = (
      opList: VectorOperatorList,
      resolveFont: (id: string) => VectorFontLike | undefined = () => ({
        loadedName: "f1",
        data: FAKE_TTF,
      }),
    ) =>
      buildVectorPageSvg({
        opList,
        viewportTransform: TOP_LEFT_TRANSFORM,
        pageWidth: PAGE_W,
        pageHeight: PAGE_H,
        resolveFont,
        fontRegistry,
        trimMargins: false,
        trimPaddingPt: 0,
      });

    // Shading fill
    expect(run({ fnArray: [OPS.shadingFill], argsArray: [["sh1"]] })).toBeUndefined();
    // Non-normal blend mode
    expect(run({ fnArray: [OPS.setGState], argsArray: [[[["BM", "multiply"]]]] })).toBeUndefined();
    // Soft mask
    expect(
      run({ fnArray: [OPS.setGState], argsArray: [[[["SMask", { subtype: "Alpha" }]]]] }),
    ).toBeUndefined();
    // Type3 font
    expect(
      run({ fnArray: [OPS.setFont], argsArray: [["f1", 12]] }, () => ({ isType3Font: true })),
    ).toBeUndefined();
    // Illegal XML control char in glyph
    expect(
      run({
        fnArray: [OPS.beginText, OPS.setFont, OPS.showText, OPS.endText],
        argsArray: [null, ["f1", 12], [[glyph("\u0007", 500)]], null],
      }),
    ).toBeUndefined();
    // Text clipping rendering mode (>= 4)
    expect(run({ fnArray: [OPS.setTextRenderingMode], argsArray: [[4]] })).toBeUndefined();
  });

  it("omits svgMarkup on blank pages and trims viewport & viewBox when trimMargins is enabled", () => {
    const fontRegistry = createVectorFontRegistry();
    const blank = buildVectorPageSvg({
      opList: { fnArray: [OPS.save, OPS.restore], argsArray: [null, null] },
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: () => undefined,
      fontRegistry,
      trimMargins: false,
      trimPaddingPt: 0,
    });
    expect(blank?.svgMarkup).toBeUndefined();

    const boxed = buildVectorPageSvg({
      opList: {
        fnArray: [OPS.setFillRGBColor, OPS.constructPath],
        argsArray: [["#000000"], [OPS.fill, [rectDrawOps(100, 600, 200, 50)]]],
      },
      viewportTransform: TOP_LEFT_TRANSFORM,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      resolveFont: () => undefined,
      fontRegistry,
      trimMargins: true,
      trimPaddingPt: 10,
    });
    expect(boxed?.viewport).toEqual({
      left: 90,
      top: 182,
      width: 220,
      height: 70,
    });
    const svg = findFirst(parseXhtml(boxed!.svgMarkup!), byLocalName("svg"))!;
    expect(attr(svg, "viewbox")).toBe("90 182 220 70");
  });
});
