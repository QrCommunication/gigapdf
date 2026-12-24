# Changelog

All notable changes to GigaPDF are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

> The entries below cover **1.28.197 → 1.28.226**; they were written as they
> shipped and have not yet been cut into per-version sections. The last cut
> section is `1.28.196`. The public changelog page lists every version
> individually.

### Added

- **A sign-up on an address that already exists now fails, and says which method
  to use.** The `users_email_key` unique index rejected the insert, but Better
  Auth swallowed that and answered **200 with a user object** — so the form
  redirected to the verification page and the visitor waited for a mail that is
  never sent (a Google account is already verified, so none is due). A
  guard in front of the auth route refuses it and names the method the address
  already uses (`databaseHooks` does not fire on this path in better-auth 1.7);
  the form turns that into **« Vous êtes déjà inscrit,
  utilisez votre mot de passe »** or **« Vous êtes déjà inscrit, utilisez la
  connexion Google »**. `POST /api/auth/check-email` gives the forms the same
  answer before they submit (never any account data, rate limited to 12 per
  minute per IP so it cannot be used to harvest a list). 10 route tests.

### Changed

- **Library 0.127.29.** Spreadsheets keep every character when they are rendered
  (the registration file goes from 52 % to 99,7 % of its words), OCR routes to the
  recognizer that can actually read the page (a French page read at 1,5 % is now
  read at 86 %), a protected PDF opens in every reader again (16 of 40 AES-256
  files were unopenable), re-signing no longer corrupts the file, rotated text is
  editable in ODT and ODP, and an RTF keeps its header, footer and the space
  between right-to-left words.

### Fixed

- **Search folds far more accents and ligatures** — 155 characters plus `œ→oe`,
  `æ→ae`, `ß→ss`, `ﬁ→fi`… — and the index moved online: a functional GIN index
  created concurrently, so the table is no longer rewritten under an exclusive
  lock (migration 032).
- **A page read sideways is now recognised.** The orientation fallback was
  calibrated on 11 real documents × 4 orientations: a readable frame returns 4,9
  to 63 characters per word, a frame read at 90° returns 1,0 to 1,8, so the
  second pass triggers on volume of text, not only on confidence — including
  when the recognizer returns none. Editable OCR now runs on rotated pages too.
- **A rotated page no longer gets its searchable text laid beside it.** The OCR
  pipeline assumed a post-rotation render while the engine renders the unrotated
  MediaBox frame. On a `/Rotate 90` page the text layer landed **172,6 pt** away
  from the ink with **56,5 % of the boxes on blank paper**; it now lands at
  **0,0 pt** with 0 % on blank paper, and the raster is rotated losslessly before
  recognition so the recognizer reads the page as the user sees it.
- **Editable OCR no longer damages a page.** The patch was written without any
  check: on a real scan it left **490 px of ink residue** (387 px inside a
  stamp), a grey halo, and text drawn at 73 % of the scanned size — and it
  painted a background rectangle plus wrong text over a stamp. A patch is now
  assessed before it is written: graphic zones, residue, halo and size are
  checked, and a line that cannot be replaced cleanly keeps its scanned pixels
  and is counted as skipped. Measured after: **0 px** of residue, **0 px** of
  halo, minimum size ratio 1,00, stamp and signature intact.
- **Editable OCR on a rotated page fails closed.** It used to write a misplaced
  layer silently in searchable mode; it now refuses explicitly, with the original
  bytes.

### Security

- **The public-link rate limit now survives a Redis outage.** It used to vanish
  with the cache, exactly when the endpoints were most exposed; an in-memory
  limiter with the same budgets takes over for those two categories only, and
  the rest of the API keeps failing open. Measured: 20 downloads then a 429 with
  Redis down.
- **Every organisation access level is now decided explicitly** — `read` views,
  `write` and `admin` edit, and anything unknown grants nothing instead of
  silently falling back to read.
- **Public share links are rate-limited.** The anonymous endpoints had no limit at
  all while `/search/semantic` did, and every download re-reads storage and
  decrypts server-side: anyone holding a link could amplify bandwidth and CPU.
  Two budgets now apply — metadata 60/min, download 20/min — keyed on the
  authoritative client IP, with the usual headers, and authenticated sessions are
  never throttled.

### Fixed

- **Organisation shares actually work.** The branch that lists them read an
  attribute the user object never carries, and the access guard only knew direct
  shares — so a member saw nothing and could open nothing. One implementation of
  the rule now serves the guard, the permission service and the listing.
- **Search ignores accents.** « resiliation » now finds « résiliation », on the
  content and on the name, through a generated column and a GIN index
  (migration 031, idempotent, with a downgrade).
- **Semantic search no longer returns unrelated blocks.** A relevance floor of
  0.25 was measured against the real model: it keeps 15 of 15 relevant pairs and
  drops 13 of 13 unrelated ones.
- **`useObjectStreams` now writes object streams.** The option used to pick
  `saveCompressed()` — no object stream at all. It now writes `/ObjStm` and an
  `/XRef` stream when asked, keeps the historical output when the option is
  absent, and the comment on `optimizeAndSave()` no longer promises a
  de-duplication it never performed.
- **Compressing a PDF now actually compresses it.** The default level chained
  two passes that both wrote a classic xref without object streams, so the
  second cancelled the first: measured gain **0 %** on three of four documents.
  The default now writes object and xref streams in a single pass — teum-mass
  **−15,4 %**, the registration file **−4,8 %** — with **0 pixel** of difference
  and no word lost on 37 pages. The levels are now distinguishable.
- **Signing a document that is already signed no longer corrupts it.** The
  application refused nothing: signing over an existing signature produced a
  file poppler could not parse. The route now answers 409 and names the
  existing signer.
- **Sharing and the trash no longer leak what they should hide.** An audit of the
  GED against a real PostgreSQL found and fixed eight defects, five of them
  security issues: a share-holder could still read the version history of a
  document that had been put in the trash; any authenticated account holding an
  invitation token could read the document name, page count, inviter e-mail and
  personal message; anyone could decline someone else's invitation; a share could
  be accepted on a trashed document; a public link was rebuilt with the wrong
  storage key and broke on every non-PDF import; the public download forced
  `application/pdf`; an invitation silently failed when the e-mail case differed;
  and revoking a link revealed whether a link existed. 63 integration tests.
- **An invalid confirmation link is no longer announced as a success.** The
  verification endpoint appends its `error` to the callback we set, so the URL
  carried both `verified=true` and `error=INVALID_TOKEN`; the page read the
  first and said the address was verified. The error now wins.
- **The confirmation link now lands on a page that says the address is
  verified.** better-auth redirects to `callbackURL` after accepting the token
  and defaults to the site root, so a visitor who had just confirmed their
  address arrived on the home page with no confirmation at all. The link now
  carries a callback to the verification page, and a link that is invalid or
  expired says so instead of showing the neutral "check your inbox" screen.
- **A sign-up is no longer a dead end when the mail provider refuses the
  message.** The verification link only ever existed inside the outgoing mail:
  the mailer reports a provider failure by returning `false`, the auth callback
  ignored it, the API answered 200 and the page promised an e-mail — leaving an
  account that `requireEmailVerification` refuses to ever let in. The token is
  now stored before the send is attempted, the response says whether the mail
  really went out, and the page tells the truth instead of promising one. The
  link stays usable, and a failed resend answers 400 instead of pretending.
  24 tests, including the real chain on a real Postgres.

### Changed

- **Library 0.127.27 — PDF → PowerPoint, ODT and ODP now keep the page.**
  Every Office export writes one slide or page per source page, at the source
  size, with the page graphics as a background and one editable text box per
  text fragment at its exact box. Measured on real files (word positions and
  pixels, LibreOffice render): pitch-deck → PowerPoint **81,6 % → 99,6 %** of
  words in place, median error **11,8 pt → 0,10 pt**; pitch-deck → ODP
  **89,3 % → 99,6 %**, 10,1 pt → **0,48 pt**; teum-mass → ODT **100 %**,
  0,5 pt; the 21-page registration file → ODT **96,7 %**.
- **PDF → Office defaults to the exact layout, and never downgrades.** Asking
  for "Fidèle à la page" on a format the engine cannot render exactly now fails
  with an explicit error instead of silently returning a flowing document; the
  "Texte fluide" option stays available as a deliberate choice. The four
  dashboard tools and the editor's export menu all use it.
- **Library 0.127.26.** `page_blocks` no longer decodes, re-encodes and hashes
  the images of a page it cannot keep them for: **263 s → 4,1 s** on the
  14-page reference deck, 151 s → 0,6 s on its worst page. That is the pass the
  editor runs for every page it opens.

### Fixed

- **The active page renders off the main thread too.** Changing page or zooming
  still froze the interface while the page was drawn. The active page now
  renders in the worker as well, with the same cancellation on page change and
  unmount, and the same automatic fallback. Blocking time for a page render
  drops from 4.5 ms to 0.22 ms at scale 1 and from 13.8 ms to 0.15 ms at scale
  2 on the text fixtures — the point being that it no longer scales with the
  render at all. Pixels are identical to the direct path, compared byte for
  byte.
- **Page backgrounds are rasterised off the main thread.** Rendering a page is
  synchronous WASM work, so scrolling a document rich in images froze the
  interface for the whole render — measured at **23.8 s** of main-thread
  blocking for four pages at scale 2. Inactive pages of the continuous view now
  render in a Web Worker: **36.6 ms** of blocking for the same work, with the
  pixels byte-for-byte identical (PNG and raw RGBA compared on the real engine,
  in tests and in a production build). In-flight requests are de-duplicated,
  each caller can cancel its own render, and a worker that is unavailable or
  mute falls back to the direct path instead of freezing the page.
- **Pages still loading no longer queue one behind another.** Hydration of the
  shell pages was strictly serialised, so a document whose pages are still
  pending paid the sum of every page's parse. It now runs up to three at a
  time, in arrival order, never beyond the cap and without ever requesting a
  page twice.
- **Opening a multi-page PDF in the editor no longer analyses every page on
  every request.** Structural block grouping — the dominant cost of a parse,
  driven by masked images — ran over the whole document on each
  `parse-from-s3` call, including the editor's single-page lazy hydration, and
  13 of 14 results were thrown away. It is now scoped to the pages actually
  returned, and yields to the event loop between pages instead of blocking the
  process for the whole document. Measured on a 14-page deck: grouping a page
  **5 651 ms → 228 ms**; the open that took ~10 s and ~12 s per hydrated page
  now costs about a second, and the binary download and font routes no longer
  queue behind a 10-second stall.
- **Editable OCR now makes a merged line editable instead of dropping it.**
  The recognizer sometimes returns **one box covering two visual lines** (a
  printed label and the value written under it). Such a line used to be left
  entirely as scanned pixels, which cost most of a dense form its editability —
  measured on the reference scan, **only 43 of 151 words** became editable.
  The replacement is now placed in the **tallest ink band alone** and only that
  band is erased, so the other visual line keeps its pixels and nothing is
  erased without a replacement. The merged text is the concatenation of both
  lines, so it is fitted to the band's width; when it would only fit at less
  than 60 % of the band's own text size the line is still left as pixels
  rather than drawn unreadable over its neighbour. Same scan: **102 of 151
  words** editable, 41 patches, 3 lines left as pixels, page intact.

### Changed

- **A Google sign-in on an address that already has a password is refused
  instead of silently linking the two.** `accountLinking` is off, so the visitor
  is sent back to the form with the "use your password" message rather than
  ending up with a second sign-in method they never asked for. An existing
  Google account still signs in normally — its account row is already there, so
  no linking is involved.
- **Library 0.127.25.** An exported DOCX, ODT or ODP stores an identical picture
  once instead of once per placement (pitch-deck's DOCX: 18.6 MB → 12.9 MB
  uncompressed).

- **Library 0.127.24 — a number inside a right-to-left run keeps its digit
  order.** A producer that lays a run out visually reverses the right-to-left
  text but never the digits, and the visual→logical conversion reversed the whole
  character sequence — so `טופס 0101` exported as `טופס 1010` and `טופס 801/101`
  as `טופס 101/108`, while poppler reads the source as `0101` and `801/101`. The
  conversion now applies a bidi reorder. Measured: teum-mass **93.5 % → 98.0 %**
  on DOCX, ODT and PPTX, Bulletin de paie unchanged.

### Added

- **Editable OCR now reports the lines it could not place.** `makeEditableOcrPdf`
  returns `linesSkipped` — the recognized lines left as scanned pixels because
  their box could not be placed without damaging the page (the recognizer merged
  them with the line below). The API exposes `X-Ocr-Lines-Skipped` and the
  editor's toast says so instead of implying the document is fully editable.
  Measured on the reference scan: 27 lines replaced, 16 left as pixels.

- **Library 0.127.23 — reverts 0.127.22, which was dead code.** `build_table`
  never returns `None` for a planned table (both planners refuse a plan with
  fewer than two column or row edges), so the fallback 0.127.22 added could not
  run. It had shipped without a test precisely because no fixture triggered it —
  the reason was that no input can. The library's 3 732 tests, its clippy gate and
  its conformance gate are green.

- **Library 0.127.22.** A planned table whose grid cannot be built no longer
  swallows the lines it covers — they fall back to prose instead of vanishing
  from the export. Latent path: no fixture in the sweep triggers it today, so it
  carries no dedicated test; the library's 3 732 tests, its clippy gate and its
  conformance gate are green.

- **Editable OCR no longer erases a line and redraws it two to four times too
  tall.** Reproduced on the DIETRICH scan with the real OCR service: the
  recognizer sometimes returns ONE box spanning a printed label and the value
  written under it. The pipeline fitted the replacement to that box height, so it
  erased the original pixels and drew oversized text across the neighbouring
  content — the page came back visibly damaged, which is what "l'OCR duplique au
  lieu de remplacer" looked like. A line whose box holds several ink bands is now
  left as scanned pixels (the same contract as a line the embedded font cannot
  render), and every run is capped at the size at which the whole line's text
  fits its box. A row counts as ink when it reaches a quarter of the box's
  densest row: a fixed share of the width was low enough to call the lighter gap
  between two text lines ink, and the two then read as one tall band. Measured on
  that scan: 44 patches → 27, and the whole form — labels, checkboxes, printed
  options and handwritten values — survives intact, with no oversized text drawn
  over anything.

- **`GET /api/pdf/images/{documentId}/{page}/{seq}`** serves an embedded image's
  bytes on demand, so an image-heavy document no longer carries them in its parse
  response. Measured on a 13-page scan: **15.87 MB → 0.00 MB** of inlined image
  data, and the extraction itself drops from 390 ms to 253 ms (no PNG re-encode,
  no base64). `parseDocument` takes `inlineImageData` (default `true`); the
  editor's document parse passes `false` and the apply-elements route resolves a
  deferred URL against the input document, so a re-baked image still gets real
  pixels. A non-`data:` URL is never decoded as base64 — that would bake a
  corrupt image.

### Changed

- **An image-heavy document no longer decodes every image to display nothing.**
  A parsed image is already painted by the page raster, so its overlay is only
  an invisible hit-target — yet the renderer loaded the full-resolution image
  (`FabricImage.fromURL`) just to show it at opacity 0. A parsed image now builds
  a plain `Rect` hit-target and keeps its URL on `data.lazyImageUrl`; the pixels
  are loaded only when the element is promoted to the visible truth (moved,
  resized or restyled), and swapped in place. A newly-added image — which the
  raster does not paint — is still loaded eagerly. Two regression tests cover
  both paths.

- **XLSX and ODS exports are schema-conformant again** (`@qrcommunication/gigapdf-lib`
  0.127.21). An inline string carried the `xml:space` attribute that ECMA-376
  forbids on `CT_Rst`'s `<t>`, so the whole worksheet failed XSD validation; and
  an ODS table with no sized column opened straight on `table:table-row`, which
  ODF's RelaxNG rejects (`Expecting element table-column-group, got table-row`).
  Both violations had been fixed in 2026-06-25 and regressed — the library's
  conformance gate (XLSX OPC+XSD, ODS ODF+RNG) was red on every commit since, and
  is green again.

- **Deleting an element no longer leaves part of it on screen.** A run carrying
  `segments` (a `TJ`-positioned or justified run — a legal footer, a table row)
  is painted as **one object per fragment**, and every fragment carries the run's
  `elementId`. `deleteSelected` removed only the selected object while
  `onElementRemoved` dropped the whole run from the scene graph, so the remaining
  fragments stayed on the canvas: the text looked like it had merely **moved**,
  and only the export was correct. Deletion now removes every object of a deleted
  element — selection **plus** any sibling sharing its id — and paints the raster
  tombstone for each. Regression test:
  `removes every segment object of a deleted run, not only the selected one`.

- **A filled form is no longer blank in the editor and in every export.**
  `@qrcommunication/gigapdf-lib` 0.127.20 extracts each visible annotation's
  normal appearance stream and places it into its `/Rect`, so an AcroForm field's
  value — which is painted by the widget's `/AP /N` and stored nowhere else —
  reaches `textElements()`, `toText()`, the reconstructed model and the DOCX,
  ODT and PPTX exporters. Measured on a filled cerfa: page 1 goes from 196 to 269
  text elements, and the surnames, NIR and postal address survive all three
  exports.
- **A filled field's value is not painted twice in the editor.** The engine flags
  the runs an annotation appearance draws (`TextElementInfo.fromAnnotation`), and
  the parser drops the ones a `form_field` element on the same page already
  covers — the editor's field overlay already draws the value. An annotation with
  no widget on the page (a stamp, a free-text note) keeps its text, since nothing
  else draws it. Four unit tests cover the rule.
- **Library 0.127.20 also repairs two rendering defects**: a CFF font with more
  than 8189 BMP code points produced a corrupt `cmap` and every glyph fell back
  to `.notdef`; and a text string written as UTF-8 with no byte-order mark was
  read as WinAnsi (`Résultat` → `RÃ©sultat`). An embedded DOCX font is now
  referenced from `document.xml.rels`, so Word keeps it.

### Changed

- **Legal pages list the file storage provider.** Privacy policy, terms,
  legal notice and about page now name the storage provider (iDrive e2 by
  default) next to the server host, from new `NEXT_PUBLIC_LEGAL_STORAGE_*`
  env vars (required in production, like the host vars). The privacy policy
  gains a "transfers outside the EU" section (Standard Contractual Clauses)
  when `NEXT_PUBLIC_LEGAL_STORAGE_NON_EU=true`. The hard-coded Scaleway
  blocks and the "European sovereignty" wording are gone; host website is
  configurable (`NEXT_PUBLIC_LEGAL_HOST_WEBSITE`).
- **Pluggable object storage — iDrive e2 by default.** Document, version and
  thumbnail storage now goes through a provider-agnostic layer
  (`app/storage_backends/`). `STORAGE_PROVIDER` selects `idrive` (default),
  `scaleway`, `aws`, `minio`, any `s3`-compatible service, `local` disk, or a
  custom `package.module:factory`. `S3_ENDPOINT` is now required for iDrive
  e2 / MinIO / generic S3 (no more implicit Scaleway endpoint). New
  `scripts/migrate_storage.py` copies every object between providers
  (idempotent). See `docs/storage.md`.
- **Encryption at rest on the bucket.** On iDrive e2 (and Scaleway / MinIO)
  encryption at rest is enabled as the bucket's default encryption, so the
  app sends no per-request SSE header (`S3_SERVER_SIDE_ENCRYPTION` still
  forces it). Admin → *Test storage* now reports the bucket encryption
  status (`bucket_encryption`) and warns when it is disabled. Note: the
  current upload endpoints do not use the application-level AES-256-GCM
  helpers, so bucket encryption is what protects files at rest.

### Security

- **The anonymous rate limits are now exact, whatever the number of workers.**
  When Redis was unreachable the public share routes fell back to a
  process-local counter, so N workers allowed N × the limit. The counter now
  lives in PostgreSQL (migration 033) and one atomic upsert per call makes the
  budget exact during a Redis outage.

### Changed

