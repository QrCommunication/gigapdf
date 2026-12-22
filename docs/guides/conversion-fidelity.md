# Conversion fidelity and accessible images

## Supported flows

GigaPDF uses `@qrcommunication/gigapdf-lib` for the same document model in the
editor, dashboard tools and server routes.

- Import to PDF: PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, ODT/ODS/ODP, HTML, RTF,
  Markdown, CSV, plain text and raster images.
- Export from the current model: PDF, DOCX, XLSX, PPTX, ODT, ODS, ODP, HTML, RTF,
  Markdown, CSV, EPUB and plain text.
- Existing DOC/XLS/PPT readers preserve the structures the engine understands:
  typed cells, formatting, images, tables, notes and slide/master content. Text-less
  PPTX bevels retain independent vector faces and literal adjustments with a fixed
  top-left shading convention; text-bearing shapes keep the outer paint silhouette.
  Standalone XLS chart sheets become vector charts plus accessible data tables,
  with internal EXTERNSHEET source ranges resolved against workbook data sheets;
  unavailable external-workbook series are omitted. Bar, Line, Pie, Area, Scatter,
  Radar and filled RadarArea plots render as native vectors; Scatter markers use
  real cell-based X values (BIFF `BRAI` id 1) with index spacing only when absent. A Scatter size
  link (id 3) produces native area-proportional Bubble circles and an accessible
  Series/X/Y/Size table when at least one positive finite size resolves. Invalid
  sizes draw no bubble; entirely unresolved sizes retain an explicit fallback.
  The 12 pt maximum radius is a rendering default; width sizing, bubbleScale,
  3D/labels and edge clipping remain unsupported. Surface charts render native
  filled/wireframe projected meshes with signed Z scales, stable depth order and a
  2,500-quad cap. Fixed colour ramp, flat walls and approximate BIFF perspective
  are documented; theme colours, lighting and textures are not reproduced. Empty
  matrices retain explicit fallbacks. Unknown future OOXML types retain explicit type/title/data
  fallbacks instead of false Line or first-type geometry. Bar/line/area/pie 3D
  charts render projected vectors with documented camera and flat-shading choices;
  cone, coneToMax, pyramid and pyramidToMax markers render native converging or
  truncated geometry, including continuous stacked silhouettes without internal
  join caps and pyramid bases visible from below. Horizontal 3D bars render the
  same six geometries through an oriented projection with swapped axes, preserved
  circular sections and value-end labels. Legacy XLS Bar/Column groups with a
  Chart3d record use the same native path: Chart3DBarShape restores all six
  riser/taper forms with direction, stacking, percent grouping and gap width.
  Shapes without Chart3d remain 2D as MS-XLS requires. Other 3D plot routing
  and Chart3d gap-depth remain limited. OOXML `c:overlap` and BIFF `pcOverlap`
  position clustered 3D series along their depth rows, from full separation at
  -100% to one shared row at 100%; horizontal bars and stacked groups retain
  their geometry. Non-finite `view3D` rotations, height/depth percentages and
  perspective retain their ECMA defaults instead of emitting NaN geometry.
  Non-finite pie 3D first-slice angles, doughnut hole sizes and of-pie split or
  secondary sizes likewise retain their documented defaults. Cached numeric
  values, X values and bubble sizes use the existing zero fallback after chart
  classification, while canonical and volume stock charts keep explicit
  fallbacks for invalid prices. SmartArt shapes with non-finite transforms are
  skipped without affecting valid shapes. Unsupported wall/series options remain limited.
  Pie/bar-of-pie charts render their standard splits and connectors; canonical
  HLC/OHLC stock charts render high-low/close marks, candles, doji and drop lines.
  Canonical Volume-HLC/OHLC sibling bar+stock combinations render aligned volume
  and price panes with independent scales, shared categories and accessible data.
  Malformed stock variants and invalid values keep explicit fallbacks. OOXML Column+Line
  combinations render natively with one shared axis, categories and legend. Other unsupported
  combinations retain an explicit type label and accessible data table. DOC
  field instructions are removed while their cached results and every picture
  placeholder are retained; XLS locale-independent built-in formats and XF parent
  inheritance follow MS-XLS; PPT indexed
  colours resolve through the document colour scheme. Supported BIFF charts become
  vector graphics plus an accessible data table. XLSX worksheet → drawing → chart
  relationships now import anchored charts into both the editable model and direct
  HTML through the same native vector parser as PPTX. OOXML Bubble charts preserve
  cached X/Y/size values; XLSX also resolves absent caches from bounded single-range
  or quote-aware union A1 formulas, including whole rows/columns clamped to actual
  used cells, and workbook defined names (global or sheet-qualified local, with
  bounded aliases and cycle detection) against typed workbook cells, including
  quoted cross-sheet names, while caches retain priority. Invalid, external or
  non-numeric data is not invented. PPTX also resolves absent caches lazily from
  the chart's `externalData` embedded XLSX workbook or legacy XLS OLE2/BIFF
  workbook, including Unicode global/local BIFF NAME records with bounded aliases;
  fully cached charts never open it and no network refresh occurs. XLSB embeddings
  and external workbook links remain unresolved. Unsupported BIFF token forms,
  unqualified sheet-local names, dynamic definitions and 3D references remain
  unresolved. OOXML Bubble charts support multiple series, area or width sizing
  and `bubbleScale` 0–300%, with a Series/X/Y/Size table; malformed non-finite
  scales use the default.
  Native chart canvases scale uniformly and centre within their PPTX/XLSX anchors
  with aspect-preserving letterboxing. Vectors, labels, strokes and dashes scale
  together; direct HTML serializes the final coordinates and font sizes without
  CSS transforms. Accessible data tables and SmartArt remain unchanged. Legacy DOC
  lists resolve LST/LFO/LVL and PAPX records into ordered/bullet lists with levels
  and starts. Strict rectangular legacy PPT Escher cell groups become editable
  tables with text, dimensions and cell styling; merged, tiny and decorative groups
  keep conservative shape fallbacks.
