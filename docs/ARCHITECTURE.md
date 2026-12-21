# GigaPDF Architecture

## Overview

GigaPDF is a multi-tenant PDF editing platform with a stateless API layer,
S3-compatible storage, and real-time collaboration. The system separates
interactive editing (documents/elements) from persistent storage (stored
documents/versions).

## High-Level Diagram

```
+------------+      +--------------+      +---------------+
| Web / Admin|----->| FastAPI API  |----->| PostgreSQL     |
| Mobile App |      | (REST + WS)  |      | (data + auth)  |
+------------+      +------+-------+      +---------------+
                          |
                          +---------> Redis (cache, queues)
                          |
                          +---------> S3 (document versions)
```

## Core Components

### Backend (FastAPI)
- REST API: Document CRUD, export, storage, search, billing.
- WebSocket: Real-time collaboration, cursors, element locks.
- Services: Encapsulated business logic (storage, billing, collaboration,
  semantic search embeddings).
- Celery: Async jobs (preview proxying, embeddings, batch operations).

### PDF engine (gigapdf-lib, Rust → WebAssembly)
- All PDF processing runs through the in-house `@qrcommunication/gigapdf-lib`
  (read/write/edit, redaction, AcroForm, annotations, HTML/CSS→PDF with the
  bundled Boa JS engine, Office↔PDF conversion, rasterisation, crypto/signatures,
  image codecs). No third-party PDF binary (Tesseract, poppler, LibreOffice,
  Ghostscript, Chromium/Playwright, mupdf, pdf-lib) is required.