- **Search folds the letters that are not diacritic variants.** `þ→th`, `ð→d`,
  `ə→e`, the Greek variant letterforms (`ϐ ϑ ϕ ϖ ϰ ϱ ϵ`) and the archaic
  Cyrillic `ѐ ѝ ѳ` were left as they are, so searching the plain form missed
  them. The folded index is rebuilt online, and never leaves the table without
  an index (migration 034).

### Fixed

- **A rotated page is read twice when the recognizer reports no confidence.**
  Without a confidence score there was nothing to judge the first pass with, so
  an upside-down page was kept as read: 36 words / 1382 characters instead of
  38 / 1571. Both frames are now compared and the better one kept; a straight
  page still pays a single pass. The rule is replayed offline on a corpus of 21
  pages × 4 orientations.

### Changed

- **The save options the engine never implemented are gone.** `garbage` and
  `updateMetadata` were declared and never read: `saveDocument(handle,
  { garbage: 4 })` returned exactly the bytes of a default save, so a caller
  could believe the file had been compacted. Both are removed, and
  `saveDocument()` now rejects an option it does not implement with a
  `TypeError` instead of silently ignoring it. `/api/pdf/save` stops forwarding
  `garbage` (the field is still tolerated on the wire, documented as ignored).

### Fixed

- **A PDF that cannot be linearized now answers 422, not 500.** The engine
  cannot produce a linearized file for every document; the API used to surface
  that as a server error.
- **RTF bytes are no longer decoded as UTF-8 before reaching the engine.** A
  `\binN` payload holds arbitrary bytes: decoding corrupted the payload and
  shifted every offset after it. The wrapper now prefers the engine's byte entry
  when the installed SDK exposes it.
- **A failed watermark compression is no longer swallowed.** `addWatermark()` and
  `addImageWatermark()` re-opened their own output to compress it — two
  serializations and one extra parse for the same output — and any engine
  failure returned the uncompressed input invisibly. Both now serialise once and
  surface the failure.

### Changed

- **Library 0.127.30 — now in the editor too.** The canvas package was pinned to
  0.127.7 while the rest of the application moved on, so the editor and the
  conversions did not run the same engine. OCR reads full-width blocks and
  figure lines, a letters-free line goes to a Latin recognizer, linearization no
  longer traps on a dangling reference, and an RTF keeps its right-to-left flow,
  its comments and its binary payloads.

### Changed

- **Library 0.127.32.** An RTF can now be converted from its raw bytes
  (`rtfToPdfBytes`), so a `\binN` binary payload survives instead of being
  corrupted by a UTF-8 decode; a host can supply fallback fonts; malformed
  JBIG2, LZW and Office input returns an error instead of aborting the WASM
  host; the shared-object hint table of a linearized file is anchored correctly
  (qpdf reports zero warnings); and the reconstruction keeps the source's words
  (a dropped space run, a word boundary mistaken for kerning, a neutral cell
  read right-to-left, letter-spaced Hebrew runs).
- **A document in Japanese, Chinese, Korean or Arabic no longer loses its
  words.** The renderer resolved one face per style, so a declared family
  without those glyphs drew `.notdef` for every character, and `needed_fonts()`
  only reported *declared* families — a document declaring `sans-serif` asked
  the host for nothing. The font catalog now maps each script to a family, the
  measurer and the painter walk the same per-character candidate chain, and the
  characters no available face carries are listed instead of silently dropped.

### Added

- **A converted document now warns when characters are lost.** When no available
  font covers a character, the conversion answers with the affected code points
  and the UI says which characters are missing, instead of silently producing a
  PDF with holes.
- **The editor's export menu offers a layout choice.** DOCX, ODT, PPTX and ODP
  each offer « Mise en page fixe » or « Texte fluide », and a missing fixed-layout
  path now fails explicitly instead of silently falling back to the flowing one.
- **HTML conversion can shrink overflowing content to fit the page.** Off by
  default (the browser's behaviour); when enabled, the scale floor can be lowered
  from 67 % to 50 % to favour complete content. Measured: text that ended at
  1006 pt on a 595,28 pt page now fits inside it.
- **An already-signed PDF can be signed again**, including in PAdES-B-T and LTV:
  the second signature is an incremental update, and both signatures verify
  cryptographically (byte range, digest, signature), each covering its own
  revision.

### Changed

- **Library 0.127.44.** The dossier d'inscription goes from 96,7 % to 98,76 % of
  matched words; `pitch-deck` DOCX goes from 88,1 % to 100 % of its words;
  `pitch.xlsx` goes from 102/257 to 254/257 words with a median error of 434 →
  6,72 pt and now produces 28/28 pages; a Japanese, Chinese, Korean or Arabic
  document no longer loses its words to missing glyphs; malformed JBIG2, LZW and
  Office input returns an error instead of aborting the engine; a tagged PDF keeps
  its structure through page operations; and right-to-left text keeps its visual
  order.

### Fixed

- **The OCR result types declare `linesSkipped`**, which the OCR services already
  assigned from the response header — the package's type-check failed without it.

## [1.28.196] - 2026-12-22

### Fixed

- **A right-to-left document that stores its runs logically is no longer
  mirrored.** The engine un-mirrored every right-to-left line, which broke the
  documents whose producer already wrote the glyphs in reading order — the
  Bulletin de paie read `מספר תאגיד` correctly in its runs and came back as
  `דיגאת רפסמ`. Library 0.127.17 un-mirrors a run only when it proves it is
  mirrored (a word opening with a Hebrew final form): its round-trip fidelity
  goes from **51.7 % to 98 %**, with the other Hebrew reference unchanged at
  94 %.

## [1.28.195] - 2026-12-22

### Added

- **A converted document keeps its line breaks.** A Times or Courier document
  used to be measured and drawn with the engine's sans fallback, whose wider
  glyphs re-wrapped every line — a table of contents took 976 pt of content
  where the metric-compatible face needs 534 pt. Library 0.127.16 bundles
  Liberation Serif and Liberation Mono and picks the substitute matching each
  run's family: on a 20-page slice of the reference book the round trip goes
  from **29 pages to 26**. A Word export now also embeds its fonts.

## [1.28.194] - 2026-12-21

### Fixed

- **A converted Word document keeps its line spacing.** A paragraph that declares
  no spacing used to inherit the engine's own defaults (8 pt above and below,
  1.3× line height) instead of Word's (none, single). An export that writes one
  paragraph per source line therefore gained 8 pt between every pair of lines.
  Library 0.127.15 lowers an unspaced paragraph to Word's defaults: on a 359-page
  book the round trip goes from **562 pages to 523**.

## [1.28.193] - 2026-12-21

### Fixed

- **A converted document keeps its page density.** Two export defects made every
  re-imported line taller than the source: single spacing was left unwritten (the
  engine then applied its 1.2× default) and a page-scale gap before a paragraph
  was written as a 544 pt `w:before`, reserving a blank page. Library 0.127.14
  writes single spacing explicitly and caps that gap: on a 359-page book the
  round trip goes from **701 pages to 562**.

## [1.28.192] - 2026-12-21

### Fixed

- **A converted Word document no longer stacks a footer on every page, and its
  images land where they were.** Library 0.127.13 uses only the footer part the
  document's section references (a book exported with per-page footers drew five
  footers on each page) and measures a page-relative anchor from the page edge
  instead of the content box, so every anchored image and rule used to sit one
  margin too low.

## [1.28.191] - 2026-12-21

### Fixed

- **A converted document no longer doubles its page count.** A Word export
  carries one paragraph per anchored drawing or VML shape, and the importer
  reserved an in-flow line for each — on a 359-page book that produced 701 pages.
  Library 0.127.12 drops the in-flow box for such a paragraph: **701 → 610
  pages**, content and page breaks unchanged.

## [1.28.190] - 2026-12-21

### Fixed

- **Right-to-left documents keep their reading order.** A Hebrew or Arabic
  document read back mirrored — `מדינת ישראל` came out as `לארשי תנידמ` — both
  when extracting a source PDF and when re-importing a converted one. Library
  0.127.10 emits a right-to-left run in visual order (what producers write and
  bidi-aware extractors expect) and un-mirrors a line whose strong characters are
  all right-to-left; 0.127.11 applies the same convention to the plain text path
  a PowerPoint-backed render takes. Measured on the reference Hebrew form: word
  fidelity **19.8 % → 93.8 % (Word), 94.2 % (PowerPoint), 93.8 % (ODT)**,
  rendering unchanged.

## [1.28.189] - 2026-12-21

### Fixed

- **Converted documents no longer garble their text.** A PDF → PPTX → PDF round
  trip used to paint the wrong letters: `NOM ET PRENOM DE L'ELÉVE` came back as
  `#! ET $&E"#! DE LEL*E`, and accented characters vanished. The font served for
  rendering was rebuilt from subset programs that carry no `cmap`, and that
  rebuild invented glyph ids (`gid = code`) that collided with the real glyphs,
  read Macintosh `cmap` subtables as if their codes were Unicode (`é` painted
  `È`), and never consulted the program's `post` glyph names. Library 0.127.8
  claims a mapping only on real evidence, reads Mac subtables as Mac OS Roman
  bytes, resolves characters through `post` names, and never draws a run with a
  face that lacks its glyphs. Measured on the DOSSIER deck: word fidelity
  **22.1 % → 97.2 %**, accents intact (`prénom`, `École`, `D’INSCRIPTION`).

## [1.28.188] - 2026-12-21

### Fixed

- **Converted documents keep their word spaces.** Every Office → PDF (and model
  → PDF) conversion used to glue words together in the extracted text —
  `Titulaire du compte` came back as `Titulaireducompte`, `Une mémoire vivante`
  as `Unemémoirevivante` — which broke copy/paste, search and accessibility on
  every converted file. Library 0.127.6 emits the separator space in the text
  runs (the layout is unchanged, the glyph is invisible) and 0.127.7 treats a
  run's trailing space as an explicit word boundary during line assembly.
  Measured on a real PPTX: the extracted text now reads
  `Une mémoire vivantes au service de vos juristes.`

## [1.28.187] - 2026-12-21

### Fixed

- **A conversion that the engine cannot complete now fails honestly.** When the
  WASM engine traps during Office → PDF (stack/memory exhausted — e.g. a legacy
  XLS whose single sheet holds 30 745 rows), the conversion now raises a typed
  `OfficeConversionError` carrying the engine cause, so the upload route answers
  422 with an actionable message instead of an opaque 500.

## [1.28.186] - 2026-12-21

### Changed

- **Library 0.127.4.** A legacy XLS (Office 97-2003) defined name or area that
  references the last sheet row (`0xFFFF`) no longer overflows the A1 row
  increment: the model import of such a workbook succeeds instead of trapping.
  One very large workbook that also exceeds the WASM render path still fails to
  convert — that case is still under investigation.

## [1.28.185] - 2026-12-21

### Added

- **Very large scans open without downloading the PDF.** Above 100 MB (configurable
  with `NEXT_PUBLIC_REMOTE_RASTER_THRESHOLD_BYTES`), the editor asks the server for
  each page's text-free raster (`POST /api/pdf/session-page-raster`) instead of
  downloading the whole binary, and only fetches the binary on the first save.
  The parse response now reports `sizeBytes`, so the decision is taken before any
  download. The continuous view keeps the local binary (its inactive pages
  rasterise from the page pool), so the remote raster applies to the single-page
  editor.

## [1.28.184] - 2026-12-21

### Changed

- **The PDF binary download now reports its own stage instead of leaving a
  blank canvas.** Downloading the binary that feeds the page raster is the only
  load step that no phase of the loading hook covered: the editor was mounted,
  the pages listed, and the canvas stayed white while a large scan streamed in —
  with no stage and no preview. The download is now streamed and its progress
  (received / total MB) is shown over the page, and a failed download shows an
  explicit error instead of a blank sheet. Measured on synthetic image-only PDFs,
  the server-side parse is not the bottleneck (≈150–190 ms for page 1 from 14 to
  401 pages); the client-side binary download is.

## [1.28.183] - 2026-12-21

### Fixed

- **Editing an OCR line now replaces the scanned block instead of leaving it
  behind.** OCR word boxes are approximations: on a real scan the ink spills
  outside them (bold strokes, ascenders, paper noise), and the engine patch only
  fills the quad it is given — so the original glyphs stayed visible around the
  replacement text. The editor now measures the real ink extent on the page
  raster and grows the mask (preview and bake) to cover it, stopping at the
  middle of the interline gap so a neighbouring line is never touched.

## [1.28.182] - 2026-12-21

### Fixed

- **Deleting or moving a raster-backed element now shows on the canvas.**
  Parsed images, shapes and scanned OCR runs are invisible hit-targets whose
  visual comes from the page raster, so removing or moving one left the
  original pixels on screen: the export was correct, but the canvas looked as
  if the element had only moved. Deletion now paints an opaque tombstone
  sampled *around* the original bounds, and a moved/resized/restyled element
  masks its original raster zone and becomes the visible overlay until the next
  bake. Tombstones survive page reloads of the same raster revision and are
  dropped as soon as the baked binary replaces the raster.

## [1.28.181] - 2026-12-21

### Fixed

- **Malformed OpenDocument lengths no longer crash direct-PDF conversion.**
  Library 0.127.2 rejects non-finite and overflowing lengths, retaining finite
  paragraph, font, column and border defaults.

## [1.28.180] - 2026-12-21

### Fixed

- **Malformed Word measurements no longer crash direct-PDF conversion.**
  Library 0.127.1 rejects non-finite TWIP values, retaining finite page,
  paragraph, tab and table defaults.

## [1.28.179] - 2026-12-20

### Fixed

- **Malformed Office geometry no longer drops PowerPoint content.** Library
  0.127.0 rejects non-finite EMU positions/extents and PPTX simple/group
  rotations, using finite fallbacks while preserving valid frames and rotations.

## [1.28.178] - 2026-12-20

### Fixed

- **Malformed PowerPoint paragraph properties no longer displace or drop text.**
  Library 0.126.99 rejects non-finite indents, point/percentage spacing and line
  heights, retaining inherited shape/layout/master properties and finite
  editable-model/direct-PDF geometry.

## [1.28.177] - 2026-12-20

### Fixed

- **Malformed PowerPoint spacing, kerning and autofit no longer collapse text.**
  Library 0.126.98 rejects non-finite `a:rPr@spc`, `a:rPr@kern` and
  `a:normAutofit@fontScale` values, retaining inherited spacing/kerning and
  finite size/baseline geometry in editable-model and direct-PDF imports.

## [1.28.176] - 2026-12-20

### Fixed

- **Malformed PowerPoint font sizes no longer poison conversion geometry.**
  Library 0.126.97 rejects non-finite `a:rPr@sz` overrides and preserves the
  inherited font size and exact baseline displacement through autofit in both
  editable-model and direct-PDF imports.

## [1.28.175] - 2026-12-20

### Fixed

- **HTML and PDF preserve exact model baseline offsets.** Library 0.126.96
  applies `baseline_shift_pt` through semantic HTML and PDF output, retaining
  categorical super/subscript fallbacks when needed. HTML-to-model import now
  preserves point and percentage `vertical-align` declarations as signed point
  displacements, closing the editable HTML round-trip.

## [1.28.174] - 2026-12-20

### Fixed

- **OpenDocument baseline offsets keep their exact magnitude.** Library 0.126.95
  emits precise numeric `style:text-position` percentages in ODT/ODP instead of
  collapsing positioned runs to `super 58%` or `sub 58%`, preserves the authored
  glyph scale, and resolves numeric ODF positions back to `baseline_shift_pt`
  during editable re-import.

## [1.28.173] - 2026-12-20

### Fixed

- **PowerPoint baseline offsets keep their exact magnitude.** Library 0.126.94
  preserves `a:rPr@baseline` as both `vertical_align` and `baseline_shift_pt`,
  rescales it with inherited font sizes and autofit, paints the exact direct-PDF
  displacement, and re-emits it through PPTX/DOCX exports without stacking
  categorical and precise DOCX offsets.

## [1.28.172] - 2026-12-20

### Fixed

- **PowerPoint kerning thresholds survive editable round-trips.** Library
  0.126.93 preserves `a:rPr@kern` as `CharStyle.kern_min_pt` through run,
  paragraph and shape cascades, and model-based PPTX/DOCX exports re-emit it.

## [1.28.171] - 2026-12-20

### Fixed

- **PowerPoint double strike is painted correctly in direct PDF.** Library
  0.126.92 emits two separated vector rules instead of the single-line fallback.
  HTML double line-through declarations are also supported and imported back as
  `CharStyle.dstrike`.

## [1.28.170] - 2026-12-20

### Fixed

- **PowerPoint double strike survives editable round-trips.** Library 0.126.91
  preserves `dblStrike` as `CharStyle.dstrike` with a single-strike fallback, so
  model-based PPTX/DOCX exports re-emit it. Direct PDF retains its single-line
  visual fallback for this style.

## [1.28.169] - 2026-12-20

### Fixed

- **PowerPoint shape-level character defaults survive conversion.** Library
  0.126.90 applies level-style `defRPr` before paragraph and run overrides in both
  import paths. Nested colours, highlights and typefaces resolve through the theme,
  and self-closing default-property entries are supported.

## [1.28.168] - 2026-12-20

### Fixed

- **PowerPoint paragraph character defaults survive conversion.** Library
  0.126.89 applies `a:defRPr` in editable and direct-PDF imports with field-level
  `a:rPr` overrides. Runs without explicit properties start from the paragraph
  defaults instead of reusing stale formatting from a previous run.

## [1.28.167] - 2026-12-20

### Fixed

- **Sparse PowerPoint layout overrides no longer erase master formatting.**
  Library 0.126.88 merges layout and master paragraph properties field by field,
  applies master text-style fallbacks to remaining fields, and reads self-closing
  layout/master level entries in both editable and direct-PDF imports.

## [1.28.166] - 2026-12-20

### Fixed

- **PowerPoint layout/master paragraph formatting survives conversion.** Library
  0.126.87 inherits placeholder alignment, indents, spacing, leading and RTL from
  layout/master list styles and master text-style fallbacks in both import paths.
  Direct paragraph and shape declarations remain authoritative.

## [1.28.165] - 2026-12-20

### Fixed

- **PowerPoint shape-level paragraph formatting survives conversion.** Library
  0.126.86 inherits alignment, indents, spacing, leading and RTL direction from
  `p:txBody/a:lstStyle` in editable and direct-PDF imports. Direct paragraph
  properties override individual fields, and self-closing level entries are read.

## [1.28.164] - 2026-12-20

### Fixed

- **PowerPoint right indentation is preserved.** Library 0.126.85 reads
  `a:pPr@marR` into editable `ParagraphStyle.indent_right_pt` and applies the
  same value as `margin-right` in direct HTML/PDF output instead of resetting it
  to zero.

## [1.28.163] - 2026-12-20

### Fixed

- **PowerPoint paragraph layout survives direct PDF conversion.** Library
  0.126.84 retains `a:pPr` alignment, left/first-line indents, point spacing,
  proportional or fixed leading and right-to-left direction in the direct HTML/PDF
  renderer, matching the editable model. Authored indents and bullet-marker
  indents are combined instead of one silently replacing the other.

## [1.28.162] - 2026-12-20

### Fixed

- **PowerPoint ordered lists keep their authored starting number.** Library
  0.126.83 carries `buAutoNum@startAt` into editable `List.start` values and
  direct PDF decimal/alpha/roman counters, including inherited declarations and
  explicit restarts. Omitted values continue numbering; accepted starts are
  bounded to 1…1,000,000 for bounded marker generation.

## [1.28.161] - 2026-12-20

### Fixed

- **PowerPoint shape-level list styles take their proper priority.** Library
  0.126.82 honors `p:txBody/a:lstStyle` before layout/master inheritance in both
  editable and direct-PDF imports. Paragraph declarations and `buNone` remain
  authoritative over the complete paragraph → shape → layout → master cascade.

## [1.28.160] - 2026-12-20

### Fixed

- **Direct PowerPoint PDF output inherits placeholder geometry.** Library
  0.126.81 applies the layout/master box when a slide placeholder has no usable
  transform, matching the editable model. Explicit slide geometry stays
  authoritative, so inherited bullets and text land at their authored position.

## [1.28.159] - 2026-12-20

### Fixed