- ODT/ODS repeated spaces, tabs and line breaks survive import and export through
  the ODF whitespace elements. XLSX inline-string padding is retained and simple
  OpenFormula cell/range references are normalized to Excel A1 syntax on export.
- PDF reconstruction restores graphics/text state and all clipping levels across
  `q`/`Q`, propagates explicit parent clips into Form XObjects, and applies each
  form's own `/BBox` through `/Matrix` and the active CTM before intersecting it
  with the parent clip. Fully clipped text stays out of converted editable content.
  Clip-only paths are not exposed as editable shapes.
- Image alternative text survives Office, RTF and tagged-PDF round-trips. `alt` is
  read from the figure structure and shown in the editor.
- PDF→model→PDF retains reusable embedded TrueType/OpenType programs, their raw
  font aliases, exact CSS weights (including Medium/SemiBold) and italic variants.
  The export uses those faces for both text measurement and painting. Source
  subsets still only provide their recovered glyphs; this does not by itself make
  reflow or pagination pixel-perfect.
- Positioned PDF text retains its source line breaks without automatic rewrapping.
- PDF-to-PPTX page fallback preserves source paint order when every positioned
  block has a `paint_order` key. Reading order stays unchanged; full-slide
  backgrounds no longer cover later titles. Mixed-key and authored slides retain
  their model order.
- Angle-only DrawingML gradients derive an SVG axis centred on the physical
  source rectangle and extended to its projected corner bounds. This preserves
  the requested angle and full stop range; explicit DrawingML axes remain
  authoritative.
- Embedded PDF font programs are carried into PPTX as standard PresentationML
  `.fntdata` parts and read back for model/PDF export, preserving original glyph
  shapes and metrics offline. Raw Office imports and PowerPoint EOT containers,
  including XOR and MicroType Express compression, retain the same resources;
  malformed input fails closed and run-length expansion is bounded to 256 MiB.
  PPTX selects the closest available faces for its four regular/bold/italic slots.
- PPTX placeholder paragraphs resolve missing bullet declarations through the
  shape's own list style, then the layout/master chain for all nine levels. Layout entries win per level, master
  title/body/other text styles provide fallbacks, and direct bullet declarations
  or `buNone` remain authoritative. Ordered `startAt` values survive in
  `List.start` and direct PDF counters, including explicit restarts (bounded to
  1…1,000,000). Direct PDF rendering applies the same
  inherited placeholder box when the slide shape has no usable transform. Direct
  HTML/PDF paragraphs also retain `a:pPr` alignment, left/right/first-line indents,
  point spacing, proportional or fixed leading and RTL direction; authored and
  bullet-marker indents are combined. The shape's own `a:lstStyle` also supplies
  missing paragraph formatting in both paths, with field-level direct overrides.
  Layout/master placeholders and master text styles provide the remaining defaults.
  Sparse layout entries merge field by field instead of replacing the master entry.
  Paragraph `a:defRPr` supplies character defaults with field-level run overrides.
  Shape level styles provide the next-lower defaults in the same cascade.
  `dblStrike` survives as `dstrike` for model-based re-export; direct PDF paints
  two separated vector rules. PPTX `a:rPr@kern` survives as `kern_min_pt`
  through editable round-trips and character-default cascades. PPTX
  `a:rPr@baseline` preserves its magnitude as `baseline_shift_pt`, rescaled by
  inherited font sizes and autofit; direct PDF and PPTX/DOCX exports keep it.
  ODT/ODP exports also re-emit the exact numeric `style:text-position` with no
  glyph shrink, and numeric ODF positions re-import as point displacements.
  Model HTML/PDF output applies the same offset or its categorical fallback;
  HTML point and percentage `vertical-align` values survive editable re-import.
  Non-finite PPTX run-size overrides retain the inherited size and finite
  baseline/autofit geometry in both editable and direct-PDF conversion.
  Non-finite spacing, kerning and autofit-scale values likewise retain inherited
  spacing/kerning and finite size/baseline geometry. Non-finite paragraph
  indents, point/percentage spacing and line heights retain inherited
  shape/layout/master properties and finite PDF geometry. Non-finite Office EMU
  positions/extents and PPTX simple/group rotations use finite fallbacks while
  valid shape frames and rotations remain unchanged. Non-finite DOCX TWIP
  measurements retain finite page, paragraph, tab and table defaults instead of
  crashing direct-PDF conversion. Non-finite or overflowing ODF lengths retain
  finite paragraph, font, column and border defaults.
