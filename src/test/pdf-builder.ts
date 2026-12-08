/**
 * Builds small, valid PDF files in memory for unit and integration tests.
 * Computes exact xref byte offsets automatically so every generated PDF passes PDF.js strictly.
 */

export type PdfFixtureText = {
  readonly text: string;
  readonly x: number;
  /** Y position measured from the bottom of the page (PDF user space). */
  readonly y: number;
  readonly fontSize?: number;
  readonly font?: "F1" | "F2" | "F3" | "F4";
  /** Optional RGB fill colour in [0, 1] triples. */
  readonly rgb?: readonly [number, number, number];
};

export type PdfFixtureLink = {
  /** Rectangle [x1, y1, x2, y2] in PDF user space (bottom-left origin). */
  readonly rect: readonly [number, number, number, number];
  readonly url?: string;
  /** Zero-based target page index for internal links. */
  readonly targetPageIndex?: number;
};

export type PdfFixturePage = {
  readonly width?: number;
  readonly height?: number;
  readonly texts?: readonly PdfFixtureText[];
  readonly links?: readonly PdfFixtureLink[];
};

export type PdfFixtureOutline = {
  readonly title: string;
  readonly pageIndex: number;
};

export type PdfFixtureOptions = {
  readonly title?: string;
  readonly author?: string;
  readonly subject?: string;
  readonly pages?: readonly PdfFixturePage[];
  readonly outline?: readonly PdfFixtureOutline[];
};

const escapePdfString = (value: string): string =>
  value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");

const buildPageStream = (texts: readonly PdfFixtureText[]): string => {
  const lines: string[] = ["BT"];
  for (const item of texts) {
    const font = item.font ?? "F1";
    const size = item.fontSize ?? 12;
    const [r, g, b] = item.rgb ?? [0, 0, 0];
    lines.push(
      `${r} ${g} ${b} rg`,
      `/${font} ${size} Tf`,
      `1 0 0 1 ${item.x} ${item.y} Tm`,
      `(${escapePdfString(item.text)}) Tj`,
    );
  }
  lines.push("ET");
  return lines.join("\n");
};

/**
 * Generates a real binary PDF with up to 4 built-in Type1 fonts:
 * - F1: Times-Roman (serif)
 * - F2: Helvetica-Bold (sans-serif bold)
 * - F3: Times-Italic (serif italic)
 * - F4: Courier (monospace)
 */
export const buildPdf = ({
  title,
  author,
  subject,
  pages = [{ texts: [{ text: "Hello PDF World", x: 72, y: 720, fontSize: 16 }] }],
  outline = [],
}: PdfFixtureOptions = {}): Uint8Array => {
  const objects: string[] = [];
  const alloc = (body = ""): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = alloc();
  const pagesId = alloc();
  const font1Id = alloc("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>");
  const font2Id = alloc("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const font3Id = alloc("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic >>");
  const font4Id = alloc("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");

  const pageIds: number[] = pages.map(() => alloc());

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pageId = pageIds[i];
    if (page === undefined || pageId === undefined) {
      continue;
    }
    const width = page.width ?? 612;
    const height = page.height ?? 792;
    const stream = buildPageStream(page.texts ?? []);
    const contentId = alloc(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);

    const annotIds: number[] = [];
    for (const link of page.links ?? []) {
      const [x1, y1, x2, y2] = link.rect;
      if (link.url !== undefined) {
        annotIds.push(
          alloc(
            `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /A << /S /URI /URI (${escapePdfString(link.url)}) >> >>`,
          ),
        );
      } else if (link.targetPageIndex !== undefined) {
        const destPageId = pageIds[link.targetPageIndex];
        if (destPageId !== undefined) {
          annotIds.push(
            alloc(
              `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /Dest [${destPageId} 0 R /Fit] >>`,
            ),
          );
        }
      }
    }

    const annotsEntry =
      annotIds.length > 0 ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
    objects[pageId - 1] =
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R /F3 ${font3Id} 0 R /F4 ${font4Id} 0 R >> >>${annotsEntry} >>`;
  }

  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let outlinesEntry = "";
  if (outline.length > 0) {
    const outlineRootId = alloc();
    const itemIds = outline.map(() => alloc());
    for (let i = 0; i < outline.length; i++) {
      const entry = outline[i];
      const itemId = itemIds[i];
      const destPageId = entry === undefined ? undefined : pageIds[entry.pageIndex];
      if (entry === undefined || itemId === undefined || destPageId === undefined) {
        continue;
      }
      const prev = i > 0 ? ` /Prev ${itemIds[i - 1]} 0 R` : "";
      const next = i < outline.length - 1 ? ` /Next ${itemIds[i + 1]} 0 R` : "";
      objects[itemId - 1] =
        `<< /Title (${escapePdfString(entry.title)}) /Parent ${outlineRootId} 0 R${prev}${next} /Dest [${destPageId} 0 R /Fit] >>`;
    }
    const firstId = itemIds[0];
    const lastId = itemIds.at(-1);
    if (firstId !== undefined && lastId !== undefined) {
      objects[outlineRootId - 1] =
        `<< /Type /Outlines /First ${firstId} 0 R /Last ${lastId} 0 R /Count ${outline.length} >>`;
      outlinesEntry = ` /Outlines ${outlineRootId} 0 R`;
    }
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R${outlinesEntry} >>`;

  const infoFields: string[] = [];
  if (title !== undefined) {
    infoFields.push(`/Title (${escapePdfString(title)})`);
  }
  if (author !== undefined) {
    infoFields.push(`/Author (${escapePdfString(author)})`);
  }
  if (subject !== undefined) {
    infoFields.push(`/Subject (${escapePdfString(subject)})`);
  }
  const infoId = infoFields.length > 0 ? alloc(`<< ${infoFields.join(" ")} >>`) : undefined;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${objects[i] ?? ""}\nendobj\n`;
  }
  const xrefPos = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  const infoRef = infoId === undefined ? "" : ` /Info ${infoId} 0 R`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R${infoRef} >>\nstartxref\n${xrefPos}\n%%EOF`;

  return new TextEncoder().encode(out);
};