- **PowerPoint bullets survive placeholder inheritance.** Library 0.126.80
  resolves missing declarations through layout/master placeholders and master
  text styles across all nine levels, with layout priority and explicit `buNone`
  overrides. The editable model and direct PDF conversion now retain the same
  custom bullets and continuous numbering instead of flattening every paragraph.

## [1.28.158] - 2026-12-20

### Security

- **Dependency audits are clean in both repositories.** Vite 8.3.7 closes the
  network-exposed development-server RCE. Patched semver 6.3.2/7.8.6 releases
  remove range-parsing ReDoS, while react-native-svg 15.16.2 with css-select
  7.0.0/css-what 8.1.0 fixes selector injection and stack exhaustion. Library
  0.126.79 carries the same Vite fix; Node 20.19.0 is now the documented minimum.
  Application and SDK audits report zero vulnerabilities, and the real Android
  Expo bundle validates the upgraded mobile selector path.

## [1.28.157] - 2026-12-20

### Fixed

- **PowerPoint presentations retain EOT-embedded fonts.** Library 0.126.78 decodes
  XOR obfuscation and MicroType Express compression, reconstructing valid
  TrueType programs with original glyphs and metrics offline. The real
  PowerPoint-authored Silkscreen sample now renders both regular and bold faces
  instead of `FallbackSans`; malformed inputs fail closed and expansion is
  bounded to 256 MiB.

## [1.28.156] - 2026-12-20

### Fixed

- **PDF → PPTX preserves embedded fonts and large-title line breaks.** Library
  0.126.77 carries raw PresentationML font programs through Office/model/PDF
  round-trips and prevents restored metrics from rewrapping PDF-sourced headings
  at 20 pt or larger. The 14-page pitch deck keeps its cover title on one line;
  page 4 improves from 4.78% to 4.45% changed pixels and page 6 from 10.17% to
  9.75%.

## [1.28.155] - 2026-12-20

### Fixed

- **Angle-only DrawingML gradients cover the full source rectangle.** Library
  0.126.76 extends their SVG axis to the projected corner bounds while retaining
  explicit axes and the requested angle. On pitch-deck page 8, the JB and SD
  gradient-region differences drop from 50.92% to 41.03% and from 13.56% to
  8.51%; the purple card remains unchanged.

## [1.28.154] - 2026-12-20

### Fixed

- **PDF → PPTX → PDF preserves source paint order.** Fully keyed reconstructed
  pages emit backgrounds, text and vectors in their original z-order. Masked
  titles and duplicate card labels return to the intended appearance; on the
  14-page pitch deck, page 4's changed pixel area drops from 28.69% to 4.33%.
- **Inter punctuation and Material trend arrows survive conversion and canvas
  rendering.** Documented private-use case glyphs and single arrows decode to base
  Unicode, preventing tofu in Office exports. Material trending icons fall back
  to `↘`, `→` and `↗`. Rebuilt Web fonts expose both the original private-use
  slot and its normalized alias so existing canvas sessions remain compatible.

## [1.28.153] - 2026-12-20

### Performance

- **OCR-generated documents no longer trigger quadratic alt reconstruction.**
  Library 0.126.74 returns null alts directly for untagged images without authored
  descriptions. DIETRICH editable page-1 extraction drops from 4.54 s to 0.161 s;
  all 13 pages extract in 1.095 s with identical image bytes and metadata.

## [1.28.152] - 2026-12-20

### Performance

- **Native OCR is 26.6× faster on the dense DIETRICH scan.** Release
  `ocr-rten-v2` uses speed-optimized RTen code, reducing the 151-line Latin page
  from 177.53 s to 6.66 s with identical NDJSON output. Deployment manifests now
  fingerprint both binary and models so binary-only releases are never skipped.

## [1.28.151] - 2026-12-20

### Fixed

- **Duplicate delete operations cannot remove neighbouring content.** The editor
  queue coalesces repeated deletes for the same page element, and the PDF engine
  executes only one remove per captured unified index. Repeated Fabric callbacks
  therefore cannot delete the element that shifts into an already-removed index.

## [1.28.150] - 2026-12-20

### Fixed

- **Canvas deletions no longer restore edited text.** Deleting a paragraph or
  OCR line edit session seals its restore snapshot before Fabric deselects it,
  removes the OCR preview mask and emits each source element exactly once.
  Neighbouring objects keep their coordinates and the canvas matches the PDF bake.

## [1.28.149] - 2026-12-18

### Added

- **Office scatter-chart legend keys are preserved.** Library 0.126.73 shares the
  line-label renderer to place series-colour swatches after collision handling.
  Point markers, key-free defaults, other chart types and UI remain unchanged.

## [1.28.148] - 2026-12-18

### Added

- **Office line-chart legend keys are preserved.** Library 0.126.72 draws a
  series-colour swatch beside data labels after collision handling. Disabled,
  omitted and text-free settings stay key-free; other chart types and UI are stable.

## [1.28.147] - 2026-12-18

### Fixed

- **Office area-chart label positions follow their supported set.** Library
  0.126.71 honours `ctr` and falls back above the point for omitted or unsupported
  values. Line-chart positions, geometry and UI remain unchanged.

## [1.28.146] - 2026-12-18

### Added

- **Office radar label centring is preserved.** Library 0.126.70 honours `ctr` on
  plotted points while omitted and unsupported positions retain the above-point
  default. Radar geometry and UI remain unchanged.

## [1.28.145] - 2026-12-18

### Added

- **Office pie leader lines are preserved.** Library 0.126.69 connects outside-end
  labels to their slice rims after collision handling. Disabled, omitted, interior
  and doughnut labels remain line-free; geometry and UI are otherwise stable.

## [1.28.144] - 2026-12-18

### Added

- **Office pie data-label positions are preserved.** Library 0.126.68 honours
  best-fit, inside-end, outside-end and centred placement on native 2D pie charts.
  Doughnut labels remain centred in their ring; chart geometry and UI are stable.

## [1.28.143] - 2026-12-18

### Added

- **Office stacked bar/column label positions are preserved.** Library 0.126.67
  honours `inEnd`, `inBase` and `ctr` in both orientations. Omitted, centred and
  outside-end values retain the segment-centred default; geometry and UI are stable.

## [1.28.142] - 2026-12-18

### Added

- **Office unstacked bar/column label positions are preserved.** Library 0.126.66
  honours `outEnd`, `inEnd`, `inBase` and `ctr` in both orientations. Outside-end
  defaults, stacked labels, other chart types, geometry and UI remain unchanged.

## [1.28.141] - 2026-12-18

### Added

- **Office bubble data-label positions are radius-aware.** Library 0.126.65 places
  top, bottom, left and right labels outside the actual bubble plus a 4 pt gap,
  while centre labels stay centred. Default/top output, geometry and UI are stable.

## [1.28.140] - 2026-12-18

### Added

- **Office scatter data-label positions are preserved.** Library 0.126.64 honours
  `c:dLblPos` top, bottom, left, right and centre through the same coordinate
  calculation as line/area charts. Default/top placement, geometry and UI are stable.

## [1.28.139] - 2026-12-18

### Added

- **Office line/area data-label positions are preserved.** Library 0.126.63
  honours `c:dLblPos` top, bottom, left, right and centre at group and point level.
  Default/top placement remains unchanged, point overrides do not affect neighbours,
  and no UI change is required.

## [1.28.138] - 2026-12-17

### Added

- **Native radar-chart data labels are rendered.** Library 0.126.62 places
  `c:dLbls` labels above series vertices and in front of polygons, with shared
  composition, separators, number formats and de-collision. Radar geometry,
  grids, unlabeled charts and the UI remain unchanged.

## [1.28.137] - 2026-12-17

### Added

- **Native scatter-chart data labels are rendered.** Library 0.126.61 places
  `c:dLbls` labels above point markers with shared composition, separators,
  number formats and de-collision. Scatter geometry, axes, unlabeled charts and
  the UI remain unchanged.

## [1.28.136] - 2026-12-17

### Added

- **Native bubble-chart data labels are rendered.** Library 0.126.60 places
  `c:dLbls` labels above their bubbles with shared de-collision and honours
  `c:showBubbleSize`. Values and sizes compose with separators and number formats;
  charts without labels, bubble geometry and the UI remain unchanged.

## [1.28.135] - 2026-12-17

### Added

- **Per-point Office data-label separators are preserved.** Library 0.126.59
  honours `c:dLbl/c:separator` overrides for individual points while neighbouring
  points retain their series or chart-group separator. Omitted separators keep
  the existing fallbacks; visibility, flags, number formats and UI are unchanged.

## [1.28.134] - 2026-12-17

### Added

- **Office data-label separators are preserved.** Library 0.126.58 honours custom
  `c:dLbls/c:separator` text at series and chart-group level, including its
  whitespace, between every enabled label part. Omitted separators retain the
  comma-space default, while point overrides and number formats are unchanged.
  No UI change is required.

### Fixed

- **Text-block selection and editing stay in sync.** A single click keeps the
  complete paragraph selected on the canvas and in Properties. Double-clicking
  its Fabric selection now opens the complete Textbox directly, without the
  former single-run drill-down/microtask intermediate. Alt+click remains the
  explicit fragment-editing path, and paragraph sessions report every source run
  to the properties panel.

## [1.28.133] - 2026-12-17

### Added

- **Office value-axis tick marks are preserved.** Library 0.126.57 honours
  `c:valAx/c:majorTickMark` values `in`, `out` and `cross` on native single-axis
  2D bars, columns, lines and areas. Numeric ticks gain inward, outward or
  crossing marks in both bar orientations without changing grids, labels or data.
  Hidden, omitted and unsupported contexts retain their previous behavior; no UI
  change is required.

## [1.28.132] - 2026-12-17

### Fixed

- **Office's default major tick-mark mode is honoured.** Library 0.126.56 uses
  outer ticks when `c:majorTickMark` is present without `val`, rather than the
  XML schema's `cross` default. Omitting the element remains tick-free and all
  explicit modes are unchanged. No UI change is required.

## [1.28.131] - 2026-12-17

### Added

- **Office inward and crossing category ticks are preserved.** Library 0.126.55
  honours explicit `c:majorTickMark val="in"` and `cross` on native single-axis
  2D bars, columns, lines and areas. The selected `tickMarkSkip` boundaries draw
  3 pt inward or 6 pt crossing ticks in both bar orientations. Existing outer,
  hidden, omitted and unsupported-context behavior is unchanged; no UI change is
  required.

## [1.28.130] - 2026-12-17

### Added

- **Office category tick-mark intervals are preserved.** Library 0.126.54 honours
  explicit `c:majorTickMark val="out"` and positive `c:tickMarkSkip` on native
  single-axis 2D bars, columns, lines and areas. Every selected category boundary
  receives an outward tick without changing labels or other geometry. Explicit
  `none`, deleted axes, multi-axis and combination charts remain unchanged; no
  UI change is required.

## [1.28.129] - 2026-12-17

### Added

- **Office category-label distance follows the source chart.** Library 0.126.53
  honours valid `c:catAx/c:lblOffset` percentages on native single-axis 2D bars,
  columns, lines and areas, in both bar orientations. Value labels and vector
  geometry remain unchanged; invalid, multi-axis and combination charts retain
  the default placement. No UI change is required.

## [1.28.128] - 2026-12-17

### Added

- **Office tick labels can be hidden without deleting axes.** Library 0.126.52
  honours `c:tickLblPos val="none"` on value and category axes of native
  single-axis 2D bars, columns and lines while preserving strokes, titles, grid
  lines and data. Multi-axis and combination charts are unchanged; no UI change
  is required.

## [1.28.127] - 2026-12-17

### Added

- **Office category-label intervals.** Library 0.126.51 honours positive
  `c:tickLblSkip` values on native 2D bars, columns, lines and areas, drawing
  every Nth label from the first without moving data or geometry. Invalid,
  multi-axis and combination charts retain every label; no UI change is needed.

## [1.28.126] - 2026-12-17

### Added

- **Office major tick intervals for 2D lines and areas.** Library 0.126.50
  applies positive finite `c:majorUnit` values to line and area charts as well as
  bars and columns, with bounded, magnitude-safe tick generation. Invalid,
  multi-axis and combination charts retain automatic spacing; no UI change is
  required.

## [1.28.125] - 2026-12-17

### Fixed

- **Deleted Office category axes stay hidden.** Library 0.126.49 honours
  `c:catAx/c:delete` in native single-axis 2D bars, columns and lines, removing
  category labels, axis strokes and titles while preserving value ticks, grid
  lines and plotted data. Explicit false, multi-axis and combination charts
  retain their previous rendering; no UI change is required.

## [1.28.124] - 2026-12-17

### Performance

- **Image extraction no longer rebuilds the document once per image.** Library
  0.126.48 resolves alternate texts for all placements in one pass and stops at
  the requested page. This targets the remaining image-heavy editor latency
  without changing image bytes, geometry, accessibility text or the UI. The real
  14-page pitch deck's page 1 image extraction improves from 15.6 s to 0.86 s.

## [1.28.123] - 2026-12-17

### Fixed

- **Lazy page hydration is strictly sequential.** Visible pages, automatic
  backoff retries and manual retries now share one generation-aware promise
  queue. Only one PDF download/WASM page parse runs at a time, preventing
  concurrent image-heavy hydrations from overloading the Next.js server and
  producing transient 502 responses. Initial loading and full-document parsing
  are unchanged.

## [1.28.122] - 2026-12-17

### Fixed

- **Deleted Office value axes stay hidden.** Library 0.126.47 honours
  `c:valAx/c:delete` in native single-axis 2D charts, suppressing value tick
  labels, axis strokes and titles while preserving grid lines, category labels
  and plotted data. Explicit false, multi-axis and combination charts retain
  their previous rendering; no UI change is required.
- **Lazy editor parsing only extracts requested pages.** Text, image, drawing,
  annotation and form extractors now receive the selected page list instead of
  silently processing the whole document before discarding unrequested pages.
  This prevents image-heavy documents such as `pitch-deck.pdf` from blocking the
  Next.js server until the 120-second client timeout. Full-document parses keep
  their existing behavior.

## [1.28.121] - 2026-12-17

### Fixed

- **Fractional endpoint ticks remain visible.** Library 0.126.46 uses an axis
  tolerance bounded by both step and span, preserving exact minimum/maximum grid
  lines after floating-point accumulation without admitting distant geometry.
  Automatic unbounded ticks and the UI remain unchanged.

## [1.28.120] - 2026-12-17

### Added

- **Office major tick intervals for 2D bars.** Library 0.126.45 honours positive
  finite `c:majorUnit` values in both orientations, with automatic or explicit
  axis bounds. Tick generation stays inside the plot, is bounded and guarantees
  floating-point progress at large magnitudes. Invalid, multi-axis and
  combination charts retain automatic spacing; all other charts and the UI are
  unchanged.

## [1.28.119] - 2026-12-17

### Added

- **Explicit value-axis bounds for 2D bars.** Library 0.126.44 honours finite
  OOXML `c:min`/`c:max` scaling for native bar and column charts, including
  stacked plots, and clips out-of-range geometry and grid lines to the plot.
  Invalid, multi-axis and combination charts retain automatic scaling; existing
  automatic tick margins, other chart types and the UI remain unchanged.

## [1.28.118] - 2026-12-17

### Fixed

- **Non-finite chart gaps retain their defaults.** Library 0.126.43 ignores
  `NaN` and infinite OOXML `gapWidth`/`gapDepth` values, preserving the exact
  omitted-option geometry for native 3D bars, stock candles and volume columns.
  Valid chart spacing and the UI remain unchanged.

## [1.28.117] - 2026-12-17

### Changed

- **Document bulk actions run without blocking the application.** Copy, move,
  delete and drag-to-move now close their dialogs immediately and run through
  a shared background-job manager with three workers per batch. A non-modal
  job center reports per-item progress, partial failures, completion and
  cancellation, and survives client-side navigation. In-flight mutations use
  abortable fetch requests. Completed changes silently refresh an open
  Documents listing through an application-wide event without unmounting the
  explorer. Jobs remain in-memory: reloading or closing the browser tab does
  not preserve them.

## [1.28.116] - 2026-12-17

### Added

- **Bulk-copy documents to an existing or new folder.** The Documents selection
  bar now copies every selected document to a chosen folder, or creates a folder
  in the current location before copying. Partial failures do not block remaining
  copies, and the destination API validates ownership and names copies against
  their target siblings.
- **Drop PDFs directly on the dashboard.** The home upload zone accepts one or
  more dragged PDF files through the same sequential upload pipeline as its file
  picker, with an accessible drop overlay and PDF-only guidance.

### Fixed

- **Harden malformed chart caches and SmartArt.** Library 0.126.42 applies the
  numeric cache fallback without weakening stock-chart fallbacks, and skips
  non-finite SmartArt transforms. Valid rendering remains unchanged.

## [1.28.115] - 2026-12-17

### Fixed

- **Malformed pie chart options retain their defaults.** Library 0.126.41 rejects
  non-finite pie 3D angles, doughnut hole sizes and of-pie split/secondary sizes
  instead of producing NaN geometry or changing the selected points. Valid charts
  and the UI remain unchanged.

## [1.28.114] - 2026-12-17

### Fixed

- **Invalid 3D chart cameras no longer produce NaN geometry.** Library 0.126.40
  retains ECMA defaults when rotations, height/depth percentages or perspective
  are non-finite in OOXML. Valid chart views and the UI remain unchanged.

## [1.28.113] - 2026-12-16

### Fixed

- **Clustered 3D chart series honour their overlap setting.** Library 0.126.39
  applies OOXML `c:overlap` and legacy XLS `pcOverlap` to vertical and horizontal
  3D bars. Full overlap shares one depth row, negative values separate series,
  and gap depth and stacked groups retain their geometry. No UI change is needed.

## [1.28.112] - 2026-12-16

### Fixed

- **Manual whole-document OCR no longer uses one proxy-bound request.** Searchable
  and editable modes process pages sequentially with real completed/total progress,
  chain each result into the next page and adopt only the final complete PDF.
  Explicit single-page extraction avoids repeated whole-document text scans, while
  closing and reopening the dialog retains progress and prevents concurrent runs.

## [1.28.111] - 2026-12-16

### Fixed

- **Editable OCR preserves scanned form rules and gradients.** Initial visible-text
  generation now reconstructs line backgrounds from robust median half-profiles and
  restores long form rules directly, avoiding opaque rectangles and profile streaks. Original ink colours are sampled
  before patching, a shared per-page raster keeps overlaps consistent, and decode or
  placement failures restore the original document atomically. Existing OCR result
  headers remain compatible.

## [1.28.110] - 2026-12-16

### Fixed

- **Empty searchable OCR results no longer look successful.** Both binary OCR
  modes now keep the dialog open and show an accessible error when the engine
  returns zero added words. The unchanged PDF is neither applied nor downloaded;
  successful searchable and editable results retain their existing behavior.

## [1.28.109] - 2026-12-16

### Fixed

- **Seamless OCR line edits on scanned forms.** Replacing an invisible OCR line
  now restores its background with a bounded, pixel-aligned raster patch instead
  of painting an opaque rectangle. Form rules and gradients continue through the
  edited block, with no pixels changed outside it. The editing session samples
  the actual scanned ink, exposes bundled font families plus bold/italic/colour
  controls, and bakes the same live typography without intermediate saves.
  Typeface selection is explicit because a scan carries no reliable font metadata.

## [1.28.108] - 2026-12-16

### Fixed

- **Dotted PDF paths render individual round dots.** Library 0.126.38 paints
  zero-length "on" dash elements with round caps, preserves positive dash phases
  and tolerates floating-point roundoff at later segment boundaries. Dotted
  curves no longer disappear or become solid lines; other caps and ordinary
  dashes are unchanged. No workflow or UI change is required.

## [1.28.107] - 2026-12-16

### Fixed

- **Baseline JPEG restart markers no longer remove photos.** Library 0.126.37
  honours `DRI`/`RST` intervals, validates the marker sequence and resets DC
  predictors, restoring images that previously failed to decode. No workflow or
  UI change is required.
- **Visual-diff worktrees use their own engine.** The harness resolves imports
  relative to its checkout instead of a hard-coded main-repository path, so its
  measurements exercise the WASM under test.