- Inter's documented private-use case punctuation and single arrows decode to
  their base Unicode characters for extraction and Office conversion. Rebuilt Web
  fonts retain both the original private-use slots and the normalized aliases.
  Material trending icons use `↘`, `→` and `↗` fallbacks without losing the
  original icon mappings in Web fonts.
- Baseline multi-page TIFF input produces one model/PDF page per IFD with distinct
  PNG resources and per-page dimensions, bounded checked decoding and cycle guards.
  Identical images share one PDF object, and opaque JPEG images retain their
  original compressed bytes rather than being expanded into raw rasters. Direct
  opaque JPEGs are interned without pixel decoding, avoiding a full-document
  decode/re-encode stall when scanned PDFs are opened.

The fidelity contract is measured per fixture and per output. A structurally valid
export alone does not prove visual equivalence; visual checks compare page images,
text positions and clipping. Do not describe a format as pixel-perfect merely
because its content survives. Animations, editable pivot caches and unsupported
legacy XLS chart figures remain documented limitations.

### Encrypted PDF input

The Next.js PDF mutation routes and Office export's flattening step report an
encrypted input as HTTP **422** with a stable machine-readable code rather than a
generic server error:

```json
{
  "success": false,
  "code": "password_required",
  "error": "PDF is encrypted. Provide a password to decrypt it first."
}
```

Decrypt the file through the password flow before retrying the operation. Password
management and encryption routes keep their own more specific contracts.

### Raster memory limits

The library rejects JPEG/GIF/AVIF images and PDF page or mask canvases above
**64 Mi pixels** before large allocations. Animated GIF decoding also bounds the
accumulated pixel budget across retained frames. Non-finite page dimensions and
scales return engine errors rather than reaching integer casts or allocation.

## Edit an image's alternative text

In the editor, select an existing image and open **Properties**. For a parsed image
with a unified engine index, the panel shows **Texte alternatif** (English:
**Alternative text**). Enter a useful description, then explicitly choose
**Enregistrer la description**. The form has a persistent label and help text, uses
native required/max-length validation and announces success or failure.

The field is available in both the desktop properties panel and the compact/mobile
drawer. Images added during the current edit must first be saved and re-parsed so
that they receive an engine index.

### Application flow

1. `imageElements(page)` in the SDK exposes `alt` and the image's unified `index`.
2. `packages/pdf-engine/src/parse/image-extractor.ts` copies both into the editor's
   `ImageElement`.
3. `ImageAltEditor` calls the page handler with `{ page, index, alt }`.
4. `POST /api/pdf/image-alt` accepts multipart fields `file`, `page`, `imageIndex`
   and `alt` (non-empty, at most 2000 characters), requires a session and calls
   `doc.setImageAlt(page, imageIndex, alt)`.
5. The route returns `doc.toTagged({ pdfUa: true })`; the editor adopts that PDF and
   re-parses it. No invisible overlay or duplicate image is created.

## Validation

From the library repository:

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd sdk && pnpm build:wasm && pnpm test && pnpm build
```

From the application repository:

```bash
pnpm --filter @giga-pdf/types build
pnpm --filter @giga-pdf/pdf-engine test
pnpm --filter @giga-pdf/pdf-engine type-check
pnpm --filter @giga-pdf/canvas build
cd apps/web
pnpm exec vitest run \
  src/components/editor/__tests__/image-alt-editor.test.tsx \
  src/app/api/pdf/__tests__/image-alt.test.ts
