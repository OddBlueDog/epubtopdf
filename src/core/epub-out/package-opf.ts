/**
 * Serialises the EPUB 3 Package Document (`OEBPS/content.opf`), supporting both
 * pre-paginated (fixed-layout) and reflowable renditions, cover metadata and EPUB 2 NCX fallback.
 */
import { escapeXmlAttr, escapeXmlText } from "@/core/epub-out/xml-writer";

export type OpfManifestEntry = {
  readonly id: string;
  /** Path relative to `OEBPS/`. */
  readonly href: string;
  readonly mediaType: string;
  readonly properties?: readonly string[];
};

export type OpfSpineEntry = {
  readonly idref: string;
  readonly linear?: boolean;
  readonly properties?: readonly string[];
};

export type PackageOpfInput = {
  readonly bookId: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly language: string;
  readonly subject?: string | undefined;
  readonly modifiedIso: string;
  readonly fixedLayout: boolean;
  /** Value for `rendition:spread` when `fixedLayout` is true (`auto` | `none` | `landscape`). */
  readonly renditionSpread: string;
  /** Manifest item id of the cover image, if any. */
  readonly coverImageId?: string | undefined;
  readonly manifest: readonly OpfManifestEntry[];
  readonly spine: readonly OpfSpineEntry[];
  readonly ncxId?: string | undefined;
};

const renderManifestItem = (item: OpfManifestEntry): string => {
  const props =
    item.properties !== undefined && item.properties.length > 0
      ? ` properties="${escapeXmlAttr(item.properties.join(" "))}"`
      : "";
  return `    <item id="${escapeXmlAttr(item.id)}" href="${escapeXmlAttr(item.href)}" media-type="${escapeXmlAttr(item.mediaType)}"${props}/>`;
};

const renderSpineItem = (item: OpfSpineEntry): string => {
  const linear = item.linear === false ? ' linear="no"' : "";
  const props =
    item.properties !== undefined && item.properties.length > 0
      ? ` properties="${escapeXmlAttr(item.properties.join(" "))}"`
      : "";
  return `    <itemref idref="${escapeXmlAttr(item.idref)}"${linear}${props}/>`;
};

export const renderPackageOpf = ({
  bookId,
  title,
  authors,
  language,
  subject,
  modifiedIso,
  fixedLayout,
  renditionSpread,
  coverImageId,
  manifest,
  spine,
  ncxId,
}: PackageOpfInput): string => {
  const creatorTags = authors
    .map((author) => `    <dc:creator>${escapeXmlText(author)}</dc:creator>`)
    .join("\n");
  const subjectTag =
    subject === undefined || subject === ""
      ? ""
      : `\n    <dc:subject>${escapeXmlText(subject)}</dc:subject>`;
  const coverMeta =
    coverImageId === undefined
      ? ""
      : `\n    <meta name="cover" content="${escapeXmlAttr(coverImageId)}"/>`;

  const renditionMeta = fixedLayout
    ? `\n    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:orientation">auto</meta>
    <meta property="rendition:spread">${escapeXmlText(renditionSpread)}</meta>`
    : `\n    <meta property="rendition:layout">reflowable</meta>`;

  const spineTocAttr = ncxId === undefined ? "" : ` toc="${escapeXmlAttr(ncxId)}"`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" prefix="rendition: http://www.idpf.org/vocab/rendition/#">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${escapeXmlText(bookId)}</dc:identifier>
    <dc:title>${escapeXmlText(title)}</dc:title>
${creatorTags ? `${creatorTags}\n` : ""}    <dc:language>${escapeXmlText(language)}</dc:language>${subjectTag}
    <meta property="dcterms:modified">${escapeXmlText(modifiedIso)}</meta>${renditionMeta}${coverMeta}
  </metadata>
  <manifest>
${manifest.map((item) => renderManifestItem(item)).join("\n")}
  </manifest>
  <spine${spineTocAttr}>
${spine.map((item) => renderSpineItem(item)).join("\n")}
  </spine>
</package>
`;
};