## [1.28.106] - 2026-12-16

### Fixed

- **COLRv1 compositing follows OpenType linear light.** Library 0.126.36
  processes every `PaintComposite`, including `SRC_OVER`, and every multi-layer
  `PaintColrLayers` through the bounded linear-light raster. Porter-Duff, PDF
  blend modes and simple layer alpha blending no longer use native encoded-sRGB
  compositing; a single solid fill remains native. No workflow or UI change is
  required.

## [1.28.105] - 2026-12-16

### Fixed

- **COLRv1 gradients follow OpenType colour interpolation.** Library 0.126.35
  renders every non-empty linear, radial and sweep ColorLine in linear light
  with premultiplied alpha, rather than approximating it through encoded-sRGB
  PDF shadings. Stops are stably sorted after variations, duplicate offsets are
  honoured and empty ramps emit nothing. No workflow or UI change is required.

## [1.28.104] - 2026-12-16

### Fixed

- **COLRv1 composites honour bounded fills without a glyph outline.** Library
  0.126.34 implements OpenType graph boundedness, renders solids and gradients
  over frames bounded by composites or a root `ClipBox`, and rejects genuinely
  unbounded output. Empty-only graphs no longer emit transparent rasters. No
  workflow or UI change is required.

## [1.28.103] - 2026-12-16

### Security

- **COLRv1 variation maps cannot drive disproportionate allocation.** Library
  0.126.33 bounds `DeltaSetIndexMap` preallocation and iteration by complete
  entries physically present in the input. Truncated maps keep their parsing
  behavior and complete maps are unchanged. No workflow or UI change is required.

## [1.28.102] - 2026-12-16

### Fixed

- **COLRv1 variable paints retain out-of-range mapping deltas.** Library
  0.126.32 follows OpenType by using the last `DeltaSetIndexMap` entry when an
  index reaches or exceeds `mapCount`, instead of dropping the delta. Valid
  mappings and default instances are unchanged. No workflow or UI change is required.

## [1.28.101] - 2026-12-16

### Fixed

- **COLRv1 colour glyphs honour their declared clip boxes.** Library 0.126.31
  applies static and variable root `ClipList`/`ClipBox` bounds to native and
  raster output. Simple root clips retain native vectors, empty boxes draw
  nothing and clip lookup is bounded to a binary search. No workflow or UI
  change is required.

## [1.28.100] - 2026-12-16

### Fixed

- **Native COLRv1 shadings are restricted to exact cases.** Library 0.126.30
  routes non-unit or unordered stops, nonzero inner radii and outside radial foci
  to per-pixel sampling. Native pad output now requires ordered zero-to-one stops,
  uniform alpha and a strictly contained zero-inner-radius focus. No workflow or UI change is required.

## [1.28.99] - 2026-12-16

### Fixed

- **COLRv1 gradients preserve per-stop alpha and exact sweep colours.** Library
  0.126.29 uses per-pixel sampling for every sweep and every varying-alpha
  linear/radial gradient, replacing sector fans and mean alpha. Uniform-alpha
  pad shadings stay native. No workflow or UI change is required.

## [1.28.98] - 2026-12-16

### Fixed

- **COLRv1 sweep gradients honour repeat/reflect.** Library 0.126.28 preserves
  the raw angular parameter outside partial arcs before applying the actual
  ColorLine interval and extend mode. Pad and full-turn output are unchanged.
  No workflow or UI change is required.

## [1.28.97] - 2026-12-16

### Fixed

- **COLRv1 linear and radial gradients honour repeat/reflect.** Library
  0.126.27 samples non-pad ColorLines from their raw parameters in the bounded
  raster path, including negative positions. Native pad output is unchanged.
  No workflow or UI change is required.

## [1.28.96] - 2026-12-16

### Fixed

- **COLRv1 composite groups retain their isolation.** Library 0.126.26 renders
  every non-source-over `PaintComposite`, including PDF blend modes, through
  bounded raster groups with per-pixel gradient alpha. Source-over and
  non-composite graphs remain native vectors. No workflow or UI change is
  required.

## [1.28.95] - 2026-12-16

### Fixed

- **COLRv1 glyphs use the specified composite mode.** Library 0.126.25 corrects
  the OpenType mode offset and writes all PDF blend modes, including Hue,
  Saturation, Color and Luminosity. No workflow or UI change is required.

## [1.28.94] - 2026-12-16

### Fixed

- **Partial ExtGState updates preserve existing compositing.** Library 0.126.24
  keeps the current blend mode and soft mask when `/BM` or `/SMask` is absent;
  explicit `/SMask /None` still clears the mask. No workflow or UI change is
  required.

## [1.28.93] - 2026-12-16

### Fixed

- **ExtGState blend arrays follow the PDF fallback rule.** Library 0.126.23
  selects the first supported `/BM` array entry and resolves indirect names in
  both rendering and editable-state extraction. No workflow or UI change is
  required.

## [1.28.92] - 2026-12-16

### Fixed

- **Form XObjects honour external blend modes.** Library 0.126.22 applies the
  active blend mode to nested form primitives instead of resetting to `Normal`,
  without leaking unrelated external graphics-state parameters. No workflow or
  UI change is required.

## [1.28.91] - 2026-12-16

### Fixed

- **All 16 PDF blend modes are implemented.** Library 0.126.21 adds the ISO
  non-separable `Hue`, `Saturation`, `Color` and `Luminosity` functions to the
  shared raster compositor instead of treating them as `Normal`. No workflow or
  UI change is required.

## [1.28.90] - 2026-12-15

### Fixed

- **Tiling patterns honour external blend modes.** Library 0.126.20 applies the
  active blend mode to each tile primitive instead of resetting to `Normal`,
  without inheriting unrelated external graphics-state parameters. No workflow
  or UI change is required.

## [1.28.89] - 2026-12-15

### Fixed

- **Intrinsic Type 3 tiling opacity is stable across overlapping marks.** Library
  0.126.19 always paints pattern-coloured `d1` glyphs through their coverage
  mask, including when the outer state is opaque and transparency belongs to the
  tile itself. The original glyph-space pattern mapping is preserved. No workflow
  or UI change is required.

## [1.28.88] - 2026-12-15

### Fixed

- **Type 3 pattern opacity is stable across overlapping marks.** Library
  0.126.18 paints shading and tiling patterns through the `d1` coverage mask, so
  translucent repeated marks no longer darken each other. No workflow or UI
  change is required.

## [1.28.87] - 2026-12-15

### Fixed

- **Cyclic Type 3 resources cannot crash rendering.** Library 0.126.17 bounds
  recursive font-resource construction, so a malicious or malformed A→B→A font
  graph no longer overflows the process stack. No workflow or UI change is
  required.

## [1.28.86] - 2026-12-15

### Fixed

- **Type 3 glyphs find their page resources.** Library 0.126.16 resolves fonts
  and image-mask stencils from the page when a Type 3 font has no `/Resources`.
  Only resources referenced by `Tf`/`Do` are materialized, avoiding unrelated
  font/image copies. No workflow or UI change is required.

## [1.28.85] - 2026-12-15

### Fixed

- **Type 3 glyph colours and opacity render correctly.** Library 0.126.15
  inherits the text-show graphics state for `d0`/`d1`, ignores internal `d1`
  colour changes, paints image-mask stencils with the current text colour and
  composites overlapping translucent marks once through a bounded coverage mask.
  No workflow or UI change is required.

## [1.28.84] - 2026-12-15

### Fixed

- **Text-clipped artwork renders correctly.** Library 0.126.14 implements PDF
  text rendering modes 4..7 with glyph accumulation across `BT`/`ET`, existing
  path clips and `q`/`Q`. No-text page backgrounds retain the text clip for
  subsequent images/vectors, and Type 3 charprocs follow their distinct ISO
  rendering rule. No workflow or UI change is required.

## [1.28.83] - 2026-12-15

### Fixed

- **OCR layers keep their geometry after scaled text.** Library 0.126.13 resets
  inherited horizontal scale, character/word spacing and text rise when adding
  WinAnsi or Unicode OCR layers. Searchable text bounds and baselines now match
  a clean-page OCR operation even after content leaving `15 Tz` or non-zero
  spacing/rise active. No workflow or UI change is required.

## [1.28.82] - 2026-12-15

### Added

- **Edit one visible line on a searchable scan.** Double-click an invisible OCR
  run to edit the whole recognized line over a locally sampled background mask.
  Escape restores the exact original objects without any network write. Commit
  flushes pending edits first, removes only the line's invisible runs and adopts
  the baked PDF immediately; failures restore the scan without adopting bytes.
  Lines and fragments can use arbitrary angles in degrees: grouping follows the
  angled baseline, the mask is an oriented polygon and the replacement keeps the
  same angle. Latin replacement text and `/Rotate=0` pages are supported, with
  honest messages for unsupported input. Works in single-page and continuous
  views, including segmented OCR runs and native Fabric 7 double-clicks.

### Fixed

- Preserve `renderingMode` through Fabric round-trips and keep Tr3 fragments
  invisible, individually selectable and editable only through the dedicated OCR
  session. Normalize sampled `rgb()` colours before binary painting and preserve
  the Web-to-PDF rotation sign. Proxy `/api/v1` through Next outside nginx for
  parity with deployed development/self-hosted setups.
- Carry OCR metadata through both dedicated and generic delete operations and
  detect Tr3 from the engine snapshot, so stale indexes fail closed instead of
  redacting scan pixels. Unsupported generic Tr3 updates no longer poison the
  pending save queue or block unrelated valid operations. Generic find/replace
  excludes invisible OCR runs, leaving the dedicated line session as their only
  editing path. Reject pasted line breaks in the single-line editor.
- Load the actual Liberation Sans font before preview measurement, restore only
  live session objects after a canvas rebuild, and make reparse part of the
  commit before adopting bytes or scene graph. A failed reparse restores the
  original line without a partial save. Successful commits now record coherent
  undo history and never leave a sealed session blocking the next edit.

## [1.28.81] - 2026-12-15

### Fixed

- **Text deletion uses the correct engine index on mixed pages.** PDF text runs
  expose text-relative indexes, while physical removal expects the unified
  image/path/text paint-order index. Deletions are now mapped through
  `doc.elements(page)` instead of a blind offset, with stable operations applied
  before descending unified removals and a safe fallback if snapshots mismatch.
  This prevents scanned images or neighbouring text runs from being deleted by
  mistake. Real-WASM tests cover arbitrary image/path interleaving and prove that
  a one-line OCR edit leaves every pixel outside that line unchanged.

## [1.28.80] - 2026-12-15

### Fixed

- **Automatic OCR no longer exceeds the whole-document proxy timeout.** Eligible
  scans are recognized sequentially, one bounded request per page, with real
  `completed/total` progress in the editor. Each response feeds the next page;
  the final PDF is adopted only after every page succeeds. Empty pages are
  tolerated, a zero-word document is reported honestly, and failures identify
  the page without applying a partial result.
- **The active page background follows live PDF bytes.** After OCR or any other
  binary adoption, `EditorCanvas` uses `currentPdfFile` instead of a stale
  document-id download cache. Byte changes re-render even at a stable page id;
  stale generations cannot add old backgrounds or overlays, and replaced
  renderers are disposed only after in-flight rendering finishes. Inactive pages
  retain the existing render-pool behavior.

## [1.28.79] - 2026-12-15

### Fixed

- **Automatic OCR preserves scanned pages pixel for pixel.** Opening an
  image-only PDF now adds an invisible searchable text layer instead of
  replacing every recognized line with masks and a single visible font.
  Recognition remains automatic for eligible documents up to 50 pages, while
  the destructive editable mode is reserved for an explicit choice in the OCR
  dialog (whole document or current page). Progress and error notifications now
  describe searchable OCR accurately.
- **Invisible text stays invisible in the shared Canvas package.** `PDFText`
  honours PDF rendering mode 3 without losing its selectable hit target and
  preserves the mode and zero opacity during element round-trips. Visible text
  keeps its own opacity.

## [1.28.78] - 2026-12-15

### Added

- **Safe recovery for legacy editable OCR.** The parser now detects pages made
  by the old masked/invisible OCR pipeline using conservative image, text-mode
  and geometry signals. Affected documents show a non-blocking banner with an
  accessible confirmation dialog instead of silently restoring anything.
  Confirming archives unsaved changes, restores original v1 and reloads. Eligible
  image-only documents up to 50 pages restart OCR automatically; mixed or large
  documents are directed to manual OCR. If original v1 is itself legacy, a
  non-actionable alert prevents repeated no-op restores. Searchable OCR and
  ordinary visible text do not trigger the warning.

## [1.28.77] - 2026-12-15

### Fixed

- **Editable OCR works in the standalone production build.** The bundled font
  loader now falls back from its module-relative path to deterministic monorepo
  and `standalone/apps/web` locations. Next.js production returned zero words
  before page processing because `embedFont` could not load Liberation Sans;
  both the automatic and manual dialogs now receive the real OCR pipeline. The
  zero-word safeguards remain in place for genuine no-op/failure results.

## [1.28.76] - 2026-12-15

### Fixed

- **Scanned PDF OCR no longer covers the page with giant duplicate text.** The
  parser now preserves each run's rendering mode, stroke colour and fill alpha.
  Searchable OCR layers remain invisible but selectable in the editor, and the
  engine 0.126.11 rasterizer honours invisible `3 Tr` text while preserving its
  advance.
- **Editable OCR exports real visible text.** The editable pipeline embeds
  Liberation Sans and writes visible `0 Tr` glyphs after the line masks, with
  the original placement, rotation and sampled ink colour. Lines whose scripts
  are not covered by the font keep their original scanned pixels instead of
  being replaced by blank masks or missing glyphs. Text rendering modes 0/1/2/3
  also fix stroke-only and faux-bold text in existing PDFs.
- **No more false OCR success.** Automatic and manual editable OCR now check the
  number of words actually added. A zero-word result leaves the document
  unchanged and reports that no editable text could be produced instead of
  applying/downloading the blob and announcing completion.

## [1.28.75] - 2026-12-15

### Fixed

- **Scoped PDF text styles no longer leak.** Engine 0.126.10 saves and restores
  the complete raster text state with `q`/`Q`: font and size, leading, character
  and word spacing, horizontal scale and rise. Fonts, spacing and scaling set
  inside a scoped graphics block no longer alter subsequent text. Text matrices
  remain correctly outside the saved state. Existing documents render better
  automatically; no editor workflow change is needed.

## [1.28.74] - 2026-12-15

### Fixed

- **Transparent gradients keep their opacity.** Engine 0.126.9 applies the PDF
  graphics state's non-stroking `/ca` value to direct `sh` shading paints, so
  gradients no longer become opaque when their document specifies transparency.
- **Superscripts and subscripts keep their baseline.** `Ts` text rise persists
  across text objects and now applies to Type 3 glyph procedures as well as
  outline fonts, without changing text advance. Raster glyphs and editable
  element bounds stay aligned in existing documents; no workflow change is
  needed.

## [1.28.73] - 2026-12-15

### Fixed

- **Complete borders on closed PDF paths.** Engine 0.126.8 implements the `re`,
  `h`, `s`, `b` and `b*` painting operators' closing semantics, so rectangles,
  table cells, form fields, annotations and explicit closepaths render their
  final edge with the correct joins, caps and dash continuity. Construction
  after `re`/`h` starts a fresh subpath instead of extending the closed one.
- **Correct rounded XLSX amounts.** Grouped number and currency formats carry
  fractional rounding into the integer part: `999.999` with `#,##0.00` displays
  `1,000.00`, not `999.100`. Negative and zero-decimal grouped values follow the
  same correct rounding, and large integers avoid numeric saturation. No editor
  workflow change is required.

## [1.28.72] - 2026-12-15

### Improved

- **Persistent auto-OCR indicator.** While a scanned image-only document is
  recognized on open (whole-document editable OCR, which can take a while on
  large scans), the editor's status bar shows a persistent "OCR running" badge
  with a spinner — the start toast auto-dismisses, but the badge stays until the
  OCR completes or fails, so long scans no longer look stalled.

## [1.28.71] - 2026-12-14

### Improved

- **Faster active-page re-renders (zoom, navigation).** The editor paints the
  active page's background directly from the engine's decoded RGBA pixels
  (`renderPageNoTextRgba`, engine 0.126.7) via `putImageData`, skipping the PNG
  encode → base64 → browser PNG decode round-trip (~434 ms per render on a
  full-page scan). Pixels stay bit-identical to the PNG path; the header/footer
  band mode and the degraded full-raster fallback keep the PNG path. Inactive
  continuous-view pages keep their cached PNG bitmaps.

## [1.28.70] - 2026-12-12

### Improved

- **Smoother zoom and page navigation.** Engine 0.126.6 caches decoded page
  images (content-addressed, LRU-bounded), so re-rendering a page no longer
  re-decodes its scan — repeated full renders are ~34 % faster on image-heavy
  documents. Pixels stay bit-identical. (lib 0.126.6)

## [1.28.69] - 2026-12-12

### Fixed

- **Auto-OCR reliably starts on open.** The trigger effect read `pages` through
  a ref and dropped it from the dependency array: lazy hydration replaces the
  `pages` array, which previously re-ran the effect, cancelled the in-flight OCR
  (pending availability/`makeEditable`) and then skipped the re-run because the
  document was already marked attempted — so no OCR fired at all. Stable deps
  (`loading`, `currentFile`, `documentId`) keep the in-flight flow alive.
- Deployable build of 1.28.68: the new regression test used a bare `let` gate
  that TypeScript narrowed to `never` under `next build`'s type check (TS2349),
  blocking the production build. Switched to an object-holder gate (matching the
  other gated tests in the file).

## [1.28.67] - 2026-12-12

### Fixed

- **Auto-OCR completes on dense scans.** The per-page OCR recognition timeout
  (`getOcrWords`) was raised from 120 s to 300 s. Dense full-page scans can take
  over two minutes to recognise on the native service; the short abort surfaced
  as a 500 "aborted due to timeout" and broke whole-document auto-OCR on open.
  Whole-document editable OCR now completes on large scans.
- **Deployment: nginx OCR proxy timeout.** Whole-document editable OCR is one
  synchronous request (~20-25 s/page, up to ~20 min for 50 pages). The Ploi
  `location /` inherited `proxy_read_timeout 300s` and cut the response with a
  504 before completion. A dedicated `location /api/pdf/ocr` block now waits up
  to 1800 s (`deploy/ploi/nginx/.../20-gigapdf-routing.conf`).

## [1.28.66] - 2026-12-12

### Fixed

- **Auto-OCR runs once per document.** The auto-OCR trigger is now guarded by
  document identity instead of the `pages` array reference, which lazy hydration
  replaces repeatedly. Previously this re-triggered concurrent whole-document
  OCRs that saturated the single-threaded OCR service and timed out; scanned
  image-only PDFs now reliably become editable on open.

### Improved

- **Faster scanned-page rendering.** Engine 0.126.5 speeds up the PNG encoder
  (16 LZ77 probes instead of 128, 8-byte block match comparison, deferred
  Adler-32 modulo). Pixels stay bit-identical (lossless; IDAT +6.4 % bytes);
  full text-free page renders are ~3× faster on image-heavy documents. (lib 0.126.5)

## [1.28.65] - 2026-12-12

### Fixed

- **Automatic editable OCR for scanned PDFs.** Image-only documents are now
  OCR'd automatically on open (when the OCR service is available and within the
  page limit), making scanned text editable without the manual dialog.

### Improved

- **Page rendering indicator.** The active page shows a 'Rendering page…'
  spinner and inactive continuous-view pages a skeleton while the PDF background
  rasterises, so image-heavy pages no longer appear blank during rendering.

## [1.28.64] - 2026-12-12

### Fixed

- **Faster opaque image rasterisation.** Engine 0.126.4 copies opaque Normal-mode
  image texels directly, with identical pixels. (lib 0.126.4)

## [1.28.63] - 2026-12-12

### Fixed

- **Earlier large-document hint during PDF analysis.** The loading screen now
  explains a slow image-heavy analysis after 10 s instead of 30 s.

