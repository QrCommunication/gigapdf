/**
 * Parité outils fonctionnels ↔ données SEO : chaque conversion de document
 * exposée dans le dashboard (TOOL_CONFIGS) possède sa page SEO dans les deux
 * locales, reliées par toolSlugMap, avec un CTA (appHref) vers la route réelle
 * de l'app. Les outils qui ne sont PAS des conversions de document (split,
 * compress, protect, ocr, sign…) sont volontairement hors périmètre.
 */

import { describe, expect, it } from "vitest";
import { TOOL_CONFIGS } from "../../../components/dashboard/tools-config";
import { toolSlugMap } from "../slug-map";
import { TOOLS } from "../tools-data";
import { TOOLS as TOOLS_EN } from "../tools-data.en";

/**
 * Conversions de document du dashboard → slugs SEO attendus (FR, EN).
 * Table explicite et data-driven : ajouter une conversion dans TOOL_CONFIGS
 * sans sa page SEO (ou l'inverse) fait échouer ce test.
 */
interface ConversionRow {
  toolKey: string;
  fr: string;
  en: string;
  /** appHref attendu ; défaut `/${toolKey}`. */
  href?: string;
}

const DOCUMENT_CONVERSIONS: readonly ConversionRow[] = [
  { toolKey: "image-to-pdf", fr: "image-vers-pdf", en: "image-to-pdf" },
  { toolKey: "pdf-to-image", fr: "pdf-vers-image", en: "pdf-to-image" },
  { toolKey: "office-to-pdf", fr: "opendocument-pdf", en: "opendocument-pdf" },
  // La route app historique est /rtf-pdf (pas /rtf-to-pdf).
  { toolKey: "rtf-to-pdf", fr: "rtf-pdf", en: "rtf-pdf", href: "/rtf-pdf" },
  { toolKey: "text-to-pdf", fr: "texte-vers-pdf", en: "text-to-pdf" },
  { toolKey: "html-to-pdf", fr: "html-vers-pdf", en: "html-to-pdf" },
  { toolKey: "csv-to-pdf", fr: "csv-vers-pdf", en: "csv-to-pdf" },
  { toolKey: "markdown-to-pdf", fr: "markdown-vers-pdf", en: "markdown-to-pdf" },
  { toolKey: "pdf-to-word", fr: "pdf-vers-word", en: "pdf-to-word" },
  { toolKey: "pdf-to-excel", fr: "pdf-vers-excel", en: "pdf-to-excel" },
  { toolKey: "pdf-to-powerpoint", fr: "pdf-vers-powerpoint", en: "pdf-to-powerpoint" },
  { toolKey: "pdf-to-odt", fr: "pdf-vers-odt", en: "pdf-to-odt" },
  { toolKey: "pdf-to-ods", fr: "pdf-vers-ods", en: "pdf-to-ods" },
  { toolKey: "pdf-to-odp", fr: "pdf-vers-odp", en: "pdf-to-odp" },
  { toolKey: "pdf-to-html", fr: "pdf-vers-html", en: "pdf-to-html" },
  { toolKey: "pdf-to-rtf", fr: "pdf-vers-rtf", en: "pdf-to-rtf" },
  { toolKey: "pdf-to-text", fr: "pdf-vers-texte", en: "pdf-to-text" },
  { toolKey: "pdf-to-markdown", fr: "pdf-vers-markdown", en: "pdf-to-markdown" },
  { toolKey: "pdf-to-csv", fr: "pdf-vers-csv", en: "pdf-to-csv" },
  { toolKey: "pdf-to-epub", fr: "pdf-vers-epub", en: "pdf-to-epub" },
];

const FR_BY_SLUG = new Map(TOOLS.map((tool) => [tool.slug, tool]));
const EN_BY_SLUG = new Map(TOOLS_EN.map((tool) => [tool.slug, tool]));

describe("parité TOOL_CONFIGS ↔ tools-data FR/EN (conversions de document)", () => {
  it("chaque ligne de la table référence un outil du dashboard", () => {
    for (const { toolKey } of DOCUMENT_CONVERSIONS) {
      expect(
        Object.keys(TOOL_CONFIGS),
        `${toolKey} absent de TOOL_CONFIGS`,
      ).toContain(toolKey);
    }
  });

  it.each(DOCUMENT_CONVERSIONS)(
    "$toolKey a ses pages SEO FR ($fr) et EN ($en), reliées et cliquables",
    ({ toolKey, fr, en, href }) => {
      const frTool = FR_BY_SLUG.get(fr);
      const enTool = EN_BY_SLUG.get(en);

      expect(frTool, `page SEO FR manquante: ${fr}`).toBeDefined();
      expect(enTool, `page SEO EN manquante: ${en}`).toBeDefined();

      // Les deux pages sont des alternates hreflang l'une de l'autre.
      expect(toolSlugMap[fr], `toolSlugMap[${fr}]`).toBe(en);

      // Catégorie cohérente avec le regroupement éditorial.
      expect(frTool?.category).toBe("convert");
      expect(enTool?.category).toBe("convert");

      // CTA direct vers la route fonctionnelle réelle, dans les deux locales.
      const expectedHref = href ?? `/${toolKey}`;
      expect(frTool?.appHref).toBe(expectedHref);
      expect(enTool?.appHref).toBe(expectedHref);
    },
  );
});
