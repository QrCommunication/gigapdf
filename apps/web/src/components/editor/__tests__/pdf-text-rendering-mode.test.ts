import { describe, expect, it } from "vitest";
import { PDFText } from "@giga-pdf/canvas";
import type { TextElement } from "@giga-pdf/types";

function textElement(renderingMode: number): TextElement {
  return {
    elementId: "0f6b7229-75a0-4f5f-a7aa-cb1c6ff5f640",
    type: "text",
    index: 0,
    bounds: { x: 20, y: 30, width: 160, height: 12 },
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    content: "Texte OCR",
    style: {
      fontFamily: "Helvetica",
      fontWeight: "normal",
      fontStyle: "normal",
      fontSize: 12,
      color: "#000000",
      opacity: 1,
      textAlign: "left",
      lineHeight: 1.2,
      letterSpacing: 0,
      writingMode: "horizontal-tb",
      direction: "ltr",
      underline: false,
      strikethrough: false,
      backgroundColor: null,
      verticalAlign: "baseline",
      originalFont: "Helvetica",
      renderingMode,
    },
    ocrConfidence: null,
    linkUrl: null,
    linkPage: null,
  };
}

describe("PDFText — calque OCR invisible", () => {
  it("respecte renderingMode 3 sans retirer la cible sélectionnable et conserve ce mode au round-trip", () => {
    const object = PDFText.fromPdfElement(textElement(3));

    expect(object.opacity).toBe(0);
    expect(object.selectable).toBe(true);
    expect(object.toElement().style?.renderingMode).toBe(3);
    expect(object.toElement().style?.opacity).toBe(0);
  });

  it("conserve l'opacité d'un texte visible", () => {
    const element = textElement(0);
    element.style.opacity = 0.75;

    const object = PDFText.fromPdfElement(element);

    expect(object.opacity).toBe(0.75);
    expect(object.toElement().style?.renderingMode).toBe(0);
    expect(object.toElement().style?.opacity).toBe(0.75);
  });

  it("ne rend pas visible un calque OCR lors d'une mise à jour de style", () => {
    const object = PDFText.fromPdfElement(textElement(3));

    object.updateElement({ style: { ...textElement(3).style, opacity: 1 } });

    expect(object.opacity).toBe(0);
    expect(object.toElement().style?.renderingMode).toBe(3);
  });

  it("applique un changement explicite vers le mode invisible au round-trip", () => {
    const object = PDFText.fromPdfElement(textElement(0));

    object.updateElement({ style: { ...textElement(3).style, opacity: 1 } });

    expect(object.opacity).toBe(0);
    expect(object.toElement().style?.renderingMode).toBe(3);
  });

  it("préserve un élément masqué au round-trip", () => {
    const element = textElement(0);
    element.visible = false;

    const object = PDFText.fromPdfElement(element);

    expect(object.toElement().visible).toBe(false);
  });
});