## [1.28.62] - 2026-12-12

### Fixed

- **Faster JPEG decoding for scanned PDFs.** Engine 0.126.2 decodes Huffman
  symbols with canonical code bounds instead of per-bit hash lookups, with
  byte-identical pixels. (lib 0.126.2)

## [1.28.61] - 2026-12-12

### Fixed

- **Image-only PDFs open without a prolonged blank editor.** The engine now
  decodes only the scan painted on the requested page instead of every image in
  a shared resource dictionary, and reuses JPEG inverse-DCT cosine values.
  Pixel output remains identical. (lib 0.126.1)
- **Lazy-loaded page shells keep their editor identity.** Pending pages returned
  by `parse-from-s3` again carry a unique `pageId`, `mediaBox`, `cropBox` and
  `preview`, preserving React keys, page-change detection and structural
  signatures while only selected pages are parsed fully.

## [1.28.60] - 2026-12-08

### Added

- **Native Volume-HLC and Volume-OHLC stock charts.** Canonical sibling
  barChart+stockChart groups render volume columns below aligned price candles
  with independent value scales and shared categories. Doji, high-low/drop lines,
  labels, legend order and accessible data survive; volume never distorts prices.
  Invalid arities, lengths and values keep explicit fallbacks. (lib 0.125.71)

## [1.28.59] - 2026-12-08

### Added

- **Native legacy XLS 3D bars.** BIFF Bar/Column groups with a Chart3d record
  render as vertical or horizontal vectors instead of flattening to 2D. The
  group Chart3DBarShape record restores all six riser/taper forms; direction,
  stacking, percent grouping and gap width follow MS-XLS. Shapes without Chart3d
  stay on the 2D path as required. Other 3D plot types, Chart3d gap-depth and
  overlap application remain documented limits. (lib 0.125.70)

## [1.28.58] - 2026-12-08

### Added

- **Native horizontal 3D bars in every shape.** OOXML box, cylinder, cone,
  coneToMax, pyramid and pyramidToMax markers render left-to-right with preserved
  circular sections, depth order and cap rules. Value/category axes swap with
  the first category on top; negative, stacked and percent-stacked values retain
  correct endpoints and labels. Unknown shapes keep explicit fallbacks.
  (lib 0.125.69)

## [1.28.57] - 2026-12-08

### Added

- **Native cone and pyramid 3D charts.** OOXML cone/pyramid markers converge at
  the data value; coneToMax/pyramidToMax render truncated shapes aimed at the
  axis maximum. Curved caps, negative values and continuous stacked silhouettes
  are preserved without internal join caps; pyramid bases remain visible from
  below. Horizontal 3D bars and unread BIFF shape records remain explicit
  limitations. (lib 0.125.68)

## [1.28.56] - 2026-12-08

### Added

- **Native OOXML and BIFF Surface charts.** Filled/wireframe projected meshes,
  signed Z scales, stable depth ordering, axes and Z legends now render with a
  2,500-quad cap and safe omission of incomplete cells. Empty matrices retain
  fallbacks. Fixed colour ramp, flat walls and approximate BIFF perspective are
  documented; theme colours, lighting and textures are not reproduced.
  (lib 0.125.66)

## [1.28.55] - 2026-12-08

### Added

- **Native bar/line/area/pie 3D charts.** Projected vectors, painter ordering,
  walls/axes, box/cylinder columns, depth planes and extruded pie slices now render
  with standard OOXML view/grouping options. Non-published camera mapping and flat
  shading are documented rendering choices; horizontal 3D bars, cone/pyramid and
  unsupported wall/series options remain explicit limitations. (lib 0.125.65)

## [1.28.54] - 2026-12-08

### Added

- **Native ofPie and stock charts.** Pie/bar-of-pie split modes, secondary plots,
  connectors and stacked bars now render as vectors. Canonical HLC/OHLC stock
  charts preserve non-zero scales, high-low/close marks, candles, doji and drop
  lines. Volume-* and malformed variants keep explicit fallbacks. (lib 0.125.64)

## [1.28.53] - 2026-12-08

### Added

- **Native Column+Line OOXML combinations.** Grouped columns and overlaid value
  lines share one axis, categories and legend, with accessible data. Other mixed
  types retain explicit fallbacks. (lib 0.125.63)
- **Editable legacy PPT tables.** Strict rectangular Escher cell groups preserve
  text, dimensions and cell styling in slides and masters; merged, tiny and
  decorative groups retain conservative shape fallbacks. (lib 0.125.63)
- **Legacy DOC lists and richer XLS formats.** Word LST/LFO/PAPX records restore
  ordered/bullet lists, levels and starts. BIFF adds locale-independent number
  families, XF parent-format inheritance and safe FORMAT/CONTINUE/BIFF5 decoding.
  (lib 0.125.63)

## [1.28.52] - 2026-12-08

### Fixed

- **No more false Line or first-type OOXML charts.** Unknown types (ofPie, stock,
  3D variants, future types) and mixed-type combinations now preserve explicit
  type/title/data fallbacks without invented geometry. Repeated same-type groups
  and supported simple charts remain unchanged; BIFF combinations keep their
  equivalent fallback. Native rendering of these types remains future work.
  (lib 0.125.62)

## [1.28.51] - 2026-12-08

### Added

- **Filled RadarArea charts.** BIFF RadarArea and OOXML `radarStyle="filled"`
  now render native filled series polygons with shared radar axes, outlines,
  legends and accessible data. Standard Radar stays outline-only. (lib 0.125.61)
- **Honest OOXML Surface fallback.** Surface/Surface3D charts no longer become
  false Line plots; title, type and data table survive explicitly. Actual 3D mesh
  and projection remain unrendered. (lib 0.125.61)

## [1.28.50] - 2026-12-08

### Added

- **BIFF defined names in embedded XLS.** PPTX charts now resolve Unicode global
  and sheet-local NAME records, 2D/3D areas, unions and bounded aliases with cycle
  detection, in one CFB/BIFF pass. Built-ins, constants, functions, dynamic
  expressions and unsupported token classes/forms remain safe limitations.
  (lib 0.125.60)

## [1.28.49] - 2026-12-08

### Added

- **Whole-row and whole-column chart references.** `A:A`, `1:1` and multi-axis
  spans now resolve in XLSX and embedded XLSX/XLS workbooks, including unions and
  defined names. Open axes clamp to actual used cells, never the full Excel grid;
  total budgets apply after clamping and sparse over-budget spans fail safely.
  Checked A1 parsing accepts XFD and rejects XFE/overflow. 3D references remain
  unresolved. (lib 0.125.59)

## [1.28.48] - 2026-12-08

### Added

- **Defined names in XLSX chart formulas.** Global names, sheet-qualified local
  names with shadowing, range/union definitions and bounded aliases now resolve
  in XLSX and PPTX embedded XLSX workbooks. Cycles, unknown/external/dynamic
  definitions invent nothing. BIFF NAME records, unqualified local names and
  dynamic formulas remain documented limitations. (lib 0.125.58)

## [1.28.47] - 2026-12-08

### Added

- **Multi-area chart references.** XLSX and PPTX embedded XLSX/XLS workbooks now
  resolve parenthesized/unparenthesized unions, sheet-grouped areas and quoted
  sheet names containing commas. Zone order and row-major cell order are preserved;
  the 100,000-cell budget applies to the whole union and malformed zones invent
  nothing. Defined names, whole-row/column and 3D references remain limitations.
  (lib 0.125.57)

## [1.28.46] - 2026-12-08

### Added

- **Legacy XLS workbooks embedded in PPTX.** Uncached chart formulas now resolve
  through the existing OLE2/BIFF typed-sheet reader in model and direct HTML,
  including quoted cross-sheet A1 references. Lazy loading and cache priority are
  unchanged; invalid binaries invent nothing. XLSB and other embedding types
  remain cache-only. (lib 0.125.56)

## [1.28.45] - 2026-12-08

### Added

- **Uncached PPTX charts resolve embedded workbooks.** `externalData` now leads
  to the embedded XLSX in both model and direct HTML. The workbook opens lazily
  only for the first uncached field; full caches never read it. Quoted cross-sheet
  A1 references work through the same bounded typed-cell resolver. No network
  refresh occurs, invalid embeddings invent nothing, and binary XLS embeddings or
  external workbook links remain documented limitations. (lib 0.125.55)

## [1.28.44] - 2026-12-08

### Added

- **Uncached XLSX chart references.** Series names, categories, values, X/Y and
  Bubble sizes now resolve bounded A1 formulas against typed workbook cells in
  model and direct HTML, including quoted cross-sheet references. Existing caches
  retain priority; invalid, external or non-numeric data is never invented.
  PPTX remains cache-only; unions, defined names and whole-row/column ranges are
  documented limitations. (lib 0.125.54)

## [1.28.43] - 2026-12-08

### Fixed

- **Charts fit their PPTX/XLSX anchors.** Native canvases now scale uniformly and
  centre with aspect-preserving letterboxing instead of overflowing or clipping.
  Vectors, labels, strokes and dashes scale together; accessible data tables and
  SmartArt remain unchanged. Direct HTML contains the final scaled geometry and
  font sizes, without relying on unsupported CSS transforms. (lib 0.125.53)

## [1.28.42] - 2026-12-08

### Added

- **Native Bubble charts in XLSX and PPTX.** Cached X/Y/size values, multiple
  series, area or width sizing and `bubbleScale` 0–300% now produce vector
  circles and accessible Series/X/Y/Size tables instead of a false Line chart.
  Malformed non-finite scales safely use the default. (lib 0.125.52)
- **Anchored XLSX charts in model and direct HTML.** Worksheet → drawing → chart
  relationships now render every chart type already supported by the shared
  parser, while existing image anchors remain unchanged. Native chart canvases
  clip in smaller anchor viewports rather than rescaling. (lib 0.125.52)

## [1.28.41] - 2026-12-08

### Added

- **Native vector XLS Bubble charts.** Real X/Y and cross-sheet size ranges now
  produce area-proportional circles plus an accessible Series/X/Y/Size table.
  Invalid sizes draw no bubble; entirely unresolved sizes retain an explicit
  fallback. The 12 pt maximum radius is a rendering default; width sizing,
  bubbleScale, 3D/labels and edge clipping remain documented limitations.
  (lib 0.125.51)

## [1.28.40] - 2026-12-08

### Fixed

- **Correct XLS Scatter semantics and honest Bubble fallback.** BIFF `BRAI` id 1/2
  links now map to Scatter X/Y values, including cross-sheet ranges. A size link
  (id 3) identifies a Bubble chart and preserves an explicit accessible fallback
  instead of silently dropping sizes and drawing a false Scatter plot. Bubble
  geometry and fallback X/size columns remain documented limitations. (lib 0.125.50)

## [1.28.39] - 2026-12-08

### Added

- **Real X values in XLS Scatter charts.** BIFF `AI rt=3` ranges, including
  cross-sheet references, now drive marker positions and the numeric X scale.
  Missing X ranges retain historical 1..n spacing; bubble sizes remain unsupported.
  (lib 0.125.49)

## [1.28.38] - 2026-12-08

### Added

- **Native vector XLS charts beyond columns.** Horizontal bars, lines, pies,
  areas, scatter plots and radar charts now render through the shared chart engine
  with preserved titles, categories, series and cross-sheet references. Surface,
  RadarArea, combinations and malformed records keep their explicit accessible
  fallback. (lib 0.125.48)

## [1.28.37] - 2026-12-08

### Fixed

- **Non-column XLS charts no longer become false columns.** Horizontal bars,
  lines, pies, areas, scatter/radar/surface and combination charts retain their
  title, explicit type label and accessible series table while vector rendering
  for those types remains unsupported. (lib 0.125.47)

## [1.28.36] - 2026-12-08

### Added

- **Standalone XLS chart sheets.** BIFF chart-only sheets become vector charts
  plus accessible data tables rather than empty worksheets, with source ranges
  resolved against the workbook's real data sheets through internal EXTERNSHEET
  references. Unavailable external-workbook series are omitted. (lib 0.125.46)

## [1.28.35] - 2026-12-08

### Fixed

- **Text-less PPTX bevels keep their shaded vector faces.** Independent inner and
  bevel surfaces retain their shared frame and literal adjustment instead of a
  plain bounding rectangle. Band shading uses a fixed top-left 50% convention;
  text-bearing shapes keep the outer paint silhouette. (lib 0.125.45)

## [1.28.34] - 2026-12-08

### Added

- **Multi-page TIFF conversion.** Baseline multi-IFD TIFF documents now produce
  one editable model/PDF page per image with distinct PNG resources and per-page
  dimensions. IFD cycles, invalid offsets and excessive cumulative pixels are
  rejected safely. (lib 0.125.44)

## [1.28.33] - 2026-12-08

### Fixed

- **Form XObject bounding boxes are honored.** Editable PDF reconstruction now
  applies each form's `/BBox` through its `/Matrix` and the active CTM, intersects
  it with the parent clip, and collapses nested out-of-box content like the raster
  preview. Fully clipped text no longer reappears in converted editable content.
  (lib 0.125.43)

## [1.28.32] - 2026-12-08

### Security

- **Bounded raster allocations.** JPEG, GIF and AVIF dimensions, accumulated GIF
  animation frames, and PDF page/mask canvases are capped at 64 Mi pixels with
  checked arithmetic before large allocations. Non-finite or oversized rendering
  inputs fail cleanly instead of exhausting memory. (lib 0.125.41)

## [1.28.31] - 2026-12-08

### Added

- **Windowed whole-document OCR indexing.** The editor sends at most 20 pages per
  request, reports completed pages rather than request count, supports abort on
  close, and performs one final semantic-index replacement after every window
  succeeds.
- **Visible recovery for lazy page loading.** Pages that still fail after three
  bounded hydration attempts are listed in an accessible editor alert with a
  retry action; raw server errors are not shown to users.
- **Twelve OCR script choices and new spreadsheet landing pages.** The dashboard
  exposes the supported writing systems with French/English labels, and ODS, ODP
  and CSV conversion tools gain localized SEO pages and slug mappings.

### Fixed

- **Large-document editor resource bounds.** Page hydration uses deduplicated
  retries with backoff, thumbnail work is batched and content-deduplicated,
  offscreen sidebar pages use content visibility, and the active-document WASM
  renderer cache is shared, LRU-bounded and disposed after idle timeout.
- **PDF encrypted-error contract.** PDF routes and Office flattening consistently
  return HTTP 422 with `code: password_required` instead of a generic 500, without
  leaking parser details or attempting conversion of encrypted bytes.
- **WASM handle lifecycle.** PDF and Office routes close document handles in
  `finally`, including multi-handle extraction and asynchronous form processing.
- **Conversion and reconstruction fidelity.** PDF graphics state/clipping, legacy
  DOC fields and images, XLS formats, PPT colour schemes, Office flowcharts, ODF
  whitespace and XLSX formula references are preserved more accurately; malformed
  ZIP64, RTF, CFB, JPEG and TIFF inputs receive bounded, explicit handling.
  (lib 0.125.40)

## [1.28.30] - 2026-12-07

### Fixed

- **Diagonal stripes keep their exact quadrilateral.** PPTX `diagStripe` now
  preserves its literal horizontal and vertical offsets instead of becoming a
  bounding rectangle. (lib 0.125.39)

## [1.28.29] - 2026-12-07

### Fixed

- **Plaques keep their concave corners.** PPTX `plaque` now preserves four
  quarter-circle Bezier corners and the literal radius instead of becoming a
  bounding rectangle. (lib 0.125.38)

## [1.28.28] - 2026-12-07

### Fixed

- **Eight-point stars keep their ECMA outline.** PPTX `star8` now preserves all
  sixteen vertices and the literal inner-radius adjustment instead of becoming
  a bounding rectangle. (lib 0.125.37)

## [1.28.27] - 2026-12-07

### Fixed

- **Seven-point stars keep their ECMA outline.** PPTX `star7` now preserves all
  fourteen vertices and the literal inner-radius adjustment instead of becoming
  a bounding rectangle. (lib 0.125.36)

## [1.28.26] - 2026-12-07

### Fixed

- **Multiply signs keep their exact outline.** PPTX `mathMultiply` now preserves
  all twelve angle-derived ECMA vertices and literal arm thickness instead of a
  bounding rectangle. (lib 0.125.35)

## [1.28.25] - 2026-12-07

### Fixed

- **Math-minus shapes keep their exact extent.** PPTX `mathMinus` now preserves
  its reduced horizontal extent and literal vertical thickness instead of filling
  the whole bounding rectangle. (lib 0.125.34)

## [1.28.24] - 2026-12-07

### Fixed

- **Math-plus shapes keep their exact outline.** PPTX `mathPlus` now preserves
  all twelve ECMA vertices, its reduced extent and literal arm thickness instead
  of becoming a bounding rectangle. (lib 0.125.33)

## [1.28.23] - 2026-12-07

### Fixed

- **Six-point stars keep their ECMA outline.** PPTX `star6` now preserves all
  twelve vertices and the literal inner-radius adjustment instead of becoming a
  bounding rectangle. (lib 0.125.32)

## [1.28.22] - 2026-12-07

### Fixed

- **Four-point stars keep their ECMA outline.** PPTX `star4` now preserves all
  eight vertices and the literal inner-radius adjustment instead of becoming a
  bounding rectangle. (lib 0.125.31)

## [1.28.21] - 2026-12-07

### Fixed

- **Five-point stars keep their DrawingML outline.** PPTX `star5` now preserves
  all ten normalized vertices and the literal inner-radius adjustment instead of
  becoming a bounding rectangle. (lib 0.125.30)

## [1.28.20] - 2026-12-07

### Fixed

- **Regular polygons keep their exact vertices.** PPTX, ODP and ODG pentagons,
  hexagons and octagons now preserve their normalized outlines and applicable
  literal adjustments in editable reconstruction and direct PDF conversion.
  (lib 0.125.29)

## [1.28.19] - 2026-12-07

### Added

- **Application and library versions in every footer.** Marketing, authentication,
  editor, and embedded-editor footers read `GigaPDF v…` and `lib v…` directly from
  the root and PDF-engine package manifests, so releases no longer require manual
  UI version edits.

## [1.28.18] - 2026-12-07

### Fixed

- **Adjustable PPTX polygons keep their real vertices.** Parallelograms,
  trapezoids, home plates and chevrons now preserve slanted sides, points and
  literal offsets instead of becoming rectangles. (lib 0.125.28)

## [1.28.17] - 2026-12-07

### Fixed

- **Snipped PPTX rectangles keep their diagonal cuts.** One-corner, same-side,
  diagonal and mixed snipped/rounded variants now preserve their literal corner
  geometry instead of becoming plain rectangles. (lib 0.125.27)

## [1.28.16] - 2026-12-07

### Fixed

- **Partially rounded PPTX rectangles keep every authored corner.** One-corner,
  same-side and diagonal variants now retain their literal corner radii, while
  zero-radius corners remain sharp. (lib 0.125.26)

## [1.28.15] - 2026-12-07

### Fixed

- **Rounded rectangles keep their corners.** PPTX `roundRect` now preserves its
  literal radius and four rounded corners; ODP/ODG round rectangles use the same
  default geometry instead of sharp rectangles. (lib 0.125.25)

## [1.28.14] - 2026-12-07

### Fixed

- **Double-headed PPTX arrows keep both heads and shaft.** Left-right and up-down
  arrows now retain their ten-vertex geometry and literal adjustments instead of
  becoming rectangles. (lib 0.125.24)

## [1.28.13] - 2026-12-07

### Fixed

- **Custom PPTX arrow proportions are preserved.** Literal `adj1`/`adj2` values
  now control shaft width and head length for right, left, up and down arrows
  through editable reconstruction and `modelToPdf`. (lib 0.125.23)

## [1.28.12] - 2026-12-07

### Fixed

- **Single arrows keep their shape.** PPTX and ODP/ODG right, left, up and down
  arrows now use their default ECMA seven-vertex outlines and proportions instead
  of rectangles. Custom non-default arrow adjustments remain documented. (lib
  0.125.22)

## [1.28.11] - 2026-12-07

### Fixed