- The same WASM module runs in two places. In the browser it powers the live
  editor (page rasterisation and direct text editing). In the Next.js API
  routes (Node) it runs the heavy, privacy-sensitive operations **server-side**:
  Office/HTML conversions (`/api/office/*`, `/api/pdf/convert`), signing,
  encryption, redaction and preview rendering. OCR recognition is delegated to
  the local native OCR service (`gigapdf-ocr`, `:8077`): `/api/pdf/ocr`
  rasterises pages with WASM, then proxies recognition and bakes the text layer.
  Documents are never sent to a third-party service. The FastAPI backend
  persists results and computes embeddings locally for semantic search.
  Whole-document automatic and manual OCR chain bounded per-page requests with one
  final adoption; single-page text extraction avoids quadratic whole-document scans.
  Baseline JPEG scans honour `DRI`/`RST` restart intervals with byte alignment,
  cyclic marker validation and DC-predictor resets, so valid photos are not
  dropped from page renders. Zero-length "on" dash elements with round caps
  paint individual dots, including dotted flattened curves, rather than being
  dropped or approximated as solid lines. Clustered 3D bars honour OOXML
  `c:overlap` and legacy BIFF `pcOverlap` in both directions while retaining
  their gap depth and stacked geometry. Non-finite OOXML camera fields retain
  their ECMA defaults instead of producing NaN chart geometry. Cached numeric
  values use the zero fallback after classification without weakening explicit
  stock-chart fallbacks, and non-finite SmartArt transforms are skipped. Pie 3D angles,
  doughnut hole sizes and of-pie split options apply the same finite-value guard.
  Non-finite chart `gapWidth`/`gapDepth` values retain their documented defaults,
  matching omitted-option geometry for 3D bars, stock candles and volume columns.
  Native 2D bars honour valid finite value-axis `c:min`/`c:max` bounds with
  plot-edge clipping; invalid, multi-axis and combination charts keep automatic
  scaling and existing automatic tick margins. Positive finite `c:majorUnit`
  controls 2D bar/column and line/area tick spacing with bounded, magnitude-safe
  generation; bounded endpoint tolerance is constrained by both step and span to
  retain exact ticks.
  Single-axis 2D plots honour value-axis `c:delete`, suppressing only its labels,
  stroke and title while retaining grid lines, categories and plotted data.
  Bars, columns and lines apply the same rule to category-axis `c:delete` while
  retaining value ticks, grid lines and plotted data. Positive `c:tickLblSkip`
  draws every Nth category label from the first on bars, columns, lines and areas
  without moving category slots or geometry. `c:tickLblPos val="none"` hides only
  value or category tick labels on single-axis bars, columns and lines, retaining
  axis strokes, titles, grid lines and data. Valid `c:lblOffset` percentages scale
  category-label distance on single-axis bars, columns, lines and areas in both
  bar orientations without moving value labels or vector geometry; invalid,
  multi-axis and combination charts retain the default placement. Explicit
  `c:majorTickMark val="out"` and positive `c:tickMarkSkip` draw outward ticks at
  every selected category boundary on the same native plot types, preserving
  labels and all other geometry; explicit `none`, deleted axes, multi-axis and
  combination charts remain unchanged. Explicit `in` and `cross` draw 3 pt inward
  or 6 pt axis-crossing ticks with the same intervals in both bar orientations,
  while existing outer, hidden, omitted and unsupported-context behavior remains
  stable. A present `majorTickMark` without `val` follows Office and uses `out`
  rather than the XML schema's `cross` default; an omitted element remains
  tick-free. Value axes apply the same `in`, `out` and `cross` modes at every
  numeric tick on the same native plot types in both bar orientations without
  changing grids, labels or data; hidden, omitted and unsupported contexts retain
  their previous rendering. Series-level and chart-group data labels preserve
  custom `c:dLbls/c:separator` text and whitespace between all enabled parts;
  omitted separators retain `", "`. A per-point `c:dLbl/c:separator` overrides
  its group separator for that point only, while other points keep inheriting
  the group setting. Visibility, flags and number formats remain unchanged.
  Native bubble charts render data labels above their bubbles with the shared
  de-collision pass. `c:showVal` and `c:showBubbleSize` compose values and sizes
  using effective separators and number formats; unlabeled charts retain their
  previous output and bubble geometry remains unchanged. Native scatter charts
  render data labels above point markers with shared composition, separators,
  number formats and de-collision; unlabeled charts, markers and axes are stable.
  Native radar charts render data labels above series vertices and in front of
  polygons with shared composition, separators, number formats and de-collision;
  unlabeled charts, polygons, spokes and grid rings remain unchanged. Native line
  charts honour `c:dLblPos` values `t`, `b`, `l`, `r` and `ctr` at group and point
  level. Omitted/top placement stays stable, point overrides leave their neighbours
  unchanged. Native area charts accept only `ctr`; omitted and unsupported positions
  retain the above-point fallback instead of inheriting line-only placements.
  Native line and scatter labels honour `c:showLegendKey` with a shared 5 pt
  series-colour square beside the final de-collided frame; disabled/omitted and
  text-free settings emit no key, scatter point markers are preserved, and other
  chart types remain unchanged.
  Native scatter charts use the same coordinate calculation for `t`, `b`, `l`,
  `r` and `ctr`; omitted/top placement, markers, axes and data tables stay stable.
  Native bubble charts use radius-aware exterior spacing: top, bottom, left and
  right clear the actual bubble plus 4 pt, while centre labels stay centred and
  default/top output remains unchanged. Native unstacked 2D bars and columns
  honour `outEnd`, `inEnd`, `inBase` and `ctr` in both orientations; explicit or
  omitted outside-end placement keeps its previous clamp, while other chart
  types retain their existing behavior.
  Stacked segments now honour `inEnd`, `inBase` and `ctr` in both orientations;
  omitted, centred and outside-end values retain the previous centred fallback.
  Native 2D pie charts honour `bestFit`, `inEnd`, `outEnd` and `ctr`; best-fit and
  inside-end labels sit just inside the rim, outside-end labels clear the circle,
  and doughnut labels remain centred in their ring. With `c:showLeaderLines`,
  outside-end pie labels receive a native connector from the slice rim to their
  final de-collided frame; disabled, interior and doughnut labels stay line-free.
  Native radar charts honour `c:dLblPos val="ctr"` on plotted points; omitted and
  unsupported positions retain the previous above-point default.
  Lazy parsing propagates the selected page list to every content extractor, so
  opening page 1 never performs hidden image/text/vector extraction on all pages.
  Visible-page hydration, automatic retries and manual retries share one
  generation-aware queue, keeping PDF downloads and synchronous WASM parses
  strictly sequential instead of overloading the Next.js server.
  Image-element alternate texts are resolved in one batch per page, avoiding a
  whole-document block reconstruction for every returned placement. Untagged
  documents with no session-authored descriptions skip that reconstruction and
  return null alts directly. Library 0.126.74 extracts DIETRICH editable page 1
  in 0.161 seconds instead of 4.54 seconds and all 13 pages in 1.095 seconds,
  with identical image bytes, geometry and metadata.
  Initial editable OCR reconstructs line
  backgrounds from four robust median half-profile colours, restoring long uniform
  form rules directly so glyph pixels cannot become opaque rectangles or streaks.
  Manual line edits use bounded, pixel-aligned Coons raster patches. Initial generation
  rasterises each page once, shares that raster across its line patches and folds each
  completed patch back into it so overlapping lines cannot restore old glyphs. The
  manual-edit preview samples the actual ink and uses the same bundled font family,
  weight, italic style and colour as the final PDF; typeface selection is user-adjustable
  because scans carry no reliable font metadata. The speed-optimized `ocr-rten-v2`
  native server processes the dense 151-line DIETRICH page in 6.66 seconds instead
  of 177.53 seconds, with identical NDJSON text, boxes, confidences and ordering.
  Deployment tracks the full checksum manifest so binary-only releases cannot be
  hidden behind an unchanged model archive.

