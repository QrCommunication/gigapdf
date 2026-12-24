/**
 * Contrat de la configuration des outils (TOOL_CONFIGS), focus OCR : le
 * sélecteur d'écriture réutilise SCRIPT_CHOICES (lib/ocr-scripts) et sérialise
 * le champ `scripts` au format JSON attendu par la route /api/pdf/ocr
 * (parseScripts). Sans ce champ, le dashboard ne proposait que 6 langues
 * latines et laissait le service OCR deviner l'écriture ligne par ligne.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SCRIPT_CHOICES, SCRIPTS_FOR_CHOICE } from "@/lib/ocr-scripts";
import { getToolConfig } from "../tools-config";
import { buildRequestPayload } from "../tool-runner-shared";
import type { ToolConfig } from "../tool-runner-types";

/** Messages d'une locale, lus depuis le disque (pattern loading-screen.test). */
function loadMessages(locale: "fr" | "en"): Record<string, unknown> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `messages/${locale}.json`), "utf8"),
  ) as Record<string, unknown>;
}

/**
 * Jetons `scripts` acceptés par la route /api/pdf/ocr (LEGACY_SCRIPT_TOKENS
 * dans app/api/pdf/ocr/route.ts). Répliqué ici : c'est le contrat réseau que
 * la sérialisation du dashboard doit respecter.
 */
const ROUTE_SCRIPT_TOKENS = new Set([
  "alpha",
  "cyrillic",
  "arabic",
  "hebrew",
  "devanagari",
  "tamil",
  "telugu",
  "kannada",
  "cjk",
  "chinese",
  "chinese_simplified",
  "chinese_traditional",
  "japanese",
  "korean",
]);

/**
 * Rejoue la boucle d'append du ToolRunner (tool-runner.tsx handleRun) pour un
 * jeu de valeurs donné : sérialisation champ par champ, champs vides non
 * requis omis. Permet d'assertir ce qui part RÉELLEMENT sur le réseau.
 */
function buildFormData(
  config: ToolConfig,
  fieldValues: Record<string, string>,
): FormData {
  const form = new FormData();
  for (const constant of config.constants ?? []) {
    form.append(constant.name, constant.value);
  }
  for (const field of config.fields) {
    const raw = fieldValues[field.name] ?? "";
    const value = field.serialize ? field.serialize(raw) : raw;
    if (value === "" && !field.required) continue;
    form.append(field.name, value);
  }
  return form;
}

describe("TOOL_CONFIGS.ocr — sélecteur d'écriture (scripts)", () => {
  const ocr = getToolConfig("ocr");
  const scriptsField = ocr.fields.find((field) => field.name === "scripts");

  it("expose un champ select `scripts`", () => {
    expect(scriptsField).toBeDefined();
    expect(scriptsField?.type).toBe("select");
  });

  it("réutilise SCRIPT_CHOICES tel quel : ni sous-ensemble, ni doublon", () => {
    const values = scriptsField?.options?.map((option) => option.value) ?? [];
    expect(values).toEqual(SCRIPT_CHOICES.map((choice) => choice.value));
    expect(new Set(values).size).toBe(SCRIPT_CHOICES.length);
  });

  it("chaque option porte une clé de libellé i18n", () => {
    for (const option of scriptsField?.options ?? []) {
      expect(option.labelKey.length).toBeGreaterThan(0);
    }
  });

  it("le choix par défaut reste le latin — même comportement effectif qu'avant (fra+eng → alpha)", () => {
    expect(scriptsField?.defaultValue).toBe("latin");
    expect(JSON.parse(scriptsField!.serialize!("latin"))).toEqual(["alpha"]);
  });

  it.each(SCRIPT_CHOICES.map((choice) => [choice.value, choice.scripts] as const))(
    "serialize(%s) émet exactement les jetons du choix, tous acceptés par la route",
    (value, expectedTokens) => {
      const wire = JSON.parse(scriptsField!.serialize!(value)) as string[];
      expect(wire).toEqual(expectedTokens);
      for (const token of wire) {
        expect(
          ROUTE_SCRIPT_TOKENS.has(token),
          `jeton refusé par la route: ${token}`,
        ).toBe(true);
      }
    },
  );

  it.each(["cyrillic", "arabic", "japanese"] as const)(
    "le FormData transmet réellement scripts=%s au contrat existant",
    (value) => {
      const form = buildFormData(ocr, {
        lang: "fra+eng",
        scripts: value,
        handwriting: "false",
      });
      expect(form.get("scripts")).toBe(JSON.stringify(SCRIPTS_FOR_CHOICE[value]));
      // Le reste du contrat existant est préservé.
      expect(form.get("output")).toBe("searchable");
      expect(form.get("lang")).toBe("fra+eng");
      expect(form.get("handwriting")).toBe("false");
    },
  );

  it("une valeur inconnue retombe sur le latin (défensif, jamais vide)", () => {
    expect(JSON.parse(scriptsField!.serialize!("klingon"))).toEqual(["alpha"]);
  });

  it("le sélecteur de langue historique est inchangé (compatibilité)", () => {
    const langField = ocr.fields.find((field) => field.name === "lang");
    expect(langField?.defaultValue).toBe("fra+eng");
    expect(langField?.options?.map((option) => option.value)).toEqual([
      "fra+eng",
      "fra",
      "eng",
      "deu",
      "spa",
      "ita",
    ]);
  });

  it.each(["fr", "en"] as const)(
    "toutes les clés i18n de la config OCR existent dans messages/%s (aucune clé brute à l'écran)",
    (locale) => {
      const messages = loadMessages(locale);
      const ns = (messages.tools as Record<string, unknown>).ocr as Record<
        string,
        unknown
      >;

      const keys = new Set<string>();
      for (const field of ocr.fields) {
        keys.add(field.labelKey);
        if (field.descriptionKey) keys.add(field.descriptionKey);
        if (field.placeholderKey) keys.add(field.placeholderKey);
        for (const option of field.options ?? []) keys.add(option.labelKey);
      }

      for (const key of keys) {
        expect(
          typeof ns[key],
          `clé manquante tools.ocr.${key} (${locale})`,
        ).toBe("string");
      }
    },
  );
});