- **Triangles and diamonds keep their true outlines.** PPTX and ODP/ODG triangle,
  right-triangle and diamond presets now retain their exact polygon vertices in
  editable reconstruction and direct Office→PDF instead of becoming rectangles.
  (lib 0.125.21)

## [1.28.10] - 2026-12-07

### Fixed

- **PPTX objects keep their original positions.** Shapes, pictures, tables,
  inherited placeholders, groups, charts and SmartArt now retain their DrawingML
  top-down offsets through editable reconstruction and Office re-export instead of
  moving to mirrored vertical positions. (lib 0.125.20)

## [1.28.9] - 2026-12-07

### Fixed

- **PPTX custom paths keep their orientation.** DrawingML freeform lines and
  Bézier curves now remain top-down through editable reconstruction, `modelToPdf`
  and Office re-export instead of being mirrored vertically. (lib 0.125.19)

## [1.28.8] - 2026-12-07

### Fixed

- **ODP/ODG objects keep their original vertical placement.** Editable model
  reconstruction now uses the same top-down coordinates as `modelToPdf` and Office
  export for frames, groups, lines, polylines and polygons, avoiding mirrored
  positions and geometry after a round-trip. (lib 0.125.18)

## [1.28.7] - 2026-12-07

### Fixed

- **ODF paths keep their real geometry.** ODP/ODG `draw:path` elements retain
  `svg:d` lines, Béziers, arcs, scaling and orientation through editable model
  reconstruction and direct ODP→PDF instead of becoming bounding rectangles.
  (lib 0.125.17)

## [1.28.6] - 2026-12-07

### Fixed

- **ODP text-bearing shapes keep their paint.** Fills, strokes, gradients and dash
  patterns now survive both editable model reconstruction and direct ODP→PDF
  conversion, rendered behind the existing text box. (lib 0.125.16)

## [1.28.5] - 2026-12-07

### Fixed

- **ODP and ODG dashed strokes are imported.** Named `draw:stroke-dash`
  definitions now become point-based `Shape.dash` arrays in model reconstruction
  and direct Office→PDF output instead of falling back to solid strokes.
  (lib 0.125.15)

## [1.28.4] - 2026-12-07

### Fixed

- **Standalone shading paints no longer disappear.** PDF `sh` operators retain
  their exact graphics state and clip as automatically cropped RGBA resources,
  with recovered alpha and paint order, through model and PDF reconstruction.
  (lib 0.125.14)

## [1.28.3] - 2026-12-07

### Fixed

- **Stroking opacity stays independent from fill opacity.** PDF `/CA` now applies
  to flat and patterned vector strokes in direct rendering and reconstruction,
  instead of painting them opaque. (lib 0.125.13)

## [1.28.2] - 2026-12-07

### Fixed

- **Line joins and asymmetric shapes keep their geometry.** PDF `j` joins and `M`
  miter limits now survive rendering, model JSON, HTML/SVG and PDF reconstruction.
  `GigaShape` gains optional `line_join` and `miter_limit`; asymmetric paths and
  Béziers are no longer vertically flipped a second time. (lib 0.125.12)
- **Complex PDF paints and strokes survive conversion.** Type-1 function shadings,
  coloured and uncoloured tiling patterns, and patterned fills/strokes keep their
  appearance through cropped RGBA fallbacks. Dash arrays and phase, line caps,
  and zero-sized line frames now round-trip through model JSON, HTML/SVG and PDF.
  `GigaShape` gains optional `dash_phase` and `line_cap`; `setPathStyle` accepts
  `dashPhase`. These regions remain raster when no editable vector representation
  exists. (lib 0.125.11)
- **Mesh shadings no longer become flat fills.** Gouraud and Coons/tensor mesh
  regions are rasterised into cropped RGBA images at their original coordinates,
  preserving their appearance in existing conversion flows. These regions are
  not editable vector meshes. (lib 0.125.10)
- **PDF conversion keeps independent blocks and exact inline gaps.** The upgraded
  engine preserves chip and label spacing, separates avatars, headings, roles and
  column text instead of merging them, rejects decorative card layouts falsely
  detected as tables, and keeps multiline right-column paragraphs left-aligned.
  Existing conversion and export flows gain these layout corrections without a
  new setting or a separate editor workflow. (lib 0.125.6)
- **No silent 500-page truncation.** `parseDocument` now returns every page by
  default; an explicit `maxPages` still limits the result intentionally.
- **Bounded rendering memory on large documents.** The continuous-view background
  cache is LRU-capped at 40 entries and thumbnails at 60. Thumbnails render only
  for visible, active and neighbouring pages instead of the whole document.
- **Lazy page loading.** The initial editor load parses the first page and returns
  geometric shells for the rest. Visible pages hydrate on demand through the
  existing parse route, with request deduplication and stale-response protection;
  backend user elements are merged only for loaded pages instead of N+1 calls.
- **Image-only PDF loading no longer hangs without feedback.** Parsing has a
  120-second timeout with abort on reload/unmount, stale-load protection and a
  visible timeout error. The loading screen names the real pipeline phase and
  explains unusually long analysis after 30 seconds, in French and English.
- **No automatic whole-document OCR on very large scans.** Image-only documents
  above 50 pages no longer trigger an editable OCR of every page on load. Manual
  OCR of the current page remains available; smaller documents keep their
  existing automatic behaviour.
- **Embedded fonts survive model-based exports.** PDF imports and editor exports
  now retain the document's reusable TrueType/OpenType programs, aliases, exact
  font weights and italic variants instead of silently falling back to a generic
  family. This improves existing conversion and editing flows without adding a
  separate setting or changing the editor workflow. (lib 0.125.1)
- **Positioned text and images keep their source geometry efficiently.**
  Reconstructed lines no longer auto-wrap over neighbouring content; identical
  images are shared across pages and opaque JPEGs keep their original bytes.

### Added

- **Two-circle radial gradients keep both radii.** PDF type-3 shadings now retain
  nonzero inner radii alongside the outer radius, centre and focal point, with
  SVG-compatible normalization. Existing conversion flows preserve the full
  geometry automatically. (lib 0.125.8)
- **Radial PDF gradients survive conversion.** Type-3 shadings with a zero-radius
  inner circle now retain their centre, focal point, radius, colour stops and
  extension instead of becoming a flat fill. The existing conversion and export
  flows render them directly; no additional setting is needed. (lib 0.125.7)

## [1.28.1] - 2026-12-06

### Added

- **Image alternative text in Properties.** Existing images now expose their
  alternative text in Properties. You can edit it from the desktop panel or
  compact drawer and save an accessible, tagged PDF without duplicating or
  moving the image. (lib 0.124.1)

### Improved

- **Richer legacy Office imports.** Legacy Word, Excel and PowerPoint imports
  recover more structure, images and master content. Legacy Excel column charts
  include vector graphics and an accessible data table. (lib 0.124.0)

### Fixed

- **More reliable converted-document details.** Converted documents keep
  explicit line breaks, bold text and image descriptions more reliably.
  Multi-sheet CSV exports can be imported again with sheet names and typed
  date/time values. (lib 0.124.0)

## [1.28.0] - 2026-11-24

### Fixed

- **RTL Hebrew parentheses mirrored correctly.** Text extraction now applies
  Unicode bidi-mirrored bracket substitution after reversing visual-order
  runs, so parentheses, brackets and braces around Hebrew/Arabic text appear
  in the correct orientation in the editor overlay. (lib 0.123.0)
- **Duplicate text removed from pitch decks.** Overlapping text runs with
  identical content but different font sizes (shadow/glow layers) are now
  deduplicated during reconstruction, keeping only the body-size run.
  (lib 0.123.0)
- **Auto-OCR for scanned documents.** Image-only PDFs (no extractable text)
  are now automatically OCR'd on open when the OCR service is available,
  making scanned documents editable without manual intervention. Users can
  opt out via localStorage. New `useAutoOcr` hook.
- **Blank editor page fallback for scanned PDFs.** When `renderPageNoText`
  fails silently on certain scanned PDF encodings, the editor now falls back
  to a full raster render so the page is never blank. The user sees the
  content even if text isn't immediately editable.

## [1.27.2] - 2026-07-06

### Fixed

- **PDF→Word/Office export now preserves the page layout, not just the
  content** (engine 0.121.0). Exporting a typical letter used to come out
  visually destroyed even though the text survived: the whole document
  re-flowed into two phantom columns, body text was stamped as headings, a
  full-page background shape blanked the first page, line spacing tripled,
  every inter-paragraph gap doubled (pushing the footer onto a phantom second
  page), and the logo landed at the bottom of the page. Exports now keep one
  column, real body text, true line spacing and gaps, the image at its true
  position — and centred titles / right-aligned dates and signatures export
  with real alignment (no brittle indents).

## [1.27.1] - 2026-07-06

### Fixed

- **PDF→Office/HTML/Markdown exports no longer lose formatting and images on
  converted documents** (engine 0.120.1). 1.27.0's accessible (tagged)
  conversions exposed an engine regression: exporting any tagged PDF — every
  document converted from Office since 1.27.0, and PDFs authored as tagged by
  Word — collapsed to bare text (images dropped, styles fused and bleeding
  across whole paragraphs, table metrics lost). Exports now always reconstruct
  from the full visual layout; the accessibility tags keep driving text
  extraction and reading order, unchanged.
- **Editing a paragraph no longer flattens its mixed formatting.** Fixing one
  word in a line that mixes styles (a bold or colored fragment) used to bake
  the whole line into the first fragment's style and erase the others,
  deforming the layout on save. The edit is now surgical: only the fragment
  you actually changed is rewritten — every other fragment keeps its exact
  typography and position.
- **Opening a paragraph for editing no longer reorganises its lines.** When
  the editing font measured wider than the PDF's, a line could wrap into two
  the moment the edit box opened — and the first keystroke then committed a
  destructive re-layout of the whole paragraph (uniform style, stacked lines).
  The edit box now sizes itself so lines match the document at open; wrapping
  only applies to text you actually type past the measure.

## [1.27.0] - 2026-07-05

### Changed

- **Office documents now convert to accessible (PDF/UA-shaped) tagged PDFs by
  default** (engine 0.120.0). Every Word / Excel / PowerPoint / OpenDocument
  conversion carries a logical structure tree (headings, paragraphs, lists,
  tables, figures) plus marked content, so the output is screen-reader friendly
  and its text layer reads in the true document order — no change to how the page
  looks. Multi-level lists keep their exact per-depth markers on the round-trip
  (`1. / a) / i.`, `• / ◦ / ▪`): a nested `a)` no longer reads back as `2.`, and
  sub-bullets no longer collapse to a single bullet.

## [1.26.3] - 2026-07-05

### Fixed

- **Editor block recognition: a heading and the paragraph beneath it are now
  separate blocks** (engine 0.119.0). The reconstruction used to coalesce a
  heading and the body text that followed it into one block, so a title and its
  first paragraph could only be selected and edited together. They now split on
  the heading↔body font-size change, so each is its own editable block. The same
  fix corrects text extraction on tagged documents (a heading no longer glues
  onto the first line of the following paragraph).

## [1.26.2] - 2026-07-05

### Fixed

- **Web test suite is deterministic again.** The `apps/web` Vitest suite reused a
  single fork across files (`isolate: false`), so module mocks (17 files mock
  `next-intl` with different factories) and stray globals (`global.fetch`) leaked
  between files — producing an order-dependent "rotating" set of failures
  (share-dialog, click-outside-touch, add-page-menu…) that was red in CI but
  green in isolation. Switched to `isolate: true` (fresh module registry + globals
  per file) plus mock hygiene (`clearMocks`/`restoreMocks`/`unstubGlobals`/
  `unstubEnvs`). 1335 tests now pass deterministically. This unblocks CI (the
  auto-deploy job was gated on the chronically-red web tests).

### Changed

- **Editor-tool landing pages link to the app.** The five editor-based SEO tool
  pages (Edit / Annotate / Forms / Redact / Searchable PDF) had no `appHref`, so
  their "open editor" CTA fell back to the sign-up page — in both languages. They
  now link to the document library (`/documents`), where you upload and open a PDF.

### Internal

- Removed dead `pageService` / `use-pages` from `@giga-pdf/api` (0 deployed
  consumers — they targeted the FastAPI `/pages` routers removed in 1.26.0) and
  their barrel exports. Migrated `packages/pdf-engine` Vitest config off the
  removed-in-Vitest-4 `poolOptions` API.

## [1.26.1] - 2026-07-05

### Fixed

- **Collaborator presence & live cursors on first open.** On a cold editor
  load the socket could finish joining the collaboration room *before* the
  presence/cursor/lock hooks had bound their listeners: `on()` only attached a
  handler when the socket was already `connected`, and the `connect` event
  did not re-bind. Emits (room join) still went out — so others saw you — but
  incoming `user:join` / `cursor:move` / `element:locked` events were silently
  dropped, so remote collaborators never appeared until a reconnect. The
  socket client now re-binds every registered listener on each `connect`
  (idempotent `off()`+`on()`), so presence, cursors and element locks render
  reliably from the first load. Regression test added
  (`socket-auth-provider.test.ts`).

## [1.26.0] - 2026-07-05

### Added — real-time collaboration is now complete

- **Live document sync.** When a collaborator saves a change that rebuilds the
  PDF (text edit, page operation, apply-elements, fill & sign, restore), the
  others reload the new version automatically — or, if they are mid-edit, see a
  non-destructive "document updated — reload" banner instead of losing work.
- **Per-element locks.** When someone selects an element, everyone else sees it
  greyed out with a name badge and cannot edit it until they deselect. Locks
  release on deselect, disconnect, or a short timeout, and are replayed to
  anyone who joins mid-session.

### Changed — faster uploads

- Importing a PDF no longer re-uploads the whole file to the server just to
  read its text: extraction now happens locally in the browser engine, removing
  a full-file network round-trip from the upload's critical path.

### Changed — conversion fidelity (engine 0.118.0)

- Closes the seven fidelity items deferred from the previous engine release:
  numbered lists survive the tagged PDF path, spreadsheet frozen panes / cell
  rotation and right-to-left cells round-trip, ODT first-page/even-odd headers,
  table-cell diagonals paint in the PDF, charts fall back to their data table
  when they can't be plotted, and slides render at their true positions in
  model→PDF conversion.

### Housekeeping

- Removed seven deprecated, unused API routers; cleaned the in-memory PDF
  engine; hoisted table headers to fix accessibility warnings; the command
  palette and marketing tool pages gained accessibility labels and direct
  tool links; two long-excluded tests were reintegrated into CI.

## [1.25.0] - 2026-07-04

### Added — real-time collaboration

- **Share a document by email.** People who already have an account get
  instant access; others receive an invitation link and land on an acceptance
  page. Invited collaborators with edit permission can save.
- **Live presence.** See who else has the document open, and watch their
  cursors and element edits appear in real time (the socket is now
  authenticated and every collaborator joins the same shared room).
- **Notifications bell** in the dashboard header surfaces shares and
  invitations, with unread counts and one-click mark-as-read.
- **Public read-only link** (`/public/<token>`) opens a document in a viewer
  without an account; `noindex`, token never logged.

### Changed — paragraph recognition

- Opening a Word or PDF document no longer produces dozens of tiny
  disconnected text boxes: related lines are grouped into editable blocks (a
  27-page business plan dropped from 308 fragments to 197). A single click
  selects the whole block, a second click drills into an individual run, and
  the grouping now survives every page operation (it was previously lost on
  the first re-parse). Table cells are banded into visual lines so a
  "Label: value" cell is one editable unit.

### Added — document library file-type icons

- Each document shows a coloured icon for its type (PDF, Word, Excel,
  PowerPoint, image, archive, EPUB, Markdown, JSON, …) across the grid, list,
  trash, shared, and detail views.

### Changed — Fill & Sign

- Signature and initials are now two fully independent capture pads (drawing
  on one no longer affects the other), each reachable directly from the
  toolbar with one-click reuse of a saved mark. Every placed signature is
  immediately selectable, movable and resizable on the page; a signed widget
  no longer re-opens the capture dialog.

### Changed — conversion fidelity (engine 0.117.0)

- Roughly seventy two-way fidelity fixes across every supported format and the
  HTML/CSS engine. Highlights: Word tables keep their borders and theme fonts;
  bullet and numbered lists round-trip; Excel exports are typed; right-to-left
  text, footnotes, chart data labels, slide backgrounds, frozen panes, tab
  stops and rotation are preserved; `modelToPdf` and legacy `.doc/.xls/.ppt`
  render images and full Unicode; and the HTML→PDF engine gained `var()`,
  generated content, `@page`, `calc()`, stacking contexts, multi-column,
  `writing-mode`, and more. Full detail in the engine's own changelog.

## [1.24.0] - 2026-07-03

### Fixed — exports keep their images and layout in every format (engine 0.116.0)

- **HTML, RTF, EPUB and Markdown exports carry their images again.** A
  serialization bug rounded the internal image identifiers in the export
  bridge (JavaScript cannot represent 64-bit integers), so every image was
  silently dropped — a pitch deck went from 0 to 37 images in HTML, RTF and
  EPUB exports.
- **Excel and ODS exports moved onto the faithful path**: typed tables with
  merged cells, bold header rows and shading — and no more missing text
  (names, dates and reference numbers were measurably lost by the old
  glyph-grid conversion). PDFs without spreadsheet content get one clean
  worksheet per page in reading order.
- Fixed a switchover port-pairing bug in the blue/green deployment that could
  serve editor API errors (502) for a short window around a deploy — the
  services of each color now pair with each other explicitly, verified live
  with a double switchover under continuous probing (zero errors).

### Added — a compact mobile toolbar (the document gets the screen back)

- On a phone, the editor chrome went from **~50 % of the screen to ~22 %**:
  the toolbar becomes a single compact row (undo/redo, select, text, hand,
  Fill & Sign) plus a **Tools button** opening a bottom sheet organised in
  clear sections (Edit, Colours, Insert, Annotate, Forms, Document, View) —
  every tool from the desktop toolbar, same behaviour, thumb-sized targets.
  The desktop layout is unchanged.

## [1.23.0] - 2026-07-03

### Fixed — conversion fidelity, both directions (engine 0.115.0)

- **Word bullet lists show their bullets** — and more broadly, the text layer
  of every Office-converted document no longer garbles bullets, accents, € or
  dashes (a font table bug declared `•` as `¥` in the extracted text of ALL
  converted documents). Numbered lists keep their real format (`1.` vs `a)`),
  start values and nesting, in imports AND exports.
- **Exports to formats other than PDF keep their formatting** — exported Word
  files open in Word/LibreOffice again (they were refused whenever a header
  contained a line), margins are sane, a one-column letter no longer comes out
  as two columns, images land at their exact position instead of inline at a
  default size, page numbers become live fields, and PowerPoint exports carry
  positioned images and shapes instead of empty slides.
- **Real-world files open at all**: documents saved with streaming zip
  archives (many real Word/Excel/PowerPoint files, and every LibreOffice
  ODT/ODP) previously imported as empty; presentations now paginate one slide
  per page (an 11-slide deck no longer collapses onto one unreadable page)
  with their images and true 16:9 geometry.
- **Opening a Word file looks like Word**: strikethrough, highlight,
  superscript/subscript now render; tables get their cell shading, real
  borders and merged cells; headers and footers repeat on every page with
  live page numbers; two-column sections render in two columns.

### Fixed — file upload: live progress and reliable completion

- **The progress bar actually moves** during upload: progress is now measured
  in bytes sent (per file and cumulative across a batch), not per completed
  file — a single large file no longer sits at 0 % until the end.
- **The import dialog and full-screen overlay always close**: post-upload
  enrichment steps are time-boxed, every path (success, error, cancel) resets
  the UI, failures are listed inline with a retry hint instead of locking the
  dialog, and a working **Cancel** button aborts the batch.

### Added — zero-downtime deployments (infrastructure)

- Deploys now build in a separate release while the site keeps serving, then
  switch atomically (blue/green with health gates and instant rollback).
  Measured during the migration itself: 970/970 requests answered 200 —
  the brief maintenance flashes some users saw during deploys are gone.

## [1.22.0] - 2026-07-03

### Added — the editor works on a phone

