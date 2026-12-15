/**
 * Custom Fabric.js text object for PDF text elements
 */

import * as fabric from "fabric";
import type { TextElement, UUID } from "@giga-pdf/types";
import { boundsToFabric, transformToFabric } from "../utils/transform";

// Fabric v6 dropped the `ITextboxOptions` namespace; options are now
// `Partial<TextboxProps>`. We compose it with our PDF-specific metadata and a
// couple of runtime-assigned Fabric fields that are not part of the strict
// `TextboxProps` construction type (`textBackgroundColor` is a `FabricText`
// class property; `lockUniScaling` is a legacy flag Fabric still stores but no
// longer declares). Fabric assigns every option to the instance at runtime, so
// listing them here keeps behavior identical while type-checking.
export type PDFTextOptions = Partial<fabric.TextboxProps> & {
  elementId?: UUID;
  element?: TextElement;
  textBackgroundColor?: string;
  lockUniScaling?: boolean;
};

/**
 * Custom text object for PDF text elements
 */
export class PDFText extends fabric.Textbox {
  elementId?: UUID;
  element?: TextElement;
  renderingMode?: number;

  constructor(text: string, options: PDFTextOptions = {}) {
    // Fabric stores extra (non-prop) options at runtime via assign, but its TS
    // constructor only accepts `Partial<TextboxProps>` — cast to satisfy it
    // while preserving `elementId`/`element` on the instance.
    super(text, {
      ...options,
      editable: true,
      splitByGrapheme: true,
      lockUniScaling: true,
    } as Partial<fabric.TextboxProps>);

    this.elementId = options.elementId;
    this.element = options.element;
    this.renderingMode = options.element?.style.renderingMode;
  }

  /**
   * Create PDFText from TextElement.
   *
   * Named `fromPdfElement` (not `fromElement`) so it doesn't clash with
   * Fabric v6's incompatible inherited static `Textbox.fromElement(HTMLElement)`.
   */
  static fromPdfElement(element: TextElement): PDFText {
    const fabricProps = boundsToFabric(element.bounds);
    const fabricTransform = transformToFabric(element.transform);

    return new PDFText(element.content, {
      elementId: element.elementId,
      element,
      ...fabricProps,
      ...fabricTransform,
      // Fabric v6/v7 defaults originX/Y to 'center', which treats left/top as
      // the object center. The parser produces top-left coords, so force
      // origin to 'left'/'top' to avoid a visual offset of width/2, height/2.
      originX: "left" as const,
      originY: "top" as const,
      fontFamily: element.style.fontFamily,
      fontSize: element.style.fontSize,
      fontWeight: element.style.fontWeight,
      fontStyle: element.style.fontStyle,
      fill: element.style.color,
      opacity: element.style.renderingMode === 3 ? 0 : element.style.opacity,
      // Word-like decorations: Fabric Textbox supports `underline`,
      // `linethrough` (strikethrough) and `textBackgroundColor` (highlight).
      underline: element.style.underline ?? false,
      linethrough: element.style.strikethrough ?? false,
      textBackgroundColor: element.style.backgroundColor ?? "",
      textAlign: element.style.textAlign,
      // RTL direction: Fabric.js supports the `direction` property on Textbox
      // to render right-to-left scripts (Arabic, Hebrew). The WASM engine
      // surfaces it from the text script; pass it through so the overlay
      // matches the PDF raster. Absent ⇒ "ltr" (Fabric default).
      direction: element.style.direction ?? "ltr",
      lineHeight: element.style.lineHeight,
      charSpacing: element.style.letterSpacing,
      selectable: !element.locked,
      visible: element.visible,
      lockMovementX: element.locked,
      lockMovementY: element.locked,
      lockRotation: element.locked,
      lockScalingX: element.locked,
      lockScalingY: element.locked,
      lockUniScaling: true,
    });
  }

  /**
   * Convert PDFText to TextElement
   */
  toElement(): Partial<TextElement> {
    return {
      elementId: this.elementId,
      type: "text",
      content: this.text || "",
      bounds: {
        x: this.left || 0,
        y: this.top || 0,
        width: this.width || 0,
        height: this.height || 0,
      },
      transform: {
        rotation: this.angle || 0,
        scaleX: this.scaleX || 1,
        scaleY: this.scaleY || 1,
        skewX: this.skewX || 0,
        skewY: this.skewY || 0,
      },
      style: {
        fontFamily: this.fontFamily || "Arial",
        fontSize: this.fontSize || 16,
        fontWeight: (this.fontWeight as "normal" | "bold") || "normal",
        fontStyle: (this.fontStyle as "normal" | "italic") || "normal",
        color: (this.fill as string) || "#000000",
        opacity: this.opacity ?? 1,
        renderingMode: this.renderingMode,
        textAlign: (this.textAlign as any) || "left",
        lineHeight: this.lineHeight || 1.16,
        letterSpacing: this.charSpacing || 0,
        underline: this.underline ?? false,
        strikethrough:
          (this as unknown as { linethrough?: boolean }).linethrough ?? false,
        backgroundColor:
          (this as unknown as { textBackgroundColor?: string })
            .textBackgroundColor || null,
        writingMode: "horizontal-tb",
        direction: ((this.direction as "ltr" | "rtl") || "ltr") as "ltr" | "rtl",
        // Preserve the metadata carried on the source element so a round-trip
        // through the canvas never drops it.
        verticalAlign: this.element?.style.verticalAlign ?? "baseline",
        originalFont: this.element?.style.originalFont ?? null,
      },
      locked: this.lockMovementX || false,
      visible: this.visible ?? true,
    };
  }

  /**
   * Update element data
   */
  updateElement(element: Partial<TextElement>): void {
    if (element.content !== undefined) {
      this.set("text", element.content);
    }
    if (element.bounds) {
      this.set({
        left: element.bounds.x,
        top: element.bounds.y,
        width: element.bounds.width,
        height: element.bounds.height,
      });
    }
    if (element.transform) {
      this.set({
        angle: element.transform.rotation,
        scaleX: element.transform.scaleX,
        scaleY: element.transform.scaleY,
        skewX: element.transform.skewX,
        skewY: element.transform.skewY,
      });
    }
    if (element.style) {
      if (element.style.renderingMode !== undefined) {
        this.renderingMode = element.style.renderingMode;
      }
      this.set({
        fontFamily: element.style.fontFamily,
        fontSize: element.style.fontSize,
        fontWeight: element.style.fontWeight,
        fontStyle: element.style.fontStyle,
        fill: element.style.color,
        opacity: this.renderingMode === 3 ? 0 : element.style.opacity,
        textAlign: element.style.textAlign,
        lineHeight: element.style.lineHeight,
        charSpacing: element.style.letterSpacing,
      });
      // Decorations are optional on partial updates — only re-apply the ones
      // actually provided so a bounds/position-only patch never clears them.
      if (element.style.underline !== undefined) {
        this.set("underline", element.style.underline);
      }
      if (element.style.strikethrough !== undefined) {
        this.set("linethrough", element.style.strikethrough);
      }
      if (element.style.backgroundColor !== undefined) {
        this.set("textBackgroundColor", element.style.backgroundColor ?? "");
      }
    }
    if (element.locked !== undefined) {
      this.set({
        selectable: !element.locked,
        lockMovementX: element.locked,
        lockMovementY: element.locked,
        lockRotation: element.locked,
        lockScalingX: element.locked,
        lockScalingY: element.locked,
      });
    }
    if (element.visible !== undefined) {
      this.set("visible", element.visible);
    }
  }
}

// Register the class with Fabric.js