### Frontend (Next.js)
- Web App: Main editor UI and user dashboard.
  The dashboard accepts direct multi-PDF drops through the same upload pipeline
  as its picker. Documents' selection bar supports bulk copy to an existing
  folder or a newly created child of the current folder, with server-side
  destination ownership/name handling. Copy, move, delete and drag-to-move use
  the module-level `bulk-jobs` manager (three workers per batch), close their
  dialogs immediately and continue after individual failures. `BulkJobCenter`,
  mounted in the authenticated app layout, shows non-modal progress, failure,
  completion and cancellation notifications across client-side navigation.
  `gigapdf:documents-changed` silently refreshes an open Documents listing
  without unmounting the explorer. Sequence-scoped writes prevent an older
  background response from overwriting a newer folder navigation or refresh.
  The folder/document mutation APIs accept an optional `AbortSignal`, so
  cancellation aborts in-flight fetch requests as well as preventing queued
  items. Jobs are memory-only and do not survive a full reload or closing the
  browser tab.
- Admin App: Tenant and user administration.
- Mobile App: Expo-based client for viewing and simple workflows.

### Editor rendering model (direct text editing)
- The edited page is rasterised by the engine **without its text**
  (`renderPageNoText`): the background keeps all non-text content
  (vector art, gradients/shadings, images, annotations) pixel-perfect.
- The real text is drawn on top as **live, editable text** in its embedded
  font and true colour — there is no flattened text image and no colour mask,
  so editing works directly over any background (gradients included).