- **The toolbar wraps onto multiple lines instead of running off-screen.** Its
  ~50 tools used to sit on one ~1,800 px row that overflowed even on a laptop;
  it now wraps (2 lines on desktop, ~3 on a phone), and on smaller screens the
  17 document tools (merge, split, compress, OCR…) fold into a single "Tools"
  menu — nothing was removed, every tool keeps its exact behaviour.
- **The side panels become slide-in drawers on mobile.** Pages, Properties,
  Document info and Forms used to claim 700+ fixed pixels, leaving no room for
  the document below ~900 px. They are now hidden on small screens and open as
  touch-friendly drawers; the canvas gets the whole width, with the fit-to-width
  zoom recomputed as the layout changes. The header and footer compact
  themselves too.
- **Real touch editing.** Touch scrolling and panning now work across the whole
  document (the canvas used to swallow every touch), **pinch-to-zoom** zooms the
  document anchored under your fingers in both view modes, the Hand tool works
  with a finger, selection handles and form fields get larger touch targets,
  menus close on tap, and hover-only actions (page thumbnails, content-edit
  zones) are reachable on touch screens.
- **Dialogs fit small screens** — capped to the visible height with internal
  scrolling and safe margins (the signature capture pad adapts too) — and a
  **floating zoom pill** (−  %  +) sits bottom-right on mobile, thumb-reach,
  with a tap on the percentage cycling fit-width → fit-page → 100 %.

## [1.21.0] - 2026-07-03

### Added — edit whole paragraphs, like Adobe (engine 0.114.x)

- **Double-click a paragraph and edit it as one block.** Instead of hundreds of
  tiny independent text boxes, the runs of a paragraph are now linked: entering
  edit mode swaps them for a single multi-line box — real line wrapping, the
  document's own alignment (justified included) and per-word styles (inline
  bold/italic keep their look) — and leaving without a change restores the
  pixel-exact per-run rendering untouched.
- **Edits write back surgically.** Changing a line rewrites just that line's
  source runs in place; adding or removing lines reflows the paragraph within
  its original frame. On a plain administrative letter, the body paragraphs
  went from 0 to 6/6 editable as blocks — including a 10-line justified one.
- This is powered by an engine fix: the structural blocks and the editable text
  runs now share the same index space (images and shapes no longer shift the
  mapping — the actual root cause of the v1.19.2 "vanishing footer" incident),
  and the engine's paragraph reconstruction is geometrically hardened so a
  footer and a header can never fuse into one "paragraph" again.

### Added — form filling reaches Adobe parity

- **An empty field now occupies its whole allotted box**: visible background and
  border, clickable anywhere inside — and in Fill & Sign mode a **single click
  puts the caret in the field** so you just type.
- **What you type respects the field's format**: alignment (left/centre/right),
  multi-line fields wrap inside their box, comb fields (one character per cell —
  social-security numbers, dates) lay out cell by cell, auto-size fields shrink
  to fit, and a max-length is enforced while typing. Long values no longer
  overflow or overlap the neighbouring content.
