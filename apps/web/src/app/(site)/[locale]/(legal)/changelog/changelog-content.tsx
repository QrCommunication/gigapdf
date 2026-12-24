"use client";

import { useTranslations } from "next-intl";
import { History, Sparkles, Bug, Wrench, Zap, Package, Shield, Globe } from "lucide-react";

interface ChangelogEntry {
  version: string;
  date: string;
  type: "major" | "minor" | "patch";
  changes: {
    type: "feature" | "fix" | "improvement" | "security";
    description: string;
  }[];
}

const changelog: ChangelogEntry[] = [
  {
    version: "1.28.231",
    date: "2026-12-24",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "A converted document now tells you which characters were lost because no font covers them, instead of producing a PDF with holes.",
      },
      {
        type: "feature",
        description:
          "The export menu now lets you choose between a fixed layout and flowing text for Word, OpenDocument and PowerPoint exports, and HTML conversion can shrink content that is too wide to fit the page.",
      },
      {
        type: "fix",
        description:
          "An already-signed PDF can be signed again, including with a timestamp (PAdES-B-T/LTV): the second signature is an incremental update and both stay valid.",
      },
      {
        type: "improvement",
        description:
          "Library 0.127.44: much better fidelity for Office and right-to-left documents, Japanese, Chinese, Korean and Arabic text is no longer lost to missing glyphs, and a tagged PDF keeps its structure through page operations.",
      },
    ],
  },
  {
    version: "1.28.230",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Library 0.127.32: RTF converts from raw bytes so a binary payload survives, malformed JBIG2/LZW/Office input returns an error instead of aborting the engine, the reconstruction keeps more of the source's words, and a Japanese, Chinese, Korean or Arabic document no longer loses its words to a missing glyph.",
      },
    ],
  },
  {
    version: "1.28.229",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Library 0.127.30, now in the editor too: the canvas package was pinned to an old engine while the conversions moved on. OCR reads full-width blocks and figure lines, linearization no longer traps, and RTF keeps its right-to-left flow, comments and binary payloads.",
      },
    ],
  },
  {
    version: "1.28.228",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "The save options the engine never implemented are gone: asking for garbage collection returned exactly the bytes of a default save. An unimplemented option is now rejected instead of being silently ignored.",
      },
      {
        type: "fix",
        description:
          "A PDF that cannot be linearized now answers 422 instead of a server error, and a failed watermark compression is no longer swallowed silently.",
      },
      {
        type: "fix",
        description:
          "RTF bytes are no longer decoded as UTF-8 before reaching the engine: a binary \\binN payload used to be corrupted and shifted every offset after it.",
      },
      {
        type: "improvement",
        description:
          "Adding a text or image watermark now serialises the document once instead of twice, which also removes a silent fallback to the uncompressed file.",
      },
    ],
  },
  {
    version: "1.28.227",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "The anonymous rate limits are now exact whatever the number of workers: the counter lives in PostgreSQL instead of in each process, so the budget no longer multiplies during a Redis outage.",
      },
      {
        type: "improvement",
        description:
          "Search now folds the letters that are not diacritic variants (þ→th, ð→d, ə→e, the Greek variant letterforms and the archaic Cyrillic ones), so searching the plain form finds them.",
      },
      {
        type: "fix",
        description:
          "A rotated page is now read twice when the recognizer reports no confidence, and the better frame is kept: an upside-down page used to be kept as read.",
      },
    ],
  },
  {
    version: "1.28.226",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A page read sideways is now recognised: the second pass triggers on the volume of text read, not only on the recognizer's confidence.",
      },
      {
        type: "fix",
        description:
          "Making a scan editable now works on rotated pages too, and still refuses to damage a page it cannot replace cleanly.",
      },
      {
        type: "security",
        description:
          "The public-link rate limit is kept when Redis is unreachable, instead of silently disappearing.",
      },
      {
        type: "improvement",
        description:
          "Search folds far more accents and ligatures, and its index is now rebuilt online — the table is never left without an index.",
      },
    ],
  },
  {
    version: "1.28.225",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Library 0.127.29: spreadsheets keep every character when they are rendered, OCR routes to the recognizer that can actually read the page, a protected PDF opens in every reader again, re-signing no longer corrupts the file, rotated text is editable in ODT and ODP, and an RTF keeps its header, footer and the space between right-to-left words.",
      },
    ],
  },
  {
    version: "1.28.224",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "On a rotated page, the searchable text layer is now placed on the page as you see it instead of beside it.",
      },
      {
        type: "fix",
        description:
          "Making a scan editable no longer damages it: a line that cannot be replaced cleanly keeps its scanned pixels instead of leaving ink residue, a grey halo or text painted over a stamp.",
      },
    ],
  },
  {
    version: "1.28.223",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "Public share links are now rate-limited: the anonymous endpoints had no limit at all, and every download re-reads storage and decrypts server-side.",
      },
      {
        type: "fix",
        description:
          "Documents shared with your organisation now appear and open, search ignores accents, semantic search no longer returns unrelated blocks, and the object-stream option now writes object streams.",
      },
    ],
  },
  {
    version: "1.28.222",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Compressing a PDF now actually compresses it: the default level gained nothing on most documents, and now writes object streams in one pass (up to 15 % smaller, with no visible change).",
      },
      {
        type: "fix",
        description:
          "Signing a document that is already signed no longer produces a corrupted file: the application now refuses and tells you who already signed.",
      },
    ],
  },
  {
    version: "1.28.221",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "Sharing and the trash no longer leak what they should hide: the version history of a trashed document, the details of an invitation held by a third party, and the existence of a revoked link are no longer readable by anyone who should not see them.",
      },
      {
        type: "fix",
        description:
          "A public link now works on every kind of import, not only PDFs, and an invitation no longer fails when the e-mail address differs in case.",
      },
    ],
  },
  {
    version: "1.28.220",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "An invalid or expired confirmation link is now reported as such instead of being announced as a successful verification.",
      },
    ],
  },
  {
    version: "1.28.219",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "The e-mail confirmation link now opens a page that tells you your address is verified, instead of dropping you on the home page. An invalid or expired link says so and offers a new one.",
      },
    ],
  },
  {
    version: "1.28.218",
    date: "2026-12-23",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Signing up no longer leaves you stuck when the confirmation e-mail cannot be sent: the activation link is kept, and the page tells you what really happened instead of promising a message that never arrives.",
      },
    ],
  },
  {
    version: "1.28.217",
    date: "2026-12-23",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Converting a PDF to Word, PowerPoint, ODT or ODP now keeps the page exactly as it was: same pages, same positions, with editable text. On the reference files, 96 to 100 % of the words land where the source put them, against 3 to 89 % before.",
      },
      {
        type: "fix",
        description:
          "A right-to-left page converted to ODT no longer mirrors its text when you copy it.",
      },
    ],
  },
  {
    version: "1.28.216",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Opening a page is dramatically faster on documents with images: the engine no longer decodes and re-encodes pictures it does not need (263 s down to 4 s on a 14-page reference deck).",
      },
    ],
  },
  {
    version: "1.28.215",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "The page you are looking at is now rendered in a background thread too: changing page or zooming no longer freezes the interface, and the rendering is pixel-identical.",
      },
    ],
  },
  {
    version: "1.28.214",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Page backgrounds are now rendered in a background thread: scrolling a document rich in images no longer freezes the interface, and the rendering is pixel-identical.",
      },
    ],
  },
  {
    version: "1.28.213",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Pages still loading are now fetched three at a time instead of one after another, so a long document finishes loading several times faster.",
      },
    ],
  },
  {
    version: "1.28.212",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Opening a multi-page PDF no longer analyses every page on every request: structural grouping is now scoped to the pages being returned, so a 14-page deck opens in about a second instead of ten, and loading further pages no longer blocks the rest of the application.",
      },
    ],
  },
  {
    version: "1.28.211",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Making a scan editable now covers the lines the recognizer merged: the replacement text is placed in the tallest line of the box and only that line is erased, so the rest of the page keeps its pixels. On the reference form this takes editable text from 43 to 102 of 151 words.",
      },
    ],
  },
  {
    version: "1.28.210",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Signing up with an address that already exists is now refused by the server, with a message telling you which sign-in method to use, instead of leaving you waiting for a verification e-mail that is never sent.",
      },
      {
        type: "fix",
        description:
          "Signing in with Google on an address that already has a password is refused instead of silently linking the two accounts.",
      },
    ],
  },
  {
    version: "1.28.209",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "The sign-up and sign-in forms now check whether an address is already registered before submitting, and say which method to use.",
      },
    ],
  },
  {
    version: "1.28.208",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Signing up with an address that already exists (through Google or with a password) is now refused with a clear message telling you which sign-in method to use, instead of leaving you waiting for a verification e-mail that is never sent.",
      },
      {
        type: "improvement",
        description:
          "A converted document no longer stores the same picture several times: a presentation exported to Word is 31 % smaller.",
      },
    ],
  },
  {
    version: "1.28.207",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A number inside a right-to-left document keeps its digit order when converted: a form number such as 0101 no longer comes back as 1010.",
      },
    ],
  },
  {
    version: "1.28.206",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Internal library update: removes an unreachable fallback added in the previous build.",
      },
    ],
  },
  {
    version: "1.28.205",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "When OCR cannot make some lines editable without damaging the page, the editor now says so instead of presenting the result as complete.",
      },
    ],
  },
  {
    version: "1.28.204",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Internal library update: a table whose grid cannot be reconstructed no longer drops the text it covers.",
      },
    ],
  },
  {
    version: "1.28.203",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editable OCR keeps a scanned form whole: a line the recognizer merged with the one below it is no longer erased and redrawn oversized. The whole form — labels, checkboxes and handwritten values — now comes back intact.",
      },
    ],
  },
  {
    version: "1.28.202",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editable OCR no longer damages a scanned form: a line the recognizer merged with the one below it used to be erased and redrawn two to four times too tall, over the neighbouring content. Such a line now keeps its original pixels.",
      },
    ],
  },
  {
    version: "1.28.201",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "A scanned document opens much faster: its images are no longer carried inside the document data (15.9 MB less on a 13-page scan) and are fetched only when an image is actually moved or resized.",
      },
    ],
  },
  {
    version: "1.28.200",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "A scanned document opens faster: the editor no longer decodes every embedded image just to draw an invisible selection target. The pixels are only loaded when an image is actually moved or resized.",
      },
    ],
  },
  {
    version: "1.28.199",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Excel and OpenDocument spreadsheet exports are valid against their official schemas again, so Word, Excel and LibreOffice open them without a repair prompt.",
      },
    ],
  },
  {
    version: "1.28.198",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Deleting a text line that is split into several positioned fragments now removes all of them: the leftovers no longer stay on the page and make the text look like it only moved.",
      },
    ],
  },
  {
    version: "1.28.197",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A filled form is no longer blank: the values typed into a PDF form are now read from the field's own appearance and shown in the editor and in every export.",
      },
      {
        type: "fix",
        description:
          "A font with a very large character set no longer renders as empty boxes, and accented or Hebrew text written as UTF-8 is no longer garbled.",
      },
    ],
  },
  {
    version: "1.28.196",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A right-to-left document that stores its runs in reading order is no longer mirrored: the reference payslip goes from 51.7 % to 98 % fidelity.",
      },
    ],
  },
  {
    version: "1.28.195",
    date: "2026-12-22",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A converted document keeps its line breaks: a Times or Courier file is now measured with a metric-compatible face instead of the sans fallback (a 20-page slice of the reference book goes from 29 pages to 26).",
      },
    ],
  },
  {
    version: "1.28.194",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A converted Word document keeps its line spacing: a 359-page book converted and back produced 562 pages, now 523.",
      },
    ],
  },
  {
    version: "1.28.193",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A converted document keeps its page density: a 359-page book converted to Word and back produced 701 pages, now 562.",
      },
    ],
  },
  {
    version: "1.28.192",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A converted Word document no longer stacks a footer on every page, and its anchored images land at their original position instead of one margin too low.",
      },
    ],
  },
  {
    version: "1.28.191",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A converted document no longer doubles its page count: a 359-page book converted to Word and back produced 701 pages, now 610.",
      },
    ],
  },
  {
    version: "1.28.190",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Right-to-left documents keep their reading order: a Hebrew or Arabic file no longer reads back mirrored after a conversion. Word fidelity on the reference form rises from 19.8 % to 93.8 %.",
      },
    ],
  },
  {
    version: "1.28.189",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Converted documents no longer garble their text: a PDF → PowerPoint → PDF round trip used to paint the wrong letters and drop every accent. Word fidelity on the reference deck rises from 22.1 % to 97.2 %.",
      },
    ],
  },
  {
    version: "1.28.188",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Converted documents keep their word spaces: text extracted from an Office → PDF conversion is no longer glued together (copy/paste, search and accessibility work again).",
      },
    ],
  },
  {
    version: "1.28.187",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "A document the engine cannot finish converting now returns a clear error instead of a generic server failure.",
      },
    ],
  },
  {
    version: "1.28.186",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Library update: legacy Excel (.xls) workbooks whose formulas reference the last sheet row now import instead of failing the conversion.",
      },
    ],
  },
  {
    version: "1.28.185",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Very large scanned documents (above 100 MB) now open without downloading the whole PDF: each page is rendered by the server, and the file is only fetched when you first save.",
      },
    ],
  },
  {
    version: "1.28.184",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Opening a large scanned document now shows the download stage over the page (received / total MB) and an explicit error if the download fails, instead of a blank canvas with no explanation.",
      },
    ],
  },
  {
    version: "1.28.183",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editing a line on a scanned page now replaces the whole scanned block: the mask is extended to the real ink around the OCR boxes, so the original glyphs no longer remain visible next to the new text.",
      },
    ],
  },
  {
    version: "1.28.182",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Deleting or moving an image, a shape or a scanned line now updates the canvas immediately: the original area is masked and the moved element stays visible where you put it (it used to look like the element had only moved, even though the export was correct).",
      },
    ],
  },
  {
    version: "1.28.181",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed OpenDocument lengths no longer crash direct-PDF conversion. Non-finite and overflowing lengths now retain finite paragraph, font, column and border defaults.",
      },
    ],
  },
  {
    version: "1.28.180",
    date: "2026-12-21",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed Word measurements no longer crash direct-PDF conversion. Non-finite TWIP values now retain finite page, paragraph, tab and table defaults.",
      },
    ],
  },
  {
    version: "1.28.179",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed Office geometry no longer drops PowerPoint content. Non-finite EMU positions, extents and rotations now use finite fallbacks while valid shape frames and rotations remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.178",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed PowerPoint paragraph properties no longer displace or drop text. Non-finite indents, spacing and line heights now retain inherited shape/layout/master properties and finite geometry in editable and direct-PDF conversion.",
      },
    ],
  },
  {
    version: "1.28.177",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed PowerPoint spacing, kerning and autofit no longer collapse text. Non-finite values now retain inherited spacing/kerning and finite size/baseline geometry in editable and direct-PDF conversion.",
      },
    ],
  },
  {
    version: "1.28.176",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed PowerPoint font sizes no longer poison conversion geometry. Non-finite run-size overrides now retain inherited font sizes and finite baseline/autofit geometry in editable and direct-PDF conversion.",
      },
    ],
  },
  {
    version: "1.28.175",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Model-to-HTML and model-to-PDF conversion now preserves exact baseline offsets, while HTML-to-model import retains point and percentage vertical-align values through editable round-trips.",
      },
    ],
  },
  {
    version: "1.28.174",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "OpenDocument text and presentations now preserve exact numeric baseline positions through ODT/ODP export and editable re-import, without shrinking the authored glyphs or falling back to categorical offsets.",
      },
    ],
  },
  {
    version: "1.28.173",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint baseline percentages now survive as exact baseline_shift_pt values through inherited sizes, autofit and PPTX/DOCX round-trips, with matching direct-PDF displacement.",
      },
    ],
  },
  {
    version: "1.28.172",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint kerning thresholds now survive editable-model and PPTX/DOCX round-trips as kern_min_pt, including inherited run, paragraph and shape defaults.",
      },
    ],
  },
  {
    version: "1.28.171",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint double strike now renders as two actual vector rules in direct PDF output instead of a single-line fallback. HTML double line-through declarations are also supported and recovered as dstrike.",
      },
    ],
  },
  {
    version: "1.28.170",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint double strike now survives editable-model and PPTX/DOCX round-trips as dstrike with a single-strike fallback. Direct PDF output retains its existing single-line visual fallback.",
      },
    ],
  },
  {
    version: "1.28.169",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint shape-level default character properties now survive editable and direct-PDF conversion. The shape, paragraph and run cascade preserves field-level overrides, theme colours, highlights and typefaces.",
      },
    ],
  },
  {
    version: "1.28.168",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint paragraph default character properties now survive editable and direct-PDF conversion. Runs inherit defRPr formatting with field-level overrides, and runs without rPr no longer reuse stale formatting from previous runs.",
      },
    ],
  },
  {
    version: "1.28.167",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Sparse PowerPoint layout overrides no longer erase master paragraph formatting. Layout, master and master text-style properties now merge field by field, including self-closing level entries, in editable and direct-PDF conversion.",
      },
    ],
  },
  {
    version: "1.28.166",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint placeholders now inherit paragraph alignment, indentation, spacing, line-height and right-to-left direction from slide layouts and masters in editable and direct-PDF conversion. Direct and shape-level declarations remain authoritative.",
      },
    ],
  },
  {
    version: "1.28.165",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint shape-level list styles now preserve paragraph alignment, indentation, spacing, line-height and right-to-left direction in editable and direct-PDF conversion. Direct paragraph properties override only the fields they declare.",
      },
    ],
  },
  {
    version: "1.28.164",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint right paragraph indentation now survives both editable-model import and direct PDF conversion. The authored marR value is retained instead of being reset to zero.",
      },
    ],
  },
  {
    version: "1.28.163",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Direct PowerPoint PDF conversion now preserves paragraph alignment, indentation, spacing, line-height and right-to-left direction. Authored indents and bullet-marker indents are combined to match the editable document model.",
      },
    ],
  },
  {
    version: "1.28.162",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint ordered lists now preserve their starting number in the editable model and direct PDF output, including decimal, alphabetic and Roman numbering, inherited starts and explicit restarts.",
      },
    ],
  },
  {
    version: "1.28.161",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint shape-level list styles now override inherited layout and master bullets in both editable and direct-PDF conversion. Explicit paragraph settings and no-bullet declarations remain authoritative.",
      },
    ],
  },
  {
    version: "1.28.160",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Direct PowerPoint PDF conversion now places placeholders at their inherited layout or master position and size when the slide has no explicit transform. Editable-model and direct-rendered geometry now agree.",
      },
    ],
  },
  {
    version: "1.28.159",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint bullets inherited from slide layouts and masters now survive conversion across all nine levels. Custom markers and continuous numbering appear in both the editable model and direct PDF output, while explicit no-bullet paragraphs stay plain.",
      },
    ],
  },
  {
    version: "1.28.158",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "Development tooling now uses Vite 8.3.7 with the patched resolver, closing remote code execution when a Vite server is exposed to the network. Node 20.19 or newer is required.",
      },
      {
        type: "security",
        description:
          "Patched semver and mobile SVG selector dependencies remove denial-of-service and CSS-injection risks. Both dependency audits now report zero vulnerabilities.",
      },
    ],
  },
  {
    version: "1.28.157",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint presentations now retain fonts embedded as EOT with XOR obfuscation or MicroType Express compression. Original regular, bold and italic glyphs render offline instead of falling back to a substitute font.",
      },
      {
        type: "security",
        description:
          "Malformed embedded-font containers fail closed, and decoded run-length expansion is capped at 256 MiB to protect conversion workers.",
      },
    ],
  },
  {
    version: "1.28.156",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PDF to PowerPoint conversion now carries the document's embedded font programs through model and PDF round-trips, preserving original glyphs and metrics offline.",
      },
      {
        type: "fix",
        description:
          "Large titles reconstructed from PDFs keep their authored line breaks after font restoration. Smaller labels and body paragraphs retain normal PowerPoint wrapping.",
      },
    ],
  },
  {
    version: "1.28.155",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PowerPoint gradients defined only by an angle now retain their full colour range across the source shape. Explicit gradient axes and all other conversion behaviour remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.154",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PDF to PowerPoint round-trips now preserve source paint order. Full-slide backgrounds no longer hide later titles, and previously duplicated card labels render once.",
      },
      {
        type: "fix",
        description:
          "Inter case-sensitive punctuation and Material trending arrows now survive text extraction and Office conversion without tofu. Canvas fonts retain legacy private-use glyphs alongside their normalized Unicode aliases.",
      },
    ],
  },
  {
    version: "1.28.153",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "OCR-generated documents now skip unnecessary alternate-text reconstruction. DIETRICH editable image extraction drops from 4.54 seconds to 0.161 seconds on page 1 and completes all 13 pages in 1.095 seconds with identical image data.",
      },
    ],
  },
  {
    version: "1.28.152",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Native OCR now processes the dense 151-line DIETRICH page in 6.66 seconds instead of 177.53 seconds with identical recognition output. Deployments also detect binary-only OCR updates reliably.",
      },
    ],
  },
  {
    version: "1.28.151",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Repeated delete operations can no longer remove neighbouring text after engine indexes shift. The editor queue and PDF engine now deduplicate deletes for the same source element.",
      },
    ],
  },
  {
    version: "1.28.150",
    date: "2026-12-20",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Deleting paragraph and OCR edit sessions no longer restores stale text on the canvas. Source elements are deleted exactly once, OCR masks are removed and neighbouring content stays in place.",
      },
    ],
  },
  {
    version: "1.28.149",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native scatter data labels now preserve Office series-colour legend keys through the same shared renderer as line charts. Point markers, key-free defaults and other chart types remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.148",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native line-chart data labels now preserve Office series-colour legend keys beside their final frames after collision handling. Disabled, omitted and text-free settings remain key-free.",
      },
    ],
  },
  {
    version: "1.28.147",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Native area charts now follow Office's supported centred data-label position, with the above-point fallback for omitted and unsupported values. Line-chart positions, geometry and UI remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.146",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native radar charts now honour Office centred data labels on plotted points. Omitted and unsupported positions retain the existing above-point default, with unchanged geometry and UI.",
      },
    ],
  },
  {
    version: "1.28.145",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native 2D pie charts now preserve Office leader lines from slice rims to outside-end labels, including after collision handling. Disabled, omitted, interior and doughnut labels remain line-free.",
      },
    ],
  },
  {
    version: "1.28.144",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native 2D pie charts now honour Office best-fit, inside-end, outside-end and centred data-label positions. Doughnut labels remain centred in their ring, while existing defaults and chart geometry are preserved.",
      },
    ],
  },
  {
    version: "1.28.143",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Stacked 2D bars and columns now honour Office inside-end, inside-base and centred label positions in both orientations. Existing centred defaults, including outside-end fallback, remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.142",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Unstacked 2D bars and columns now honour Office outside-end, inside-end, inside-base and centred label positions in both orientations. Existing defaults, stacked labels and all other chart types remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.141",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Bubble charts now honour Office data-label positions with radius-aware spacing. Exterior labels clear the actual bubble, centre labels stay centred, and existing default/top placement remains unchanged.",
      },
    ],
  },
  {
    version: "1.28.140",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Scatter charts now honour Office data-label positions above, below, left, right and centred through the same coordinate calculation as line and area charts. Existing default/top placement, markers and axes remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.139",
    date: "2026-12-18",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Line and area charts now honour Office data-label positions above, below, left, right and centred, including per-point overrides. Existing default/top placement and all other chart types remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.138",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Radar charts now render native data labels above series vertices and in front of polygons, with shared Office label composition, separators, number formats and de-collision. Unlabeled charts, polygons and grids remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.137",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Scatter charts now render native data labels above point markers, with shared Office label composition, separators, number formats and de-collision. Unlabeled charts, markers and axes remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.136",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Bubble charts now render native data labels above their bubbles and honour Office showBubbleSize. Values and sizes compose with custom separators and number formats, while unlabeled charts and bubble geometry remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.135",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Individual Office data points can now override their label separator without affecting neighbouring points. Other points retain their series or chart-group separator, and omitted separators keep the existing defaults.",
      },
    ],
  },
  {
    version: "1.28.134",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Series and chart-group data labels now honour custom Office separators with their original whitespace. Omitted separators retain the comma-space default, while point overrides and number formats remain unchanged.",
      },
      {
        type: "fix",
        description:
          "Text blocks now keep the same complete selection on canvas and in Properties. Double-click opens the full paragraph editor directly without a fragment intermediate; Alt+click remains available for deliberate run-level editing.",
      },
    ],
  },
  {
    version: "1.28.133",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native single-axis 2D bars, columns, lines and areas now honour Office inward, outward and crossing value-axis tick marks in both bar orientations. Grids, labels and data remain stable, while hidden, omitted and unsupported contexts keep their previous rendering.",
      },
    ],
  },
  {
    version: "1.28.132",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Category axes now follow Office when majorTickMark is present without a value, drawing outer ticks instead of using the schema's cross default. An omitted element remains tick-free and explicit modes are unchanged.",
      },
    ],
  },
  {
    version: "1.28.131",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native single-axis 2D bars, columns, lines and areas now honour Office inward and axis-crossing category tick marks in both bar orientations. Tick intervals and existing outer, hidden or omitted behavior remain stable.",
      },
    ],
  },
  {
    version: "1.28.130",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native single-axis 2D bars, columns, lines and areas now honour explicit Office outward category tick marks and their intervals. Selected boundaries receive ticks without changing labels or other geometry, while deleted, multi-axis and combination charts retain their previous rendering.",
      },
    ],
  },
  {
    version: "1.28.129",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native single-axis 2D bars, columns, lines and areas now honour Office category-label offsets in both bar orientations. Only label distance changes, preserving value labels and vector geometry, while invalid, multi-axis and combination charts retain the default placement.",
      },
    ],
  },
  {
    version: "1.28.128",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native single-axis 2D bars, columns and lines now honour Office hidden tick labels on value and category axes. Only the labels are suppressed, while axis strokes, titles, grid lines and plotted data remain visible.",
      },
    ],
  },
  {
    version: "1.28.127",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native 2D bars, columns, lines and areas now honour Office category-label intervals. Every Nth label is drawn from the first without changing category slots or vector geometry, while invalid, multi-axis and combination charts retain every label.",
      },
    ],
  },
  {
    version: "1.28.126",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native 2D line and area charts now honour Office major tick intervals as well as bars and columns. Tick generation remains bounded and numerically stable, while invalid, multi-axis and combination charts retain automatic spacing.",
      },
    ],
  },
  {
    version: "1.28.125",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Native single-axis 2D bars, columns and lines now honour deleted Office category axes. Category labels, axis strokes and titles stay hidden without removing value ticks, grid lines or plotted data. Explicitly visible, multi-axis and combination charts remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.124",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Image extraction now resolves alternate texts for every placement in one reconstruction pass bounded to the requested page. The real pitch deck's page 1 extraction improves from 15.6 seconds to 0.86 seconds, while image data, geometry and accessibility text remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.123",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Lazy page hydration now runs through one generation-aware queue for visible pages, automatic retries and manual retries. Only one PDF download and WASM page parse runs at a time, preventing concurrent image-heavy requests from overloading the editor server.",
      },
    ],
  },
  {
    version: "1.28.122",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Native single-axis 2D charts now honour deleted Office value axes. Value tick labels, axis strokes and titles stay hidden without removing grid lines, category labels or plotted data. Explicitly visible, multi-axis and combination charts remain unchanged.",
      },
      {
        type: "fix",
        description:
          "Lazy editor loading now extracts text, images, drawings, annotations and form fields only for the requested pages. Image-heavy documents no longer trigger a hidden full-document analysis that could block the server and exceed the loading timeout.",
      },
    ],
  },
  {
    version: "1.28.121",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Fractional chart intervals now retain exact minimum and maximum grid lines. A tolerance bounded by both step and span prevents floating-point endpoint loss without admitting distant geometry, while automatic unbounded ticks and the UI remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.120",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native 2D bar and column charts now honour Office major tick intervals in both orientations. Tick generation remains bounded and numerically stable at large magnitudes, while invalid, multi-axis and combination charts retain automatic spacing and other chart types remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.119",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native 2D bar and column charts now honour explicit Office value-axis minimum and maximum bounds, including stacked plots and edge clipping. Invalid, multi-axis and combination charts retain automatic scaling, while existing automatic ticks, other chart types and the UI remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.118",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed non-finite chart gap settings now retain their Office defaults. Native 3D bars, stock candles and volume columns match omitted-option geometry instead of producing invalid coordinates or altered widths, while valid charts remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.117",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Document copy, move, delete and drag-to-move now run as non-blocking background batches. Dialogs close immediately while a persistent job center shows item progress, partial failures, completion and cancellation across client-side navigation. Cancellation reaches in-flight requests, and the open Documents list refreshes silently without losing the explorer state. Jobs remain in memory and do not survive a full page reload.",
      },
    ],
  },
  {
    version: "1.28.116",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Documents now supports bulk copying selected files to an existing folder or to a new folder created in the current location. Copies continue after individual failures, with destination ownership and target-folder naming enforced by the server.",
      },
      {
        type: "improvement",
        description:
          "The dashboard upload area is now a direct drop zone for one or more PDFs. Dragged files use the same sequential upload pipeline as the file picker, with an accessible overlay and PDF-only guidance.",
      },
      {
        type: "fix",
        description:
          "Malformed numeric chart caches and SmartArt transforms can no longer leak NaN geometry, while canonical and volume stock charts retain their explicit fallbacks.",
      },
    ],
  },
  {
    version: "1.28.115",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Pie 3D, doughnut and pie-of-pie charts now retain their documented defaults when angles, hole sizes or split options are non-finite. Malformed values no longer create NaN geometry or alter the selected points, while valid charts remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.114",
    date: "2026-12-17",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Malformed 3D chart camera values can no longer turn walls, axes and labels into NaN geometry. Invalid rotations, height or depth percentages and perspective now retain their Office defaults, while valid chart views remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.113",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Vertical and horizontal 3D bar charts now honour their series overlap setting in modern Office files and legacy XLS workbooks. Fully overlapped series share one depth row, negative overlap adds separation, and gap depth and stacked charts retain their intended geometry.",
      },
    ],
  },
  {
    version: "1.28.112",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Manual whole-document OCR now runs one bounded request per page with real progress, instead of timing out in a single proxy-bound request. Searchable and editable results feed the next page and only the final PDF is applied. Single-page text extraction avoids quadratic work, and reopening the dialog cannot start a competing run.",
      },
    ],
  },
  {
    version: "1.28.111",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Initial editable OCR now reconstructs line backgrounds from robust median half-profiles and restores long form rules directly. This avoids opaque rectangles and glyph streaks, preserves gradients and original ink colours, keeps overlapping lines consistent, and restores the original document on failure.",
      },
    ],
  },
  {
    version: "1.28.110",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "The OCR dialog now rejects zero-word searchable results as well as editable ones. An unchanged PDF is never applied or downloaded as a success: the dialog stays open with an accessible, mode-specific error, while successful OCR flows remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.109",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "OCR line edits on scanned forms now restore the real background with a bounded raster patch instead of an opaque rectangle. Form rules and gradients remain continuous, visible hybrid-page text is preserved, and the live preview controls bundled font family, bold, italic and sampled ink colour before the exact same style is baked.",
      },
    ],
  },
  {
    version: "1.28.108",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Zero-length PDF dash elements with round caps now paint individual dots, including dotted flattened curves. Positive dash phases and ordinary dashed strokes retain their reference behavior instead of dropping points or producing solid lines.",
      },
    ],
  },
  {
    version: "1.28.107",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Baseline JPEG scans with DRI/RST restart intervals now decode correctly, restoring photos that previously disappeared from rendered PDFs. The visual-diff harness also resolves the engine from its own checkout so worktree measurements use the WASM under test.",
      },
    ],
  },
  {
    version: "1.28.106",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Every COLRv1 PaintComposite, including SRC_OVER, and every multi-layer PaintColrLayers now uses bounded linear-light compositing. Porter-Duff, PDF blend modes and simple layer alpha blending no longer fall back to native encoded-sRGB compositing; a single solid fill remains native.",
      },
    ],
  },
  {
    version: "1.28.105",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 linear, radial and sweep gradients now use OpenType linear-light interpolation with premultiplied alpha. Stops are stably sorted after font variations, duplicate offsets select the correct colour and empty ColorLines emit nothing instead of falling back to encoded-sRGB PDF shadings.",
      },
    ],
  },
  {
    version: "1.28.104",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 solids and gradients without an enclosing PaintGlyph now render over frames bounded by PaintComposite or a root ClipBox. The complete OpenType boundedness rules reject genuinely unbounded output and empty-only graphs no longer emit transparent rasters.",
      },
    ],
  },
  {
    version: "1.28.103",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "COLRv1 DeltaSetIndexMap allocation is now bounded by complete entries physically present in the font table, preventing truncated or hostile map counts from forcing disproportionate memory reservation. Parsing results remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.102",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 variable paints now use the last DeltaSetIndexMap entry when a variation index reaches or exceeds the mapping count, preserving the delta required by OpenType instead of resetting it to zero.",
      },
    ],
  },
  {
    version: "1.28.101",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 colour glyphs now honour static and variable root ClipBox bounds. Simple root clips retain native vectors, empty boxes draw nothing and binary record lookup avoids linear scans without changing referenced PaintColrGlyph rendering.",
      },
    ],
  },
  {
    version: "1.28.100",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 gradients with non-unit or unordered stops, nonzero inner radii or outside radial foci now use exact per-pixel sampling. Native pad shadings require ordered zero-to-one stops, uniform alpha and a strictly contained zero-inner-radius focus.",
      },
    ],
  },
  {
    version: "1.28.99",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 sweeps and varying-alpha gradients now use exact per-pixel stop interpolation instead of sector fans or mean alpha. Uniform-alpha pad linear and radial shadings remain native vectors.",
      },
    ],
  },
  {
    version: "1.28.98",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 sweep gradients now honour Repeat and Reflect ColorLines. Partial arcs preserve their raw angular parameter before extending the actual stop interval, while pad and full-turn output remain unchanged.",
      },
    ],
  },
  {
    version: "1.28.97",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 linear and radial gradients now honour Repeat and Reflect ColorLines, including negative gradient positions. Non-pad gradients use bounded raster sampling, while native pad output remains unchanged.",
      },
    ],
  },
  {
    version: "1.28.96",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Every non-source-over COLRv1 PaintComposite now retains its isolated group semantics, including PDF blend modes. Bounded raster rendering preserves per-pixel gradient colours and alpha, while source-over and non-composite graphs remain native vectors.",
      },
    ],
  },
  {
    version: "1.28.95",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "COLRv1 colour glyphs now use the composite mode specified by the font. The corrected OpenType mapping includes all PDF blend modes, including Hue, Saturation, Color and Luminosity.",
      },
    ],
  },
  {
    version: "1.28.94",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "ExtGState resources now update compositing cumulatively. Omitting /BM or /SMask preserves the current blend mode or soft mask, while explicit /SMask /None clears the mask.",
      },
    ],
  },
  {
    version: "1.28.93",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "ExtGState /BM arrays now select the first blend mode supported by the engine instead of inspecting only the first item. Indirect names are resolved consistently in rendering and editable-state extraction.",
      },
    ],
  },
  {
    version: "1.28.92",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Form XObjects now honour the active external blend mode for every nested primitive instead of resetting to Normal. Form-local colours and unrelated graphics-state parameters remain independent.",
      },
    ],
  },
  {
    version: "1.28.91",
    date: "2026-12-16",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "The shared raster compositor now implements all 16 PDF blend modes. Hue, Saturation, Color and Luminosity use the ISO non-separable RGB functions instead of falling back to Normal.",
      },
    ],
  },
  {
    version: "1.28.90",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Tiling patterns now honour the active external blend mode for every tile primitive instead of resetting to Normal. Tile-local colours and unrelated graphics-state parameters remain independent.",
      },
    ],
  },
  {
    version: "1.28.89",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Type 3 d1 tiling patterns now composite once through the glyph coverage mask even when their opacity is intrinsic to the tile and the outer graphics state is opaque. Overlapping marks no longer darken repeatedly, and the original glyph-space pattern mapping is preserved.",
      },
    ],
  },
  {
    version: "1.28.88",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Translucent Type 3 shading and tiling patterns now composite through the glyph coverage mask. Overlapping d1 marks preserve the intended colour and opacity instead of darkening repeatedly.",
      },
    ],
  },
  {
    version: "1.28.87",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "Cyclic Type 3 font resources can no longer overflow the renderer stack. Recursive construction is bounded, keeping malformed or hostile PDFs from aborting the document process.",
      },
    ],
  },
  {
    version: "1.28.86",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Type 3 PDF fonts without their own resources now resolve nested fonts and image-mask stencils from the page. The fallback loads only referenced resources, preserving rendering performance and memory usage.",
      },
    ],
  },
  {
    version: "1.28.85",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Type 3 PDF glyphs now inherit the correct text graphics state. Their d0 and d1 colour rules, image-mask stencils, strokes and translucent overlapping marks render faithfully without accumulating opacity.",
      },
    ],
  },
  {
    version: "1.28.84",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Text-clipped images, vectors and page backgrounds now render correctly in PDF text modes 4 through 7. Glyph outlines accumulate through each text object, existing clips are preserved, and Type 3 fonts follow their specific rendering rule.",
      },
    ],
  },
  {
    version: "1.28.83",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "New OCR layers now ignore inherited horizontal scale, spacing and text rise from earlier PDF content. Searchable text keeps the same bounds and baselines as on a clean page, including multi-script OCR.",
      },
    ],
  },
  {
    version: "1.28.82",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Searchable scans now support editing one recognized line at any angle in degrees. Double-click an invisible OCR run to preview the replacement over a locally sampled oriented mask; Escape restores the original without a network write.",
      },
      {
        type: "fix",
        description:
          "OCR line commits re-resolve run indexes after pending edits, preserve the clicked run's angle and colour, keep other scan pixels unchanged, and prevent invisible PDF text state from leaking into visible replacements.",
      },
      {
        type: "fix",
        description:
          "The editing preview now loads the same Liberation Sans metrics as the baked PDF. Reparse succeeds before adoption, failed reloads restore the line without duplicates, pasted line breaks are rejected, and save queues cannot be blocked by an unsupported invisible-run update.",
      },
      {
        type: "fix",
        description:
          "Generic Find and Replace no longer rewrites invisible OCR text. Searchable-scan wording can only be changed through the dedicated visible line editor, keeping recognized text aligned with the scanned pixels.",
      },
    ],
  },
  {
    version: "1.28.81",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Text deletion now maps text-relative indexes to the unified image/path/text paint-order index. Mixed-page operations no longer risk deleting a scanned image or neighbouring run; real-engine tests cover arbitrary interleaving and zero pixel changes outside a one-line OCR edit.",
      },
    ],
  },
  {
    version: "1.28.80",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Automatic OCR now processes one page per bounded request with real completed/total progress, avoiding whole-document proxy timeouts. The final PDF is adopted only after all pages succeed; failures identify the page and never apply partial output.",
      },
      {
        type: "fix",
        description:
          "The active page background now follows live PDF bytes after OCR and other edits instead of a stale download cache. Stable page ids, stale rendering generations and in-flight renderer disposal are handled explicitly.",
      },
    ],
  },
  {
    version: "1.28.79",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Automatic OCR now preserves every scanned pixel: opening an image-only PDF adds an invisible searchable layer instead of repainting the page with masks and a substitute font. Explicit editable OCR remains available in the OCR dialog, including current-page scope.",
      },
      {
        type: "fix",
        description:
          "The shared Canvas text object now honours invisible PDF rendering mode 3, keeps its selectable hit target and preserves the mode during round-trips.",
      },
    ],
  },
  {
    version: "1.28.78",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Legacy masked/invisible OCR documents now offer safe recovery: unsaved changes are archived before restoring original v1. Eligible scans restart OCR automatically, mixed/large documents get manual-OCR guidance, and an already-legacy v1 shows a non-actionable alert instead of repeated no-op restores.",
      },
    ],
  },
  {
    version: "1.28.77",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editable OCR now loads its bundled Liberation Sans font correctly in the Next.js standalone production build, instead of failing before page processing and returning zero words.",
      },
    ],
  },
  {
    version: "1.28.76",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Scanned PDF OCR no longer covers the page with giant duplicate text: searchable OCR stays invisible but selectable, and editable OCR exports real visible embedded-font glyphs after its line masks instead of invisible text under blank areas (engine 0.126.11).",
      },
      {
        type: "fix",
        description:
          "Text rendering modes 0/1/2/3 now work in the rasterizer, including invisible OCR advance, stroke-only text and faux-bold. Uncovered scripts keep their original scanned pixels rather than blank masks or missing glyphs.",
      },
      {
        type: "fix",
        description:
          "Automatic and manual editable OCR no longer announce success when zero words were added: they leave the document unchanged and report that no editable text could be produced.",
      },
    ],
  },
  {
    version: "1.28.75",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Scoped PDF text styles no longer leak after q/Q: font and size, leading, character and word spacing, horizontal scale and rise are all restored, while text matrices remain untouched (engine 0.126.10).",
      },
    ],
  },
  {
    version: "1.28.74",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Direct PDF gradients now honour non-stroking opacity (/ca) instead of rendering opaque when their graphics state specifies transparency (engine 0.126.9).",
      },
      {
        type: "fix",
        description:
          "Superscripts and subscripts keep their baseline across text objects, Type 3 fonts now apply the same text rise as outline fonts, and editable element bounds stay aligned with the rendered glyphs.",
      },
    ],
  },
  {
    version: "1.28.73",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Closed PDF paths now render their final edge: rectangles, tables, form fields and annotations no longer lose one border side, and joins and dashes continue correctly around the closing segment (engine 0.126.8).",
      },
      {
        type: "fix",
        description:
          "Grouped XLSX numbers and currencies now carry rounding into the integer part, so 999.999 with two decimals displays as 1,000.00 instead of 999.100. Negative and zero-decimal values are corrected too.",
      },
    ],
  },
  {
    version: "1.28.72",
    date: "2026-12-15",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "The editor now shows a persistent 'OCR running' indicator while a scanned document is being recognized on open, so long scans no longer look stalled during automatic OCR.",
      },
    ],
  },
  {
    version: "1.28.71",
    date: "2026-12-14",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Zooming and re-rendering the active page is faster: the editor paints the page background directly from decoded pixels, skipping the PNG encode/base64/browser-decode round-trip. Pixels stay bit-identical (engine 0.126.7).",
      },
    ],
  },
  {
    version: "1.28.70",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Zooming and navigating between pages is smoother: the engine now caches decoded page images, so re-rendering a page no longer re-decodes its scan. Pixels stay bit-identical (engine 0.126.6).",
      },
    ],
  },
  {
    version: "1.28.69",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Auto-OCR on open now reliably starts: the trigger no longer cancels its in-flight OCR when lazy page hydration updates the pages array, so scanned image-only PDFs are OCR'd on open instead of silently skipping. (Deployable build of 1.28.68, whose production build was blocked by a type error in the new regression test.)",
      },
    ],
  },
  {
    version: "1.28.67",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Auto-OCR on open no longer times out on dense scanned pages: the per-page OCR recognition timeout was raised from 2 to 5 minutes, so whole-document editable OCR completes on large scans instead of failing with a timeout.",
      },
    ],
  },
  {
    version: "1.28.66",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Auto-OCR on open now runs once per document: lazy page hydration no longer re-triggers concurrent whole-document OCRs that overloaded the OCR service and timed out, so scanned image-only PDFs reliably become editable on open.",
      },
      {
        type: "improvement",
        description:
          "Scanned and image-heavy pages render faster: the engine's PNG encoder searches fewer LZ77 matches and compares them in blocks, with a deferred Adler-32 checksum. Pixels stay bit-identical (engine 0.126.5).",
      },
    ],
  },
  {
    version: "1.28.65",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Scanned image-only PDFs become editable automatically on open: the editor now runs editable OCR on load when every page is image-only, the OCR service is available and the document is within the auto-OCR page limit, so scanned text can be corrected without opening the OCR dialog.",
      },
      {
        type: "improvement",
        description:
          "A page rendering indicator shows while the PDF background rasterises: the active page displays a 'Rendering page…' spinner and inactive continuous-view pages show a skeleton until their bitmap is ready, so image-heavy pages no longer look blank while rendering.",
      },
    ],
  },
  {
    version: "1.28.64",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Opaque scanned-page rasterisation is faster: Normal-mode image blits copy texels directly, with identical pixels (engine 0.126.4).",
      },
    ],
  },
  {
    version: "1.28.63",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "The loading screen explains a slow image-heavy PDF analysis after 10 seconds instead of 30, so large scanned documents feel less like a stall.",
      },
    ],
  },
  {
    version: "1.28.62",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Scanned PDFs decode faster: JPEG Huffman symbols use canonical code bounds instead of per-bit hash lookups, with identical page pixels (engine 0.126.2).",
      },
    ],
  },
  {
    version: "1.28.61",
    date: "2026-12-12",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Image-only PDFs now open without a prolonged blank editor. The engine decodes only the scan used on the requested page instead of every image in shared resources, and reuses JPEG inverse-DCT cosine values. Page pixels remain identical (engine 0.126.1).",
      },
      {
        type: "fix",
        description:
          "Lazy-loaded pages keep stable editor identities while the rest of the document loads: pending page shells retain their page ID, boxes and preview placeholders, preventing duplicate React keys and page-change detection issues.",
      },
    ],
  },
  {
    version: "1.28.60",
    date: "2026-12-08",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Native Volume-HLC and Volume-OHLC stock charts from canonical Excel barChart + stockChart combinations: aligned panes, independent scales, shared categories, candles/doji/lines, labels and accessible data (engine 0.125.71).",
      },
    ],
  },
  {
    version: "1.28.59",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Legacy XLS 3D bar/column groups with Chart3d render natively instead of flattening to 2D: six shapes, vertical/horizontal direction, stacking, percent grouping and gap width, with MS-XLS gates respected (engine 0.125.70).",
      },
    ],
  },
  {
    version: "1.28.58",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native horizontal 3D bars for box, cylinder, cone, coneToMax, pyramid and pyramidToMax, preserving circular sections, painter ordering, caps, swapped axes, negative values and stacked/percent labels (engine 0.125.69).",
      },
    ],
  },
  {
    version: "1.28.57",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native cone and pyramid 3D chart markers: cone, coneToMax, pyramid and pyramidToMax, with no internal join caps, preserved bases/plateaus and negative/percent-stacked values (engine 0.125.68).",
      },
    ],
  },
  {
    version: "1.28.56",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native OOXML and BIFF Surface charts as filled/wireframe projected meshes with signed depths, stable ordering, axes and Z legend; bounded mesh with safe omission of incomplete cells (engine 0.125.66).",
      },
    ],
  },
  {
    version: "1.28.55",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native OOXML bar/line/area/pie 3D vector charts with projected geometry, depth ordering, walls/axes and standard view options (engine 0.125.65).",
      },
    ],
  },
  {
    version: "1.28.54",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native OOXML pie/bar-of-pie and canonical HLC/OHLC stock charts: split/connectors, secondary plots, non-zero stock scales, candles, doji and drop lines (engine 0.125.64).",
      },
    ],
  },
  {
    version: "1.28.53",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native OOXML Column+Line combinations, strict rectangular legacy PPT editable tables, Word 97–2003 binary lists, and expanded BIFF number formats with XF inheritance and safe FORMAT/CONTINUE/BIFF5 decoding (engine 0.125.63).",
      },
    ],
  },
  {
    version: "1.28.52",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Explicit OOXML unknown-type and mixed-combination fallbacks: unknown charts no longer inherit false Line or first-type geometry; type, title and data tables survive (engine 0.125.62).",
      },
    ],
  },
  {
    version: "1.28.51",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native filled RadarArea charts for BIFF and OOXML with shared radar geometry and accessible data; OOXML Surface charts keep explicit title/type/data fallbacks (engine 0.125.61).",
      },
    ],
  },
  {
    version: "1.28.50",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "BIFF NAME resolution for uncached PPTX charts backed by embedded XLS: Unicode global/local names, base 2D/3D references, unions and bounded aliases with cycle detection (engine 0.125.60).",
      },
    ],
  },
  {
    version: "1.28.49",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Whole-row and whole-column chart references for XLSX and embedded XLSX/XLS, including unions and defined names; open axes clamp to used cells with checked A1 parsing (engine 0.125.59).",
      },
    ],
  },
  {
    version: "1.28.48",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Workbook defined-name chart resolution for XLSX and PPTX embedded XLSX: global names, sheet-qualified local shadowing, range/union definitions and bounded aliases with cycle detection (engine 0.125.58).",
      },
    ],
  },
  {
    version: "1.28.47",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Multi-area chart reference unions across XLSX and PPTX embedded XLSX/XLS, with sheet groups, inherited sheets, quote-aware names and a 100,000-cell union cap (engine 0.125.57).",
      },
    ],
  },
  {
    version: "1.28.46",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Uncached PPTX chart resolution from embedded legacy XLS OLE2/BIFF workbooks as well as XLSX, with bounded A1 and quoted cross-sheet resolution (engine 0.125.56).",
      },
    ],
  },
  {
    version: "1.28.45",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Lazy PPTX uncached chart resolution through externalData embedded XLSX workbooks in model and direct HTML, reusing the bounded typed-cell resolver (engine 0.125.55).",
      },
    ],
  },
  {
    version: "1.28.44",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Uncached XLSX chart formula resolution against typed workbook cells in model and direct HTML, with bounded A1 ranges, quoted cross-sheet references and cache priority (engine 0.125.54).",
      },
    ],
  },
  {
    version: "1.28.43",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Uniform aspect-preserving chart fit for PPTX/XLSX anchors: geometry, labels, strokes and dashes scale together with centred letterboxing instead of canvas overflow (engine 0.125.53).",
      },
    ],
  },
  {
    version: "1.28.42",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "OOXML Bubble charts and anchored XLSX chart import in editable model and direct HTML, with bubbleScale, area/width sizing and safe malformed-input handling (engine 0.125.52).",
      },
    ],
  },
  {
    version: "1.28.41",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native vector XLS Bubble charts with real X/Y and cross-sheet size ranges, area-proportional circles and accessible Series/X/Y/Size tables (engine 0.125.51).",
      },
    ],
  },
  {
    version: "1.28.40",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Specification-correct BIFF BRAI roles for XLS Scatter X/Y values, cross-sheet references and explicit Bubble-chart detection instead of a false Scatter plot that drops sizes (engine 0.125.50).",
      },
    ],
  },
  {
    version: "1.28.39",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Real cell-based X values for XLS Scatter charts, cross-sheet ranges and numeric X scale, with index fallback only when absent (engine 0.125.49).",
      },
    ],
  },
  {
    version: "1.28.38",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Native vector XLS Bar, Line, Pie, Area, Scatter and Radar charts with preserved cross-sheet source data and explicit unsupported fallbacks (engine 0.125.48).",
      },
    ],
  },
  {
    version: "1.28.37",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Unsupported non-column XLS plots keep their explicit type and accessible series data instead of becoming false columns (engine 0.125.47).",
      },
    ],
  },
  {
    version: "1.28.36",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Standalone XLS chart sheets, internal cross-sheet chart references, safe external-workbook handling and preserved worksheets/embedded charts (engine 0.125.46).",
      },
    ],
  },
  {
    version: "1.28.35",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Text-less PPTX bevels retain independent vector faces, literal depth and documented fixed shading (engine 0.125.45).",
      },
    ],
  },
  {
    version: "1.28.34",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Real baseline multi-page TIFF conversion: one model/PDF page per IFD, independent PNG resources, checked offsets, cycle guards and bounded cumulative decoding (engine 0.125.44).",
      },
    ],
  },
  {
    version: "1.28.33",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Transformed Form XObject BBox clipping in editable reconstruction and omission of fully clipped invisible text from converted content (engine 0.125.43).",
      },
    ],
  },
  {
    version: "1.28.32",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "security",
        description:
          "Bounded JPEG/GIF/AVIF decoding, explicit failure on excessive accumulated GIF animation memory, and checked 64 Mi-pixel limits for PDF pages and secondary reconstruction canvases (engine 0.125.41).",
      },
    ],
  },
  {
    version: "1.28.31",
    date: "2026-12-08",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          "Large-scan recovery and bounded editor resources; windowed OCR indexing with real progress; visible lazy-page retry; consistent encrypted-PDF errors; WASM lifecycle fixes; expanded OCR and conversion UI (engine 0.125.40).",
      },
    ],
  },
  {
    version: "1.28.30",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX diagonal-stripe quadrilaterals with literal offsets (engine 0.125.39).",
      },
    ],
  },
  {
    version: "1.28.29",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve PPTX plaques with four concave quarter-circle Bezier corners and literal radii (engine 0.125.38).",
      },
    ],
  },
  {
    version: "1.28.28",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX eight-point star outlines with literal inner-radius adjustments (engine 0.125.37).",
      },
    ],
  },
  {
    version: "1.28.27",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX seven-point star outlines with literal inner-radius adjustments (engine 0.125.36).",
      },
    ],
  },
  {
    version: "1.28.26",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX multiply-sign outlines with angle-derived ECMA vertices and literal arm thickness (engine 0.125.35).",
      },
    ],
  },
  {
    version: "1.28.25",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX math-minus extent and literal vertical thickness (engine 0.125.34).",
      },
    ],
  },
  {
    version: "1.28.24",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX math-plus outlines, reduced extent and literal arm thickness (engine 0.125.33).",
      },
    ],
  },
  {
    version: "1.28.23",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX six-point star outlines with literal inner-radius adjustments (engine 0.125.32).",
      },
    ],
  },
  {
    version: "1.28.22",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve exact PPTX four-point star outlines with literal inner-radius adjustments (engine 0.125.31).",
      },
    ],
  },
  {
    version: "1.28.21",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve normalized PPTX five-point star outlines with literal inner-radius adjustments (engine 0.125.30).",
      },
    ],
  },
  {
    version: "1.28.20",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Preserve PPTX/ODP/ODG pentagon, hexagon and octagon outlines with exact vertices and literal adjustments (engine 0.125.29).",
      },
    ],
  },
  {
    version: "1.28.19",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Automatic application and library versions in marketing, authentication, editor and embedded-editor footers, read directly from package manifests with a regression test.",
      },
    ],
  },
  {
    version: "1.28.18",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX parallelograms, trapezoids, home plates and chevrons preserve exact vertices, points and literal offsets with ECMA bounds (engine 0.125.28).",
      },
    ],
  },
  {
    version: "1.28.17",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX snipped and mixed snipped/rounded rectangles preserve literal diagonal corner cuts and placements (engine 0.125.27).",
      },
    ],
  },
  {
    version: "1.28.16",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX one-corner, same-side and diagonal rounded rectangles preserve literal corner-specific radii and sharp zero-radius corners (engine 0.125.26).",
      },
    ],
  },
  {
    version: "1.28.15",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX rounded rectangles preserve literal radius and four rounded corners; ODP/ODG round rectangles reuse the default geometry (engine 0.125.25).",
      },
    ],
  },
  {
    version: "1.28.14",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX left-right and up-down double arrows preserve both heads, central shafts and literal adjustments with ECMA geometry bounds (engine 0.125.24).",
      },
    ],
  },
  {
    version: "1.28.13",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Literal PPTX arrow adj1/adj2 values preserve custom shaft widths and head lengths through editable reconstruction and modelToPdf (engine 0.125.23).",
      },
    ],
  },
  {
    version: "1.28.12",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX and ODP/ODG right/left/up/down arrows retain default ECMA outlines and proportions instead of rectangles (engine 0.125.22).",
      },
    ],
  },
  {
    version: "1.28.11",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX and ODP/ODG triangle, right-triangle and diamond presets retain exact polygon outlines in editable reconstruction and direct Office to PDF (engine 0.125.21).",
      },
    ],
  },
  {
    version: "1.28.10",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX shapes, pictures, tables, inherited placeholders, nested groups, charts and SmartArt preserve native top-down DrawingML positions through reconstruction and re-export (engine 0.125.20).",
      },
    ],
  },
  {
    version: "1.28.9",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PPTX custom freeform paths preserve native top-down orientation through editable reconstruction, modelToPdf and Office re-export (engine 0.125.19).",
      },
    ],
  },
  {
    version: "1.28.8",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "ODP/ODG model reconstruction preserves native top-down positions, group offsets, line endpoints, polylines and polygons without vertical mirroring (engine 0.125.18).",
      },
    ],
  },
  {
    version: "1.28.7",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "ODP/ODG draw:path elements retain svg:d lines, Béziers, arcs, viewBox scaling and orientation in editable reconstruction and direct ODP to PDF (engine 0.125.17).",
      },
    ],
  },
  {
    version: "1.28.6",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "ODP text-bearing shapes retain fills, strokes, gradients and dash patterns in editable reconstruction and direct ODP to PDF conversion (engine 0.125.16).",
      },
    ],
  },
  {
    version: "1.28.5",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Named ODF draw:stroke-dash definitions resolve into Shape.dash for model reconstruction and direct Office-to-PDF output (engine 0.125.15).",
      },
    ],
  },
  {
    version: "1.28.4",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Standalone sh paints preserve exact graphics state and clip, recovered alpha, automatic crop and paint order (engine 0.125.14).",
      },
    ],
  },
  {
    version: "1.28.3",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PDF /CA stroking opacity applies independently from /ca for flat and patterned vector strokes, including reconstruction (engine 0.125.13).",
      },
    ],
  },
  {
    version: "1.28.2",
    date: "2026-12-07",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "PDF line joins and miter limits survive model JSON, SVG and PDF reconstruction; optional line_join/miter_limit fields added; double vertical flip of asymmetric top-down paths corrected (engine 0.125.12).",
      },
    ],
  },
  {
    version: "1.28.1",
    date: "2026-12-06",
    type: "patch",
    changes: [
      {
        type: "feature",
        description:
          "Existing images now expose their alternative text in Properties. You can edit it from the desktop panel or compact drawer and save an accessible, tagged PDF without duplicating or moving the image (engine 0.124.1).",
      },
      {
        type: "improvement",
        description:
          "Legacy Word, Excel and PowerPoint imports recover more structure, images and master content. Legacy Excel column charts include vector graphics and an accessible data table (engine 0.124.0).",
      },
      {
        type: "fix",
        description:
          "Converted documents keep explicit line breaks, bold text and image descriptions more reliably. Multi-sheet CSV exports can be imported again with sheet names and typed date/time values (engine 0.124.0).",
      },
    ],
  },
  {
    version: "1.28.0",
    date: "2026-11-24",
    type: "minor",
    changes: [
      {
        type: "fix",
        description:
          "Hebrew and Arabic text now displays parentheses, brackets and braces in the correct orientation. Previously these characters appeared reversed around right-to-left text because the extraction engine only reversed character order without applying Unicode bidi mirroring (engine 0.123.0).",
      },
      {
        type: "fix",
        description:
          "Pitch decks and similar documents no longer show duplicated text at different sizes. Shadow and glow layers that overlay body text are now automatically deduplicated during reconstruction, keeping only the primary content (engine 0.123.0).",
      },
      {
        type: "feature",
        description:
          "Scanned documents (image-only PDFs with no extractable text) are now automatically OCR'd on open when the OCR service is available, making them editable without manual intervention. You can opt out of auto-OCR in your browser settings.",
      },
      {
        type: "fix",
        description:
          "The editor no longer shows a blank white page for certain scanned PDFs. When the text-free background render fails silently, the editor now falls back to a full raster render so you always see the page content.",
      },
    ],
  },
  {
    version: "1.27.2",
    date: "2026-07-06",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Exporting a PDF to Word/Office now preserves the page LAYOUT, not just the content (engine 0.121.0). A typical letter used to export visually destroyed: re-flowed into two phantom columns, body text turned into headings, a blank first page, tripled line spacing, doubled gaps pushing the footer onto a second page, and the logo at the bottom. Exports now keep one column, true spacing, the image at its real position — and centred titles or right-aligned dates and signatures keep their alignment.",
      },
    ],
  },
  {
    version: "1.27.1",
    date: "2026-07-06",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Exporting a PDF to Word, Excel, PowerPoint, HTML or Markdown keeps its formatting and images again. Documents converted since 1.27.0 (and PDFs authored as tagged/accessible by Word) exported as bare text — images dropped, one style bleeding over whole paragraphs, table layout lost. Exports now always rebuild from the full visual layout; the accessibility tags still drive text extraction and reading order (engine 0.120.1).",
      },
      {
        type: "fix",
        description:
          "Editing a paragraph no longer flattens its mixed formatting: fixing one word in a line that mixes bold or colored fragments used to restyle the whole line and erase the other fragments on save. The edit is now surgical — only the fragment you changed is rewritten, everything else keeps its exact typography and position.",
      },
      {
        type: "fix",
        description:
          "Opening a paragraph for editing no longer reorganises its lines. The edit box now sizes itself to the document's real line measure, so lines stay put when the box opens and a single keystroke can no longer trigger a destructive re-layout of the paragraph.",
      },
    ],
  },
  {
    version: "1.27.0",
    date: "2026-07-05",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Office documents (Word, Excel, PowerPoint, OpenDocument) now convert to accessible, tagged PDFs by default — the output carries a proper structure tree (headings, paragraphs, lists, tables, figures), so it is screen-reader friendly and its text reads in the true document order. The page still looks exactly the same (engine 0.120.0).",
      },
      {
        type: "fix",
        description:
          'Multi-level lists keep their exact markers per depth when converted: a nested "a)" no longer reads back as "2.", and sub-bullets (◦, ▪) no longer collapse to a single bullet. Each item\'s real marker is preserved end-to-end.',
      },
    ],
  },
  {
    version: "1.26.3",
    date: "2026-07-05",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "In the editor, a heading and the paragraph beneath it are now recognised as two separate blocks instead of one. Previously a title and its first paragraph were coalesced, so you could only select and edit them together; each is now its own editable block (engine 0.119.0).",
      },
    ],
  },
  {
    version: "1.26.2",
    date: "2026-07-05",
    type: "patch",
    changes: [
      {
        type: "improvement",
        description:
          'The five editor-based tool pages (Edit, Annotate, Forms, Redact and Searchable PDF) now send their "open editor" button to your document library, where you upload and open a PDF — instead of the sign-up page.',
      },
      {
        type: "fix",
        description:
          "Stabilised the web test suite (it was intermittently red in CI due to test-isolation leakage), which re-enables reliable continuous integration. Plus internal housekeeping: removed dead code and modernised a test configuration.",
      },
    ],
  },
  {
    version: "1.26.1",
    date: "2026-07-05",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Collaborator presence and live cursors now appear reliably on the first time you open a document. A connection race meant the editor could finish joining the collaboration room before it had wired up its listeners, so other people's presence, cursors and element locks were silently dropped until a reconnect — they are now bound on every connect.",
      },
    ],
  },
  {
    version: "1.26.0",
    date: "2026-07-05",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          'Real-time collaboration is now complete: when a collaborator saves a change that rebuilds the PDF (text edit, page operation, fill & sign, restore), the others reload the new version automatically — or, if they are mid-edit, see a non-destructive "document updated — reload" banner instead of losing work.',
      },
      {
        type: "feature",
        description:
          "Per-element locks: when someone selects an element, everyone else sees it greyed out with a name badge and cannot edit it until they deselect. Locks release on deselect, disconnect or a short timeout, and are replayed to anyone who joins mid-session.",
      },
      {
        type: "improvement",
        description:
          "Faster uploads: importing a PDF no longer re-uploads the whole file to the server just to read its text — extraction now happens locally in the browser engine, removing a full-file network round-trip from the upload's critical path.",
      },
      {
        type: "improvement",
        description:
          "Conversion fidelity (engine 0.118.0): closes the seven items deferred from the previous release — numbered lists survive the tagged PDF path, spreadsheet frozen panes / cell rotation and right-to-left cells round-trip, ODT first-page/even-odd headers, table-cell diagonals paint in the PDF, charts fall back to their data table, and slides render at their true positions in model→PDF.",
      },
      {
        type: "improvement",
        description:
          "Housekeeping: removed seven deprecated unused API routers, cleaned the in-memory PDF engine, fixed accessibility warnings (table headers, command palette), linked marketing tool pages to their real tools, and reintegrated two long-excluded tests into CI.",
      },
    ],
  },
  {
    version: "1.25.0",
    date: "2026-07-04",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Real-time collaboration: share a document by email (people who already have an account get instant access, others receive an invitation link), see who else is viewing it, and watch their cursors and edits live. A notifications bell surfaces shares and invitations, and a public read-only link lets anyone open a document without an account.",
      },
      {
        type: "improvement",
        description:
          "Paragraph recognition rebuilt: opening a Word or PDF document no longer produces dozens of tiny disconnected text boxes — related lines are grouped into editable blocks (a 27-page business plan went from 308 fragments to 197). A single click now selects the whole paragraph, a second click drills into an individual run, and the grouping survives every page operation.",
      },
      {
        type: "feature",
        description:
          "The document library shows a coloured icon for each file type — PDF, Word, Excel, PowerPoint, images, archives, and more — instead of a single generic icon.",
      },
      {
        type: "improvement",
        description:
          "Fill & Sign: signature and initials now have two fully independent pads (drawing on one no longer clears the other), each reachable directly from the toolbar with one-click reuse of a saved mark, and every placed signature is immediately movable and resizable on the page.",
      },
      {
        type: "improvement",
        description:
          "Exhaustive two-way conversion fidelity (engine 0.117.0, ~70 fixes): Word tables keep their borders and theme fonts, bullet and numbered lists render correctly both ways, Excel exports are properly typed, right-to-left text, footnotes, chart data labels, slide backgrounds, frozen panes, tab stops and rotation are preserved, and the HTML→PDF engine gained CSS variables, generated content, @page, calc(), multi-column and many more.",
      },
    ],
  },
  {
    version: "1.24.0",
    date: "2026-07-03",
    type: "minor",
    changes: [
      {
        type: "fix",
        description:
          "Exports keep their images and layout in every format: HTML, RTF, EPUB and Markdown exports carry their images again (a serialization bug rounded the internal image identifiers — a pitch deck went from 0 to 37 images), and Excel/ODS exports moved onto the faithful path: typed tables with merged cells and header styling, no more missing names, dates or reference numbers (engine 0.116.0).",
      },
      {
        type: "feature",
        description:
          "Compact mobile toolbar: the editor chrome drops from ~50% of a phone screen to ~22% — one row of primary tools plus a Tools button opening a bottom sheet organised in sections (Edit, Colours, Insert, Annotate, Forms, Document, View). Every desktop tool, same behaviour, thumb-sized targets. Desktop unchanged.",
      },
      {
        type: "fix",
        description:
          "Fixed a blue/green switchover port-pairing bug that could serve editor API errors (502) for a short window around a deploy — each color's services now pair explicitly, verified live with a double switchover under continuous probing (zero errors).",
      },
    ],
  },
  {
    version: "1.23.0",
    date: "2026-07-03",
    type: "minor",
    changes: [
      {
        type: "fix",
        description:
          "Word bullet lists show their bullets — and the text layer of every Office-converted document no longer garbles bullets, accents, € or dashes (a font-table bug declared • as ¥ in ALL converted documents). Numbered lists keep their real format (1. vs a)), start values and nesting, in imports AND exports (engine 0.115.0).",
      },
      {
        type: "fix",
        description:
          "Exports to formats other than PDF keep their formatting: exported Word files open again in Word/LibreOffice, margins are sane, a one-column letter no longer comes out as two columns, images land at their exact position, page numbers become live fields, and PowerPoint exports carry positioned images and shapes instead of empty slides.",
      },
      {
        type: "fix",
        description:
          "Real-world Office files open at all: streaming zip archives (many real Word/Excel/PowerPoint files, every LibreOffice ODT/ODP) imported as empty; presentations now paginate one slide per page with their images and true 16:9 geometry. Opening a Word file looks like Word: strikethrough, highlight, super/subscript, table shading/borders/merges, headers and footers repeated on every page with live page numbers, real two-column sections.",
      },
      {
        type: "fix",
        description:
          "File upload: the progress bar moves in real time (bytes sent, cumulative across a batch) and the import dialog/overlay always close — every path (success, error, cancel) resets the UI, failures are listed inline with a retry hint, and a working Cancel button aborts the batch.",
      },
      {
        type: "improvement",
        description:
          "Zero-downtime deployments: the site keeps serving while a new release builds, then switches atomically (blue/green with health gates and instant rollback) — the brief maintenance flashes some users saw during deploys are gone.",
      },
    ],
  },
  {
    version: "1.22.0",
    date: "2026-07-03",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "The editor toolbar wraps onto multiple lines instead of running off-screen (its ~50 tools overflowed even on a laptop). On smaller screens the 17 document tools (merge, split, compress, OCR…) fold into a single 'Tools' menu — nothing removed, same behaviours.",
      },
      {
        type: "feature",
        description:
          "The editor works on a phone: side panels (Pages, Properties, Forms, Document info) become slide-in drawers so the document gets the whole width; the header and footer compact themselves; dialogs fit the visible height with internal scrolling; a floating zoom pill (− % +) sits bottom-right at thumb reach, with a tap on the percentage cycling fit-width → fit-page → 100%.",
      },
      {
        type: "feature",
        description:
          "Real touch editing: touch scrolling and panning work across the whole document (the canvas used to swallow every touch), pinch-to-zoom anchors under your fingers in both view modes, the Hand tool works with a finger, selection handles and form fields get larger touch targets, and hover-only actions are reachable on touch screens.",
      },
    ],
  },
  {
    version: "1.21.0",
    date: "2026-07-03",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Paragraph editing (Adobe-style): double-click a paragraph and edit it as ONE multi-line block — real wrapping, the document's own alignment (justified included) and inline bold/italic preserved as per-word styles. Leaving without a change restores the pixel-exact original rendering; edits rewrite only the touched lines in place, or reflow the paragraph within its frame. Powered by an engine fix aligning structural blocks with the editable runs (the actual root cause of the v1.19.2 'vanishing footer').",
      },
      {
        type: "feature",
        description:
          "Form filling reaches Adobe parity: an empty field occupies its whole box (visible border, clickable anywhere — in Fill & Sign one click puts the caret in the field); typed text respects alignment, multi-line wrapping, comb cells (one character per cell), auto-size and max-length, so values never overflow or overlap; Oui/Non checkbox pairs are mutually exclusive and 'Non' can actually be selected; clicking a signature widget fits your signature to its box.",
      },
      {
        type: "fix",
        description:
          "Filling a field no longer duplicates it on save: the value is written into the existing AcroForm field and the engine regenerates a faithful appearance (comb, wrap, auto-size, alignment measured with the field's real font) — no more overlapping widgets or conflicting values in Adobe.",
      },
      {
        type: "fix",
        description:
          "The document's original embedded fonts are ALWAYS used, even incomplete subsets: fonts are matched by the identity of the physical font program instead of by name (a dense CERFA shares 20 programs across 69 name variants), so accents no longer disappear or swap to a substitute face. Google/Helvetica only apply when a font truly isn't embedded (engine 0.114.0).",
      },
      {
        type: "fix",
        description:
          "Editing can no longer silently corrupt text: replacing a run's text now re-encodes through the exact inverse of the document's own decoding. On the reference CERFA, 527/527 identical-text replacements survive (was 140 — the rest came back empty or garbled) (engine 0.114.1).",
      },
    ],
  },
  {
    version: "1.20.0",
    date: "2026-07-02",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Fill & Sign mode (Adobe-style): a new toolbar button puts the document in fill mode — form fields become clickable — so you can complete a form in place.",
      },
      {
        type: "feature",
        description:
          "Insert a signature or initials from a capture dialog with three ways to create one: Draw (freehand, trimmed to the ink), Type (a handwriting font), or Upload an image. It drops onto the page as a movable, resizable stamp.",
      },
      {
        type: "feature",
        description:
          "Save signatures to your account once: a saved signature or initials reappears in the dialog for one-click reuse on any future document, and can be deleted. Stored per user, isolated from other accounts, image validated and never logged.",
      },
    ],
  },
  {
    version: "1.19.3",
    date: "2026-07-02",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editor: the document now fits the width of the canvas as soon as it opens, instead of showing small at 100% in a large empty area. A manual zoom still takes over from there.",
      },
      {
        type: "fix",
        description:
          'Form fields: a field name can now contain spaces and accents ("NAIS ENF 5", "Prénom", "Nom d\'usage"). The old validator wrongly rejected spaces — a PDF field name is a text string, so only a truly empty name is refused now.',
      },
    ],
  },
  {
    version: "1.19.2",
    date: "2026-07-02",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          'Editor: text no longer jumps out of place on dense forms (CERFA and the like). When the engine mis-grouped visually unrelated runs — a "paragraph" or table cell spanning the footer and the header — the editor folded them into one box and relocated their words: a footer legal line lost its middle, a header\'s "VOLET 2" slid to the top-left corner, small fragments floated below the line. A geometric-coherence gate now only folds a block when its runs form a genuine single column, so everything else renders exactly where it belongs (verified pixel-identical to the page image on both pages of a filled CERFA).',
      },
    ],
  },
  {
    version: "1.19.1",
    date: "2026-07-02",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          'Editor: the last remaining overlaps in a justified legal footer are gone. Single-word runs sitting between justified words ("\'obtenir", "le versement") are now fitted to their exact width like the rest of the line, so the whole footer reproduces the original word-for-word.',
      },
    ],
  },
  {
    version: "1.19.0",
    date: "2026-07-01",
    type: "minor",
    changes: [
      {
        type: "fix",
        description:
          'Editor: justified legal small-print (a CERFA footer) now tiles word-for-word like the original. Each word is fitted to its exact width from the PDF, so the browser\'s slightly-wider fonts can no longer collapse the spaces between words ("amende et/ou" → "amendeet/ou") while the text stays editable (engine 0.112.0)',
      },
      {
        type: "fix",
        description:
          "Form fields: a field that repeats on more than one page — an official form's carbon copy — is now placed on ALL its pages. Fill it once on page 1 and the value appears on page 2, exactly as the PDF intends. Every radio button is placed with the correct checked state, and empty or unselected fields are placed too, at their exact size (engine 0.113.0)",
      },
    ],
  },
  {
    version: "1.18.0",
    date: "2026-07-01",
    type: "minor",
    changes: [
      {
        type: "fix",
        description:
          "Editor: justified small-print text (e.g. the legal footer of a CERFA form) no longer renders scrambled and overlapping. Runs whose glyphs are spread across the line are now painted fragment by fragment at their exact positions — computed the same way the page is rendered — so the text reads exactly as printed while staying editable (engine 0.111.0)",
      },
      {
        type: "fix",
        description:
          "Editor: multi-line intro paragraphs no longer drift downward and separate from the rest of the line. Line spacing is now taken from the document's real measurements instead of a fixed default, and irregularly-spaced blocks are shown line by line for a 1:1 match",
      },
    ],
  },
  {
    version: "1.17.2",
    date: "2026-06-30",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editor: form labels that use a repacked embedded subset font (e.g. the small-print labels in CERFA forms) no longer render as garbage — the embedded fonts now carry a correct character map rebuilt from the document's encoding, so the text shows as written (engine 0.110.4)",
      },
    ],
  },
  {
    version: "1.17.1",
    date: "2026-06-30",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Editor: documents using a standard base font (e.g. Times-Bold, common in CERFA administrative forms) no longer show their static text with missing spaces and overlapping letters — the embedded fonts now carry the correct character widths (engine 0.110.3)",
      },
    ],
  },
  {
    version: "1.17.0",
    date: "2026-06-30",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "OCR is faster and runs as an always-on engine (engine 0.110.2): scanned pages are now recognized by a dedicated service that loads its models once at startup instead of reloading them on every request — covering 14 writing systems (Latin, Cyrillic, Arabic, Hebrew, Simplified & Traditional Chinese, Japanese, Korean, Devanagari, Tamil, Telugu, Kannada) plus Latin handwriting, with automatic per-line script detection. Extract text, build a searchable PDF, or make a scan editable — all unchanged in how you use them",
      },
      {
        type: "improvement",
        description:
          "Editor: sharper on-screen text — the overlay now loads each document's own embedded fonts through the in-house engine (engine 0.110.2), so administrative forms (e.g. CERFA) and other subset fonts render exactly as in the source",
      },
    ],
  },
  {
    version: "1.16.0",
    date: "2026-06-30",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "TIFF images are now supported across the app (engine 0.109.0): convert a TIFF to PDF, insert one into a document, add a TIFF watermark, or import a TIFF into your library — alongside PNG, JPEG, GIF, WebP and AVIF",
      },
      {
        type: "improvement",
        description:
          "Editor: Replace image now accepts every supported raster — GIF, TIFF and AVIF on top of PNG, JPEG and WebP — to swap an image in place with any of them",
      },
    ],
  },
  {
    version: "1.15.0",
    date: "2026-06-30",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "Export to Office is far more faithful (engine 0.108.0): exporting a PDF to Word, PowerPoint or OpenDocument — from the editor and your document library — now produces a real flowing document with proper paragraphs, styled text, tables, multi-column layout, headers/footers and page margins recovered from the original, instead of fixed-position text boxes that clipped text mid-sentence",
      },
      {
        type: "improvement",
        description:
          "Office import is cleaner: Word and OpenDocument files now import with continuous styled text instead of every word becoming a separate fragment, making converted documents much easier to edit",
      },
      {
        type: "improvement",
        description:
          "PDF to Office export now carries over the document's metadata (title, author, subject, creation and modification dates)",
      },
    ],
  },
  {
    version: "1.14.1",
    date: "2026-06-27",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          'Document library: the Download button and document Preview no longer fail with "file not found" — both now use an authenticated request instead of a direct URL',
      },
      {
        type: "fix",
        description:
          "Document library: the full-screen import dropzone now shows an upload progress bar and disappears when the upload finishes (no more leftover overlay needing a page reload)",
      },
    ],
  },
  {
    version: "1.14.0",
    date: "2026-06-27",
    type: "minor",
    changes: [
      {
        type: "fix",
        description:
          "Editor: faithful overlay fonts — text inside form fields and page headers/footers no longer mixes fonts within a phrase or overlaps; runs use the document's embedded fonts with correct metrics (engine 0.106.0)",
      },
      {
        type: "improvement",
        description:
          "Editor: smoother editing in continuous view — editing or reordering an element re-renders only the affected page instead of every visible page",
      },
      {
        type: "feature",
        description:
          "Editor: header/footer and the Word-style page controls now work in single-page view too (parity with the continuous view)",
      },
    ],
  },
  {
    version: "1.13.0",
    date: "2026-06-27",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Editor: Word-style editable header & footer zones — place text and images directly on the page, with a contextual toolbar (insert image, page-number/date/title tokens, alignment, font and colour), a different first page and different odd/even pages, all saved with the PDF",
      },
      {
        type: "feature",
        description:
          "Editor: insert blank pages in multiple formats — A4, A3, Letter, Legal or custom, in portrait or landscape, from a Word-style Add page menu",
      },
      {
        type: "fix",
        description:
          "Editor: text no longer disappears behind background images — page layers now load in the correct stacking order",
      },
      {
        type: "fix",
        description:
          "Editor: bring forward / send backward no longer reloads the document or loses your edits — the change applies instantly",
      },
      {
        type: "fix",
        description:
          "Editor: Word-style margin rulers no longer blank the page; margins are saved with the document and never crop it",
      },
      {
        type: "fix",
        description:
          "Faithful text extraction (engine 0.105.0): subset fonts that repack glyphs (e.g. administrative forms like CERFA) no longer garble accented words and numbers",
      },
      {
        type: "improvement",
        description:
          "Editor: opening a document now shows a real progress bar with a page-flip animation instead of a spinner",
      },
    ],
  },
  {
    version: "1.12.0",
    date: "2026-06-23",
    type: "minor",
    changes: [
      {
        type: "security",
        description:
          "Long-term signature validation (PAdES-B-LT): embed revocation data (OCSP/CRL) into a digital signature so it stays verifiable for years, even after the signing certificate expires",
      },
      {
        type: "feature",
        description:
          "Editor: native optional-content layers (OCG) — show and toggle a PDF's layers — plus a dedicated annotations panel and a document-language badge",
      },
      {
        type: "feature",
        description:
          "Document library: organize pages of a stored document (reorder, rotate, delete) from a visual grid, without opening the editor",
      },
      {
        type: "feature",
        description:
          "Document library: export a stored document to 12 formats and apply PDF→PDF transforms in place",
      },
    ],
  },
  {
    version: "1.11.0",
    date: "2026-06-23",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "Faithful document conversion (in-house engine 0.71.1): import Word, Excel, PowerPoint and OpenDocument (.docx, .xlsx, .pptx, .odt, .ods, .odp) keeping images, links, styles, formulas and tables; HTML to PDF with full CSS; images in WebP, AVIF, SVG and GIF; and OpenType text shaping",
      },
      {
        type: "feature",
        description:
          "Export to Markdown, CSV and EPUB — straight from the editor and your document library, alongside the existing Office and image formats",
      },
      {
        type: "feature",
        description:
          "Ten new conversion tools: PDF to ODS, ODP, HTML, RTF, text, Markdown, CSV and EPUB, plus CSV to PDF and Markdown to PDF",
      },
      {
        type: "feature",
        description:
          "Editor: edit the table of contents (outline) — add, rename, reorder and remove bookmarks, written back into the PDF",
      },
      {
        type: "feature",
        description:
          "Editor: automatic PII redaction — detect and truly remove personal data (emails, phone numbers…) from the page, not just mask it",
      },
      { type: "feature", description: "Editor: page resizing and new annotation types" },
      {
        type: "feature",
        description:
          "Document library: imported images and RTF files are converted automatically, and a one-click OCR action makes scans searchable",
      },
      {
        type: "feature",
        description:
          "Image watermarks — stamp a logo or picture across your pages, not just text, from both the watermark tool and the editor",
      },
      {
        type: "security",
        description:
          "Timestamped digital signatures (PAdES-B-T): add an eIDAS advanced electronic signature sealed with a trusted RFC 3161 timestamp, proving when a document was signed",
      },
      {
        type: "feature",
        description:
          "List-box form fields — build interactive PDF forms with multi-choice list boxes, alongside text fields, checkboxes, radios and dropdowns",
      },
      {
        type: "feature",
        description:
          "Word-style rulers with draggable margin guides in the single-page editor view",
      },
    ],
  },
  {
    version: "1.10.0",
    date: "2026-06-21",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "Live shape styling: change a vector shape's fill, stroke color, width or dash pattern and see it update instantly on the page — shapes are now real editable objects, never a stale picture",
      },
      {
        type: "feature",
        description:
          "Element transparency: set the opacity of any shape or image, baked into the PDF with no quality loss",
      },
      {
        type: "feature",
        description:
          "Stacking order is now written into the PDF itself, so the bring-to-front / send-to-back order is preserved when the file is reopened anywhere",
      },
    ],
  },
  {
    version: "1.9.0",
    date: "2026-06-21",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Edit every element of a PDF, not just text: images and vector shapes from the original file can now be selected, moved, resized, deleted and duplicated directly on the page — applied in place, with no re-compression of images or re-drawing of shapes",
      },
      {
        type: "feature",
        description:
          "Change vector shape styles — fill color, stroke color, stroke width and dash pattern — from the properties panel, baked back into the PDF",
      },
      {
        type: "feature",
        description:
          "Layers: organize page elements into named layers — create, rename, reorder, assign elements, and lock or hide a whole layer; layers and their membership now persist across sessions",
      },
      {
        type: "feature",
        description:
          "Stacking order: bring an element to front or send it to back from the toolbar or with Ctrl/Cmd+] and Ctrl/Cmd+[",
      },
    ],
  },
  {
    version: "1.8.0",
    date: "2026-06-21",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "Direct text editing: the editor now renders real, editable text instead of a flat image — each page is rasterized without its text and the real text is drawn on top in its embedded font and true color, so editing works over any background, gradients and patterns included",
      },
      {
        type: "improvement",
        description:
          "1:1 text fidelity even with broken embedded fonts: subset fonts with a missing or corrupt character map are repaired server-side, so the browser always renders the original glyphs",
      },
      {
        type: "improvement",
        description:
          "Full editing on every page of the continuous, Word-like view: the focused page is now a complete editor — create text and shapes, move, resize, retype, delete, undo/redo — while other pages stay fast read-only previews",
      },
      {
        type: "fix",
        description:
          "Text and form fields no longer appear duplicated when opening a document in the continuous editor",
      },
      {
        type: "fix",
        description:
          "Embedded-font loading no longer floods the server, fixing failed font loads on font-heavy documents",
      },
    ],
  },
  {
    version: "1.7.0",
    date: "2026-06-21",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Universal merge: combine any files — PDF, Word, Excel, PowerPoint, OpenDocument, images, HTML or text — into a single PDF; every file is converted automatically before merging",
      },
      {
        type: "feature",
        description:
          "Global command palette (Ctrl/Cmd+K): jump to any tool or page, or run a semantic search across your documents from anywhere",
      },
      {
        type: "feature",
        description:
          "Nine new tools, now 29 in total: universal merge, image to PDF, PDF to image, PDF to PowerPoint, PDF to Excel, RTF and PDF, text to PDF, redact PDF and unlock PDF",
      },
      {
        type: "feature",
        description:
          "New 'Features' mega-menu listing every tool by category, available on every page",
      },
      {
        type: "improvement",
        description:
          "Image to PDF now handles PNG (including transparency), JPEG, GIF, WebP and AVIF, with full color-depth and interlacing support",
      },
      {
        type: "improvement",
        description: "Unified header and footer across the whole marketing site",
      },
      { type: "fix", description: "The semantic search page (/search) no longer returns a 404" },
    ],
  },
  {
    version: "1.6.0",
    date: "2026-06-18",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "All PDF processing — rendering, thumbnails, redaction, compression, text extraction, search and conversions — now runs on the in-house Rust-to-WebAssembly engine, with no third-party PDF library",
      },
      {
        type: "feature",
        description:
          "New /engine page (French and English) presenting the in-house engine: real content editing, AcroForm forms, annotations, RC4/AES encryption, PKCS#7 digital signatures, Office conversions and OCR",
      },
      {
        type: "feature",
        description:
          "Dedicated /open-source page covering the license, the technology stack and how to contribute",
      },
    ],
  },
  {
    version: "1.5.0",
    date: "2026-06-14",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Every export format — PNG, JPEG, WebP, DOCX, XLSX, PPTX, ODT, ODP — is now selectable directly from the editor toolbar and the document library",
      },
      {
        type: "fix",
        description:
          "PDF-to-image export no longer returns an error: pages are rasterized correctly, including documents containing embedded images",
      },
      {
        type: "fix",
        description: "'Document not found' errors on rapid export bursts are resolved",
      },
      {
        type: "security",
        description:
          "All 76 open dependency security alerts cleared — critical and high-severity transitive dependencies patched",
      },
      {
        type: "improvement",
        description:
          "Continuous deployment: every change merged to the main branch is now automatically deployed to production once checks pass",
      },
    ],
  },
  {
    version: "1.4.0",
    date: "2026-06-13",
    type: "minor",
    changes: [
      {
        type: "improvement",
        description:
          "The entire public site (landing, auth, legal and SEO pages) is now statically pre-rendered per language — faster page loads and fully crawlable HTML in French and English",
      },
      {
        type: "feature",
        description:
          "Expanded self-hosting documentation on /docs: step-by-step Docker and native install guide, plus links to the interactive Swagger and Redoc API references",
      },
      {
        type: "security",
        description:
          "Editor hyperlinks now open only http/https URLs with noopener and noreferrer — javascript: and data: URI injection through PDF links is blocked",
      },
      {
        type: "security",
        description:
          "The embeddable viewer now validates the parent page origin before responding to messages and returning the file",
      },
      {
        type: "fix",
        description:
          "Unknown or cross-language tool and solution URLs now return a real 404 instead of a soft 200",
      },
    ],
  },
  {
    version: "1.3.0",
    date: "2026-06-13",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "The public site is now available in English under /en/* — French stays the default with unchanged URLs",
      },
      {
        type: "feature",
        description:
          "32 new guide pages in French and English: 20 PDF tools (edit, merge, compress, sign, OCR…) and 10 professions, with localized URLs",
      },
      {
        type: "feature",
        description:
          "Redesigned home page with a 'print-shop editorial' look: crop marks, scroll ruler, numbered sections and subtle animations",
      },
      {
        type: "feature",
        description:
          "Pro canvas navigation: scroll naturally while zoomed, Ctrl+wheel zooms to your cursor, presets from 50% to 400%, Fit page / Fit width (Ctrl+0 / Ctrl+1), pan with Space or middle-click",
      },
      {
        type: "feature",
        description:
          "Pro form designer: multiline text, dates, radio groups and dropdowns with editable options; required fields, defaults and max length; Design/Fill modes with highlighting of existing fields; tab-order reordering and flattening after filling",
      },
      {
        type: "improvement",
        description:
          "Honest pricing: every feature on every plan, including free — you pay for volumes, not features",
      },
      {
        type: "fix",
        description: "Signing up with Google no longer fails with 'unable_to_create_user'",
      },
      {
        type: "fix",
        description:
          "Plan quotas are now consistent everywhere, and unlimited plans are truly unlimited",
      },
    ],
  },
  {
    version: "1.2.0",
    date: "2026-06-13",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Trash: deleted documents can now be restored for 30 days before being permanently removed",
      },
      {
        type: "feature",
        description: "Tags on documents, with filtering and autocomplete from your existing tags",
      },
      { type: "feature", description: "Full-text search across document names and their content" },
      {
        type: "feature",
        description:
          "Real document thumbnails in your library, generated at upload and refreshed after editing",
      },
      {
        type: "feature",
        description:
          "Import Word, Excel, PowerPoint and OpenDocument files (.doc, .docx, .xls, .xlsx, .ppt, .pptx, .odt, .ods, .odp) — converted to PDF automatically",
      },
      {
        type: "feature",
        description:
          "Real-time collaboration: edits from other participants now appear live on the canvas",
      },
      {
        type: "feature",
        description:
          "Digital signature (PKCS#7) with your own P12/PFX certificate — processed in memory, never stored",
      },
      {
        type: "feature",
        description: "PDF compression with the space saved shown before you apply it",
      },
      {
        type: "feature",
        description:
          "Searchable PDF: OCR adds an invisible text layer to scanned documents so their text can be selected and searched",
      },
      { type: "feature", description: "Layers panel: show, hide and lock individual elements" },
      {
        type: "feature",
        description:
          "Multi-selection editing: change opacity, colors and alignment of several elements at once",
      },
      { type: "feature", description: "Export to ODT and ODP, alongside DOCX, XLSX and PPTX" },
      {
        type: "improvement",
        description:
          "Document duplication, folder renaming, parallel uploads (3 at a time) and an activity history on the document page",
      },
      {
        type: "fix",
        description:
          "Self-hosted: database migrations could be silently skipped on existing installs — fixed. Run 'alembic upgrade head' after updating",
      },
    ],
  },
  {
    version: "1.1.1",
    date: "2026-06-12",
    type: "patch",
    changes: [
      {
        type: "fix",
        description:
          "Self-hosted: corrected the reference nginx configuration so every app API route works in production — Office conversion, health checks, the server-side Google Fonts proxy and the embed widget no longer return 404, and new Next.js API routes work without touching nginx",
      },
    ],
  },
  {
    version: "1.1.0",
    date: "2026-06-12",
    type: "minor",
    changes: [
      {
        type: "feature",
        description:
          "Faithful fonts: the editor identifies the PDF's fonts and downloads the matching Google Font on demand — through our server, never from your browser (GDPR-friendly). The font is embedded in the saved PDF.",
      },
      {
        type: "feature",
        description: "Real text formatting in the editor: bold, italic, underline and alignment",
      },
      { type: "feature", description: "New text automatically uses the document's dominant font" },
      {
        type: "feature",
        description: "Watermark can now be applied to the whole document at once",
      },
      { type: "feature", description: "Share button directly in the editor" },
      {
        type: "feature",
        description:
          "Document detail page with preview, metadata, version history and one-click restore",
      },
      { type: "improvement", description: "Unified toast notifications across the app" },
      {
        type: "improvement",
        description:
          "Self-host Docker images now ship every PDF dependency out of the box (Office conversions, font fidelity, OCR, HTML to PDF)",
      },
      { type: "fix", description: "Folder deletion now works from the documents list view" },
      { type: "fix", description: "Added missing translations" },
    ],
  },
  {
    version: "1.0.0",
    date: "2025-01-15",
    type: "major",
    changes: [
      { type: "feature", description: "Initial public release" },
      { type: "feature", description: "WYSIWYG PDF editor with canvas-based editing" },
      { type: "feature", description: "Real-time collaboration via WebSocket" },
      { type: "feature", description: "REST API with OpenAPI documentation" },
      { type: "feature", description: "Multi-tenant organizations with shared quotas" },
      { type: "feature", description: "Stripe billing integration" },
      { type: "feature", description: "OCR text extraction" },
      { type: "feature", description: "Export to PNG, JPEG, DOCX, HTML" },
      { type: "feature", description: "S3-compatible storage (Scaleway, AWS, MinIO)" },
      { type: "security", description: "JWT RS256 authentication via BetterAuth" },
    ],
  },
  {
    version: "0.9.0",
    date: "2025-01-10",
    type: "minor",
    changes: [
      { type: "feature", description: "Document sharing via email invitations" },
      { type: "feature", description: "Public link sharing with expiration" },
      { type: "improvement", description: "Improved canvas rendering performance" },
      { type: "fix", description: "Fixed Safari canvas rendering issues" },
      { type: "fix", description: "Fixed memory leak in WebSocket connections" },
    ],
  },
  {
    version: "0.8.0",
    date: "2025-01-05",
    type: "minor",
    changes: [
      { type: "feature", description: "Folder organization for documents" },
      { type: "feature", description: "Drag and drop file upload" },
      { type: "feature", description: "Bulk document operations" },
      { type: "improvement", description: "Redesigned document explorer UI" },
      { type: "fix", description: "Fixed PDF merge ordering issue" },
    ],
  },
  {
    version: "0.7.0",
    date: "2024-12-28",
    type: "minor",
    changes: [
      { type: "feature", description: "Admin dashboard for system management" },
      { type: "feature", description: "User management and role assignment" },
      { type: "feature", description: "System health monitoring" },
      { type: "security", description: "Rate limiting and API quotas" },
    ],
  },
  {
    version: "0.6.0",
    date: "2024-12-20",
    type: "minor",
    changes: [
      { type: "feature", description: "Shape tools (rectangle, circle, arrow, line)" },
      { type: "feature", description: "Text annotations and comments" },
      { type: "feature", description: "Freehand drawing tool" },
      { type: "improvement", description: "Better touch support for mobile" },
    ],
  },
  {
    version: "0.5.0",
    date: "2024-12-15",
    type: "minor",
    changes: [
      { type: "feature", description: "Page operations (add, delete, reorder, rotate)" },
      { type: "feature", description: "Document merge and split" },
      { type: "feature", description: "Page thumbnail navigation" },
      { type: "fix", description: "Fixed page rotation persistence" },
    ],
  },
];