- Outline-font text clipping modes 4..7 accumulate glyph outlines throughout
  each `BT`/`ET` object and apply the intersection at `ET`. The no-text background
  renderer preserves these clips for subsequent images and vectors; Type 3 fonts
  use their distinct rule where only mode 3 suppresses the charproc. Type 3
  charprocs inherit the text-show graphics state apart from the CTM: `d0` keeps
  its colour overrides, while `d1` ignores internal colour changes and paints
  paths and image-mask stencils with the current text colour. Translucent,
  blended or clipped `d1` glyphs use a coverage mask bounded to their transformed
  bounding box so overlapping marks are composited only once. A Type 3 font
  without its own `/Resources` resolves the fonts and images referenced by its
  charprocs from the page; the fallback is filtered to `Tf`/`Do` names so it does
  not duplicate unrelated page resources for every font. Recursive Type 3
  resource construction is bounded by the engine recursion budget, preventing
  cyclic font-resource graphs from overflowing the process stack. Type 3 shading
  and tiling patterns always use the `d1` coverage mask, including when opacity
  is intrinsic to the tile and the outer state is opaque, preventing overlapping
  marks from accumulating either intrinsic or outer pattern opacity while keeping
  the direct path's glyph-space mapping. Tiling primitives also inherit the active
  external blend mode without inheriting unrelated external graphics state. The
  shared compositor implements all 16 PDF blend modes, including the ISO
  non-separable Hue, Saturation, Color and Luminosity RGB functions. Form-XObject
  primitives inherit the active external blend mode with the same isolation.
  `/BM` arrays and indirect names share the same first-supported-entry resolver
  in raster rendering and editable-state extraction. ExtGState updates preserve
  absent blend/soft-mask keys; only explicit `/SMask /None` clears the mask.
  Empty or fully unrecognized `/BM` arrays explicitly select Normal. COLRv1
  `PaintComposite` follows the OpenType values 13–23 for separable modes and
  24–27 for Hue, Saturation, Color and Luminosity ExtGStates. Every
  `PaintComposite`, including `SRC_OVER`, and every `PaintColrLayers` with at
  least two children uses isolated, bounded straight-alpha raster groups with
  per-pixel colours and alpha. Porter-Duff, PDF blend modes and simple layer
  alpha blending all perform their colour calculations in linear light before
  converting back to sRGB. A single solid fill can remain native; glyph-to-page
  compositing stays governed by the host PDF viewer. Linear, radial and sweep
  ColorLines honour Repeat and Reflect through the same raw-parameter raster
  sampler over their actual stop intervals. Every
  non-empty gradient uses OpenType linear-light interpolation of
  premultiplied-alpha stops rather than an encoded-sRGB native PDF shading.
  Stops are stably sorted after variations, duplicate offsets select the last
  stop at that position and empty ColorLines emit nothing. Non-pad equal-angle
  sweeps paint nothing and partial arcs use absolute-angle phase.
  Static and variable COLRv1 root `ClipList`/`ClipBox` bounds wrap native vectors
  or define the raster surface. Empty boxes draw nothing and binary record lookup
  avoids linear scans; referenced `PaintColrGlyph` graphs keep their render path.
  COLRv1 variation indices at or beyond the `DeltaSetIndexMap` count reuse its
  last logical entry so variable paints retain the deltas required by OpenType.
  Variation-map allocation and iteration are capped by complete entries actually
  present, preventing truncated declared counts from forcing large reservations.
  Full paint-graph boundedness follows the OpenType composite table. Fills without
  `PaintGlyph` render over a frame bounded by their composite or root `ClipBox`;
  unbounded and empty-only graphs emit nothing.
- Searchable scans are the deliberate exception: their OCR runs use PDF text
  rendering mode 3 and remain invisible hit-targets over the untouched scan.
  Double-clicking one opens a **single-line visible edit session** with a local
  background-coloured preview. Cancelling restores the original objects without a
  write; committing removes only that line's invisible runs, reconstructs its scanned
  background and adds one visible replacement. It never routes invisible OCR text
  through the generic redact-and-add update path. Inclined lines are supported
  at arbitrary angles in degrees: grouping follows the angled baseline, the patch
  is an oriented quad and the replacement text keeps the same angle. The
  current local editor accepts Latin replacement text and pages whose `/Rotate`
  is 0; unsupported input is refused without changing the scan. Line breaks are
  rejected even when pasted. Delete operations carry the invisible-run metadata
  and are also checked against the engine snapshot, so stale indexes cannot
  trigger destructive redaction. Unsupported generic updates to invisible runs
  are ignored without blocking other queued edits; the dedicated line session
  is the only supported way to replace OCR content. Because OCR word boxes are
  approximations and scanned ink spills outside them, the editor measures the
  **real ink extent** on the page raster and grows the mask (preview and bake)
  to cover it — capped at 6 pt and stopped at the middle of the interline gap so
  a neighbouring line is never touched. Without that measurement the original
  glyphs stayed visible around the replacement text. Adding a searchable OCR
  layer itself also starts from clean spacing, horizontal scale and text-rise
  parameters, so its invisible extraction bounds do not inherit earlier page
  text state. The browser loads the same
  Liberation Sans program as the PDF engine before measuring the preview, so its
  width and appearance match the baked replacement. Reparse is part of the
  commit: fresh bytes and scene graph are adopted only after parsing succeeds;
  otherwise the original line is restored without a partial save. Canvas
  rebuilds never reinsert stale session objects, and successful commits record
  a post-edit undo snapshot.