```

Text deletion in `applyOperations` maps the parser's text-relative index to the
engine's unified image/path/text paint-order index through `doc.elements(page)`.
Stable operations run before descending unified removals, with a safe fallback on
snapshot mismatch. Real-WASM regression fixtures cover arbitrary interleaving and
a one-line OCR commit (`delete` invisible runs → reconstructed raster patch →
visible text) with zero pixel changes outside the edited line and all other
invisible runs preserved.

For eligible image-only documents up to 50 pages, automatic OCR on load adds an
invisible searchable layer and leaves the scanned pixels unchanged. Recognition
runs sequentially with one bounded request per page and real `completed/total`
progress; each result feeds the next page and only the final, complete PDF is
adopted. A page failure names its page and never applies partial output. Manual
whole-document searchable/editable OCR uses the same bounded per-page chaining with
real dialog progress and one final adoption; explicit single-page text extraction
avoids rescanning every document page on each request. Closing and reopening retains
that progress and prevents concurrent chains. The OCR
dialog's **Rendre éditable** mode remains an explicit, destructive replacement
of recognized lines and can process the whole document or only the current page.
It reconstructs each line background from surrounding pixels, preserving form
rules and gradients instead of painting an opaque colour mask. **Rendre
cherchable** preserves appearance. Documents above 50 pages never start
automatic whole-document OCR on load, so initial preview does not depend on that
job. Parsing no longer truncates
at 500 pages: an explicit `maxPages` option is required for an intentional cap.
The continuous-view background cache retains at most 40 entries and the thumbnail
cache 60. Thumbnails render only for visible, active and neighbouring pages.
The initial editor load parses the first page and returns geometric shells for
all others. `POST /api/pdf/parse-from-s3` accepts an optional non-empty `pages`
array of 1-based integers and reports the remaining `pendingPages`. Visible pages
hydrate on demand with request deduplication, and backend user elements are
merged only for loaded pages rather than through an N+1 initial request loop.
A failed visible-page hydration retries at most three times with 500/1000 ms
backoff, then leaves the shell in place and lists the affected page in an editor
alert with a manual retry. The active-document background renderer uses the live `currentPdfFile` bytes and
re-rasterises on binary identity changes even when the page id is stable, with
stale-generation guards and deferred disposal; the authenticated download remains
a fallback when no live bytes are provided. Shared loads are deduplicated, at most
two document entries are retained and idle renderers are disposed after 60 seconds. Whole-document OCR indexing uses sequential windows of at most
20 pages, reports pages actually completed and indexes only after all windows
succeed; closing the editor aborts the in-flight request.

### Editor rendering and load behaviour (1.28.182 → 1.28.187)

- **Raster-truth elements** (parsed images, vector shapes, invisible OCR runs)
  are transparent Fabric hit-targets whose pixels come from the page raster.
  Deleting one paints an opaque tombstone over its original raster bounds
  (sampled *around* the box, never inside), and moving/resizing/restyling one
  masks its original zone and promotes the overlay to the visible truth until
  the next bake. Tombstones are never selectable, exported or baked, survive
  page reloads of the same raster revision, stay just above the background
  after every overlay re-render, and are dropped once the baked binary replaces
  the raster.
- **OCR line edits measure the real ink.** OCR word boxes are approximations and
  scanned ink spills outside them, so the mask (preview and bake) is grown to
  the measured ink extent — capped at 6 pt and stopped at the middle of the
  interline gap so a neighbouring line is never touched.
- **The binary download is a visible stage.** The PDF binary that feeds the page
  raster is streamed and its progress (received / total MB) is shown over the
  page; a failed download shows an explicit error instead of a blank canvas.
- **Huge documents open without downloading the binary.** Above 100 MB
  (`NEXT_PUBLIC_REMOTE_RASTER_THRESHOLD_BYTES`), the single-page editor asks
  `POST /api/pdf/session-page-raster` for each page's text-free raster and only
  fetches the binary on the first save. The parse response reports `sizeBytes`
  so the decision is taken before any download. The continuous view keeps the
  local binary, so the remote raster applies to the single-page editor only.
- **Conversion limits are reported, never opaque.** When the WASM engine traps
  during Office → PDF (stack/memory exhausted — e.g. a legacy XLS whose single
  sheet holds 30 745 rows: the model import succeeds, the model → PDF render
  cannot complete in WASM), `convertOfficeToPdf` raises a typed
  `OfficeConversionError` carrying the engine cause and the upload route answers
  422 instead of an opaque 500.
  Measured on the production WASM, this is a **capacity** limit, not a malformed
  input: the same renderer lays out synthetic sheets of 1 000 / 5 000 / 10 000 /
  20 000 / 30 000 rows × 3 columns in 0.5 / 4.7 / 20 / 162 / 592 s without
  trapping, and the real workbook truncated to 5 000 rows × 11 columns renders in
  30 s (merges and column widths make no difference; one column only: 1.5 s). The
  layout cost is super-linear in rows, so a full 30 745 × 11 sheet exceeds what
  the WASM instance can hold. Rendering it would need a chunked/streamed sheet
  layout in the engine.

### Round-trip text fidelity (measured 2026-12-21, library 0.127.7)

PDF → DOCX → PDF on the real fixtures, word-level preservation (occurrences of
the original words found in the round-tripped text):

| Fixture | Before the fix | After |
|---|---|---|
| rib-statement | 12.7 % | **100 %** |
| permis-rejet | 29.1 % | **99.7 %** |
| pitch-deck | 42.1 % | **96.3 %** |
| 2018-11-04 Guide LBPC | 37.6 % | **95.8 %** |
| s3705_puma | 21.4 % | **95.2 %** |
| DOSSIER INSCRIPTION | 15.7 % | **94.6 %** |
| s1106 | 13.5 % | **92.8 %** |

**Metric.** Word-level fidelity compares the *multiset* of words extracted from
the source with the one extracted from the round-tripped file. Bracketed
extraction placeholders (`[image]`, `[image: …]`, `[shape]`) are **excluded**:
they describe vector objects and figures, not text, and counting them made a
vector-heavy document look broken — the Guide LBPC carries 514 `[shape]` markers
and measured 74 % while its real text fidelity is **99.2 %**.

**Sweep through 0.127.23** (word-level fidelity of PDF → format → PDF, source
and output both read with `to_text()`, which concatenates a line's runs — the
previous sweep tokenised per run and counted font-boundary splits as losses):

| Fixture | words | DOCX | ODT | PPTX |
|---|---|---|---|---|
| rib-statement | 48 | 100 % | 100 % | 95.8 % |
| permis-rejet | 335 | 99.4 % | 100 % | 100 % |
| DOSSIER INSCRIPTION | 1 564 | 99.3 % | 99.8 % | 99.6 % |
| Guide LBPC | 640 | 97.7 % | 97.0 % | 97.7 % |
| Bulletin de paie (RTL) | 225 | 97.3 % | 96.9 % | 94.7 % |
| teum-mass (RTL) | 153 | 98.0 % | 98.0 % | 98.0 % |
| s1106 | 560 | 97.0 % | 97.0 % | 92.7 % |
| COPIE INTEGRALE | 12 | 75.0 % | 100 % | 100 % |

`COPIE INTEGRALE` is a scan whose only extractable text is a 12-word URL: one
tokenisation difference is 8 %, so its DOCX figure carries no signal.

**PPTX's lower figure on s1106 is the same artefact, measured.** The exported
PPTX holds 576 words against the source's 560 — it has *more* — and 16 of the 20
sampled "missing" words are present in its slide XML. Only four (`Activité`,
`Sans`, `est`, `portant`) are genuinely absent from the export, 0.7 % of the
document. The rest are lost by `office_to_pdf` re-typesetting the deck, not by
the exporter.

**The remaining s1106 gap is a round-trip rendering gap, not lost content.** The
export writes the two runs of `bancaire` adjacent with no space
(`…bancair</w:t></w:r><w:r>…<w:t>e (</w:t>`), exactly as the source draws them
with two fonts. Re-typesetting them with a substituted face leaves a sub-pixel
gap, `runs_join` reads it as an inter-word space, and the extracted text comes
back as `bancair e` — the metric then counts `bancaire` as missing. The same
happens to `S 3705`, `D emande`, `www. ameli.fr`. Nothing is dropped: the
exported DOCX is correct, and a direct text comparison of its parts shows every
word present. `DDD`
(23 326 words), `pitch-deck` and `s3705_puma` were not re-measured in this pass —
the round trip exceeded the run budget.

`teum-mass` measured 93.5 % before 0.127.24: a number inside a right-to-left run
lost its digit order (`טופס 0101` exported as `טופס 1010`, poppler reads `0101`).
A producer that lays a run out visually reverses the right-to-left text but never
the digits, and the visual→logical conversion reversed the whole character
sequence. It now applies a bidi reorder, which leaves the numbers alone.

**Complete sweep, all 11 fixtures** (word-level fidelity of PDF → format → PDF),
re-measured on 2026-12-22 through the published 0.127.16:

| Fixture | DOCX | ODT | PPTX |
|---|---|---|---|
| rib-statement | 100 % | 100 % | 96.4 % |
| COPIE INTEGRALE | 75.0 % | 100 % | 100 % |
| permis-rejet | 98.7 % | 100 % | 100 % |
| pitch-deck | 96.2 % | 100 % | 100 % |
| Guide LBPC | 99.2 % | 98.6 % | 99.1 % |
| DOSSIER INSCRIPTION | 99.0 % | 97.0 % | 99.4 % |
| s3705_puma | 99.2 % | 82.5 % | 97.7 % |
| s1106 | 98.1 % | 98.1 % | 92.7 % |
| teum-mass (RTL) | 93.8 % | 93.8 % | 94.2 % |
| Bulletin de paie (RTL) | 98.0 % | 97.6 % | 95.6 % |

The remaining gaps are format-specific rather than general: `COPIE INTEGRALE`
loses a quarter of its words through DOCX alone (100 % through PPTX and ODT),
and `s1106` loses 7 % through PPTX.

**How to read these numbers — the metric counts font-boundary splits as
losses.** A word-level comparison tokenises the extracted text and diffs the
word sets. When the SOURCE draws a word with two fonts — `« relevé d'identité
bancair »` (Tc18) + `« e ( »` (G4), `« réd »` + `« i »` + `« gée »` on
`s1106` — the export reproduces the split faithfully, and the metric counts
`bancair` + `e` as two missing words. The library is not losing anything there:
both fragments are present in `page_elements_deep`, in the model and in the
export. **Before concluding that a word is lost, check the split form too**
(`grep` the first fragment), and compare the concatenated text rather than
per-run tokens. Measured on `s1106` page 2 that way, the engine yields 344 words
against poppler's 330 — it has *more*, not fewer.

**`s3705_puma`'s ODT gap was a measurement artefact, not an export loss**
(corrected 2026-12-22, lib 0.127.18). The sweep read `word/document.xml` and
`content.xml` only, while a running footer lives in `word/footerN.xml` (DOCX)
and in `styles.xml`'s `<style:footer>` (ODT). Comparing the two exports of this
fixture directly — every text node of every part — gives **10 938 characters in
DOCX against 10 970 in ODT**, and the same 410 distinct words; the ODT writer
loses nothing. The fixture's legal footer ("La loi n° 78-17…") is reconstructed
as a running footer and exported to both. A third page that carries the same
footer text in its content stream but paints nothing there (verified by
rendering the page) is correctly dropped — the extractor sees the clipped runs,
the model does not keep them.

The **real** loss on that fixture was the filled form itself: an AcroForm field
draws its value through the widget's `/AP /N` appearance stream and stores it
nowhere else, so extraction — which stopped at the page content stream — never
saw it and the cerfa exported with every field blank. 0.127.18 registers each
visible annotation's normal appearance as a form XObject placed into its `/Rect`
(`/BBox` fitted, `/Matrix` and `/R` applied, `/AS` state honoured, Hidden and
NoView skipped), so `page_text_elements`, `to_text`, the model and every
exporter carry the values. Measured on `s3705_puma`: the surnames, the NIR and
the postal address come back, and DOCX, ODT and PPTX all contain them. Page 1 of
that fixture goes from 196 to 269 text elements.

The editor does not paint that value twice: the engine flags the runs an
annotation appearance draws (`TextElementInfo.fromAnnotation`) and the parser
drops the ones a `form_field` element on the same page already covers, while an
annotation with no widget on the page (a stamp, a free-text note) keeps its text.
The editor background (`renderPageNoText`) already omits widget ink, so before
0.127.19 a filled field was invisible in the editor — neither painted nor
extracted.

Two more defects fixed in the same release: `build_cmap` built a format 4
subtable's `segCountX2`/`searchRange`/`rangeShift` and its u16 `length` in u16
arithmetic, so a CFF font with more than 8189 BMP code points produced a corrupt
`cmap` that strict shapers reject wholesale — every glyph fell back to
`.notdef`; such a font is now published as a format 12 subtable alone. And a
text string written as UTF-8 with no byte-order mark was read as WinAnsi
(`Résultat` → `RÃ©sultat`, Hebrew → `×××`).

The two RTL documents went from 9–12 % to ~94 % (teum-mass) and from 44–46 % to
~98 % (Bulletin de paie, 0.127.17), and the DOSSIER deck from 22 % to 99 % on
PPTX. 0.127.17 stopped mirroring a run that is already logical — producers
disagree on the glyph order inside a right-to-left run, and un-mirroring the
whole line broke the second kind (`מספר תאגיד` came back as `דיגאת רפסמ`). Each
run is now un-mirrored only when it proves it is mirrored: a word opening with a
Hebrew final form, which never starts a word. The
remaining low fixtures are Guide LBPC (74 %, a scanned/annotated guide) and
Bulletin de paie (52 %, mixed direction).

**Earlier sweep, all 11 fixtures** (word-level fidelity of PDF → format → PDF):

| Fixture | DOCX | ODT | PPTX |
|---|---|---|---|
| rib-statement | 100 % | 100 % | 100 % |
| COPIE INTEGRALE | 100 % | 100 % | 100 % |
| permis-rejet | 99.7 % | 99.7 % | 91.2 % |
| pitch-deck | 96.3 % | 96.5 % | 95.2 % |
| Guide LBPC | 95.8 % | 92.6 % | 92.2 % |
| s1106 | 92.8 % | 92.9 % | 74.3 % |
| DOSSIER INSCRIPTION | 94.6 % | 92.7 % | **22.1 %** |
| s3705_puma | 95.2 % | 80.7 % | 68.7 % |
| Bulletin de paie (RTL) | 45.7 % | 64.5 % | 43.9 % |
| DDD | 46.3 % | 41.5 % | 46.6 % |
| teum-mass (RTL) | 9.1 % | 9.5 % | 12.3 % |

**PPTX is systematically the weakest export path** (worse than ODT on 7 of the 11
fixtures), the two right-to-left documents are low in every format, and `DDD.pdf`
is low everywhere because of the render duplication described below.

The remaining gaps, both measured:

- **PPTX import no longer garbles accented text on dense decks** (fixed 2026-12-21,
  lib 0.127.8). Measured before the fix on
  `2026-2027-DOSSIER INSCRIPTION OR AVIVATORAH.pdf`: the round trip kept 92.7 %
  of the words through ODT but only **22.1 %** through PPTX. The text was not
  dropped but **drawn with a wrong character mapping** — slide 21 turned `ÉLÈVE`
  into `$&E"#! DE LEL*E`, and the rendered page was visually illegible, not just
  badly extracted.

  Root cause, isolated on the source PDF's own font programs: a PDF producer's
  subset font routinely ships **no `cmap` at all**, so the font served for
  rendering rebuilds one from every wrapper's declared encoding plus the
  program's own evidence. Three defects made that rebuilt map wrong:

  1. when nothing resolved, the resolution fell back to `gid = code`. A subset
     font's glyph order is arbitrary, so every character the font does **not**
     carry claimed an arbitrary glyph — colliding with the real ones (`!` and
     `O` both claimed gid 33 on `JKWDAK+TimesNewRomanPSMT`) and corrupting the
     served `cmap`;
  2. a Macintosh (platform 1) `cmap` subtable was read with raw Unicode scalars
     instead of **Mac OS Roman bytes**, so `é` (U+00E9) resolved to the glyph of
     Mac byte 0xE9 (`È`);
  3. the program's `post` glyph names were never consulted, so a cmap-less
     subset that still names its glyphs lost every accented character.

  Fix (lib 0.127.8): a code with no evidence contributes **no claim**, Mac
  subtables are read as Mac OS Roman bytes, `post` names resolve a character to
  its glyph, and the painter refuses to draw a run with a face that lacks its
  glyphs — it picks a covering face, else the bundled fallback — instead of
  landing the characters on `.notdef`.

  Measured after the fix, through the published package: word fidelity on that
  fixture rises from **22.1 % to 97.2 %** (5 013 of 5 155 source words), the deck
  reads back `prénom`, `PRÉNOM`, `École`, `D’INSCRIPTION`, `Marseille` with its
  accents intact, and the collision count across every physical font of that
  document drops to zero.
  Two suspects are already ruled out by reading the code: `decode_pptx_font_program`
  only treats a part as EOT when its first four bytes equal its own length (a plain
  sfnt passes through untouched), and `TrueTypeFont::subset` preserves glyph ids
  (it truncates the glyph table rather than renumbering). What is left is how
  `embed_font_exact` builds the PDF font object from the program, and what the PPTX
  export actually writes into each `.fntdata` part.
  Routing the conversion through the model (`officeToModel` + `modelToPdf`) is
  **not** a workaround: both paths garble the same slide, because both end up
  using the embedded programs.
- **Right-to-left documents** (fixed 2026-12-21, lib 0.127.10 + 0.127.11;
  `teum-mass.pdf` 9 % → 94 %, `Bulletin_de_paie` 46 %): two defects combined. The renderer
  emitted a right-to-left run in **logical** order — the shaper's own output,
  with negative pen advances — so every bidi-aware extractor read it mirrored;
  and text extraction never un-mirrored a line, so a source PDF read back as
  `לארשי תנידמ` instead of `מדינת ישראל`.
  A baseline RTL run is now emitted in **visual** order with positive advances
  (the convention producers write), and `ReconLine::text()` — plus the tagged
  marked-content spans — un-mirrors a line whose strong characters are all RTL.
  The gap decisions still run on the visual order, so `runs_join` keeps
  synthesising inter-word spaces from real horizontal gaps. A run carrying placed
  marks keeps the logical emission: its offsets are relative to the logical pen
  and cannot be mirrored without re-anchoring every mark.
  The **plain** (unshaped) path — the one a PPTX-backed render takes — draws the
  run in visual order too (0.127.11); without it a PPTX round trip emitted
  logical letters inside visually ordered words and stayed at 19.8 %.
  Measured on `teum-mass.pdf` through the engine's own extraction: word fidelity
  **19.8 % → 93.8 % (DOCX), 94.2 % (PPTX), 93.8 % (ODT)**, with the rendering
  unchanged; poppler reads the DOCX round trip at 72 % (18 % before). A mixed-direction line is still left in
  visual order: it needs a full bidi pass over the assembled line, not a mirror.
- **`DDD.pdf`**: the round trip no longer **doubles the page count**. The DOCX
  export carries 15 665 paragraphs whose only payload is an anchored drawing or a
  VML shape; the lowering emitted an empty in-flow `<p>` for each, and every one
  reserved a line for nothing — 359 pages became 701. Lib 0.127.12 drops the
  in-flow box for such a paragraph (the anchor already rides out of flow, and
  this path renders no VML shape at all): **701 → 610 pages**, suite green.
  What remains (610 vs 359) is a re-flow, not a duplication, and it is now
  bisected on a 20-page slice: removing the 358 page breaks leaves 24 pages, so
  the breaks are correct and each group's flow content **overflows** its page —
  35 pages with the breaks, 24 without. Header/footer and floats make no
  difference (35 either way). The engine's default line height is 1.2 and the
  exporter only writes `w:spacing w:line` when the reconstruction measured a
  leading, which a single-line paragraph never has: a few percent of extra
  leading on a dense page is exactly what pushes it over. The next fix is to
  carry the measured leading into the export.
  0.127.14 fixed the two export-side causes: `LineHeight::Normal` (the font's
  own single spacing, 1.0×) was exported as nothing, so the engine applied its
  1.2× CSS default to every line, and a page-scale gap before a paragraph was
  written verbatim as `w:before` — one paragraph of that book carried 544 pt,
  a blank page on re-import. `Normal` now exports as `w:line="240"`
  (`lineRule="auto"`), `w:before` is capped at 72 pt, and a single-line
  paragraph takes its prose group's measured leading. **610 → 562 pages**
  (source 359).
  0.127.15 lowered an unspaced paragraph to **Word's** defaults (no extra space,
  single spacing) instead of staying silent and letting the engine's UA stylesheet
  apply `p { margin: 8pt 0 }` and `body { line-height: 1.3 }` — 8 pt between
  every pair of lines of an export that writes one paragraph per source line.
  **562 → 523 pages** (source 359).
  0.127.16 bundled **Liberation Serif and Liberation Mono** (SIL OFL 1.1) and
  made both the measurer and the painter pick the bundled substitute matching a
  run's base-14 family. A Times-family document was measured and drawn with the
  sans fallback, whose wider glyphs re-wrapped every line: a table-of-contents
  page measured 976 pt of content against 534 pt with the metric-compatible face.
  **29 → 26 pages** on the 20-page slice, and **523 → 494 pages** on the whole
  book (source 359). A DOCX export now also embeds its fonts
  (`word/fonts/*.odttf`), the counterpart of the PPTX `.fntdata` embedding.
  0.127.13 also stopped stacking every `footerN.xml` part into the single
  running footer, and measures a `relativeFrom="page"` anchor from the page edge
  (it used to land one margin too low).
- **`DDD.pdf` (historical, superseded by the entry above)**: the round trip
  **multiplies** content — 757 527 characters
  in, 2 651 464 out, and 359 pages become 701. Stage-by-stage measurement on the
  production WASM narrows it to the **DOCX → PDF path**, and rules out the
  import, the model and the model-derived render:
  PDF 757 527 chars → model 741 163 → DOCX 739 908 → DOCX model 738 149 (359
  pages) → model HTML 740 655 → **`modelToPdf` 738 825** → `htmlToPdf` of that
  HTML **738 572** (all faithful) — while `officeToPdf` of the same DOCX yields
  **2 651 464 chars on 701 pages**. `officeToPdf` does not go through the model:
  it lowers the DOCX to its own HTML (`docx_html_parts`) and renders that. That
  lowering is structurally 1:1 (270 555 `<span>` for 270 555 DOCX runs, 20 512
  `<p>`, 1 456 `<img>`), so the fault is in rendering **that** markup — 26 MB of
  per-span styled HTML with 1 850 positioned `<div>` and 1 456 images — which the
  5.3 MB model-derived HTML does not trigger.

For conversion changes, also run the conversion matrix on the production WASM and
open its PDF/ZIP/Office outputs with qpdf, a ZIP validator and LibreOffice. When the
change affects layout, compare original and produced page images at identical size
and resolution, and inspect clipping as well as pixel differences.