const typeConfig = {
  feature: { icon: Sparkles, color: "terminal-green", label: "New" },
  fix: { icon: Bug, color: "terminal-amber", label: "Fix" },
  improvement: { icon: Zap, color: "terminal-cyan", label: "Improved" },
  security: { icon: Shield, color: "terminal-purple", label: "Security" },
};

const versionTypeConfig = {
  major: { color: "primary", label: "Major Release" },
  minor: { color: "accent", label: "Minor Release" },
  patch: { color: "muted-foreground", label: "Patch" },
};

export default function ChangelogContent() {
  const t = useTranslations("legal.changelog");

  return (
    <div className="max-w-none">
      {/* Header */}
      <div className="not-prose mb-12">
        <div className="border-terminal-amber/30 bg-terminal-amber/5 mb-6 inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm">
          <History className="text-terminal-amber h-4 w-4" />
          <span className="text-terminal-amber font-mono">changelog</span>
        </div>
        <h1 className="mb-4 text-4xl font-bold tracking-tight md:text-5xl">{t("title")}</h1>
        <p className="text-muted-foreground max-w-2xl text-lg">{t("description")}</p>
      </div>

      {/* Changelog entries */}
      <div className="not-prose space-y-12">
        {changelog.map((entry, index) => (
          <article key={entry.version} className="relative">
            {/* Version header */}
            <div className="mb-6 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Package className={`h-5 w-5 text-${versionTypeConfig[entry.type].color}`} />
                <span className="font-mono text-2xl font-bold">v{entry.version}</span>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 font-mono text-xs bg-${versionTypeConfig[entry.type].color}/10 text-${versionTypeConfig[entry.type].color}`}
              >
                {versionTypeConfig[entry.type].label}
              </span>
              <span className="text-muted-foreground font-mono text-sm">{entry.date}</span>
            </div>

            {/* Changes list */}
            <div className="border-border bg-card/50 overflow-hidden rounded-xl border">
              {entry.changes.map((change, changeIndex) => {
                const config = typeConfig[change.type];
                const Icon = config.icon;
                return (
                  <div
                    key={changeIndex}
                    className={`flex items-start gap-4 p-4 ${
                      changeIndex !== entry.changes.length - 1 ? "border-border border-b" : ""
                    }`}
                  >
                    <div className={`flex w-24 shrink-0 items-center gap-2`}>
                      <Icon className={`h-4 w-4 text-${config.color}`} />
                      <span className={`font-mono text-xs text-${config.color}`}>
                        {config.label}
                      </span>
                    </div>
                    <span className="text-sm">{change.description}</span>
                  </div>
                );
              })}
            </div>

            {/* Connector line */}
            {index !== changelog.length - 1 && (
              <div className="bg-border absolute top-[60px] bottom-[-48px] left-[11px] w-px" />
            )}
          </article>
        ))}
      </div>

      {/* Subscribe section */}
      <section className="border-border bg-card/50 not-prose mt-16 rounded-xl border p-8">
        <div className="flex items-start gap-4">
          <div className="bg-primary/10 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg">
            <Globe className="text-primary h-6 w-6" />
          </div>
          <div>
            <h3 className="mb-2 text-lg font-semibold">{t("subscribe.title")}</h3>
            <p className="text-muted-foreground mb-4 text-sm">{t("subscribe.description")}</p>
            <a
              href="https://github.com/QrCommunication/gigapdf/releases"
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary inline-flex items-center gap-2 text-sm hover:underline"
            >
              {t("subscribe.link")}
              <Wrench className="h-3 w-3" />
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