- Embedded fonts are served to the browser with a synthesised, valid `cmap`
  and all required tables, so the original glyphs render 1:1 even when the
  embedded subset's character map is missing or corrupt.
- Single-page and continuous (Word-like) views share the same `EditorCanvas`
  component, so editing behaves identically. In the continuous view the focused
  page is a full editor; other pages are fast, read-only page bitmaps.
- **Raster-truth elements** (parsed images, vector shapes and invisible OCR
  runs) are NOT painted by their Fabric overlay: the overlay is a transparent
  hit-target and the pixels come from the page raster. Removing or moving such
  an overlay therefore changed nothing on screen — the export was correct but
  the canvas looked as if the element had only moved. Deletion now paints an
  opaque **tombstone** over the element's original raster bounds, sampled
  *around* the box (never inside: a full-page scan contains the element
  itself), and a moved/resized/restyled element masks its original zone and
  becomes the visible overlay until the next bake. Tombstones are never
  selectable, exported or baked, survive page reloads of the same raster
  revision, stay just above the background after every overlay re-render, and
  are dropped once the baked binary replaces the raster.
- **Lazy page loading**: the initial editor load parses the first page and
  returns geometry-only shells for all others; pages then hydrate in phases as
  they become visible (request deduplication, bounded retries), and thumbnails
  render only for visible, active and neighbouring pages. See
  `docs/guides/conversion-fidelity.md:178-195`.
- **Conversion limits are reported, never opaque**: when the WASM engine traps
  during Office → PDF (stack/memory exhausted — e.g. a legacy XLS whose single
  sheet holds 30 745 rows, where the model import succeeds but the model → PDF
  render cannot complete in WASM), `convertOfficeToPdf` raises a typed
  `OfficeConversionError` carrying the engine cause and the upload route answers
  422 instead of an opaque 500.
- **Binary download stage**: the PDF binary that feeds the page raster is the
  only load step outside the hook's phases. It is streamed, its progress
  (received / total MB) is shown over the page, and a failed download shows an
  explicit error instead of a blank canvas. Measured on synthetic image-only
  PDFs, the server-side parse is not the bottleneck (148 / 129 / 187 ms for
  page 1 at 14 / 101 / 401 pages); the client-side binary download is.

### Editor element editing & layers
- Every element parsed from the PDF — text, **images and vector shapes** — is
  addressable by a single **unified engine index**. Move/resize/delete are
  applied **in place** (`transformElement`/`removeElement`) — lossless, no image
  re-compression or shape re-draw. Geometry/rotation changes that can't be
  expressed as a pure affine fall back to redact + re-add.
- Canvas deletion marks its targets before `Canvas.remove`, because Fabric
  deselects an active text object before emitting `object:removed`. Paragraph and
  OCR edit sessions are sealed instead of restoring their source runs; the OCR
  preview mask is removed and each source element is forwarded exactly once.
  The operations queue and engine also deduplicate repeated deletes by page
  element and captured unified index, preventing index shifts from removing a
  neighbouring element. This keeps the live canvas, scene graph and subsequent
  PDF bake in sync.
