# EPUB ⇄ PDF

**[▶ Open the app: epubtopdf.pages.dev](https://epubtopdf.pages.dev/)**

Convert between EPUB e-books and PDFs entirely in the browser — no uploads, no server.

### EPUB → PDF

- **Publisher layout (default):** keeps the book's own fonts (including obfuscated embedded
  fonts), CSS sizes, indents, spacing, alignment and colours via a real CSS cascade.
- **Custom layout:** re-typesets the book with your typeface, size, spacing and alignment.
- **Print exact copy:** renders the original XHTML/CSS with the browser engine in a sandboxed
  iframe and opens the print dialog (Save as PDF) for pixel-exact output.

### PDF → EPUB

- **Original layout (default):** builds a fixed-layout EPUB 3 (`pre-paginated`) preserving every
  PDF page's exact visual appearance (fonts, columns, equations, diagrams, colours) with a
  selectable/searchable text overlay, preserved internal & web links, cover image, PDF outline
  navigation, configurable render sharpness (150–300 DPI), spread mode and optional margin trimming.
- **Reflowable layout:** detects multi-column reading order, strips repeated running headers and
  page numbers, rejoins hyphenated line breaks, extracts embedded figures, and preserves PDF
  styling or re-typesets with custom typography and chapter splitting.

### Batch & privacy

- Dedicated Web Workers per job (terminated on completion or cancel), per-file download, ZIP of
  selected PDFs or EPUBs, and strict CSP with zero external network calls.

## Scripts

| Command         | What it does                                           |
| --------------- | ------------------------------------------------------ |
| `pnpm dev`      | Vite dev server                                        |
| `pnpm build`    | Typecheck + production build (with a strict CSP)       |
| `pnpm test`     | Vitest unit, property-based (fast-check) and e2e tests |
| `pnpm coverage` | Tests with V8 coverage                                 |
| `pnpm lint`     | Oxlint, type-aware, warnings are errors                |
| `pnpm format`   | Oxfmt (imports and Tailwind classes sorted)            |
| `pnpm check`    | Format check, lint, typecheck and tests                |

## Architecture

```
src/core/            framework-free, runs in workers (and in Node for tests)
  epub/              unzip, OPF, TOC (nav/NCX), paths, font de-obfuscation
  css/               value parsing, stylesheets, cascade, user-agent defaults
  document/          XHTML + computed styles → renderer-agnostic book AST
  images/            sniffing, normalisation, RGB PNG encoder
  pdf/               themes, fonts, document definition, pdfmake adapter
  print/             builds the "exact copy" HTML document
  pdf-in/            PDF.js runtime adapter, loader, crop bounds, overlays,
                     multi-column text layout, running chrome, semantic structure
  epub-out/          XML writer, fixed & reflowable CSS/XHTML, nav/NCX, OPF, OCF packer
  convert.ts         EPUB → PDF pipeline, composed from the stages above
  convert-pdf-to-epub.ts   PDF → EPUB pipeline, composed from pdf-in + epub-out
src/worker/          dedicated EPUB→PDF and PDF→EPUB workers & message protocols
src/features/converter/   React UI: direction switcher, dual queues, settings, previews
```

## Supply chain

`pnpm-workspace.yaml` enforces a 7-day minimum release age, publish-trust no-downgrade,
no exotic transitive sources and explicit approval for install scripts. `pdfmake` carries a
small reviewed patch (`patches/`) for justification spacing and layout-cache performance.

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).