/**
 * Les quatre outils PDF → Office exposent le choix de mise en page, par défaut
 * « fidèle » : un PDF est un document à mise en page fixe, et l'export fluide
 * perd la géométrie (mesuré sur des fichiers réels : 1,5 % à 36 % des mots
 * restent en place). Le libellé doit exister dans les deux locales, sinon
 * l'utilisateur voit une clé brute.
 */
describe("choix de mise en page des exports PDF → Office", () => {
  const TOOLS = ["pdf-to-word", "pdf-to-powerpoint", "pdf-to-odt", "pdf-to-odp"] as const;

  it("expose un champ select `layout` sur les quatre outils", () => {
    for (const tool of TOOLS) {
      const field = getToolConfig(tool).fields.find((f) => f.name === "layout");
      expect(field, tool).toBeDefined();
      expect(field?.type, tool).toBe("select");
    }
  });

  it("propose exactement les deux mises en page, fidèle par défaut", () => {
    for (const tool of TOOLS) {
      const field = getToolConfig(tool).fields.find((f) => f.name === "layout");
      expect(field?.defaultValue, tool).toBe("fixed");
      const values = (field?.options ?? []).map((option) => option.value);
      expect(values, tool).toEqual(["fixed", "flow"]);
    }
  });

  it("décrit la limite du mode fixe sans promettre une édition parfaitement identique", () => {
    for (const tool of TOOLS) {
      const namespace = getToolConfig(tool).namespace;
      for (const locale of ["fr", "en"] as const) {
        const messages = namespace
          .split(".")
          .reduce<unknown>(
            (node, part) => (node as Record<string, unknown>)?.[part],
            loadMessages(locale),
          ) as Record<string, string>;
        const description = messages.layoutDescription ?? "";
        expect(description, `${tool}/${locale}`).not.toMatch(/à l'identique|exactly/i);
        expect(description, `${tool}/${locale}`).toMatch(/image de fond|background (picture|image)/i);
      }
    }
  });

  it("chaque libellé existe en français et en anglais", () => {
    const fr = loadMessages("fr");
    const en = loadMessages("en");
    for (const tool of TOOLS) {
      const namespace = getToolConfig(tool).namespace;
      const keys = ["layoutLabel", "layoutDescription", "layoutFixed", "layoutFlow"];
      for (const locale of [fr, en]) {
        const messages = namespace
          .split(".")
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], locale);
        for (const key of keys) {
          expect(typeof (messages as Record<string, unknown>)?.[key], `${tool}/${key}`).toBe(
            "string",
          );
        }
      }
    }
  });
});


describe("TOOL_CONFIGS.html-to-pdf — ajustement du contenu trop large", () => {
  const config = getToolConfig("html-to-pdf");
  const fit = config.fields.find((field) => field.name === "fitToPage");
  const floor = config.fields.find((field) => field.name === "fitMinScale");

  it("garde le rendu navigateur par défaut et propose le plancher 0,5", () => {
    expect(fit).toMatchObject({ type: "switch", defaultValue: "false" });
    expect(floor).toMatchObject({
      type: "select",
      defaultValue: String(2 / 3),
      jsonType: "number",
      visibleWhen: { field: "fitToPage", value: "true" },
    });
    expect(floor?.options?.map((option) => option.value)).toEqual([
      String(2 / 3),
      "0.5",
    ]);
  });

  it("sérialise les deux réglages dans le JSON réellement envoyé", () => {
    const payload = buildRequestPayload({
      config,
      fieldValues: { fitToPage: "true", fitMinScale: "0.5" },
      outputName: "page.pdf",
      textValue: "<p>Wide</p>",
    });
    expect(JSON.parse(payload.body as string)).toMatchObject({
      source: "html",
      html: "<p>Wide</p>",
      fitToPage: true,
      fitMinScale: 0.5,
    });
  });

  it.each(["fr", "en"] as const)(
    "fournit des libellés compréhensibles en %s",
    (locale) => {
      const messages = loadMessages(locale);
      const ns = (messages.tools as Record<string, unknown>).htmlToPdf as Record<
        string,
        unknown
      >;
      for (const key of [
        "fitToPageLabel",
        "fitToPageDescription",
        "fitMinScaleLabel",
        "fitMinScaleDefault",
        "fitMinScaleComplete",
      ]) {
        expect(typeof ns[key], `tools.htmlToPdf.${key}`).toBe("string");
      }
    },
  );
});