- **Vector restyle** (fill/stroke/width/dash **and opacity**) is baked in place
  via `setPathStyle`; image/element opacity via `setElementOpacity` (both use a
  page `/ExtGState`). Shapes stay **in** the background raster (the engine
  honours `renderPageExcluding` for only some vector paths, which used to blank
  whole coloured backgrounds) and their overlays are transparent hit-targets
  revealed on selection — see the raster-truth bullet above.
- **Stacking order** is baked natively via `reorderElement` (op-range splice that
  re-emits the element's effective graphics state, so appearance is preserved).
- **Layers** are an editor-side construct (not PDF OCGs): create/rename/reorder,
  assign elements, lock/hide a whole layer (cascades to member elements). Layers
  + element→layer membership are persisted per stored document via
  `GET/PUT /api/v1/storage/documents/{id}/layers` (opaque JSONB), keyed by the
  element's deterministic id so they survive a reload.

### Storage
- PostgreSQL: Core data, users, tenants, permissions, metadata.
- Redis: Cache, rate limits, async job queues.
- S3-Compatible: Immutable versions of edited PDFs.

## Data Model (Summary)

- documents: Session documents and element state during editing.
- stored_documents: Persistent saved documents in S3.
- document_versions: Version history with storage keys.
- tenants/users: Multi-tenant ownership and quotas.

## Save Flow

1. User edits a document (elements stored in the DB).
2. On save, the API renders/exports and stores a version in S3.
3. Metadata is updated in PostgreSQL, version history is recorded.

## Collaboration Flow

1. Clients join a document room via WebSocket.
2. Cursor and element updates are broadcast to peers.
3. Element locks prevent conflicting edits.

## Conversion Fidelity

- PDF editable-model conversion carries the source font programs, aliases, exact
  weights and italics, including base-14-named faces with Unicode glyphs. Regular
  runs explicitly reset inherited heading weight so they keep the intended face.
  Inline layout measures spaces in the preceding run's font, preserves real
  boundary spaces and never invents gaps between adjacent spans.
- Axial PDF shading patterns retain their colour stops and exact axis; non-white
  full-page backgrounds survive the PDF → model → PDF round-trip. Additive block
  paint keys preserve text/image/vector z-order without changing Office reading
  order. Text fully covered by a later opaque image is recognised as occluded,
  so stale layers do not leak into PDF or Office exports.
- Radial shadings round-trip as real gradients; mesh/function/tiling patterns
  survive as cropped RGBA raster fallbacks. Soft-masked vector paints
  are baked into cropped RGBA images to preserve their appearance; those regions
  are no longer editable vector shapes.
- These improvements apply automatically during conversion and need no additional
  editor controls.

## Key Directories

- app/: FastAPI backend, services, models, tasks.
- apps/web: Next.js editor UI.
- apps/admin: Admin dashboard.
- apps/mobile: Expo mobile app.
- packages/: Shared UI and editor packages.
- database/: SQL bootstrap migrations and setup scripts.
- migrations/: Alembic migrations.

## External Dependencies

- PostgreSQL 17 (+ pgvector): Primary database and semantic search index.
- Redis: Cache, queue, rate limiting.
- S3: Long-term document storage.
- fastembed: Local, offline multilingual embeddings (no external API).
- gigapdf-ocr: In-house native OCR microservice (PaddleOCR on RTen, `ocr_serve`,
  port 8077), provisioned separately from the web stack.

No third-party PDF/OCR binary (Tesseract, poppler, LibreOffice, Ghostscript,
Chromium/Playwright, fontforge) is required — PDF/Office/HTML processing runs in
the in-house gigapdf-lib (Rust → WASM); OCR recognition runs in the in-house
native gigapdf-ocr service (the WASM engine rasterises and bakes the text layer).

## Environments

- Local: uvicorn + pnpm dev + local PostgreSQL/Redis.
- Prod: Containerized or Ploi-based deployment.