- **Filling no longer duplicates fields.** A filled field used to be re-created
  on save (two overlapping widgets, format lost, values in conflict in Adobe).
  The value is now written into the existing AcroForm field and the engine
  regenerates its appearance faithfully (comb cells, wrapping, auto-size,
  alignment measured with the field's real font).
- **Yes/No checkbox pairs work**: official forms often model "Oui/Non" as one
  checkbox with two named states — checking one now unchecks the other, on
  every page it appears, and "Non" can actually be selected.
- **Sign inside a signature field**: in Fill & Sign, clicking a signature widget
  opens the capture dialog and fits your signature to the field's box.

### Fixed — the document's original fonts are always used

- **The editor now always serves each run's original embedded font — even when
  the subset is incomplete.** Fonts are matched by the identity of the physical
  font program instead of by name: a dense CERFA shares 20 real font programs
  across 69 name variants, each declaring only a few characters; the old
  name-based match picked the wrong variant and dropped the accents (à/â/é/ê/è
  showed as tofu or a substituted face). Coverage is no longer a reason to
  reject a present font — Google/Helvetica fallbacks only apply when a font
  truly isn't embedded.
- **Editing can no longer corrupt text silently** (engine 0.114.1): replacing a
  run's text re-encodes through the exact inverse of how the document decodes
  it. On the reference CERFA, 527/527 identical-text replacements now survive
  (it was 140 — the rest came back empty or garbled, the root cause of the
  historical "tangled text" incidents on saved CERFAs).

### Added — "Fill & Sign" mode with reusable signatures (Adobe-style)

- **A new "Fill & Sign" toolbar button** puts the document in fill mode — the form
  fields become clickable and the forms panel switches to filling — so you can
  complete a form without leaving the page.
- **Insert a signature or initials** from a capture dialog offering three ways to
  create one, exactly like Adobe: **Draw** (freehand, trimmed to the ink),
  **Type** (a handwriting font), or **Upload** an image. The signature drops onto
  the page as a movable, resizable stamp.
- **Save signatures to your account, once.** A "Save to my account" option stores
  the signature (or initials) so it appears in the dialog for one-click reuse on
  any future document; each saved item can be deleted. Stored per user, isolated
  from other accounts.
- All saved-signature endpoints authenticate the caller and are ownership-scoped
  (you can only ever see or delete your own). The image is validated (raster PNG/
  JPEG/WebP, size-capped) and never logged.

## [1.19.3] - 2026-07-02

### Fixed — document fills the canvas on open; form-field names accept spaces

- **The page now fits the width of the editor as soon as a document opens**, instead
  of showing at 100 % (a small A4 sheet floating in a large empty canvas). The
  continuous view computes the exact fit-to-width zoom from its live width; a manual
  zoom still takes over from there.
- **A form field can be named with spaces (and accents).** The name validator wrongly
  rejected `NAIS ENF 5`, `Prénom`, `Nom d'usage`… — a PDF field name is a text
  string, so spaces and punctuation are valid. Only a truly empty name is refused now.

## [1.19.2] - 2026-07-02

### Fixed — no more vanishing footer lines or misplaced headers on dense forms

- **Text no longer jumps out of place on complex forms (CERFA and the like).** The
  editor coalesces the engine's paragraphs, headings, table cells and list items
  into Word-style editable blocks — but on dense administrative layouts the engine's
  structural reconstruction sometimes groups runs that are visually unrelated (a
  "paragraph" or "table cell" spanning the footer AND the header). Folding those into
  one text box relocated their words: a footer legal line lost its middle
  ("La loi rend passible d'… des avantages indus" with the whole clause missing),
  a header banner's "VOLET 2" slid to the top-left corner, small fragments floated
  below their line.
- A **geometric-coherence gate** now guards every coalesced block: a block is only
  folded into one editable box when its runs form a genuine single column — one run
  per line, line-contiguous, left-aligned, and never a justified (per-word
  positioned) run. Anything the engine mis-grouped falls back to rendering each run
  at its exact position, which is pixel-identical to the page image. Verified
  against the engine's own rasterizer on both pages of a filled CERFA form: footer
  and header now reproduce the original exactly.

### Fixed — the last legal-footer overlaps (plain runs interleaved in a justified line)

- A justified line's **plain single-word runs** (a footer's `'obtenir`, `le
  versement`, `et de`) were still drawn at the browser's hmtx advance — a hair wider
  than the PDF `/Widths` — so they overflowed and overlapped the neighbouring words.
  They are now fitted to their exact `/Widths` box like the positioned segments, so
  the whole footer reproduces the original word-for-word (verified pixel-identical
  against the engine's rasterizer).

## [1.19.0] - 2026-07-01

### Fixed — legal small-print now reproduces the original exactly

- **Justified small print (the legal footer of a CERFA form) tiles word-for-word
  like the source.** Each word is fitted to its exact PDF advance (`/Widths`), so
  the browser's slightly-wider font metrics can no longer eat the inter-word
  spaces ("amende et/ou" → "amendeet/ou"). Consumes `gigapdf-lib` 0.112.0 (per-word
  positioned segments) plus a per-word width fit in the editable overlay.

### Fixed — every form-field widget is placed (duplicate pages + radio buttons)

- **A form field that appears on more than one page (an official form's carbon
  copy) is now shown on ALL its pages.** Fill it once on page 1 and the value
  appears on page 2, as the PDF intends — previously only the field's first widget
  was placed, so page-2 copies were missing entirely.
- **Radio groups place every button** with the correct checked state (a button is
  ticked only when the field's value equals its own on-state), not just the first.
- **Empty and unselected fields are placed too**, at their exact `/Rect` size — so
  the whole form is editable, not only the pre-filled boxes.
- Consumes `gigapdf-lib` 0.113.0 (`FieldInfo.widgets` — every widget placement).

## [1.18.0] - 2026-07-01

### Fixed — 1:1 editor fidelity for justified & multi-line PDF text (CERFA forms)

- **Justified / per-glyph-positioned runs (a legal footer, a spread-out table
  cell) no longer render as scrambled, overlapping text** ("peuveht fabjet",
  "finanlolère", "oudbtenir") in the editor. Such a run is drawn as ONE `Tj`/`TJ`
  but spreads its glyphs with internal `TJ` position jumps, which a single
  editable box cannot reproduce — the fragments piled up. The engine
  (gigapdf-lib 0.111.0) now returns each run's **positioned fragments**
  (`TextElementInfo.segments`), each computed from the **same pen walk the
  rasterizer uses** (real glyph widths + `Tc`/`Tw`/`Tz` + `TJ` kerns), and the
  editor paints one text box per fragment — 1:1 with the page. Every fragment
  shares the run's identity, so selecting/moving/deleting still targets the whole
  run. The CERFA legal footer now reads exactly as printed ("peuvent faire
  l'objet d'une pénalité financière en application de l'article L. 114-17-1 du
  Code de la sécurité sociale").
- **Multi-line intro paragraphs no longer drift and separate.** A coalesced
  paragraph rendered with Word's hardcoded 1.2 line height over-spaced tight PDF
  text (a 10 pt body at ~10.5 pt advance), so the folded lines drifted away from
  their same-line runs ("texte emmêlé en haut"). The editor now derives a
  coalesced block's line spacing from the runs' **measured** advance, and blocks
  with a non-uniform advance render per-run (1:1) instead of reflowing — Word-like
  editing is kept for genuinely uniform paragraphs.

## [1.17.2] - 2026-06-30

### Fixed — editor text fidelity for repacked subset fonts (gigapdf-lib 0.110.4)

- **Form labels that used a repacked embedded subset font (e.g. the "Nom et
  adresse de l'organisme d'assurance maladie…" labels in CERFA forms) no longer
  render as garbage** ("Nç ê Dçê D ê") in the editor. The embedded font served to
  the overlay now carries a correct character map rebuilt from the document's
  authoritative encoding, so the text renders as written. The PDF itself was
  always correct. (A few rare non-é accents may still fall back; ASCII and é are
  faithful.)

## [1.17.1] - 2026-06-30

### Fixed — editor text fidelity for standard CFF base fonts (gigapdf-lib 0.110.3)

- **Documents using a CFF/Type1 subset of a standard base font (e.g. `Times-Bold`,
  as in many CERFA administrative forms) no longer render their static text with
  collapsed spaces and overlapping letters in the editor** ("DEMANDEDERATTACHEMENT…").
  The embedded font served to the editor overlay now carries the correct advance
  widths (read from the CFF `nominalWidthX`/`defaultWidthX`), so words are spaced
  and glyphs sit correctly. Introduced with the 1.17.0 engine-served fonts; the
  PDF rendering itself was always correct.

## [1.17.0] - 2026-06-30

### Changed — OCR re-architected to a host-side engine (gigapdf-lib 0.110.2)

- **OCR recognition moved from the in-browser WASM recognizer to a native,
  always-on host-side service** (`gigapdf-ocr-rten` — PaddleOCR PP-OCR on RTen, a
  pure-Rust ONNX runtime). gigapdf-lib 0.110.x removed the client WASM recognizer
  (`.gpocr` models, the `doc.ocr()` API); the app now renders each page on the
  server and sends it to a persistent OCR microservice (`gigapdf-ocr` systemd
  unit) that loads its models **once at boot** and answers over a local HTTP
  endpoint — so OCR no longer pays a multi-hundred-MB model load per request.
- **14 recognizers**: Latin, Cyrillic, Arabic, Hebrew, Simplified & Traditional
  Chinese, Japanese, Korean, Devanagari, Tamil, Telugu, Kannada/Georgian, plus
  Latin handwriting — with automatic per-line script selection.
- The editor/GED OCR dialogs, the three modes (extract text / searchable PDF /
  editable PDF) and the `/api/pdf/ocr(+page)` contracts are **unchanged in shape**;
  only the recognition backend moved. PDF rasterization + invisible/visible
  text-layer baking stay in TypeScript via gigapdf-lib 0.110.2.

### Changed — editor embedded fonts served by the engine (no external font tooling)

- **The editor overlay now serves each PDF's own embedded fonts through the
  in-house engine** (`extractWebFont`, gigapdf-lib 0.110.2): CFF/Type1 are wrapped
  to a browser-loadable OpenType with a synthesized cmap, TrueType is repaired
  in place, and the original glyphs are kept — so administrative forms (e.g.
  CERFA) and other subset fonts render on-screen exactly as in the source. This
  replaces the previous Python (pikepdf/fontTools) font-extraction backend.

### Removed
- The `gigapdf-lib-ocr` npm alias (the last version carrying the in-browser WASM
  recognizer) and the `.gpocr` model bundling / Next.js file-tracing.
- The server-side Python font-extraction service and its `/api/v1/fonts`
  endpoint (superseded by the engine-backed `/api/pdf/fonts` path above).

## [1.16.0] - 2026-06-30

### Added
- **TIFF image support across the app (gigapdf-lib 0.109.0).** Convert a TIFF to
  PDF, insert one into a document (editor), stamp a TIFF watermark, and import a
  TIFF into the document library — joining PNG, JPEG, GIF, WebP and AVIF. Format
  guards (magic bytes + `accept`) were widened in the image→PDF / convert / merge
  routes, the editor image-renderer (decoding delegated to the engine), the GED
  import routing, the watermark pickers, and the dashboard tool.

### Improved
- **Editor "Replace image" now accepts every supported raster** — GIF, TIFF and
  AVIF in addition to PNG, JPEG and WebP. `replaceImage` shares the `addImage`
  decode path, documented as such since engine 0.109.1.

### Changed
- Bump **gigapdf-lib 0.108.0 → 0.109.1** (image-pipeline completeness + conversion
  fidelity; image-format documentation corrected). Fixed the corrupt 1×1 PNG test
  fixtures (invalid IDAT CRC + Adler32) shared by five pdf-engine test files — the
  package test baseline is now fully green.

## [1.15.0] - 2026-06-30

### Improved
- **PDF → Office export now produces real flowing documents (engine 0.108.0).**
  Exporting a PDF to Word, PowerPoint or OpenDocument (`.docx`, `.pptx`, `.odt`,
  `.odp`) — from both the editor and the document library — now routes through the
  reconstructed semantic model. The result is genuine flowing `<w:p>` paragraphs
  with styled runs, real `<w:tbl>` tables, list numbering, multi-column section
  layout, page margins estimated from the content and real headers/footers,
  instead of fixed-position VML text boxes whose text was clipped mid-sentence.
  Adjacent glyph fragments (one per embedded-font subset) are coalesced into clean
  contiguous styled runs, and a paragraph that overflows from the bottom of one
  page to the top of the next is stitched back into a single block.
- **Office import is cleaner.** Word and OpenDocument documents (`.docx`/`.odt`)
  now import with adjacent visually-identical runs merged into single runs, so a
  converted file no longer has every word as a separate fragment — much easier to
  edit and free of spurious font inconsistencies.
- **Document metadata carried over on export.** The source PDF's title, author,
  subject and creation/modification dates now flow into the exported Office file's
  document properties (`docProps/core.xml`, `docProps/app.xml`).

## [1.14.1] - 2026-06-27

### Fixed
- **Document library — Download & Preview no longer fail with "file not found".**
  The Download button and the document Preview used a direct URL that couldn't
  carry the auth token (404 under an owned session); both now fetch the document
  through an authenticated request, like Export.
- **Document library — import dropzone now shows progress and dismisses itself.**
  The full-screen drag-and-drop import overlay now displays an upload progress
  bar and disappears automatically when the upload finishes (it previously stayed
  on screen until a page reload).

## [1.14.0] - 2026-06-27

### Fixed
- **Editor — faithful overlay fonts.** Text inside form fields and page
  headers/footers (drawn via form XObjects) no longer mixes fonts within a single
  phrase nor overlaps: each run is now styled against its own font scope and
  rendered with the document's embedded font with correct metrics (engine
  0.106.0), plus a bounded width guard for runs whose font hasn't loaded yet.

### Changed
- **Editor — smoother editing in continuous view.** Editing, moving or reordering
  an element now re-renders only the affected page instead of re-rasterising every
  visible page.

### Added
- **Editor — header/footer parity in single-page view.** The Word-style header &
  footer zones (and the page controls) now work in single-page view too, matching
  the continuous view.

## [1.13.0] - 2026-06-27

### Fixed
- **Editor — text no longer hidden behind background images.** Page layers now
  load in the correct stacking order, so text on slides/decks is visible and
  editable instead of being covered by a full-page background.
- **Editor — bring forward / send backward no longer reloads the document.** The
  z-order change is applied live without re-rasterising the whole document, so
  the current selection and in-progress edits are preserved (no flash, no lost
  work).
- **Editor — Word-style margin rulers no longer blank the page.** Dragging a
  margin guide updates the content area only; margins are saved with the document
  (editor metadata) and never crop the page.
- **Faithful text extraction (engine 0.105.0).** Subset fonts that repack glyphs
  onto punctuation codes via `/Encoding`+`/Differences` (common in administrative
  forms, e.g. CERFA) no longer garble accented words and numbers — e.g. "parents"
  and "2016" instead of "&are%ts" and "2!!".

### Added
- **Editor — Word-style editable header & footer zones.** Place text *and images*
  directly in visible header/footer bands on the page, with a contextual toolbar
  (insert image, page-number/date/title tokens, alignment, font and colour). A
  different first page and different odd/even pages are supported, and the
  definition travels with the PDF.
- **Editor — insert blank pages in multiple formats.** Add a page in A4, A3,
  Letter, Legal or a custom size, in portrait or landscape, from a Word-style
  "Add page" menu.

### Changed
- **Editor — real loading progress.** Opening a document now shows a progress bar
  synced to the actual load milestones with a page-flip animation, replacing the
  indeterminate spinner.

## [1.12.0] - 2026-06-23

### Added
- **Long-term signature validation (PAdES-B-LT)** — extend a digital signature
  with embedded revocation data (OCSP/CRL) so it stays verifiable for years,
  even after the signing certificate expires (builds on the B-T timestamping
  added in 1.11.0).
- **Editor — native layers (OCG)**: show and toggle a PDF's optional-content
  layers, with a dedicated annotations panel and a document-language badge.
- **Document library — organize pages**: reorder, rotate and delete the pages of
  a stored document from a visual grid, without opening the editor.
- **Document library — export to 12 formats and PDF→PDF transforms**: convert or
  transform a stored document in place (Office, OpenDocument, image, Markdown,
  CSV, EPUB, HTML, RTF and text).

## [1.11.0] - 2026-06-23

### Added
- **Export to Markdown, CSV and EPUB** — available from the editor and the
  document library, alongside the existing Office (DOCX/XLSX/PPTX/ODT/ODP) and
  image (PNG/JPEG/WebP) outputs.
- **Ten new conversion tools** — PDF → ODS, ODP, HTML, RTF, text, Markdown, CSV
  and EPUB, plus CSV → PDF and Markdown → PDF, each with its own guide page.
- **Editor — table-of-contents editing**: read, add, rename, reorder and remove
  outline entries (bookmarks), written back into the PDF.
- **Editor — automatic PII redaction**: detect and truly remove personal data
  (emails, phone numbers, etc.) from the page, not just mask it.
- **Editor — page resizing** and **new annotation types**.
- **Document library — automatic conversion on import**: images and RTF files
  are converted to PDF as they are added, and a one-click **OCR** action makes
  scanned documents searchable.
- **Image watermarks** — stamp a logo or picture across the pages (not just
  text), from both the watermark tool and the editor.
- **Timestamped digital signatures (PAdES-B-T)** — add an eIDAS advanced
  electronic signature sealed with a trusted RFC 3161 timestamp (FreeTSA),
  proving when a document was signed.
- **List-box form fields** — create multi-choice list boxes when building
  interactive PDF forms, alongside text fields, checkboxes, radios and dropdowns.
- **Editor — rulers and draggable margin guides** (Word-style) in single-page
  view.

### Changed
- **Faithful document conversion, powered by gigapdf-lib 0.71.1.** Office imports
  (DOCX/XLSX/PPTX/ODT/ODS/ODP) preserve images, hyperlinks, styles, spreadsheet
  formulas and tables; the HTML→PDF renderer covers full CSS; image handling
  adds WebP, AVIF, SVG and GIF; and text is laid out with OpenType shaping for
  correct glyphs and spacing.

## [1.10.0] - 2026-06-21

### Added
- **Element transparency** — set the opacity of any shape or image; it is baked
  into the PDF (no quality loss).
- **Stacking order is saved** — bring to front / send to back is now written into
  the PDF itself, so the order is kept when the file is reopened anywhere.

### Changed
- **Live shape styling** — editing a vector shape's fill, stroke, width or dash
  now updates instantly on the page (WYSIWYG); shapes are rendered as real
  editable objects instead of a flat picture, so there is no stale preview.
- Powered by gigapdf-lib 0.58.1 (in-place opacity via ExtGState, native z-order
  that preserves each element's appearance, and per-element raster exclusion).

## [1.9.0] - 2026-06-21

### Added
- **Edit every element of a PDF — not just text.** Images and vector shapes
  imported from the original PDF can now be selected, moved, resized, deleted
  and duplicated directly on the page. Edits are applied **in place** (lossless)
  — no re-compression of images, no re-drawing of shapes.
- **Change vector shape styles** — fill colour, stroke colour, stroke width and
  dash pattern of a shape can be edited from the properties panel and are baked
  back into the PDF.
- **Layers** — organise page elements into named layers: create, rename,
  reorder, assign elements, and lock or hide a whole layer. Layers and their
  membership now **persist across sessions** (saved per document).
- **Stacking order** — bring an element to front / send to back (toolbar +
  Ctrl/Cmd+] and Ctrl/Cmd+[).

### Changed
- Powered by gigapdf-lib 0.57.0 (in-place affine transform + vector restyle,
  unified element index).

## [1.8.0] - 2026-06-21

### Changed
- **Direct text editing — the editor now renders real, editable text instead of
  a flat image.** Each page is rasterised *without* its text (engine
  `renderPageNoText`); the real text is drawn on top as live, editable text in
  its embedded font and true colour. Editing a text run is now direct and works
  over any background — including gradients and patterns — with no colour mask.
  Non-text content (vector art, gradients/shadings, images) stays pixel-perfect.
- **1:1 text fidelity even with broken embedded fonts.** Embedded subset fonts
  whose character map is missing/corrupt are now repaired server-side (a valid
  `cmap` and the required tables are synthesised from the PDF's encoding /
  `ToUnicode` / CID maps), so the browser always renders the original glyphs.
- **Full editing on every page of the continuous (Word-like) view.** The focused
  page is now a complete editor (create text/shapes, move/resize, retype, delete,
  undo/redo, toolbar) — identical to single-page mode; other pages stay fast,
  read-only previews.

### Fixed
- Text and form fields no longer appear duplicated when opening a document in the
  continuous editor.
- Embedded-font loading no longer floods the server (requests are now throttled
  and have a dedicated rate-limit budget), fixing failed font loads on
  font-heavy documents.

## [1.7.0] - 2026-06-21

### Added
- **Universal merge** — combine any files (PDF, Word, Excel, PowerPoint,
  OpenDocument, images JPG/PNG/GIF/WebP/AVIF, HTML, text, RTF) into a single
  PDF; every file is converted automatically before merging
  (`POST /api/pdf/merge-universal`)
- **Global command palette** (Ctrl/Cmd+K) — jump to any tool or page, or run a
  semantic search across your documents from anywhere in the app
- **Semantic document search** — new `/search` page backed by
  `GET /api/v1/search/semantic`
- **Nine new tools, now 29 in total** — universal merge, image to PDF, PDF to
  image, PDF to PowerPoint, PDF to Excel, RTF to PDF, text to PDF, redact PDF
  and unlock PDF
- **"Features" mega-menu** — lists every tool by category, available on every
  page of the marketing site
- New processing routes `POST /api/pdf/image-to-pdf` and
  `POST /api/pdf/to-image` (returns a ZIP of PNG pages)

### Changed
- Unified header and footer across the whole marketing site

### Fixed
- The semantic search page (`/search`) no longer returns a 404

## [1.6.0] - 2026-06-18

### Added
- New **`/engine`** page (fr + en, statically generated) presenting the in-house
  PDF engine in detail: real content editing, rendering & rasterization, AcroForm
  forms, annotations, RC4/AES encryption + PKCS#7 digital signatures, Type0/CID
  fonts with automatic Google Fonts embedding, a native HTML/CSS→PDF renderer with
  a built-in JavaScript engine, Office conversions (DOCX/XLSX/PPTX/ODT/ODS) and OCR.
- SDK cookbook: the `@qrcommunication/gigapdf-lib` documentation gains task-oriented
  recipes (merge, split, encrypt, sign, annotate, HTML→PDF with fonts, searchable
  OCR, metadata & bookmarks).

### Changed
- **Core PDF processing now runs on the in-house Rust→WebAssembly engine.** Page
  rendering, thumbnails, true redaction, compression, structured-text extraction,
  search, metadata and the PDF↔Office/HTML conversions all go through
  `@qrcommunication/gigapdf-lib` — no third-party PDF/Office/image runtime library.
  The browser canvas renderer loads the engine WASM directly (`load(url)`).
- Product and marketing copy updated to describe the home-made engine; internal
  render/preview identifiers renamed for clarity (`engineRenderPage`,
  `EngineRenderPageOptions`).

### Fixed
- Client bundle build: the engine's Node-only `loadDefault()` (`fs/promises` /
  `url`) is now stubbed out of the **browser** bundle (the browser path uses
  `GigaPdfEngine.load(url)` and never reaches it), unblocking `next build` for the
  embed/editor canvas. The server keeps the real modules (engine stays
  `serverExternalPackages`).

## [1.5.0] - 2026-06-14

### Added
- Export: every output format is now selectable directly from the editor and
  the dashboard — rasterized images (PNG / JPEG / WebP) and Office documents
  (DOCX / XLSX / PPTX / ODT / ODP).
- Mobile app upgraded to **Expo SDK 56** (React Native 0.85).
- Continuous deployment: every push to `main` now auto-deploys to production
  once CI is green (pushes that touch only the mobile app are skipped, since it
  ships via EAS). The README shows live **CI** and **Security Audit** status
  badges.

### Changed
- Runtime modernized to **Node.js 24**, **Redis 8** and **pnpm 10.28**
  (PostgreSQL stays at 17), with a full sweep of dependency major upgrades
  across the toolchain (Vitest 3.2, Fabric 7.4, and the rest).
- Authenticated areas (dashboard, editor, embed) are now explicitly `noindex`
  — defense in depth on top of `robots.txt`.
- OpenAPI version aligned to the product version (1.5.0).

### Fixed
- PDF → image export pipeline unblocked: pages are rasterized with MuPDF
  (fixes HTTP 500 on documents containing images), the pdf.js worker is
  configured for in-thread rendering on the server, export directory
  permissions and the queue / internal-auth / job-status wiring are corrected,
  and "Document not found" on rapid export bursts is resolved.
- Page thumbnails are now generated with MuPDF.

### Security
- All open Dependabot alerts cleared (**76 → 0**): CRITICAL/HIGH transitive
  bumps via `pnpm.overrides`, removal of a stale npm lockfile in `apps/mobile`,
  and Python dependency CVE fixes.

## [1.4.0] - 2026-06-13

### Added
- Public site is now statically generated (SSG): the landing, auth, legal
  and SEO pages prerender per locale (fr + en) with the correct
  `<html lang>` — faster TTFB and fully crawlable HTML. Implemented via
  Next.js multiple root layouts (route groups `(site)` for the localized
  public perimeter, `(app)` for the authenticated app which stays dynamic).
- `/docs`: detailed self-hosting guide (Docker and native — Python venv +
  `pip install -r requirements.txt`, pnpm, system dependencies, Alembic
  migrations, nginx routing) and an API & developers section linking
  Swagger (`/api/docs`), Redoc (`/api/redoc`) and the OpenAPI schema.
- OpenAPI metadata: title, version 1.4.0, AGPL license, contact, grouped
  tags.

### Fixed
- Security: PDF hyperlinks in the editor now open only `http(s)` URLs with
  `noopener,noreferrer` (blocks `javascript:`/`data:` URI XSS).
- Security: the embed page validates the postMessage origin against the
  embedding parent and targets replies (including the file Blob) to that
  origin instead of `*`.
- SEO 404s for unknown/cross-locale tool & solution slugs are now native
  HTTP 404 (static `dynamicParams = false`), replacing the proxy rewrite.
- GitHub URLs corrected to `QrCommunication/gigapdf` across the public site.

## [1.3.0] - 2026-06-13

### Added

**Public site**
- English version of the public pages with locale-prefix routing —
  French URLs are unchanged (default locale, no prefix), English lives
  under `/en/*`, with per-page canonical URLs and valid
  `fr`/`en`/`x-default` hreflang alternates. Dashboard, editor and
  embed keep their cookie-based locale and stay unprefixed.
- 32 programmatic SEO pages, each written in both French and English
  with localized slugs (e.g. `/tools/editer-pdf` ↔
  `/en/tools/edit-pdf`): 20 tool guides, 10 profession pages and the
  2 hub pages, with JSON-LD structured data (SoftwareApplication,
  HowTo, FAQPage, BreadcrumbList). The sitemap now lists both locales
  (~73 URLs).
- Landing page redesign — "print-shop editorial" direction: crop
  marks, fixed scroll ruler, numbered sections, asymmetric hero with a
  pure-CSS editor mockup, and an animated bento grid
  (reduced-motion safe).

**Editor**
- Professional canvas navigation: native scrolling when zoomed (fixes
  the "cannot move around the page once zoomed in" lock-up),
  Ctrl+wheel zoom anchored at the cursor, presets from 50% to 400%,
  Fit page / Fit width, Ctrl+0 / Ctrl+1 shortcuts, and panning with
  Space-hold or middle-click.
- Professional form designer: multiline text, date fields, radio
  groups and dropdowns with editable options; rich field properties
  (unique-name validation, tooltip, required, read-only, defaults,
  max length, font size, alignment); Design / Fill modes with
  highlighting of the document's existing fields; flattening after
  filling; field list with tab-order reordering; 4 px edge snapping.
  The server-side bake honors required, defaults, maxLength, password,
  fontSize, alignment and tooltip.

### Changed
- Honest pricing: every feature ships on every plan, free included —
  plans differ by volumes (storage, documents, API calls, team
  members), branding and support. The fake "advanced editing"
  differentiator is gone.

### Fixed
- **Google OAuth: every sign-up failed** with `unable_to_create_user`.
  better-auth declared the additional field `is_admin` (snake_case)
  while the Prisma client field is `isAdmin`, so each
  `prisma.user.create()` triggered by a Google sign-up threw a
  validation error.
- Plan quotas: the three plan sources of truth (seed script, quota
  service, ORM defaults) are now aligned; enterprise "unlimited" is
  consistently encoded as `-1`; two `-1` quota comparisons that were
  always true / always false are fixed; the free plan's document-limit
  default is now 100 (was 1000).
- Removed hreflang alternates that pointed to 404 URLs.

### Notes for self-hosters
- **Database migration required** after updating:
  ```bash
  source venv/bin/activate
  alembic upgrade head
  ```
  v1.3.0 ships migration `018_free_doc_limit`, a data migration that
  resets free-plan quota rows created with the stale 1000
  document-limit default back to 100 (custom limits set by an admin
  are left untouched). Verify with `alembic current` that
  `018_free_doc_limit` is applied.
- The public site now serves English pages under `/en/*`. The
  reference nginx config routes everything outside `/api/*` to
  Next.js, so no change is needed there — but if you maintain a custom
  path allow-list in front of the web app, make sure `/en/*` reaches
  Next.js.

## [1.2.0] - 2026-06-13

### Added

**Document management**
- Trash: deleting a document now soft-deletes it. New `/trash` page to
  restore or permanently delete documents; trashed documents are purged
  automatically after 30 days (Celery task).
- Tags on documents (max 20, normalized lowercase): chips in the list
  views, tag filter, autocomplete from your existing tags, and a
  manage-tags dialog.
- Full-text search across document names **and** document content
  (PostgreSQL generated `tsvector` + GIN index).
- Real document thumbnails: page 1 is rendered at upload and refreshed
  after editing (`POST /api/v1/storage/documents/{id}/thumbnail`).
- Document duplication ("name (copie)", "(copie 2)", …).
- Folder renaming (`PATCH /api/v1/storage/folders/{id}`).
- Parallel uploads (pool of 3 concurrent uploads).
- Wider import formats: PDF plus Word (`.doc`/`.docx`), Excel
  (`.xls`/`.xlsx`), PowerPoint (`.ppt`/`.pptx`) and OpenDocument
  (`.odt`/`.ods`/`.odp`) — converted to PDF on import.
- Activity history on the document detail page.

**Editor**
- Real-time collaboration is now effective: element changes made by other
  participants appear live on the canvas (server-side WebSocket relay of
  `element:create` / `element:update` / `element:delete`, applied to the
  Fabric canvas).
- Layers panel wired to the scene graph: per-element visibility and
  locking.
- Multi-selection editing: opacity, colors and alignment applied to every
  selected element at once.
- PDF compression with the achieved ratio displayed before applying it to
  the document.
- OCR "searchable PDF": adds an invisible text layer to image-only pages
  so scanned documents become selectable and searchable.
- Digital signature (PKCS#7) with a P12/PFX certificate — the certificate
  and its passphrase are processed in memory only, never stored.
- Export to ODT and ODP, in addition to DOCX, XLSX and PPTX.

**Backend**
- `POST /api/v1/logs`: rate-limited ingestion endpoint for frontend logs.

### Fixed
- **Alembic `migrations/env.py`: migrations were silently rolled back**
  on every database where the `alembic_version` table already existed.
  An implicit transaction opened by the version-table check was never
  committed, so `alembic upgrade head` exited 0 and logged
  "Running upgrade …" while applying **no** schema change. Self-hosters
  should run `alembic upgrade head` again after updating and verify with
  `alembic current` that the latest revision (`017_ged_features`) is
  applied.

### Changed
- The seven legacy FastAPI PDF-manipulation routers (bookmarks, forms,
  history, layers, modify, pages, security — 29 endpoints) are now
  flagged as deprecated in OpenAPI. They are superseded by the TypeScript
  pdf-engine routes (`/api/pdf/*`) and scheduled for removal.
- Removed the unimplemented annotation and text endpoints that only
  returned HTTP 501.

### Notes for self-hosters
- **Database migration required** after updating:
  ```bash
  source venv/bin/activate
  alembic upgrade head
  ```
  v1.2.0 ships migration `017_ged_features` (full-text search columns and
  trash index on `stored_documents`). Because of the `env.py` bug fixed in
  this release, double-check with `alembic current` that the revision is
  really applied.

## [1.1.1] - 2026-06-12

### Fixed
- nginx reference config: `/api/` now defaults to Next.js, with FastAPI
  scoped to its real prefix `/api/v1/` (+ `/api/docs`, `/api/redoc`).
  The previous allow-list routing sent every non-enumerated Next.js API
  route to FastAPI, returning 404 in production for `/api/office/*`
  (Office conversion), `/api/health`, `/api/fonts/google` and
  `/api/v1/embed/validate-key` (embed widget). New Next.js API routes now
  work without touching nginx.

## [1.1.0] - 2026-06-12

### Added
- Automatic identification of the PDF's fonts with on-demand Google Fonts
  download through a server-side proxy (`GET /api/fonts/google`). Lookups
  are cached in the database (`font_cache`) and in the browser (IndexedDB);
  no client request ever reaches Google — GDPR-friendly.
- Server-side bake integration: a font downloaded from Google Fonts is
  embedded in the final PDF, so the saved document renders identically
  everywhere.
- Real text formatting in the editor: bold, italic, underline and text
  alignment.
- Watermark "Apply to document" option (whole document, not just the
  current page).
- Share button in the editor toolbar.
- Document detail page: preview, metadata, and version history with
  one-click restore.
- New text elements adopt the document's dominant font.
- Global toast notification system.

### Fixed
- `Dockerfile.web` / `Dockerfile.admin`: Debian (bookworm) base image with
  the complete PDF system dependencies (LibreOffice, fontforge,
  tesseract-ocr fra+eng, Playwright Chromium), correct `public/` path for
  the standalone monorepo output, and workspace-aware install.
- Folder deletion now wired in the documents list view.
- Missing i18n keys.

### Changed
- `docker-compose.yml`: `env_file` is now set on every application service
  (api, celery-worker, celery-beat, web, admin), so the root `.env` is
  passed in full.

## [1.0.0-oss] — 2026-04-26

### Added
- `LICENSE` (GNU AGPL-3.0-or-later) — the project is now officially
  open source. The previous README announced "MIT" but no LICENSE
  was published, leaving the code in a "all rights reserved" state.
- `TRADEMARK.md` — strict trademark policy: forks with code modifications
  must rebrand entirely. Hosting an unmodified copy is allowed with
  disclaimer. Logo CC-BY-ND 4.0.
- `SECURITY.md` — vulnerability reporting via GitHub Security Advisories
  or contact@qrcommunication.com, with response SLAs per severity.
- `CODE_OF_CONDUCT.md` — Contributor Covenant 2.1.
- `.github/workflows/dco.yml` — DCO check on every PR. All commits must
  be signed off (`git commit -s`).
- `.github/ISSUE_TEMPLATE/` — bug, feature, and security templates.
  Blank issues disabled.
- `.github/PULL_REQUEST_TEMPLATE.md` — PR checklist with DCO reminder.
- `branding/` folder — 4 SVG logo variants under CC-BY-ND 4.0.
- 4 separate legal pages: `/legal-notice`, `/privacy`, `/terms`,
  `/cookies`. Personal email replaced by `contact@qrcommunication.com`.
- `apps/web/src/lib/env.ts` — Zod-validated public legal env vars.
  Production refuses to start without them.

### Changed
- `README.md` — full rewrite: AGPLv3 + trademark badges, new pitch,
  3 differentiators, Cloud vs Self-hosted comparison, License &
  Trademark section, About QR Communication.
- `CONTRIBUTING.md` — repo URL updated (ronylicha → QrCommunication),
  DCO sign-off section added, license clause added.
- All 17 `package.json` files declare `"license": "AGPL-3.0-or-later"`
  per SPDX.
- Hardcoded VPS IP (`51.159.105.179`) removed from deploy scripts and
  docs. `deploy/redeploy.sh` and `deploy/push-deploy.sh` now require
  `GIGAPDF_VPS_HOST` / `DEPLOY_HOST` and fail-fast if missing.
- Hardcoded personal email (`rony@ronylicha.net`) removed from privacy
  and terms pages. Now sourced from `env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`.

### Notes for self-hosters
- You **must** configure `NEXT_PUBLIC_LEGAL_*` env vars in
  `apps/web/.env.local` to comply with French LCEN. The app refuses
  to start in production without them. See `apps/web/.env.example`.
- For deploy scripts: `export GIGAPDF_VPS_HOST=your.host.example.com`
  before running `deploy/redeploy.sh`.

### Links
- AGPLv3 text: https://www.gnu.org/licenses/agpl-3.0.txt
- Trademark policy: [TRADEMARK.md](TRADEMARK.md)
- Logo assets: [branding/](branding/)
