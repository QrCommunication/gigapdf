"use client";

import React, {
  useRef,
  useEffect,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslations } from "next-intl";
import type {
  PageObject,
  Tool,
  Element,
  ShapeType,
  AnnotationType,
  FieldType,
  FieldCreationKind,
  FormFieldElement,
  Bounds,
  TextStyle,
  TextElement,
} from "@giga-pdf/types";
import type { LoadedFont } from "@giga-pdf/editor";
import type { Canvas as FabricCanvas, FabricObject } from "fabric";
import { clientLogger } from "@/lib/client-logger";
// Collaboration soft-locks: the store is populated by page.tsx from socket
// events (element:locked / element:unlocked of OTHER users). This canvas mirrors
// the lock set onto its Fabric objects (grey + non-interactive + a name badge)
// so a user cannot edit an element another collaborator is editing.
import { useCollaborationStore } from "@giga-pdf/editor";
// Shared PDF-background builder — the same index-0 FabricImage construction the
// continuous-view PageCanvasHost uses, so the logic lives in one place.
import { addPdfBackground, addPdfBackgroundFromRgba, backgroundRenderScale } from "./lib/pdf-background";
// Interface structurelle du renderer partagé (même abstraction que le pool de
// la vue continue) — import type-only, aucune évaluation runtime du module.
import type { SharedRenderer } from "./lib/page-render-pool";
// Single canonical element-overlay renderer. In the continuous (Word-like)
// view, the active page mounts this same EditorCanvas in `embedded` mode, so the
// editable Fabric overlay is built identically there — never duplicated. The
// single-page editor injects its embedded-font resolver + edit-time hide-mask
// below.
import {
  renderElementsOverlay as renderElementsOverlayShared,
  // Paragraph EDIT-INTENT session (Adobe-like): a double-click on a member of
  // a coalesced paragraph group swaps the group's per-run objects for ONE
  // multi-line Textbox session; an unmodified exit restores them untouched.
  beginParagraphEditSession,
  restoreParagraphEditSession,
  sealParagraphEditSession,
} from "./render-elements";
// Pure Fabric<->Element helpers in lib/fabric-element-io.ts, so any surface that
// serialises Fabric objects back to Elements does so identically.
import {
  generateId,
  isBoldFontWeight,
  fabricObjectToElement as fabricObjectToElementImpl,
  fabricObjectToElements as fabricObjectToElementsImpl,
  sampleBackgroundUnder as sampleBackgroundUnderImpl,
  sampleBackgroundAround as sampleBackgroundAroundImpl,
  sampleInkUnder as sampleInkUnderImpl,
  parseColorToRgb,
  commitParagraphSession,
  refreshParagraphSessionAfterCommit,
} from "./lib/fabric-element-io";
import {
  beginOcrLineEditSession,
  getOcrLineEditSessionData,
  restoreOcrLineEditSession,
  sealOcrLineEditSession,
  type OcrLineEditSessionData,
  type OcrLineEditSessionRejection,
} from "./lib/ocr-line-session";
import {
  buildOcrLineCommit,
  collectOcrLineRuns,
  OCR_LINE_FONT_FAMILY,
  unionBounds,
  type OcrLineTextStyle,
} from "./lib/ocr-line";
import {
  clampInkOverflowToNeighbours,
  findNeighbourBands,
  measureInkOverflow,
} from "./lib/ocr-line-ink";
import {
  beginPdfDownload,
  clearPdfDownloadProgress,
  failPdfDownload,
  finishPdfDownload,
  getPdfDownloadProgress,
  readResponseWithProgress,
  subscribePdfDownloadProgress,
} from "./lib/pdf-download-progress";
// Real browser FontFace for the session preview — same bundled Liberation
// Sans face the engine embeds at bake time (identical metrics, no serif
// fallback drift between the on-screen width and the baked replacement).
import { ensureOcrLineFontLoaded } from "./lib/ocr-line-font";
// Word-like partial formatting: shared char-style mappers (model <-> Fabric)
// reused so setSelectionStyles / selection-style aggregation map fields the
// same way the renderer and serialiser do.
import {
  modelStyleToFabricChar,
  fabricCharToModelStyle,
  type FabricCharStyle,
} from "./lib/text-runs";
// Word-like rulers + draggable page margins. In the single-page view these are
// mounted INSIDE the canvas-container sheet (same gutter anchoring the continuous
// view uses inside PageChrome), reusing the exact same overlay + commit flow.
import { PageMarginOverlay } from "./page-margin-overlay";
import { PageRulers } from "./page-rulers";
import type { PageMargins } from "./lib/page-margins";
import type { RulerUnit } from "./lib/ruler-ticks";
// Tactile editing (mobile lot 2): per-tool touch-action, Fabric touch flags,
// touch-safe client coordinates (hand-tool pan) and app-level pinch-to-zoom.
import {
  touchActionForTool,
  allowTouchScrollingForTool,
  clientPointFromEvent,
} from "./lib/touch-interaction";
import { attachPinchZoom } from "./lib/pinch-zoom";
// Keyboard accessibility: Tab navigation, arrow nudges, Enter/Esc editing,
// Delete, Ctrl+A select-all, and aria-live announcements for screen readers.
import { useCanvasKeyboardNavigation } from "./lib/hooks/use-canvas-keyboard-navigation";
// O(1) element lookup by elementId — avoids scanning canvas.getObjects() on
// every collab lock reconcile or single-element resolution.
import { useElementIndex } from "./lib/hooks/use-element-index";

/** Zoom hard bounds (10% – 800%) shared by wheel, toolbar and fit modes. */
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
/** Multiplicative wheel/keyboard zoom step — fluid, never additive jumps. */
const WHEEL_ZOOM_FACTOR = 1.1;
/** Comfortable breathing room around the page inside the scroll viewport (px). */
const CANVAS_VIEWPORT_PADDING = 32;
/** Snap distance (canvas units) when dragging a form field near another field's edges. */
const FIELD_SNAP_DISTANCE = 4;

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * A Fabric IText in inline-edit mode, narrowed to the per-character selection
 * surface used by the Word-like partial-formatting bridge.
 */
type EditableTextObject = FabricObject & {
  isEditing?: boolean;
  selectionStart?: number;
  selectionEnd?: number;
  setSelectionStyles?: (
    styles: object,
    startIndex?: number,
    endIndex?: number,
  ) => void;
  getSelectionStyles?: (
    startIndex?: number,
    endIndex?: number,
    complete?: boolean,
  ) => FabricCharStyle[];
};

/**
 * Aggregate the style of an editing IText's current character sub-selection
 * into a model `Partial<TextStyle>`, keeping only fields CONSISTENT across the
 * whole range (mixed ⇒ field dropped). Returns `null` when the object is not
 * editing or the selection is empty (caret only). Pure — shared by the handle
 * method and the live `text:selection:changed` emitter so both agree.
 */
function aggregateSelectionStyle(
  obj: EditableTextObject | null | undefined,
): Partial<TextStyle> | null {
  if (
    !obj ||
    obj.isEditing !== true ||
    typeof obj.selectionStart !== "number" ||
    typeof obj.selectionEnd !== "number" ||
    obj.selectionStart >= obj.selectionEnd ||
    typeof obj.getSelectionStyles !== "function"
  ) {
    return null;
  }
  const perChar = obj.getSelectionStyles(
    obj.selectionStart,
    obj.selectionEnd,
    true,
  );
  if (!perChar || perChar.length === 0) return null;
  const consistent: Partial<TextStyle> = { ...fabricCharToModelStyle(perChar[0] ?? {}) };
  for (let i = 1; i < perChar.length; i++) {
    const cur = fabricCharToModelStyle(perChar[i] ?? {});
    (Object.keys(consistent) as (keyof TextStyle)[]).forEach((key) => {
      if (consistent[key] !== cur[key]) delete consistent[key];
    });
  }
  return consistent;
}

/** Actions de formatage applicables aux textes sélectionnés depuis la toolbar */
export type TextFormatAction =
  | "bold"
  | "italic"
  | "underline"
  | "alignLeft"
  | "alignCenter"
  | "alignRight";

export interface EditorCanvasHandle {
  /**
   * Ajouter une image au canvas. `target` (optionnel — Remplir & Signer) :
   * l'image est AJUSTÉE dans ce rect (ratio préservé, centrée) au lieu du
   * placement libre par défaut — utilisé pour poser une signature dans un
   * widget de champ signature. `target.widgetId` (elementId du widget) est
   * mémorisé sur l'image (`data.signedWidgetId`) : le clic suivant sur le
   * widget SÉLECTIONNE l'image posée au lieu de rouvrir le dialog de capture
   * (render-elements, routage Remplir & Signer).
   */
  addImage: (
    dataUrl: string,
    width: number,
    height: number,
    target?: {
      x: number;
      y: number;
      width: number;
      height: number;
      widgetId?: string;
    },
  ) => void;
  /** Annuler la dernière action */
  undo: () => void;
  /** Refaire la dernière action annulée */
  redo: () => void;
  /** Peut annuler */
  canUndo: () => boolean;
  /** Peut refaire */
  canRedo: () => boolean;
  /** Supprimer les éléments sélectionnés */
  deleteSelected: () => void;
  /** Dupliquer les éléments sélectionnés */
  duplicateSelected: () => void;
  /**
   * Remonter un élément au premier plan (z-order). Localise l'objet Fabric par
   * `data.elementId`, le passe devant tous les autres (Fabric v6
   * `canvas.bringObjectToFront`) et persiste l'ordre UNIQUEMENT via le `reorder`
   * op dédié (`onElementReordered` → engine `reorderElement`). N'émet PAS
   * `onElementModified` : un reorder pur ne change pas les bounds, et un op
   * `update` (redact + re-add) serait redondant et re-empilerait l'élément au
   * premier plan. No-op si l'élément n'est pas sur la page affichée.
   */
  bringToFront: (elementId: string) => void;
  /**
   * Renvoyer un élément à l'arrière-plan (z-order). Pendant du `bringToFront`
   * via `canvas.sendObjectToBack`. Persiste l'ordre UNIQUEMENT via le `reorder`
   * op dédié (`onElementReordered` → engine `reorderElement`) ; n'émet PAS
   * `onElementModified` (un `update` re-empilerait l'élément au premier plan et
   * contredirait ce sendToBack).
   */
  sendToBack: (elementId: string) => void;
  /** Obtenir les IDs des éléments sélectionnés */
  getSelectedIds: () => string[];
  /** Appliquer un formatage (gras/italique/souligné/alignement) aux textes sélectionnés */
  applyTextFormat: (action: TextFormatAction) => void;
  /**
   * Rendre sur le canvas un élément créé par un collaborateur distant.
   * Aucun événement onElementAdded n'est émis (pas de queueAdd, pas de save,
   * pas de réémission socket). L'appelant garantit que l'élément appartient
   * à la page actuellement affichée.
   */
  applyRemoteElementCreate: (element: Element) => void;
  /**
   * Appliquer la mise à jour distante d'un élément (retire/re-crée l'objet
   * Fabric via le même convertisseur que le render initial). Ignorée si
   * l'élément est sélectionné ou en cours d'édition locale (le local gagne).
   */
  applyRemoteElementUpdate: (element: Element) => void;
  /**
   * Appliquer une mise à jour LOCALE (panneau propriétés) d'un élément :
   * même retire/re-crée via le convertisseur que applyRemoteElementUpdate,
   * mais SANS la garde anti-conflit de sélection — les éléments édités via
   * le panel SONT sélectionnés par construction — et en RESTAURANT la
   * sélection (setActiveObject / ActiveSelection) après la re-création.
   * Aucun onElementModified n'est réémis (beginProgrammaticApply) et les
   * événements de sélection transitoires (discard → re-select) ne sont pas
   * forwardés à page.tsx (la sélection nette est inchangée).
   */
  applyLocalElementUpdate: (element: Element) => void;
  /**
   * Retirer du canvas un élément supprimé par un collaborateur distant.
   * No-op si l'élément n'est pas rendu sur la page affichée.
   */
  applyRemoteElementDelete: (elementId: string) => void;
  /**
   * Afficher/masquer un élément (toggle œil du panneau calques).
   * Le masquage est un OUTIL D'AFFICHAGE : l'élément RESTE dans le scene graph
   * et dans le PDF baké au save — aucune redaction n'est déclenchée. Comme
   * l'éditeur affiche le PDF en raster (les overlays sont transparents),
   * masquer = peindre un rectangle OPAQUE de la couleur de fond échantillonnée
   * par-dessus la bbox de l'élément (data.isHideMask, jamais baké car le save
   * passe par l'operations-store). L'overlay est aussi rendu non-evented pour
   * qu'un double-clic n'ouvre pas l'édition d'un élément caché. Réafficher
   * retire le masque et restaure l'interactivité selon le verrou. La
   * synchronisation du scene graph est faite par l'appelant (page.tsx).
   */
  setElementVisibility: (elementId: string, visible: boolean) => void;
  /**
   * Verrouiller/déverrouiller un élément (toggle cadenas du panneau calques).
   * Verrouillé = non sélectionnable et non réactif aux événements souris
   * (selectable=false, evented=false) ; l'objet est désélectionné s'il
   * faisait partie de la sélection active. La synchronisation du scene
   * graph est faite par l'appelant (page.tsx).
   */
  setElementLocked: (elementId: string, locked: boolean) => void;
  /**
   * Sélectionner un élément par son id (clic sur une ligne du panneau calques).
   * Trouve l'objet Fabric correspondant, le passe en objet actif et notifie la
   * sélection. Le `setActiveObject` programmatique de Fabric ne déclenche PAS
   * `selection:created` — on forwarde donc explicitement à `onSelectionChanged`
   * pour synchroniser le store + le panneau propriétés (même chemin que la
   * sélection souris).
   *
   * Retourne `true` si l'élément a été trouvé et sélectionné sur la page
   * affichée, `false` sinon (élément non rendu ici — cas du mode continu où ce
   * handle ne pilote QUE la page active : l'appelant doit alors activer la page
   * propriétaire puis re-tenter). Le booléen permet ce ré-essai déterministe
   * plutôt qu'un no-op silencieux.
   */
  selectElement: (elementId: string) => boolean;
  /**
   * Sélectionner plusieurs éléments par leurs ids (clic sur une ligne-calque :
   * met en évidence tous les membres du calque). Miroir multi de
   * `selectElement` : un seul objet trouvé → objet actif simple ; plusieurs →
   * `ActiveSelection`. Forwarde au store les ids RÉELLEMENT trouvés sur la page
   * affichée (les membres d'autres pages sont ignorés). `[]` ou aucun membre
   * trouvé ⇒ désélection.
   */
  selectElements: (elementIds: string[]) => void;
  /**
   * Collect the redaction zones drawn on the currently-displayed page, in web
   * coordinates (origin top-left, Y-down, in PDF points at scale 1 — the same
   * space as `page.dimensions`). These are transient marker rects
   * (`data.redactionMark`), never scene-graph elements: the caller lowers them
   * to PDF user-space and feeds them to the engine's `redactPii`. Returns an
   * empty array when no zone is drawn.
   */
  getRedactionMarks: () => { x: number; y: number; width: number; height: number }[];
  /** Remove every redaction marker rect from the canvas (e.g. after applying). */
  clearRedactionMarks: () => void;
  /**
   * Word-like PARTIAL formatting. When a text element is in inline-edit mode
   * with a non-empty character sub-selection, apply `patch` (bold/italic/
   * underline/strikethrough/colour/size/font) to JUST that range via Fabric's
   * `setSelectionStyles` and return `true`. Returns `false` when no text is in
   * edit mode, or the selection is empty (caret only) — the caller then falls
   * back to its whole-element style path. The character-level styles are
   * persisted as `TextElement.runs` when the edit session ends (or eagerly via
   * `flushSelectionStyle`).
   */
  applySelectionStyle: (patch: Partial<TextStyle>) => boolean;
  /**
   * The aggregated style of the current text edit sub-selection, or `null` when
   * no text is being edited / no sub-range is selected. Lets the toolbar show
   * the right active state (e.g. Bold lit when the whole selection is bold). A
   * field is present only when it is CONSISTENT across the whole selection
   * (mixed ⇒ field omitted).
   */
  getActiveTextSelectionStyle: () => Partial<TextStyle> | null;
  /** Synthetic text model for the active OCR line session, used by the toolbar. */
  getOcrLineEditElement: () => TextElement | null;
  /** Patch the whole OCR session preview without queueing a document save. */
  updateOcrLineStyle: (
    elementId: string,
    patch: Partial<TextStyle>,
  ) => boolean;
  /**
   * The rendered PDF background canvas (Fabric lower canvas) of THIS page, or
   * `null` before init. Used by the content-edit overlay to sample the paper
   * behind a text zone (so the inline editor shows the real background). In the
   * continuous view this is the ACTIVE page's canvas (the handle is routed via
   * `onCanvasReady`); reading it lazily keeps the sample tied to the page on
   * screen. Read-only — the caller never mutates the element.
   */
  getPdfCanvas: () => HTMLCanvasElement | null;
}

export interface EditorCanvasProps {
  /** Page actuelle à afficher */
  page: PageObject | null;
  /** ID du document (session backend) — utilisé pour rendre le fond PDF */
  documentId?: string | null;
  /**
   * Bytes vivants du PDF courant (le `currentPdfFile` du parent). Prioritaire
   * sur le téléchargement `/download` pour le fond de la page active : après un
   * bake (adoptModifiedPdf), le nouveau binaire est rasterisé sans re-fetch ni
   * course save/download. Un changement d'identité invalide le document en
   * cache et re-rasterise la page, même si `page.pageId` est inchangé. Absent ⇒
   * fallback sur l'ancien téléchargement par documentId.
   */
  pdfFile?: File | Blob | null;
  /**
   * Raster serveur : ne jamais télécharger le binaire pour le fond de page
   * (documents trop volumineux) — les pages sont rendues par le serveur.
   */
  remoteRaster?: boolean;
  /** Outil actif */
  tool: Tool;
  /** Niveau de zoom (1 = 100%) */
  zoom: number;
  /** Largeur du canvas */
  width?: number;
  /** Hauteur du canvas */
  height?: number;
  /**
   * Resolver for embedded PDF font names: maps the original font ID (e.g. "g_d0_f1")
   * to a CSS font-family registered via FontFace API. When the embedded font is loaded,
   * text is rendered with the SAME font as the PDF background. Returns null for unknown.
   */
  getFontFaceName?: (
    originalName: string,
    wantVariant?: { bold?: boolean; italic?: boolean },
    text?: string,
    fontId?: string,
  ) => { name: string; embedded: boolean; exact: boolean } | null;
  /**
   * True while embedded PDF fonts are still loading (the `isLoading` of
   * `useEmbeddedFonts`). The overlay first renders with FALLBACK metrics; when
   * this flips false the canvas re-renders the overlay ONCE with the exact
   * embedded subsets (correct metrics, no overlap) — no repeated flicker. Absent
   * ⇒ the one-shot is skipped (no regression; navigation still picks up fonts via
   * the renderElementsOverlay ref bridge).
   */
  fontsLoading?: boolean;
  /**
   * Granular per-font load status from `useEmbeddedFonts`. When provided, the
   * canvas performs targeted re-renders for objects using newly-loaded fonts
   * instead of a full `renderAll()` on every font completion. Falls back to the
   * legacy global re-render when absent.
   */
  embeddedFonts?: LoadedFont[];
  /** Type de forme sélectionné */
  shapeType?: ShapeType;
  /** Type d'annotation sélectionné */
  annotationType?: AnnotationType;
  /** Type de champ de formulaire sélectionné (text/checkbox/radio/dropdown) */
  fieldType?: FieldType;
  /**
   * Variante de création du champ de formulaire (palette toolbar) : raffine
   * fieldType avec multiline / date / radio_group. Prioritaire sur fieldType
   * pour la création au clic.
   */
  fieldKind?: FieldCreationKind;
  /**
   * Mode de zoom adaptatif. Quand non-null, le composant recalcule le zoom
   * au resize du viewport (ResizeObserver) et au changement de page, et le
   * remonte via onFitZoomChange. Les interactions manuelles (wheel) passent
   * par onZoomChanged — c'est au parent de remettre fitMode à null.
   */
  fitMode?: "page" | "width" | null;
  /**
   * Mode "intégré" : le composant est monté à l'intérieur d'un autre scroller
   * (le défileur continu Word-like). Dans ce mode il ne possède PAS son propre
   * viewport scrollable : pas de wrapper `overflow-auto`, pas de centrage
   * `m-auto`, pas de padding — juste le `canvas-container` dimensionné à
   * page×zoom. Le zoom est piloté par le parent (prop `zoom`), donc `fitMode`
   * est forcé à null et le wheel-zoom local (qui pilotait le scroll du wrapper)
   * laisse buller l'événement vers le scroller parent. Tout le reste (outils,
   * édition, handle impératif, callbacks, fond text-free) est identique.
   */
  embedded?: boolean;
  /**
   * Word-like running header/footer edit mode is active for this document (SL2).
   * When true, the page background raster EXCLUDES the baked `/GPHF` band so the
   * editable HeaderFooterZone overlaid on top never doubles against it.
   */
  headerFooterActive?: boolean;
  /** Zoom recalculé par un mode fit (page/width). */
  onFitZoomChange?: (zoom: number) => void;
  /**
   * Afficher les règles Word-like (et, si les marges sont connues, les marges
   * draggables). Câblé sur le même toggle « Règles & marges » de la toolbar que
   * la vue continue. Rendu UNIQUEMENT en mode standalone (single-page) : la vue
   * continue monte ses propres règles via PageSlot, donc l'EditorCanvas
   * `embedded` ne les rend jamais (sinon doublon).
   */
  showRulers?: boolean;
  /** Unité d'affichage des règles (px/mm/cm/in/pt). Défaut « mm ». */
  rulerUnit?: RulerUnit;
  /**
   * Marges (points PDF, boîte intrinsèque non-rotée) de la page affichée, ou
   * `null` si inconnues. Les marqueurs/guides draggables ne s'affichent que si
   * présentes ET `onMarginsCommit` fourni.
   */
  margins?: PageMargins | null;
  /** Commit des nouvelles marges (points PDF) après un drag règle/guide. */
  onMarginsCommit?: (margins: PageMargins) => void;
  /**
   * Contenu superposé au canvas (ex: surlignage des champs de formulaire en
   * mode Remplir). Rendu DANS le conteneur du canvas, donc positionné en
   * coordonnées page×zoom et défilant avec la page.
   */
  overlay?: React.ReactNode;
  /** Couleur de contour */
  strokeColor?: string;
  /** Couleur de remplissage */
  fillColor?: string;
  /** Épaisseur du contour */
  strokeWidth?: number;
  /** Callback quand un élément est ajouté */
  onElementAdded?: (element: Element) => void;
  /** Callback quand un élément est modifié. oldBounds = bounds AVANT
   *  cette modification (utilisé par apply-elements pour clear la zone
   *  d'origine avant de redessiner — sinon le glyphe original reste). */
  onElementModified?: (element: Element, oldBounds?: Bounds) => void;
  /**
   * Callback quand l'ordre d'empilement (z-order) d'un élément change via
   * bringToFront/sendToBack. `toFront` = remonté au premier plan (`true`) ou
   * renvoyé en arrière (`false`). Permet de persister le nouvel ordre DANS le
   * binaire PDF (engine `reorderElement`), en plus du reflet scene-graph.
   */
  onElementReordered?: (element: Element, toFront: boolean) => void;
  /** Callback quand un élément est supprimé */
  onElementRemoved?: (elementId: string) => void;
  /**
   * Freehand pencil ("draw" tool): fired on pointer-up with the completed stroke
   * as a flat `[x0, y0, x1, y1, …]` polyline ALREADY lowered to PDF user space
   * (origin bottom-left, Y-up) — the same flip every other bake uses
   * (`webBoundsToPdfRect` / pdf-engine `webToPdf`). The caller bakes it via the
   * engine's `addInk` (route `/api/pdf/ink`). Absent ⇒ the pencil tool is inert.
   */
  onInkDrawn?: (points: number[]) => void;
  /** Callback quand la sélection change */
  onSelectionChanged?: (elementIds: string[]) => void;
  /**
   * Word-like partial formatting: fired when the character sub-selection
   * INSIDE a text element being inline-edited changes (Fabric
   * `text:selection:changed`), and on edit enter/exit. Carries the aggregated
   * style of the selected range (fields consistent across it), or `null` when
   * no text is being edited / the selection is empty. Lets the formatting
   * toolbar reflect the right active state live and route style edits to the
   * selection instead of the whole element.
   */
  onTextSelectionStyleChanged?: (style: Partial<TextStyle> | null) => void;
  /** Commit one visible replacement for a line of invisible OCR runs. */
  onOcrLineEditCommit?: (
    newText: string,
    session: OcrLineEditSessionData,
  ) => Promise<void>;
  /** Report an OCR line that cannot be edited without risking the scan pixels. */
  onOcrLineEditRejected?: (reason: OcrLineEditSessionRejection) => void;
  /** Callback pour changement de zoom */
  onZoomChanged?: (zoom: number) => void;
  /** Callback appelé lorsque le canvas est prêt avec les méthodes exposées */
  onCanvasReady?: (handle: EditorCanvasHandle) => void;
  /** Callback pour les clics sur les liens hypertexte */
  onHyperlinkClick?: (linkUrl?: string | null, linkPage?: number | null) => void;
  /**
   * Fired with the live number of redaction-marker rects on the page whenever a
   * mark is drawn or removed. Lets the toolbar reflect the count and enable the
   * Apply/Clear cluster. Markers are transient overlays, never scene-graph
   * elements (see the Redaction tool).
   */
  onRedactionMarksChanged?: (count: number) => void;
  /**
   * Mode « Remplir & Signer » actif (Adobe UX). Quand vrai : un simple clic
   * dans un champ texte place le CURSEUR (enterEditing + setCursorByClick), et
   * un clic sur un widget signature ouvre le dialog de capture via
   * `onSignatureFieldClick`. Hors de ce mode le comportement design est
   * inchangé (simple clic = sélection, double clic = édition, drag = move).
   */
  fillSignActive?: boolean;
  /**
   * Remplir & Signer : clic sur un widget SIGNATURE → l'appelant ouvre le
   * SignatureCaptureDialog et insérera l'image ajustée aux bounds du widget.
   */
  onSignatureFieldClick?: (element: FormFieldElement) => void;
}

/** Tailles par défaut des widgets de formulaire, par variante de création. */
const FIELD_DEFAULT_SIZES: Record<FieldCreationKind, { width: number; height: number }> = {
  text: { width: 200, height: 30 },
  multiline: { width: 200, height: 80 },
  date: { width: 200, height: 30 },
  // 24×24 minimum : cible tactile utilisable dès la création (lot 2 mobile) —
  // en deçà, cocher au doigt une case fraîchement posée est une loterie.
  checkbox: { width: 24, height: 24 },
  radio_group: { width: 24, height: 24 },
  dropdown: { width: 200, height: 30 },
  // Liste à sélection visible : plusieurs lignes affichées d'un coup, donc
  // plus haute que la liste déroulante (combo) qui ne montre qu'une ligne.
  listbox: { width: 200, height: 76 },
};

interface NewFormFieldParams {
  elementId: string;
  kind: FieldCreationKind;
  x: number;
  y: number;
  /** Nom du champ — défaut généré depuis le type + timestamp. */
  fieldName?: string;
  /** Texte d'aide affiché dans le widget vide (éditeur uniquement). */
  placeholder?: string | null;
  /** Pour radio : valeur d'export de CE widget dans le groupe. */
  exportValue?: string;
  /** Pour radio/dropdown : liste complète des options. */
  options?: string[];
}

/**
 * Construit un FormFieldElement complet pour une création depuis la palette.
 * Source de vérité unique : stocké dans data.formFieldElement de l'objet
 * Fabric, puis re-fusionné avec les bounds réels par fabricObjectToElement.
 */
function createFormFieldElement(params: NewFormFieldParams): FormFieldElement {
  const { kind, elementId, x, y } = params;
  const size = FIELD_DEFAULT_SIZES[kind];
  const fieldType: FieldType =
    kind === "checkbox"
      ? "checkbox"
      : kind === "radio_group"
        ? "radio"
        : kind === "dropdown"
          ? "dropdown"
          : kind === "listbox"
            ? "listbox"
            : "text";
  // dropdown (combo) ET listbox (sélection visible) sont tous deux des champs
  // à options : valeur tableau + liste d'options par défaut.
  const isList = fieldType === "dropdown" || fieldType === "listbox";
  const isRadio = fieldType === "radio";
  const isCheckbox = fieldType === "checkbox";

  return {
    elementId,
    type: "form_field",
    bounds: { x, y, width: size.width, height: size.height },
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    fieldType,
    fieldName: params.fieldName ?? `${kind}_${Date.now()}`,
    // radio : value = valeur d'export du widget ; checkbox : booléen ;
    // dropdown : sélection (vide) ; text : contenu (vide).
    value: isCheckbox ? false : isRadio ? (params.exportValue ?? "") : isList ? [] : "",
    defaultValue: isCheckbox ? false : isList ? [] : "",
    options: isList || isRadio ? (params.options ?? []) : null,
    properties: {
      required: false,
      readOnly: false,
      maxLength: null,
      multiline: kind === "multiline",
      password: false,
      comb: false,
    },
    style: {
      fontFamily: "Arial",
      fontSize: 12,
      textColor: "#000000",
      backgroundColor: "#ffffff",
      borderColor: "#cccccc",
      borderWidth: 1,
      textAlign: "left",
    },
    format:
      kind === "date"
        ? { type: "date", pattern: "dd/mm/yyyy" }
        : { type: "none", pattern: null },
    placeholder: params.placeholder ?? null,
    tooltip: null,
  };
}

// Famille de police dominante parmi les éléments texte de la page courante,
// pondérée par la longueur du contenu (un paragraphe long pèse plus qu'une
// puce d'un caractère). Les nouveaux textes créés par l'utilisateur héritent
// de cette famille au lieu d'un "Arial" hardcodé, pour rester visuellement
// cohérents avec le document. Fallback "Arial" si la page n'a aucun texte.
function getDocumentDefaultFontFamily(elements: readonly Element[] | undefined): string {
  if (!elements || elements.length === 0) return "Arial";
  const familyWeights = new Map<string, number>();
  for (const element of elements) {
    if (element.type !== "text") continue;
    const family = (element.style.fontFamily || "").trim();
    if (!family) continue;
    const weight = Math.max(1, (element.content || "").length);
    familyWeights.set(family, (familyWeights.get(family) ?? 0) + weight);
  }
  let best: string | null = null;
  let bestWeight = 0;
  for (const [family, weight] of familyWeights) {
    if (weight > bestWeight) {
      best = family;
      bestWeight = weight;
    }
  }
  return best ?? "Arial";
}

// Type helper for fabric objects with custom data
interface FabricObjectWithData extends FabricObject {
  data?: { elementId?: string; [key: string]: unknown };
}

// Deterministic per-user colour for a collaboration lock badge. ElementLockInfo
// carries no colour, so we derive a stable one from the locker's user id (same
// palette family as the presence/cursor colours).
const COLLAB_LOCK_COLORS = [
  "#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899",
  "#06B6D4", "#F97316", "#14B8A6", "#6366F1", "#84CC16", "#F43F5E",
] as const;

function collabLockColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return COLLAB_LOCK_COLORS[hash % COLLAB_LOCK_COLORS.length]!;
}

/**
 * Lower a single canvas/scene point (origin top-left, Y-down — PDF points at
 * scale 1, the `page.dimensions` space) to PDF user space (origin bottom-left,
 * Y-up). The exact same flip as the panel's `webBoundsToPdfRect` (and the
 * pdf-engine `webToPdf` used by every other bake) for a zero-size box, so the
 * pencil stroke lands where every shape/text/image bake would. Used by the
 * freehand "draw" tool before emitting points to the `addInk` bake.
 */
function sceneToPdfUserPoint(
  sx: number,
  sy: number,
  geo: { width: number; height: number; rotation: 0 | 90 | 180 | 270 },
): [number, number] {
  const y = geo.height - sy;
  // rotation 180 flips X against the displayed width; 0/90/270 keep X and do a
  // plain Y-flip against the displayed height (identical to webBoundsToPdfRect).
  if ((geo.rotation ?? 0) === 180) return [geo.width - sx, y];
  return [sx, y];
}

/**
 * Retire le hit-target plein rect apparié à un élément form_field (Rect de
 * fond ajouté par render-elements, `data.hitForElementId`). À appeler partout
 * où l'objet CONTENU d'un champ est retiré/re-créé, sinon le rect orphelin
 * reste cliquable (et se ré-empile au re-render).
 */
function removeFieldHitTwin(canvas: FabricCanvas, elementId: string): void {
  const twin = canvas
    .getObjects()
    .find(
      (o) => (o as FabricObjectWithData).data?.hitForElementId === elementId,
    );
  if (twin) canvas.remove(twin);
}

/**
 * Un élément est « raster-truth » quand son VISUEL vient du raster de fond et
 * non de son overlay Fabric : image parsée (hit-target invisible), forme (le
 * raster garde les formes pour une fidélité pixel-exacte) et run OCR invisible
 * (le texte scanné est peint par le raster). Supprimer un tel overlay ne retire
 * RIEN de l'écran — d'où le tombstone peint par-dessus la bbox d'origine.
 */
function isRasterTruthData(
  data: { [key: string]: unknown } | undefined,
): boolean {
  if (!data) return false;
  // Une session d'édition OCR gère elle-même son masque.
  if (data.isOcrLineEditSession === true) return false;
  if (data.type === "shape") return true;
  if (data.type === "image" && data.isTransparentImageOverlay === true) {
    return true;
  }
  return data.isOcrInvisible === true;
}

/** Bbox scène (points PDF, origine haut-gauche) d'un objet Fabric. */
function fabricObjectBounds(obj: FabricObject): Bounds {
  const o = obj as unknown as {
    left?: number;
    top?: number;
    width?: number;
    height?: number;
    scaleX?: number;
    scaleY?: number;
    originY?: string;
  };
  const width = (o.width ?? 0) * (o.scaleX ?? 1);
  const height = (o.height ?? 0) * (o.scaleY ?? 1);
  const top = o.top ?? 0;
  return {
    x: o.left ?? 0,
    // Le texte est rendu avec originY='bottom' (top = baseline).
    y: o.originY === "bottom" ? top - height : top,
    width,
    height,
  };
}

function removedElementIds(obj: FabricObjectWithData): string[] {
  const data = obj.data;
  const runs =
    data?.isOcrLineEditSession === true && Array.isArray(data.ocrLineRuns)
      ? data.ocrLineRuns
      : data?.isParagraph === true && Array.isArray(data.paragraphRuns)
        ? data.paragraphRuns
        : null;
  if (runs && runs.length > 0) {
    return runs.flatMap((run) => {
      const elementId = (run as { elementId?: unknown }).elementId;
      return typeof elementId === "string" ? [elementId] : [];
    });
  }
  return typeof data?.elementId === "string" ? [data.elementId] : [];
}

// ─── Cache borné des documents PDF (fond de page) ───────────────────────────
// Avant ce cache, CHAQUE loadPage (chaque activation de page) refaisait
// GET /documents/{id}/download + arrayBuffer + new PDFRenderer + loadDocument :
// sur un scan de 800 pages, chaque clic retéléchargeait et reparsait tout le
// PDF. Ici, UN téléchargement + UN document parsé par documentId sont partagés
// par tous les EditorCanvas (la vue continue en REMONTE un à chaque page
// active, d'où un cache module-level et non un ref de composant).
//
// Le partage du renderer est sûr : renderPageToDataURL est synchrone à
// travers l'appel WASM (le seul await intervient après production des bytes
// PNG), et le PageRenderPool partage déjà UN renderer entre toutes les pages
// inactives de la vue continue.
//
// Garde-fous :
//  - borné à PDF_DOCUMENT_CACHE_MAX documents (LRU sur les buckets sans
//    consommateur monté) — pas de cache global illimité ;
//  - chaque EditorCanvas monté RETIENT son document ; quand le dernier
//    consommateur démonte, le renderer WASM est disposé après un TTL
//    d'oisiveté (couvre le remontage quasi-immédiat des changements de page,
//    libère la mémoire à la fermeture de l'éditeur) ;
//  - la promesse de chargement est PARTAGÉE (concurrence dédupliquée) et une
//    promesse rejetée est PURGÉE immédiatement pour permettre le retry ;
//  - le dispose est différé tant qu'un render est en vol sur le renderer.

interface CachedPdfDocument {
  renderer: SharedRenderer;
  /** Renders en vol sur le renderer partagé — dispose différé tant que > 0. */
  activeRenders: number;
}

interface PdfDocumentBucket {
  /** EditorCanvas montés consommant ce document. */
  refs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** Promesse partagée de chargement (fetch + parse dédupliqués). */
  entry: Promise<CachedPdfDocument> | null;
  /** `true` quand `entry` est un rasteriseur DISTANT (aucun binaire local). */
  remote?: boolean;
  /**
   * Identité des bytes vivants à l'origine de `entry` (File/Blob du parent), ou
   * `null` quand le document vient du téléchargement `/download`. Un changement
   * d'identité (adoptModifiedPdf → nouveau File) invalide l'entry : le fond
   * actif doit refléter le binaire courant, pas une version périmée en cache.
   */
  source: File | Blob | null;
}

/** Nombre max de documents conservés (courant + précédent). */
const PDF_DOCUMENT_CACHE_MAX = 2;
/** Délai après le dernier démontage avant dispose du renderer WASM. */
const PDF_DOCUMENT_IDLE_DISPOSE_MS = 60_000;

const pdfDocumentBuckets = new Map<string, PdfDocumentBucket>();

async function disposePdfDocumentBucket(
  docId: string,
  bucket: PdfDocumentBucket,
): Promise<void> {
  if (pdfDocumentBuckets.get(docId) === bucket) {
    pdfDocumentBuckets.delete(docId);
  }
  if (bucket.idleTimer) {
    clearTimeout(bucket.idleTimer);
    bucket.idleTimer = null;
  }
  const entry = await (bucket.entry ?? Promise.resolve(null)).catch(() => null);
  if (entry) {
    try {
      entry.renderer.dispose();
    } catch (err) {
      clientLogger.warn("[EditorCanvas] PDF cache renderer dispose failed:", err);
    }
  }
}

function schedulePdfDocumentDispose(docId: string, bucket: PdfDocumentBucket): void {
  if (bucket.idleTimer) clearTimeout(bucket.idleTimer);
  bucket.idleTimer = setTimeout(() => {
    bucket.idleTimer = null;
    requestPdfDocumentDispose(docId, bucket);
  }, PDF_DOCUMENT_IDLE_DISPOSE_MS);
}

/** Dispose le bucket si plus personne ne le consomme ; diffère sinon. */
function requestPdfDocumentDispose(docId: string, bucket: PdfDocumentBucket): void {
  if (bucket.refs > 0) return;
  if (bucket.idleTimer) {
    clearTimeout(bucket.idleTimer);
    bucket.idleTimer = null;
  }
  const entry = bucket.entry;
  if (!entry) {
    void disposePdfDocumentBucket(docId, bucket);
    return;
  }
  void entry.then(
    (loaded) => {
      if (bucket.refs > 0) return; // re-consommé entre-temps
      if (loaded.activeRenders > 0) {
        // Un render est encore en vol sur le renderer partagé : réessayer.
        schedulePdfDocumentDispose(docId, bucket);
        return;
      }
      void disposePdfDocumentBucket(docId, bucket);
    },
    () => void disposePdfDocumentBucket(docId, bucket),
  );
}

function pdfDocumentBucketFor(docId: string): PdfDocumentBucket {
  const existing = pdfDocumentBuckets.get(docId);
  if (existing) {
    // LRU : rafraîchir la position du bucket.
    pdfDocumentBuckets.delete(docId);
    pdfDocumentBuckets.set(docId, existing);
    return existing;
  }
  const bucket: PdfDocumentBucket = {
    refs: 0,
    idleTimer: null,
    entry: null,
    source: null,
    remote: false,
  };
  pdfDocumentBuckets.set(docId, bucket);
  // Cap borné : évincer le plus ancien bucket sans consommateur monté.
  while (pdfDocumentBuckets.size > PDF_DOCUMENT_CACHE_MAX) {
    let evicted = false;
    for (const [id, other] of pdfDocumentBuckets) {
      if (id !== docId && other.refs === 0) {
        requestPdfDocumentDispose(id, other);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }
  return bucket;
}

/**
 * Dispose un renderer évincé par un changement de bytes vivants, en différant
 * tant qu'un render est en vol dessus (même garde que le TTL d'oisiveté). Les
 * `refs` du bucket restent attachés aux consommateurs montés : on ne peut pas
 * les utiliser ici, d'où une scrutation courte de `activeRenders`.
 */
function retirePdfDocumentEntry(entry: Promise<CachedPdfDocument>): void {
  void entry.then(
    (loaded) => {
      const disposeWhenIdle = (): void => {
        if (loaded.activeRenders > 0) {
          setTimeout(disposeWhenIdle, 250);
          return;
        }
        try {
          loaded.renderer.dispose();
        } catch (err) {
          clientLogger.warn("[EditorCanvas] retired PDF renderer dispose failed:", err);
        }
      };
      disposeWhenIdle();
    },
    () => {
      // Entry rejetée : loadDocument en échec a déjà disposé son renderer.
    },
  );
}

/**
 * Document PDF partagé pour `docId` : UN fetch + UN parse par document, la
 * promesse en vol étant dédupliquée entre appelants concurrents. Une promesse
 * rejetée est purgée du cache — l'appel suivant retente le chargement.
 *
 * `liveBytes` (File/Blob courant du parent) est prioritaire sur le
 * téléchargement : le fond actif reflète ainsi le binaire vivant sans course
 * save/download. Quand son identité change (adoptModifiedPdf), l'entry
 * périmée est évincée (dispose différé) et le document est re-ouvert sur les
 * nouveaux bytes. Absent ⇒ fallback sur l'ancien GET /download.
 */
/**
 * Documents trop volumineux pour être téléchargés par le navigateur (scans de
 * plusieurs centaines de Mo) : le fond de page est alors rendu page par page
 * par le serveur (`/api/pdf/session-page-raster`, même raster SANS texte), et
 * le binaire n'est chargé que plus tard (première édition / sauvegarde).
 */
const remoteRasterDocs = new Set<string>();

/** Active/désactive le raster serveur pour un document (appelé par le composant). */
export function setRemoteRasterDocument(docId: string, enabled: boolean): void {
  if (enabled) remoteRasterDocs.add(docId);
  else remoteRasterDocs.delete(docId);
}

/** Rasteriseur distant : même contrat que le renderer WASM, sans binaire local. */
function createRemoteRenderer(docId: string): SharedRenderer {
  return {
    async loadDocument(): Promise<void> {
      // Aucun binaire à charger : les pages sont demandées au serveur.
    },
    async renderPageToDataURL(
      pageNumber: number,
      options?: { scale?: number },
    ): Promise<string> {
      const { getAuthToken } = await import("@/lib/api");
      const token = await getAuthToken();
      const response = await fetch("/api/pdf/session-page-raster", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          documentId: docId,
          page: pageNumber,
          scale: options?.scale ?? 1,
        }),
      });
      if (!response.ok) {
        throw new Error(`Remote page raster failed (HTTP ${response.status})`);
      }
      const blob = await response.blob();
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error("read failed"));
        reader.readAsDataURL(blob);
      });
    },
    dispose(): void {
      // Rien à disposer.
    },
  } as unknown as SharedRenderer;
}

function getPdfDocument(
  docId: string,
  liveBytes?: File | Blob | null,
): Promise<CachedPdfDocument> {
  const bucket = pdfDocumentBucketFor(docId);
  const source = liveBytes ?? null;
  // Le mode distant a été désactivé (retour au raster local) : évincer l'entrée
  // distante en cache, sinon le canvas continuerait de demander les pages au
  // serveur sans jamais télécharger le binaire.
  if (bucket.entry && bucket.remote && !remoteRasterDocs.has(docId)) {
    bucket.entry = null;
    bucket.remote = false;
  }
  if (!source && remoteRasterDocs.has(docId)) {
    // Raster serveur : aucune promesse de téléchargement, aucun binaire en RAM.
    if (!bucket.entry) {
      bucket.source = null;
      bucket.remote = true;
      bucket.entry = Promise.resolve({
        renderer: createRemoteRenderer(docId),
        activeRenders: 0,
      });
    }
    return bucket.entry;
  }
  if (bucket.entry && bucket.source !== source) {
    // Les bytes vivants ont changé : le renderer en cache est périmé.
    retirePdfDocumentEntry(bucket.entry);
    bucket.entry = null;
  }
  if (!bucket.entry) {
    bucket.source = source;
    const pending = (async (): Promise<CachedPdfDocument> => {
      let arrayBuffer: ArrayBuffer;
      if (source) {
        arrayBuffer = await source.arrayBuffer();
      } else {
        const { getAuthToken } = await import("@/lib/api");
        const token = await getAuthToken();
        // Le binaire d'un scan de plusieurs centaines de pages pèse lourd : on
        // le lit en STREAMING et on publie l'avancement, sinon le canvas reste
        // blanc sans aucune étape visible (ni aperçu).
        beginPdfDownload(docId);
        try {
          const response = await fetch(
            `/backend-api/api/v1/documents/${docId}/download`,
            {
              credentials: "include",
              headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            },
          );
          if (!response.ok) {
            throw new Error(`PDF download failed (HTTP ${response.status})`);
          }
          arrayBuffer = await readResponseWithProgress(docId, response);
          finishPdfDownload(docId);
        } catch (downloadErr) {
          failPdfDownload(
            docId,
            downloadErr instanceof Error
              ? downloadErr.message
              : "network error",
          );
          throw downloadErr;
        }
      }
      // Renderer de raster PARTAGÉ : worker quand le navigateur l'autorise,
      // sinon repli automatique sur le chemin direct historique (`PDFRenderer`
      // sur le thread principal) — mêmes pixels, aucune erreur. Import dynamique
      // pour éviter les problèmes SSR.
      //
      // La page active passe par sa variante ASYNCHRONE (`renderPageToRgbaAsync`)
      // : le raster wasm ne bloque plus le thread principal pendant le
      // changement de page ou le zoom.
      const { createRasterRenderer } = await import("./lib/raster-worker-renderer");
      const renderer: SharedRenderer = createRasterRenderer();
      try {
        await renderer.loadDocument(arrayBuffer);
        // Document ouvert : l'étape « téléchargement » est terminée, l'overlay
        // n'a plus de raison d'être (le spinner de raster prend le relais).
        clearPdfDownloadProgress(docId);
      } catch (loadErr) {
        // Ne jamais cacher un renderer dont le document n'a pas pu s'ouvrir.
        renderer.dispose();
        throw loadErr;
      }
      return { renderer, activeRenders: 0 };
    })();
    bucket.entry = pending;
    pending.catch(() => {
      if (bucket.entry === pending) bucket.entry = null;
    });
  }
  return bucket.entry;
}

/** Retient le document tant qu'un EditorCanvas consommateur est monté. */
function retainPdfDocument(docId: string): void {
  const bucket = pdfDocumentBucketFor(docId);
  bucket.refs += 1;
  if (bucket.idleTimer) {
    clearTimeout(bucket.idleTimer);
    bucket.idleTimer = null;
  }
}

function releasePdfDocument(docId: string): void {
  const bucket = pdfDocumentBuckets.get(docId);
  if (!bucket || bucket.refs <= 0) return;
  bucket.refs -= 1;
  if (bucket.refs === 0) {
    schedulePdfDocumentDispose(docId, bucket);
  }
}

/** @internal Tests uniquement : vide le cache module-level (isolation). */
export async function __clearPdfDocumentCacheForTests(): Promise<void> {
  for (const [docId, bucket] of Array.from(pdfDocumentBuckets.entries())) {
    bucket.refs = 0;
    await disposePdfDocumentBucket(docId, bucket);
  }
}

/**
 * Canvas de l'éditeur PDF avec support Fabric.js.
 * Chaque élément est indépendant et éditable.
 */
export function EditorCanvas({
  page,
  documentId,
  pdfFile = null,
  remoteRaster = false,
  tool,
  zoom,
  width = 800,
  height = 600,
  getFontFaceName,
  fontsLoading = false,
  embeddedFonts,
  shapeType = "rectangle",
  annotationType = "highlight",
  fieldType = "text",
  fieldKind = "text",
  fitMode: fitModeProp = null,
  embedded = false,
  headerFooterActive = false,
  onFitZoomChange,
  showRulers = false,
  rulerUnit = "mm",
  margins = null,
  onMarginsCommit,
  overlay,
  strokeColor = "#000000",
  fillColor = "transparent",
  strokeWidth = 2,
  onElementAdded,
  onElementModified,
  onElementReordered,
  onElementRemoved,
  onInkDrawn,
  onSelectionChanged,
  onTextSelectionStyleChanged,
  onOcrLineEditCommit,
  onOcrLineEditRejected,
  onZoomChanged,
  onCanvasReady,
  onHyperlinkClick,
  onRedactionMarksChanged,
  fillSignActive = false,
  onSignatureFieldClick,
}: EditorCanvasProps) {
  // En mode intégré, le parent (défileur continu) possède le zoom : on neutralise
  // tout mode "fit" local (qui réécrirait le zoom depuis le viewport interne
  // absent). En mode standalone, comportement inchangé.
  const fitMode = embedded ? null : fitModeProp;

  // Remplir & Signer : flags LIVE lus par les handlers souris de
  // render-elements (attachés UNE fois par canvas). Stampés sur l'instance
  // Fabric pour que le mode s'applique/se retire sans ré-attacher les
  // listeners ni re-render l'overlay.
  const fillSignActiveRef = useRef(fillSignActive);
  fillSignActiveRef.current = fillSignActive;
  const onSignatureFieldClickRef = useRef(onSignatureFieldClick);
  onSignatureFieldClickRef.current = onSignatureFieldClick;
  useEffect(() => {
    const canvas = fabricRef.current as
      | (FabricCanvas & {
          _gigaFillSignMode?: boolean;
          _gigaOnSignatureFieldClick?: (element: unknown) => void;
        })
      | null;
    if (!canvas) return;
    canvas._gigaFillSignMode = fillSignActive;
    canvas._gigaOnSignatureFieldClick = (element: unknown) =>
      onSignatureFieldClickRef.current?.(element as FormFieldElement);
  });
  const t = useTranslations("editor.canvas");
  const containerRef = useRef<HTMLDivElement>(null);
  // Assigné IMPÉRATIVEMENT (plus via ref JSX) : le <canvas> est créé et attaché
  // à containerRef dans l'effet d'init Fabric, car fabric v7 le déplace dans son
  // propre wrapper `.canvas-container` — laisser React le gérer provoquerait un
  // removeChild fantôme (NotFoundError) au démontage en mode continu.
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fabricRef = useRef<FabricCanvas | null>(null);

  // Keyboard accessibility layer: Tab order, arrow nudges, Enter/Esc editing,
  // Delete, Ctrl+A, and aria-live announcements for screen readers.
  const { canvasWrapperRef, ariaLiveText } = useCanvasKeyboardNavigation(
    fabricRef.current,
  );
  // O(1) element lookup by elementId — replaces O(n) canvas.getObjects() scans
  // in applyCollabLocks and single-element resolution paths.
  const { getElementById, forEachIndexed, rebuildIndex } = useElementIndex(fabricRef);
  const rebuildIndexRef = useRef(rebuildIndex);
  rebuildIndexRef.current = rebuildIndex;
  const previousPageRef = useRef<string | null>(null);
  // Conteneur scrollable (viewport) — référence directe, JAMAIS de
  // traversée DOM upperCanvasEl.parentElement (fragile aux changements de
  // structure JSX, et le wrapper a maintenant un niveau intermédiaire m-auto).
  const scrollWrapperRef = useRef<HTMLDivElement>(null);

  // Ref pour documentId (évite les closures stale dans loadPage)
  const documentIdRef = useRef(documentId);
  // Miroir ref des bytes vivants : loadPage (deps []) lit la valeur COURANTE,
  // pas celle du premier render.
  const pdfFileRef = useRef<File | Blob | null>(pdfFile);
  // Identité du dernier pdfFile chargé — un changement re-déclenche loadPage
  // même si page.pageId est stable (bake sans re-parse, ou re-parse à ids
  // stables), pour que le fond actif suive le binaire vivant. Initialisé à
  // pdfFile (et non undefined) : le montage charge via l'effet d'init Fabric
  // (qui ne passe pas par l'effet [page]), donc un premier re-render avec un
  // nouvel objet page à pageId/pdfFile stables ne doit PAS re-déclencher loadPage.
  const previousPdfFileRef = useRef<File | Blob | null>(pdfFile);

  // Indicateur de rendu du fond PDF (raster WASM) pendant loadPage. La ref de
  // génération invalide les loadPage périmés (interrompus par un changement de
  // page) : seul le chargement actif peut masquer l'indicateur.
  const [isRenderingBackground, setIsRenderingBackground] = useState(false);
  // Raster serveur (documents trop volumineux pour être téléchargés).
  useEffect(() => {
    if (!documentId) return;
    setRemoteRasterDocument(documentId, remoteRaster === true);
    return () => setRemoteRasterDocument(documentId, false);
  }, [documentId, remoteRaster]);
  // Progression du téléchargement du binaire (seule étape du chargement absente
  // des phases de useDocument) : sans elle, le canvas reste blanc sans explication.
  // Store externe → useSyncExternalStore (aucun setState synchrone dans un effet).
  const downloadProgress = useSyncExternalStore(
    useCallback(
      (onStoreChange: () => void) =>
        documentId
          ? subscribePdfDownloadProgress(documentId, onStoreChange)
          : () => {},
      [documentId],
    ),
    useCallback(
      () => (documentId ? getPdfDownloadProgress(documentId) : null),
      [documentId],
    ),
    () => null,
  );
  const loadPageGenerationRef = useRef(0);
  /**
   * Demande de raster du fond de la page ACTIVE en vol sur le renderer partagé.
   *
   * La page active rasterise dans un Web Worker : le rendu ne bloque plus le
   * thread principal, mais il faut alors pouvoir l'ABANDONNER quand il devient
   * inutile (changement de page, changement de bytes vivants, démontage), sinon
   * le worker continue de rasteriser une page que plus personne ne regarde et
   * bloque sa file pour les suivantes.
   *
   * `token` = la génération `loadPage` qui a émis la demande : seule cette
   * génération a le droit de désinscrire sa propre demande.
   */
  const pendingRasterRef = useRef<{
    token: number;
    renderer: SharedRenderer;
    pageNumber: number;
    scale: number;
  } | null>(null);

  /** Abandonne le raster de fond en vol (no-op s'il n'y en a pas). */
  const cancelPendingRaster = useCallback(() => {
    const pending = pendingRasterRef.current;
    if (!pending) return;
    pendingRasterRef.current = null;
    try {
      pending.renderer.cancelRender?.(pending.pageNumber, { scale: pending.scale });
    } catch (err) {
      clientLogger.warn("[EditorCanvas] cancelRender du fond actif impossible :", err);
    }
  }, []);

  // Refs for callbacks to avoid stale closures in Fabric.js event handlers
  const onElementAddedRef = useRef(onElementAdded);
  const onElementModifiedRef = useRef(onElementModified);
  const onElementReorderedRef = useRef(onElementReordered);
  const onElementRemovedRef = useRef(onElementRemoved);
  const onSelectionChangedRef = useRef(onSelectionChanged);
  const onTextSelectionStyleChangedRef = useRef(onTextSelectionStyleChanged);
  const onOcrLineEditCommitRef = useRef(onOcrLineEditCommit);
  const onOcrLineEditRejectedRef = useRef(onOcrLineEditRejected);
  onOcrLineEditCommitRef.current = onOcrLineEditCommit;
  onOcrLineEditRejectedRef.current = onOcrLineEditRejected;
  const onZoomChangedRef = useRef(onZoomChanged);
  const onHyperlinkClickRef = useRef(onHyperlinkClick);
  const onRedactionMarksChangedRef = useRef(onRedactionMarksChanged);
  const onInkDrawnRef = useRef(onInkDrawn);

  // Paragraph edit-intent session plumbing: the loaded Fabric module (the
  // session Textbox is constructed outside loadPage) + the LIVE embedded-font
  // resolver (per-run character styles), both read through refs because the
  // text-editing handlers are memoised once.
  const fabricModuleRef = useRef<typeof import("fabric") | null>(null);
  const getFontFaceNameRef = useRef(getFontFaceName);
  getFontFaceNameRef.current = getFontFaceName;

  // Freehand pencil ("draw" tool) live-capture state. While drawing, the stroke
  // is a transient Fabric preview; on pointer-up it is lowered to PDF user space
  // and emitted via onInkDrawn (the real `/Ink` annotation then comes back on
  // re-parse). Held in refs because the Fabric handlers are bound once at init.
  const isInkingRef = useRef(false);
  const inkScenePointsRef = useRef<number[]>([]); // flat scene coords [x0,y0,…]
  const inkPreviewRef = useRef<FabricObject | null>(null);

  // Refs for tool options to avoid stale closures
  const toolRef = useRef(tool);
  const shapeTypeRef = useRef(shapeType);
  const annotationTypeRef = useRef(annotationType);
  const fieldTypeRef = useRef(fieldType);
  const fieldKindRef = useRef(fieldKind);
  const strokeColorRef = useRef(strokeColor);
  const fillColorRef = useRef(fillColor);
  const strokeWidthRef = useRef(strokeWidth);
  const zoomRef = useRef(zoom);
  // Dimensions de la page courante (points PDF) — nécessaires au resize du
  // canvas DOM dans les handlers Fabric enregistrés une seule fois.
  const pageDimsRef = useRef<{ width: number; height: number; rotation: 0 | 90 | 180 | 270 }>({
    width: width,
    height: height,
    rotation: 0,
  });

  // Invite de saisie rapide pour la création d'un GROUPE de boutons radio :
  // le clic avec fieldKind="radio_group" ouvre ce mini-formulaire (nom du
  // groupe + options, une par ligne) au lieu de poser un objet immédiatement.
  const [radioPrompt, setRadioPrompt] = useState<{ x: number; y: number } | null>(null);
  const [radioGroupName, setRadioGroupName] = useState("");
  const [radioOptionsText, setRadioOptionsText] = useState("");
  // Ouvert depuis le handler mouse:down de Fabric (closure d'init) — passe
  // par une ref pour accéder au setState + aux traductions sans stale closure.
  const openRadioPromptRef = useRef<((x: number, y: number) => void) | null>(null);

  // Zoom + pan refs:
  //   zoomFromWheelRef = true  → the [zoom] useEffect must skip its own
  //                              zoomToPoint call because the wheel handler
  //                              already applied it (cursor-centered).
  //   isSpaceDownRef           → tracks the Space key for "hold-to-pan" UX.
  //   isPanningRef + panStart  → tracks an in-progress pan drag.
  const zoomFromWheelRef = useRef(false);
  // Miroir ref de `embedded` : lu par le handler mouse:wheel (enregistré une
  // seule fois à l'init de Fabric) pour laisser le ctrl+molette buller vers le
  // scroller parent au lieu de piloter un wrapper interne inexistant.
  const embeddedRef = useRef(embedded);
  useEffect(() => {
    embeddedRef.current = embedded;
  }, [embedded]);
  // Mirror ref of `headerFooterActive`: read inside `loadPage` (a stable-closure
  // callback with deps []) so a freshly-rendered background excludes the baked
  // `/GPHF` band whenever H/F edit mode is on, without re-creating loadPage.
  const headerFooterActiveRef = useRef(headerFooterActive);
  useEffect(() => {
    headerFooterActiveRef.current = headerFooterActive;
  }, [headerFooterActive]);
  const isSpaceDownRef = useRef(false);
  const isPanningRef = useRef(false);
  const panStartRef = useRef<{
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  // Police par défaut des nouveaux textes : famille dominante de la page
  // courante. Valeur dérivée memoïsée — aucun état React supplémentaire,
  // donc aucun re-render parasite. Le miroir ref est nécessaire car le
  // handler mouse:down est enregistré UNE seule fois à l'init de Fabric
  // (closure stale sans ref, même pattern que toolRef/strokeColorRef).
  const pageElements = page?.elements;
  const pageRef = useRef(page);
  pageRef.current = page;
  const documentDefaultFontFamily = useMemo(
    () => getDocumentDefaultFontFamily(pageElements),
    [pageElements],
  );
  const documentDefaultFontFamilyRef = useRef(documentDefaultFontFamily);

  // Update refs when props change
  useEffect(() => {
    documentIdRef.current = documentId;
    pdfFileRef.current = pdfFile;
    onElementAddedRef.current = onElementAdded;
    onElementModifiedRef.current = onElementModified;
    onElementReorderedRef.current = onElementReordered;
    onElementRemovedRef.current = onElementRemoved;
    onSelectionChangedRef.current = onSelectionChanged;
    onTextSelectionStyleChangedRef.current = onTextSelectionStyleChanged;
    onZoomChangedRef.current = onZoomChanged;
    onHyperlinkClickRef.current = onHyperlinkClick;
    onRedactionMarksChangedRef.current = onRedactionMarksChanged;
    onInkDrawnRef.current = onInkDrawn;
    toolRef.current = tool;
    shapeTypeRef.current = shapeType;
    annotationTypeRef.current = annotationType;
    fieldTypeRef.current = fieldType;
    fieldKindRef.current = fieldKind;
    strokeColorRef.current = strokeColor;
    fillColorRef.current = fillColor;
    strokeWidthRef.current = strokeWidth;
    zoomRef.current = zoom;
    documentDefaultFontFamilyRef.current = documentDefaultFontFamily;
    if (page?.dimensions) {
      pageDimsRef.current = {
        width: page.dimensions.width,
        height: page.dimensions.height,
        rotation: page.dimensions.rotation,
      };
    }
    openRadioPromptRef.current = (x: number, y: number) => {
      setRadioGroupName(`groupe_${Date.now().toString(36)}`);
      setRadioOptionsText(
        [1, 2, 3].map((n) => `${t("defaultOption")} ${n}`).join("\n"),
      );
      setRadioPrompt({ x, y });
    };
  });

  // Retient le document PDF partagé tant que CET EditorCanvas est monté : le
  // cache module-level ne dispose le renderer WASM qu'après démontage du
  // dernier consommateur (+ TTL d'oisiveté), ce qui couvre le remontage
  // quasi-immédiat des changements de page en vue continue.
  useEffect(() => {
    if (!documentId) return;
    retainPdfDocument(documentId);
    return () => releasePdfDocument(documentId);
  }, [documentId]);

  // Historique pour undo/redo
  const [historyStack, setHistoryStack] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  // Ref pour historyIndex — évite les closures stale dans saveHistory
  const historyIndexRef = useRef(-1);
  useEffect(() => { historyIndexRef.current = historyIndex; }, [historyIndex]);
  const isUpdatingHistoryRef = useRef(false);
  const deletingObjectsRef = useRef(new WeakSet<FabricObject>());
  // Compteur de mutations programmatiques en vol (loadPage, undo/redo,
  // application d'événements de collaboration distants). isUpdatingHistoryRef
  // reste actif tant qu'AU MOINS une mutation est en cours : avec un booléen
  // brut, deux opérations asynchrones entrelacées (ex: un create distant dont
  // le chargement d'image chevauche un loadPage) verraient la première
  // réactiver object:added pendant que la seconde ajoute encore ses objets —
  // d'où un onElementAdded parasite → queueAdd + réémission socket (écho).
  const programmaticApplyDepthRef = useRef(0);
  const beginProgrammaticApply = useCallback(() => {
    programmaticApplyDepthRef.current += 1;
    isUpdatingHistoryRef.current = true;
  }, []);
  const endProgrammaticApply = useCallback(() => {
    programmaticApplyDepthRef.current = Math.max(
      0,
      programmaticApplyDepthRef.current - 1,
    );
    if (programmaticApplyDepthRef.current === 0) {
      isUpdatingHistoryRef.current = false;
    }
  }, []);

  // --- Collaboration soft-locks: mirror the lock set onto Fabric objects -----
  // `elementLocks` holds the locks held by OTHER users (page.tsx bridges the
  // socket events into the store). We mirror them onto the CURRENT page's
  // objects: a locked object becomes non-interactive + greyed, with a coloured
  // overlay and a name badge. Idempotent — a `__collabLocked` marker plus a
  // saved restore snapshot let us apply once and restore exactly on unlock.
  // Runs inside begin/endProgrammaticApply so the badge/overlay adds never emit
  // element events (handleObjectAdded is gated on isUpdatingHistoryRef).
  const elementLocks = useCollaborationStore((s) => s.elementLocks);
  const elementLocksRef = useRef(elementLocks);
  elementLocksRef.current = elementLocks;

  const applyCollabLocks = useCallback(() => {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const locks = elementLocksRef.current;
    const fabricModule = fabricModuleRef.current;

    beginProgrammaticApply();
    try {
      // 1) Drop badges/overlays whose element is no longer locked.
      // Badges are auxiliary objects without elementId, so they are not in
      // the element index — a targeted scan is still required here.
      const badges = canvas
        .getObjects()
        .filter(
          (o) =>
            typeof (o as FabricObjectWithData).data?.__collabLockBadgeFor ===
            "string",
        );
      for (const badge of badges) {
        const forId = (badge as FabricObjectWithData).data
          ?.__collabLockBadgeFor as string;
        if (!locks.has(forId)) canvas.remove(badge);
      }

      // 2) Reconcile locked/unlocked state via O(1) index lookups instead of
      // scanning every canvas object. We iterate over the lock set (typically
      // much smaller than the total object count) to apply locks, then do a
      // targeted pass over currently-marked objects to clear stale locks.
      const lockedElementIds = new Set<string>();
      for (const [elementId, lock] of locks.entries()) {
        const obj = getElementById(elementId);
        if (!obj) continue;
        const data = (obj as FabricObjectWithData).data;
        if (
          data?.__collabLockBadgeFor ||
          data?.isPdfBackground ||
          data?.isHideMask ||
          data?.isRasterTombstone ||
          data?.redactionMark
        ) {
          continue;
        }

        lockedElementIds.add(elementId);
        const marked = data?.__collabLocked === true;
        const fo = obj as FabricObject;

        if (lock && !marked) {
          (obj as FabricObjectWithData).data = {
            ...data,
            __collabLocked: true,
            __collabLockRestore: {
              selectable: fo.selectable,
              evented: fo.evented,
              hasControls: fo.hasControls,
              hasBorders: fo.hasBorders,
              opacity: fo.opacity,
            },
          };
          // Can't keep editing an object a peer just locked.
          const isSelected = canvas
            .getActiveObjects()
            .some(
              (a) => (a as FabricObjectWithData).data?.elementId === elementId,
            );
          if (isSelected) canvas.discardActiveObject();
          fo.set({
            selectable: false,
            evented: false,
            hasControls: false,
            hasBorders: false,
            opacity: (fo.opacity ?? 1) * 0.5,
          });

          // Colour overlay + name badge (best-effort — needs the fabric module).
          if (fabricModule) {
            try {
              const bb = fo.getBoundingRect();
              const color = collabLockColor(lock.lockedBy);
              const overlay = new fabricModule.Rect({
                left: bb.left,
                top: bb.top,
                width: bb.width,
                height: bb.height,
                originX: "left",
                originY: "top",
                fill: color,
                opacity: 0.12,
                selectable: false,
                evented: false,
                hoverCursor: "default",
              });
              (overlay as FabricObjectWithData).data = {
                __collabLockBadgeFor: elementId,
                __collabLock: true,
              };
              canvas.add(overlay);
              const label = lock.lockedByName || "…";
              const badge = new fabricModule.Text(` 🔒 ${label} `, {
                left: bb.left,
                top: Math.max(0, bb.top - 16),
                originX: "left",
                originY: "top",
                fontSize: 12,
                fontFamily: "sans-serif",
                fill: "#ffffff",
                backgroundColor: color,
                selectable: false,
                evented: false,
                hoverCursor: "default",
              });
              (badge as FabricObjectWithData).data = {
                __collabLockBadgeFor: elementId,
                __collabLock: true,
              };
              canvas.add(badge);
            } catch (err) {
              clientLogger.warn(
                "[EditorCanvas] collab lock badge failed:",
                err,
              );
            }
          }
        } else if (!lock && marked) {
          const restore = data?.__collabLockRestore as
            | {
                selectable?: boolean;
                evented?: boolean;
                hasControls?: boolean;
                hasBorders?: boolean;
                opacity?: number;
              }
            | undefined;
          fo.set({
            selectable: restore?.selectable ?? true,
            evented: restore?.evented ?? true,
            hasControls: restore?.hasControls ?? true,
            hasBorders: restore?.hasBorders ?? true,
            opacity: restore?.opacity ?? 1,
          });
          const rest = { ...(data as Record<string, unknown>) };
          delete rest.__collabLocked;
          delete rest.__collabLockRestore;
          (obj as FabricObjectWithData).data = rest;
        }
      }

      // 3) Clear stale locks: elements still marked __collabLocked but no
      // longer present in the lock set (peer unlocked or session expired).
      // These are NOT covered by the loop above since they are absent from
      // `locks`. We scan only the indexed elements that carry the mark
      // rather than every canvas object.
      forEachIndexed((obj, elementId) => {
        const data = (obj as FabricObjectWithData).data;
        if (data?.__collabLocked !== true) return;
        if (lockedElementIds.has(elementId)) return;
        const restore = data?.__collabLockRestore as
          | {
              selectable?: boolean;
              evented?: boolean;
              hasControls?: boolean;
              hasBorders?: boolean;
              opacity?: number;
            }
          | undefined;
        (obj as FabricObject).set({
          selectable: restore?.selectable ?? true,
          evented: restore?.evented ?? true,
          hasControls: restore?.hasControls ?? true,
          hasBorders: restore?.hasBorders ?? true,
          opacity: restore?.opacity ?? 1,
        });
        const rest = { ...(data as Record<string, unknown>) };
        delete rest.__collabLocked;
        delete rest.__collabLockRestore;
        (obj as FabricObjectWithData).data = rest;
      });

      canvas.requestRenderAll();
    } finally {
      endProgrammaticApply();
    }
  }, [beginProgrammaticApply, endProgrammaticApply, getElementById, forEachIndexed]);

  // `loadPage` (memoised `[]`) reads the latest reconciler through this ref,
  // exactly like `renderElementsOverlayRef`.
  const applyCollabLocksRef = useRef(applyCollabLocks);
  applyCollabLocksRef.current = applyCollabLocks;

  // Live reconcile whenever the lock set changes (peer lock / unlock / expiry).
  useEffect(() => {
    applyCollabLocks();
  }, [elementLocks, applyCollabLocks]);

  // --- Architecture zoom/pan (CHOIX DOCUMENTÉ) -----------------------------
  // viewportTransform Fabric = SCALE PUR [z,0,0,z,0,0] + canvas DOM
  // redimensionné à page×zoom + scroll NATIF du wrapper overflow-auto.
  // L'ancienne approche mélangeait zoomToPoint (translation dans le vpt) et
  // resize DOM : le contenu Fabric se décalait dans sa boîte DOM et le haut
  // de page devenait inaccessible (flex items-center + overflow). Avec un
  // vpt scale-only : scène → pixels canvas = scène × zoom (déterministe),
  // pan = scrollLeft/Top natifs (scrollbars visibles dans les 2 axes), et
  // les conversions pointeur→scène de Fabric (e.scenePoint) restent exactes
  // sous n'importe quel zoom + scroll — la création d'éléments tombe au bon
  // endroit.
  //
  // applyZoomAtClientPoint : applique un zoom en préservant le point
  // (clientX, clientY) — le pixel logique sous le curseur reste sous le
  // curseur. anchor=null → pas de correction de scroll (cas initial).
  const applyZoomAtClientPoint = useCallback(
    (newZoom: number, anchor: { x: number; y: number } | null): number => {
      const canvas = fabricRef.current;
      if (!canvas) return newZoom;
      const clamped = clampZoom(newZoom);
      const oldZoom = canvas.getZoom() || 1;
      const wrapper = scrollWrapperRef.current;
      const upperEl = canvas.upperCanvasEl as HTMLCanvasElement | undefined;

      // Point de scène sous l'ancre AVANT le changement (vpt scale pur :
      // scène = (client - origineCanvas) / zoom).
      let sceneAnchor: { x: number; y: number } | null = null;
      if (anchor && wrapper && upperEl) {
        const rect = upperEl.getBoundingClientRect();
        sceneAnchor = {
          x: (anchor.x - rect.left) / oldZoom,
          y: (anchor.y - rect.top) / oldZoom,
        };
      }

      const pageW = pageDimsRef.current.width;
      const pageH = pageDimsRef.current.height;
      canvas.setViewportTransform([clamped, 0, 0, clamped, 0, 0]);
      canvas.setDimensions({ width: pageW * clamped, height: pageH * clamped });
      // Le conteneur React garde des width/height inline : on les synchronise
      // immédiatement pour que l'étendue scrollable soit correcte AVANT le
      // re-render React (sinon la correction de scroll serait clampée).
      if (containerRef.current) {
        containerRef.current.style.width = `${pageW * clamped}px`;
        containerRef.current.style.height = `${pageH * clamped}px`;
      }
      canvas.requestRenderAll();

      if (anchor && wrapper && upperEl && sceneAnchor) {
        // Re-mesure APRÈS resize (reflow synchrone) : la position du canvas
        // dans le contenu scrollable peut changer (marges auto du centrage).
        const rect = upperEl.getBoundingClientRect();
        const wrapperRect = wrapper.getBoundingClientRect();
        const offsetLeft = rect.left - wrapperRect.left + wrapper.scrollLeft;
        const offsetTop = rect.top - wrapperRect.top + wrapper.scrollTop;
        wrapper.scrollLeft =
          sceneAnchor.x * clamped + offsetLeft - (anchor.x - wrapperRect.left);
        wrapper.scrollTop =
          sceneAnchor.y * clamped + offsetTop - (anchor.y - wrapperRect.top);
      }
      return clamped;
    },
    [],
  );
  // Miroir ref : le handler mouse:wheel est enregistré une seule fois à
  // l'init de Fabric (même pattern que toolRef).
  const applyZoomAtClientPointRef = useRef(applyZoomAtClientPoint);
  useEffect(() => {
    applyZoomAtClientPointRef.current = applyZoomAtClientPoint;
  }, [applyZoomAtClientPoint]);

  // Zoom "fit" : calcule le zoom pour voir toute la page (page) ou toute la
  // largeur (width) dans le viewport, padding confortable déduit.
  const computeFitZoom = useCallback(
    (mode: "page" | "width"): number | null => {
      const wrapper = scrollWrapperRef.current;
      if (!wrapper) return null;
      const pageW = pageDimsRef.current.width;
      const pageH = pageDimsRef.current.height;
      if (pageW <= 0 || pageH <= 0) return null;
      // U7: subtract ruler width when active so fit-width zoom accounts for the
      // space consumed by the vertical ruler (~30px). Without this, the page is
      // scaled slightly too large and its right edge bleeds behind the sidebar.
      const rulerOffset = showRulers ? 30 : 0;
      const availW = wrapper.clientWidth - CANVAS_VIEWPORT_PADDING * 2 - rulerOffset;
      const availH = wrapper.clientHeight - CANVAS_VIEWPORT_PADDING * 2;
      if (availW <= 0 || availH <= 0) return null;
      const zoomForMode =
        mode === "width" ? availW / pageW : Math.min(availW / pageW, availH / pageH);
      return clampZoom(zoomForMode);
    },
    [],
  );

  const onFitZoomChangeRef = useRef(onFitZoomChange);
  useEffect(() => {
    onFitZoomChangeRef.current = onFitZoomChange;
  });

  // Tant que fitMode est actif, recalcul au resize du viewport
  // (ResizeObserver) et au changement de page. Dès que l'utilisateur zoome
  // manuellement, le parent remet fitMode à null et cet effet se désabonne.
  useEffect(() => {
    if (!fitMode) return;
    const wrapper = scrollWrapperRef.current;
    if (!wrapper) return;
    const recompute = () => {
      const fitZoom = computeFitZoom(fitMode);
      if (fitZoom !== null && Math.abs(fitZoom - zoomRef.current) > 0.001) {
        onFitZoomChangeRef.current?.(fitZoom);
      }
    };
    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [fitMode, page, computeFitZoom]);

  // Ref pour tracker le contenu original des textes (pour detecter les vraies modifications)
  const originalContentRef = useRef<Map<string, string>>(new Map());
  // Tracks elementIds for which text:editing:exited just fired and forwarded
  // an update. Fabric v6 also fires object:modified right after exitEditing()
  // (because exitEditing() mutates the object's fill/textBackgroundColor),
  // and without this guard the same edit gets queued twice — visible in the
  // baked PDF as two superposed glyphs in different fonts (g_d0_f7 + g_d0_f8
  // captured in v32 of fe6cd5d3-1f7f-42e3-b3c3-3d04a9d07abd).
  const recentlyForwardedTextEditRef = useRef<Map<string, number>>(new Map());
  const TEXT_EDIT_DEDUPE_WINDOW_MS = 250;
  // Map des bounds connus PAR elementId AVANT chaque modification. Sans
  // cette source, queueUpdate envoie les NOUVELLES bounds comme oldBounds
  // → updateText() côté pdf-engine clear la mauvaise zone et l'ancien
  // glyphe parsé du PDF reste visible (texte dupliqué). On capture les
  // bounds initiaux à chaque load + à chaque création/modification, et
  // on les passe au callback onElementModified pour qu'apply-elements
  // ait la bonne zone à effacer.
  const lastKnownBoundsRef = useRef<Map<string, Bounds>>(new Map());
  // Bounds d'origine des éléments raster-truth, capturés au moment où le raster
  // de fond a été rendu : c'est CETTE zone que le raster continue de peindre
  // après une suppression (l'overlay Fabric, lui, n'est qu'un hit-target
  // invisible). C'est donc la zone à couvrir par un tombstone.
  const rasterBoundsRef = useRef<Map<string, Bounds>>(new Map());
  // Tombstones posés (elementId → page + bounds + jeton de révision du raster).
  // Ré-appliqués à chaque loadPage de la MÊME révision de raster (changement
  // de page, remontage), et abandonnés dès que les bytes vivants changent
  // (bake) : le raster ne contient alors plus l'élément supprimé.
  const rasterTombstonesRef = useRef<
    Map<string, { pageId: string; bounds: Bounds; token: File | Blob | null }>
  >(new Map());
  const loadedPageIdRef = useRef<string | null>(null);
  // The IText currently in inline-edit mode (set on text:editing:entered,
  // cleared on exit). Word-like partial formatting targets THIS object's live
  // character selection (`selectionStart`/`selectionEnd`) so the toolbar can
  // apply bold/italic/colour/… to a SUB-RANGE instead of the whole element.
  const editingTextRef = useRef<FabricObjectWithData | null>(null);
  // elementIds whose per-character `styles` map was mutated during the current
  // edit session (via applySelectionStyle). Drained on text:editing:exited so
  // the style change is forwarded for the PDF bake even when `content` is
  // unchanged. A Set keyed by elementId (idempotent — one forward per element).
  const selectionStyleDirtyRef = useRef<Set<string>>(new Set());
  const openOcrLineEditSessionRef = useRef<
    ((obj: FabricObjectWithData) => Promise<FabricObject | null>) | null
  >(null);
  // Set when an OCR line commit succeeds: the post-commit history entry must
  // be captured AFTER the bake reload (loadPage with the new raster + fresh
  // scene), never on the sealed-session canvas — that snapshot would carry
  // the OLD background without the line (session/mask are excludeFromExport)
  // and redo would repaint a stale raster over the baked one.
  const pendingOcrBakeHistoryRef = useRef(false);

  // Sauvegarder l'état dans l'historique
  // Utilise historyIndexRef pour éviter une closure stale (sinon saveHistory est
  // recréé à chaque changement d'index, ce qui force la recréation de tous ses
  // dépendants et provoque des re-rendus en cascade).
  const saveHistory = useCallback(
    (canvas: FabricCanvas) => {
      const json = JSON.stringify(canvas.toObject(["data"]));
      setHistoryStack((prev) => {
        const newStack = prev.slice(0, historyIndexRef.current + 1);
        return [...newStack, json];
      });
      setHistoryIndex((prev) => prev + 1);
    },
    [] // stable — lit historyIndexRef.current au moment de l'appel
  );

  // Confirme la création d'un groupe de boutons radio : pose un widget radio
  // par option (tous partagent le fieldName du groupe → un seul champ PDF à
  // N widgets au bake) + un label texte à droite de chaque bouton (le label
  // est du contenu de page, comme dans les éditeurs PDF pro — le widget
  // AcroForm ne porte pas de libellé). Chaque canvas.add déclenche
  // handleObjectAdded → onElementAdded → queue + scene graph, le flux normal.
  const handleConfirmRadioGroup = useCallback(async () => {
    const prompt = radioPrompt;
    const canvas = fabricRef.current;
    setRadioPrompt(null);
    if (!prompt || !canvas) return;
    const options = radioOptionsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (options.length === 0) return;
    // Charset AcroForm sûr pour le nom de champ.
    const safeName =
      radioGroupName.trim().replace(/[^A-Za-z0-9_.\-]/g, "_") ||
      `radio_${Date.now()}`;
    const { Group, Circle, IText } = await import("fabric");
    const SPACING = 30;
    options.forEach((option, index) => {
      const elementId = generateId();
      const widgetY = prompt.y + index * SPACING;
      const element = createFormFieldElement({
        elementId,
        kind: "radio_group",
        x: prompt.x,
        y: widgetY,
        fieldName: safeName,
        exportValue: option,
        options,
      });
      const widget = new Group(
        [
          new Circle({
            left: 0,
            top: 0,
            radius: 9,
            fill: "#ffffff",
            stroke: "#555555",
            strokeWidth: 1.5,
          }),
        ],
        { left: prompt.x, top: widgetY },
      );
      (widget as FabricObjectWithData).data = {
        elementId,
        formFieldType: "radio",
        fieldName: safeName,
        exportValue: option,
        options,
        formFieldElement: element,
      };
      canvas.add(widget);

      const label = new IText(option, {
        left: prompt.x + 26,
        top: widgetY + 1,
        fontSize: 13,
        fontFamily: documentDefaultFontFamilyRef.current,
        fill: "#000000",
      });
      (label as FabricObjectWithData).data = { elementId: generateId() };
      canvas.add(label);
    });
    canvas.renderAll();
    saveHistory(canvas);
  }, [radioPrompt, radioOptionsText, radioGroupName, saveHistory]);

  // Convertir un objet Fabric.js en Element
  const fabricObjectToElement = useCallback(
    (obj: FabricObjectWithData): Element | null =>
      fabricObjectToElementImpl(obj),
    [],
  );

  // Forward a modified Fabric object to the parent for the PDF bake. Most
  // objects map 1:1 to a single Element, but a COALESCED PARAGRAPH (multi-line
  // Textbox, `data.isParagraph`) decomposes into its individual line runs via
  // fabricObjectToElements — each run is forwarded with its OWN tracked
  // oldBounds (the per-run zone to clear) so the bake stays lossless. For a
  // single-element object this behaves exactly like the previous
  // `fabricObjectToElement` + forward. Returns the elements it forwarded (so the
  // caller can refresh per-element bounds tracking / dedupe).
  // Suppression des événements de sélection pendant applyLocalElementUpdate :
  // le retire/re-crée passe par discardActiveObject → selection:cleared puis
  // setActiveObject → selection:created. Forwarder ces transitions ferait
  // flasher le store (sélection vide un tick) → le properties panel se
  // démonterait/remonterait et l'input en cours de frappe perdrait le focus.
  // La sélection NETTE étant identique avant/après, on ne forward rien.
  const suppressSelectionEventsRef = useRef(false);

  // Handlers d'événements - using refs to avoid stale closures
  const handleSelectionChange = useCallback(() => {
    if (suppressSelectionEventsRef.current) return;
    if (!fabricRef.current) return;
    const activeObjects = fabricRef.current.getActiveObjects();
    const ids = Array.from(
      new Set(
        activeObjects.flatMap((obj) => {
          const data = (obj as FabricObjectWithData).data;
          if (data?.isParagraphSession === true && Array.isArray(data.paragraphRuns)) {
            return data.paragraphRuns.flatMap((run) => {
              const elementId = (run as { elementId?: unknown }).elementId;
              return typeof elementId === "string" ? [elementId] : [];
            });
          }
          return typeof data?.elementId === "string" ? [data.elementId] : [];
        }),
      ),
    );
    onSelectionChangedRef.current?.(ids);
  }, []);

  // Type de modification pour distinguer position/contenu/style
  type ModificationType = 'position' | 'content' | 'style';

  // Sample the actual paper / band colour beneath a text overlay, so that
  // when the user enters edit mode we can mask the underlying PDF glyph
  // with a SOLID matching the real background (e.g. the red banner under
  // "Somme à payer le 04 Juin 2025"), instead of a hardcoded white block
  // that would cover the design. Reads pixels just OUTSIDE the bbox on
  // all four sides so the glyph itself never contaminates the sample.
  // Returns rgb() string, or null if the canvas is unreadable (cross-
  // origin tainted, scaled to 0, etc.).
  const sampleBackgroundUnder = useCallback(
    (
      obj: FabricObject,
      textRgb?: [number, number, number] | null,
    ): string | null => sampleBackgroundUnderImpl(obj, textRgb),
    [],
  );


  // --- Masquage réel d'un élément "caché" (toggle œil du panneau calques) ---
  //
  // L'éditeur affiche le PDF comme un BITMAP raster (fond non-éditable) ; les
  // éléments du scene graph sont des overlays Fabric TRANSPARENTS au-dessus (le
  // texte a fill rgba(0,0,0,0), il ne sert que de hit-target d'édition — le
  // visuel vient du raster). Passer un overlay `visible=false` ne cache donc
  // RIEN : son contenu reste peint dans le raster. Pour réellement masquer un
  // élément, on peint un rectangle OPAQUE de la couleur de fond échantillonnée
  // (même mécanisme que le masquage d'édition : sampleBackgroundUnder) par-
  // dessus sa bbox. Le masque porte data.isHideMask + elementId pour être
  // retiré au toggle, et n'est JAMAIS sélectionnable/evented ni baké dans le
  // PDF (le save passe par l'operations-store, pas par canvas.getObjects()).

  /** Retire le masque de visibilité d'un élément (s'il existe). */
  const removeHideMask = useCallback(
    (canvas: FabricCanvas, elementId: string): void => {
      const mask = canvas
        .getObjects()
        .find(
          (o) =>
            (o as FabricObjectWithData).data?.isHideMask === true &&
            (o as FabricObjectWithData).data?.elementId === elementId,
        );
      if (mask) canvas.remove(mask);
    },
    [],
  );

  /**
   * Pose (ou repose) un masque opaque couvrant la bbox de `target`, échantillonné
   * sur le fond raster réel. Idempotent : retire d'abord un éventuel masque
   * existant pour le même élément. À appeler dans une fenêtre programmatique
   * (beginProgrammaticApply) — le Rect ajouté ne doit pas remonter via
   * object:added ni être confondu avec un élément éditable.
   */
  const applyHideMask = useCallback(
    async (canvas: FabricCanvas, target: FabricObjectWithData): Promise<void> => {
      const elementId = target.data?.elementId;
      if (!elementId) return;
      removeHideMask(canvas, elementId);

      const o = target as unknown as {
        left?: number;
        top?: number;
        width?: number;
        height?: number;
        scaleX?: number;
        scaleY?: number;
        originY?: string;
        angle?: number;
      };
      const left = o.left ?? 0;
      const top = o.top ?? 0;
      const width = (o.width ?? 0) * (o.scaleX ?? 1);
      const height = (o.height ?? 0) * (o.scaleY ?? 1);
      // Le texte est rendu avec originY='bottom' (top = baseline). Translate vers
      // un coin haut-gauche pour que le masque couvre la zone du glyphe.
      const topLeftY = o.originY === "bottom" ? top - height : top;
      // Marge de 1px tout autour : l'anti-aliasing des glyphes du raster déborde
      // légèrement de la bbox — sans marge un liseré fantôme reste visible.
      const PAD = 1;

      // Couleur de fond : échantillon live autour de l'élément (gère bannières
      // colorées / cartes / dégradés), sinon blanc si canvas illisible (CORS).
      const fillColour =
        sampleBackgroundUnder(target as FabricObject) ?? "#ffffff";

      const { Rect } = await import("fabric");
      const mask = new Rect({
        left: left - PAD,
        top: topLeftY - PAD,
        width: width + PAD * 2,
        height: height + PAD * 2,
        originX: "left",
        originY: "top",
        angle: o.angle ?? 0,
        fill: fillColour,
        stroke: undefined,
        strokeWidth: 0,
        selectable: false,
        evented: false,
        hasControls: false,
        hasBorders: false,
        excludeFromExport: true,
      });
      (mask as FabricObjectWithData).data = { isHideMask: true, elementId };
      canvas.add(mask);
      // Placer le masque JUSTE AU-DESSUS du fond PDF (index 1) : il recouvre le
      // raster mais reste SOUS les autres overlays éditables, donc cacher un
      // élément ne masque pas accidentellement ceux qui passent par-dessus.
      const bgIndex = canvas
        .getObjects()
        .findIndex((o2) => (o2 as FabricObjectWithData).data?.isPdfBackground);
      canvas.moveObjectTo(mask, bgIndex >= 0 ? bgIndex + 1 : 0);
    },
    [removeHideMask, sampleBackgroundUnder],
  );

  /**
   * Peint un « tombstone » opaque sur la bbox d'origine d'un élément
   * raster-truth supprimé.
   *
   * Pourquoi : le fond de page est un RASTER (images, formes et texte scanné
   * inclus) et l'overlay Fabric d'un élément parsé est un hit-target INVISIBLE.
   * Retirer l'overlay ne retire donc rien de l'écran — l'élément reste peint par
   * le raster alors qu'il est bien supprimé à l'export. Ce rectangle opaque,
   * échantillonné AUTOUR de la bbox (jamais dedans : pour un scan pleine page
   * l'intérieur contient l'élément lui-même), rend la suppression visible
   * immédiatement. Il n'est jamais sélectionnable, jamais exporté, jamais baké
   * (le save passe par l'operations-store) et survit au re-render de la page
   * tant que la révision du raster n'a pas changé.
   */
  const applyRasterTombstone = useCallback(
    (
      canvas: FabricCanvas,
      pageId: string,
      elementId: string,
      bounds: Bounds,
    ): void => {
      const fabricModule = fabricModuleRef.current;
      if (!fabricModule) return;
      const existing = canvas.getObjects().find((o) => {
        const data = (o as FabricObjectWithData).data;
        return data?.isRasterTombstone === true && data?.elementId === elementId;
      });
      if (existing) canvas.remove(existing);

      const fill =
        sampleBackgroundAroundImpl(
          canvas as unknown as {
            lowerCanvasEl?: HTMLCanvasElement;
            getZoom?: () => number;
          },
          bounds,
        ) ?? "#ffffff";
      const PAD = 1;
      const mask = new fabricModule.Rect({
        left: bounds.x - PAD,
        top: bounds.y - PAD,
        width: bounds.width + PAD * 2,
        height: bounds.height + PAD * 2,
        originX: "left",
        originY: "top",
        angle: 0,
        fill,
        stroke: undefined,
        strokeWidth: 0,
        selectable: false,
        evented: false,
        hasControls: false,
        hasBorders: false,
        excludeFromExport: true,
      });
      (mask as FabricObjectWithData).data = {
        isRasterTombstone: true,
        elementId,
      };
      canvas.add(mask);
      // Juste au-dessus du fond PDF, sous les overlays éditables — même
      // empilement que les masques de visibilité.
      const bgIndex = canvas
        .getObjects()
        .findIndex((o) => (o as FabricObjectWithData).data?.isPdfBackground);
      canvas.moveObjectTo(mask, bgIndex >= 0 ? bgIndex + 1 : 0);

      rasterTombstonesRef.current.set(elementId, {
        pageId,
        bounds: { ...bounds },
        token: pdfFileRef.current,
      });
    },
    [],
  );

  /**
   * Rend visible un élément raster-truth qui vient d'être DÉPLACÉ / redimensionné
   * / restylé.
   *
   * Avant ce correctif, l'overlay (hit-target invisible) revenait à opacity 0 /
   * fill transparent à la désélection alors que le raster continuait de peindre
   * l'élément à sa position d'ORIGINE : l'élément semblait « revenir » au lieu
   * d'être déplacé. On pose donc un tombstone sur la zone d'origine du raster et
   * on promeut l'overlay comme vérité visible (`data.promotedToOverlay`, que
   * `attachShapeStyleReveal` ne re-masque plus).
   */
  const promoteRasterTruthOverlay = useCallback(
    (obj: FabricObjectWithData): void => {
      const data = obj.data;
      if (data?.type !== "image" && data?.type !== "shape") return;
      if (!isRasterTruthData(data)) return;
      if (data?.promotedToOverlay === true) return;
      const canvas = fabricRef.current;
      const elementId = data?.elementId;
      if (!canvas || typeof elementId !== "string") return;

      // 1. Couvrir la zone que le raster peint toujours (bounds de parse).
      const original = rasterBoundsRef.current.get(elementId);
      if (original) {
        applyRasterTombstone(
          canvas,
          loadedPageIdRef.current ?? "",
          elementId,
          original,
        );
      }

      // 2. L'overlay devient la vérité visible, à sa nouvelle position.
      if (data?.type === "image") {
        const lazyUrl = data.lazyImageUrl;
        if (typeof lazyUrl === "string" && lazyUrl.length > 0) {
          // The overlay was a Rect hit-target (the raster painted the image, so
          // the pixels were never decoded). Now that it becomes the visible
          // truth, load them and swap the object in place.
          const fabricModule = fabricModuleRef.current;
          if (fabricModule) {
            void fabricModule.FabricImage.fromURL(lazyUrl, {
              crossOrigin: "anonymous",
            })
              .then((img) => {
                const target = fabricRef.current;
                if (!target) return;
                const placement = (data.lazyImagePlacement ?? {}) as {
                  scaleX?: number;
                  scaleY?: number;
                  skewX?: number;
                  skewY?: number;
                  compositeOp?: string;
                };
                const source = obj as unknown as {
                  left?: number;
                  top?: number;
                  angle?: number;
                  selectable?: boolean;
                  evented?: boolean;
                  visible?: boolean;
                };
                img.set({
                  left: source.left ?? 0,
                  top: source.top ?? 0,
                  originX: "left",
                  originY: "top",
                  angle: source.angle ?? 0,
                  scaleX: placement.scaleX ?? 1,
                  scaleY: placement.scaleY ?? 1,
                  opacity:
                    typeof data.originalOpacity === "number"
                      ? data.originalOpacity
                      : 1,
                  selectable: source.selectable ?? true,
                  evented: source.evented ?? true,
                  visible: source.visible ?? true,
                  ...(Math.abs(placement.skewX ?? 0) > 0.001 ||
                  Math.abs(placement.skewY ?? 0) > 0.001
                    ? { skewX: placement.skewX ?? 0, skewY: placement.skewY ?? 0 }
                    : {}),
                  ...(placement.compositeOp
                    ? { globalCompositeOperation: placement.compositeOp }
                    : {}),
                });
                const promoted: Record<string, unknown> = {
                  ...data,
                  promotedToOverlay: true,
                };
                delete promoted.lazyImageUrl;
                delete promoted.lazyImagePlacement;
                (img as FabricObjectWithData).data = promoted;
                beginProgrammaticApply();
                try {
                  const index = target.getObjects().indexOf(obj as never);
                  target.remove(obj as never);
                  target.insertAt(
                    index >= 0 ? index : target.getObjects().length,
                    img,
                  );
                  target.requestRenderAll();
                } finally {
                  endProgrammaticApply();
                }
              })
              .catch((err) => {
                clientLogger.error(
                  "[EditorCanvas] lazy image promotion failed:",
                  elementId,
                  err,
                );
              });
            return;
          }
        }
        const opacity =
          typeof data.originalOpacity === "number" ? data.originalOpacity : 1;
        obj.set({ opacity });
      } else if (data?.type === "shape") {
        obj.set({
          fill:
            typeof data.originalFill === "string"
              ? data.originalFill
              : "transparent",
          stroke:
            typeof data.originalStroke === "string"
              ? data.originalStroke
              : "transparent",
          strokeWidth:
            typeof data.originalStrokeWidth === "number"
              ? data.originalStrokeWidth
              : 0,
          ...(Array.isArray(data.originalStrokeDashArray)
            ? { strokeDashArray: [...(data.originalStrokeDashArray as number[])] }
            : {}),
        });
      } else {
        // Run OCR invisible : son flux de session/masque gère déjà le visuel.
        return;
      }
      (obj as FabricObjectWithData).data = {
        ...data,
        promotedToOverlay: true,
      };
    },
    [applyRasterTombstone],
  );

  /**
   * Promeut l'objet qui vient d'être re-créé par un update (panneau propriétés
   * ou collaborateur distant) : `renderElementsOverlay` le recrée comme
   * hit-target invisible, alors que le raster peint toujours l'élément à sa
   * position d'origine — sans ceci, un déplacement au panneau ne se voit pas.
   */
  const promoteRecreatedElement = useCallback(
    (canvas: FabricCanvas, elementId: string): void => {
      const recreated = canvas
        .getObjects()
        .find((o) => {
          const data = (o as FabricObjectWithData).data;
          return (
            data?.elementId === elementId &&
            data?.isRasterTombstone !== true &&
            data?.isHideMask !== true
          );
        }) as FabricObjectWithData | undefined;
      if (recreated) promoteRasterTruthOverlay(recreated);
    },
    [promoteRasterTruthOverlay],
  );

  const forwardElementModified = useCallback(
    (obj: FabricObjectWithData): Element[] => {
      // Un élément raster-truth déplacé doit devenir visible (tombstone sur sa
      // zone d'origine) AVANT d'être forwardé au bake.
      promoteRasterTruthOverlay(obj);
      const elements = fabricObjectToElementsImpl(obj);
      for (const element of elements) {
        const oldBounds = lastKnownBoundsRef.current.get(element.elementId);
        lastKnownBoundsRef.current.set(element.elementId, element.bounds);
        onElementModifiedRef.current?.(element, oldBounds);
      }
      return elements;
    },
    [promoteRasterTruthOverlay],
  );

  /**
   * Mesure l'étendue RÉELLE de l'encre autour d'une ligne OCR, pour étendre le
   * masque de la session ET le patch moteur.
   *
   * Les boîtes OCR sont des approximations : sur un vrai scan, les glyphes
   * débordent (graisses, ascendantes, bruit de papier). Le patch ne remplit que
   * le quadrilatère demandé, donc sans cette mesure l'ancienne ligne reste
   * visible autour du nouveau texte — l'effet « ça duplique au lieu de
   * remplacer ». L'extension est plafonnée à 6 pt et arrêtée au MILIEU de
   * l'interligne pour ne jamais mordre l'encre d'une ligne voisine.
   */
  const measureOcrMaskPad = useCallback(
    (
      canvas: FabricCanvas,
      lineRuns: readonly TextElement[],
      pageElements: readonly Element[],
      maskColor: string,
    ): { left: number; top: number; right: number; bottom: number } | null => {
      const lower = (
        canvas as unknown as { lowerCanvasEl?: HTMLCanvasElement }
      ).lowerCanvasEl;
      const ctx = lower?.getContext("2d");
      if (!lower || !ctx) return null;
      const zoom = canvas.getZoom?.() ?? 1;
      if (!(zoom > 0)) return null;
      const bounds = unionBounds(lineRuns);
      const MAX_PAD = 6;
      const x0 = Math.max(0, Math.floor((bounds.x - MAX_PAD) * zoom));
      const y0 = Math.max(0, Math.floor((bounds.y - MAX_PAD) * zoom));
      const x1 = Math.min(
        lower.width,
        Math.ceil((bounds.x + bounds.width + MAX_PAD) * zoom),
      );
      const y1 = Math.min(
        lower.height,
        Math.ceil((bounds.y + bounds.height + MAX_PAD) * zoom),
      );
      if (x1 <= x0 || y1 <= y0) return null;
      let data: Uint8ClampedArray;
      try {
        data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      } catch {
        return null; // canvas tainted (CORS)
      }
      const background = parseColorToRgb(maskColor) ?? [255, 255, 255];
      const overflow = measureInkOverflow(
        data,
        {
          widthPx: x1 - x0,
          heightPx: y1 - y0,
          originX: x0 / zoom,
          originY: y0 / zoom,
          scale: zoom,
        },
        bounds,
        { background, maxPad: MAX_PAD },
      );
      const clamped = clampInkOverflowToNeighbours(
        overflow,
        bounds,
        findNeighbourBands(pageElements, bounds),
      );
      if (
        clamped.left === 0 &&
        clamped.top === 0 &&
        clamped.right === 0 &&
        clamped.bottom === 0
      ) {
        return null;
      }
      return clamped;
    },
    [],
  );

  const openOcrLineEditSession = useCallback(
    async (obj: FabricObjectWithData): Promise<FabricObject | null> => {
      // EVERY refusal path must release the member's Fabric inline editing:
      // the invisible Tr3 IText was already entered by the double-click, and
      // leaving it editing keeps its hidden textarea focused — it silently
      // captures every keystroke. Exiting fires text:editing:exited, which
      // the isOcrInvisible guard short-circuits (no network, no restore).
      const releaseMemberEditing = (): void => {
        const editable = obj as FabricObjectWithData & {
          isEditing?: boolean;
          exitEditing?: () => void;
        };
        if (editable.isEditing) editable.exitEditing?.();
        const liveCanvas = fabricRef.current;
        if (liveCanvas && liveCanvas.getActiveObject() === obj) {
          liveCanvas.discardActiveObject();
          liveCanvas.requestRenderAll();
        }
      };
      const canvas = fabricRef.current;
      const fabricModule = fabricModuleRef.current;
      const currentPage = pageRef.current;
      if (
        !canvas ||
        !fabricModule ||
        !currentPage ||
        !onOcrLineEditCommitRef.current ||
        toolRef.current !== "select" ||
        fillSignActiveRef.current
      ) {
        releaseMemberEditing();
        return null;
      }
      // A SEALED session is a committed leftover awaiting the post-bake
      // re-render — it must never block (or impersonate) a fresh edit.
      const findLiveSession = () =>
        canvas
          .getObjects()
          .find(
            (candidate) =>
              (candidate as FabricObjectWithData).data
                ?.isOcrLineEditSession === true &&
              (candidate as FabricObjectWithData).data?.ocrLineSealed !== true,
          );
      const existing = findLiveSession();
      if (existing) {
        releaseMemberEditing();
        return existing;
      }

      // Register the REAL bundled Liberation Sans FontFace before the IText
      // measures/paints — a serif fallback would drift from the baked metrics.
      const fontReady = await ensureOcrLineFontLoaded();
      if (!fontReady) {
        onOcrLineEditRejectedRef.current?.("font-unavailable");
        releaseMemberEditing();
        return null;
      }
      // Re-check after the await: the canvas may have been re-inited, the
      // tool/page changed, the member removed, or another session opened.
      if (
        fabricRef.current !== canvas ||
        toolRef.current !== "select" ||
        fillSignActiveRef.current ||
        pageRef.current !== currentPage ||
        !canvas.getObjects().includes(obj as FabricObject)
      ) {
        releaseMemberEditing();
        return null;
      }
      const openedMeanwhile = findLiveSession();
      if (openedMeanwhile) {
        releaseMemberEditing();
        return openedMeanwhile;
      }

      const memberId = obj.data?.elementId;
      const seed = currentPage.elements.find(
        (element) => element.elementId === memberId && element.type === "text",
      );
      if (!seed || seed.type !== "text") {
        releaseMemberEditing();
        return null;
      }
      const lineRuns = collectOcrLineRuns(currentPage.elements, seed);
      const currentText =
        (obj as FabricObjectWithData & { text?: string }).text || "";
      if (memberId) originalContentRef.current.set(memberId, currentText);
      const editable = obj as FabricObjectWithData & {
        isEditing?: boolean;
        exitEditing?: () => void;
      };
      if (editable.isEditing) editable.exitEditing?.();

      const textColor =
        sampleInkUnderImpl(obj as FabricObject) ??
        (typeof obj.data?.originalFill === "string"
          ? obj.data.originalFill
          : "#000000");
      const cachedSample = obj.data?._bgSample;
      const maskColor =
        (typeof cachedSample === "string" ? cachedSample : null) ??
        sampleBackgroundUnder(obj as FabricObject, parseColorToRgb(textColor)) ??
        "#ffffff";
      beginProgrammaticApply();
      try {
        // L'encre scannée déborde souvent des boîtes OCR : sans cette extension,
        // le patch moteur laisserait les glyphes d'origine visibles autour du
        // texte de remplacement.
        const maskPad = measureOcrMaskPad(
          canvas,
          lineRuns,
          currentPage.elements,
          maskColor,
        );
        const result = beginOcrLineEditSession(
          canvas,
          fabricModule,
          obj as FabricObject,
          lineRuns,
          {
            pageNumber: currentPage.pageNumber,
            pageRotation: currentPage.dimensions.rotation,
            maskColor,
            textColor,
            ...(typeof obj.data?.rotation0 === "number"
              ? { rotation: obj.data.rotation0 }
              : {}),
            ...(maskPad ? { maskPad } : {}),
          },
        );
        if (!result.ok) {
          onOcrLineEditRejectedRef.current?.(result.reason);
          releaseMemberEditing();
          return null;
        }
        return result.session;
      } catch (err) {
        clientLogger.warn("[EditorCanvas] OCR line session open failed:", err);
        releaseMemberEditing();
        return null;
      } finally {
        endProgrammaticApply();
      }
    },
    [
      beginProgrammaticApply,
      endProgrammaticApply,
      sampleBackgroundUnder,
      measureOcrMaskPad,
    ],
  );
  openOcrLineEditSessionRef.current = openOcrLineEditSession;

  useEffect(() => {
    const handleOcrLineKeyDown = (event: KeyboardEvent) => {
      const active = fabricRef.current?.getActiveObject() as
        | FabricObjectWithData
        | undefined;
      if (active?.data?.isOcrLineEditSession !== true) return;
      // IME composition (isComposing / keyCode 229) belongs to the input
      // method — never preventDefault or stop it, on ANY key (Enter and
      // Escape included), before the composition has resolved.
      if (event.isComposing || event.keyCode === 229) return;
      if (active.data?.ocrLineCommitting === true) {
        event.preventDefault();
        return;
      }
      const session = getOcrLineEditSessionData(active as FabricObject);
      if (!session) return;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        (active as FabricObjectWithData & {
          set: (patch: Record<string, unknown>) => void;
        }).set({ text: session.originalText });
        (active as FabricObjectWithData & { exitEditing?: () => void })
          .exitEditing?.();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopImmediatePropagation();
        (active as FabricObjectWithData & { exitEditing?: () => void })
          .exitEditing?.();
      }
    };
    window.addEventListener("keydown", handleOcrLineKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleOcrLineKeyDown, true);
    };
  }, []);

  // Handler appele quand un texte entre en mode edition.
  // 1:1 fidelity mode: text overlay is invisible by default (PDF native text
  // shows through). On edit-enter we must:
  //   - cover the underlying PDF glyph with a solid matching the REAL
  //     background colour (sampled from the rendered PDF bitmap) so the
  //     mask blends in instead of slapping a white box over the design
  //   - restore the real fill colour so the user sees what they're typing
  // On edit-exit we revert both.
  const handleTextEditingEntered = useCallback((e: { target?: FabricObject }) => {
    if (!e.target) return;
    const obj = e.target as FabricObjectWithData;
    const typeName = (obj as FabricObject & { type?: string }).type ?? "";
    if (typeName !== "i-text" && typeName !== "textbox" && typeName !== "text") {
      return;
    }
    if (obj.data?.isOcrInvisible === true) {
      const canvas = fabricRef.current;
      const memberId = obj.data.elementId;
      if (memberId) {
        originalContentRef.current.set(
          memberId,
          (obj as FabricObjectWithData & { text?: string }).text || "",
        );
      }
      queueMicrotask(() => {
        if (canvas && fabricRef.current === canvas) {
          openOcrLineEditSessionRef.current?.(obj);
        }
      });
      return;
    }
    // PARAGRAPH EDIT-INTENT: a double-click on a MEMBER of a coalesced
    // paragraph group opens the GROUP session instead of the single-run inline
    // edit (Adobe-like: one editable multi-line box with wrap/reflow). Fabric
    // has already entered editing on the member — baseline its content so the
    // imminent exitEditing() forwards nothing, then (microtask, out of Fabric's
    // enterEditing call stack) swap the group for the session Textbox. Only in
    // the plain select tool; form fields never carry a group id. EVERY block
    // member carries a group id (block identity drives click-selection), but
    // only a SESSIONABLE one (coherence gate) opens the Textbox session — a
    // rejected group's member falls through to the plain inline edit below.
    if (
      obj.data?.paragraphGroupId &&
      obj.data?.paragraphSessionable === true &&
      obj.data?.isParagraphSession !== true &&
      toolRef.current === "select"
    ) {
      const canvas = fabricRef.current;
      const fabricModule = fabricModuleRef.current;
      if (canvas && fabricModule) {
        const memberId = obj.data?.elementId;
        if (memberId) {
          originalContentRef.current.set(
            memberId,
            (obj as FabricObjectWithData & { text?: string }).text || "",
          );
        }
        queueMicrotask(() => {
          if (fabricRef.current !== canvas) return; // canvas re-init meanwhile
          (
            obj as FabricObjectWithData & { exitEditing?: () => void }
          ).exitEditing?.();
          // The swap is presentation-only (no scene-graph change): suppress the
          // object:added/removed forwarding it would otherwise trigger.
          beginProgrammaticApply();
          try {
            beginParagraphEditSession(
              canvas,
              fabricModule,
              obj,
              getFontFaceNameRef.current
                ? { getFontFaceName: getFontFaceNameRef.current }
                : {},
            );
          } finally {
            endProgrammaticApply();
          }
        });
      }
      return;
    }
    // DIRECT-TEXT model: the page is rasterised WITHOUT text, so this overlay is
    // already the visible text in its real colour — there is no glyph beneath to
    // mask. Just remember the original content (to detect a real change on exit)
    // and show a subtle edit border. No fill/background mutation, so editing
    // works over any background (gradients included).
    const elementId = obj.data?.elementId;
    const currentText =
      (obj as FabricObjectWithData & { text?: string }).text || "";
    if (elementId) {
      originalContentRef.current.set(elementId, currentText);
    }
    // Track the live editing object so the formatting toolbar can style its
    // current character sub-selection (Word-like partial formatting). Emit the
    // (initially caret-only ⇒ null) selection style so the toolbar resets.
    editingTextRef.current = obj;
    onTextSelectionStyleChangedRef.current?.(
      aggregateSelectionStyle(obj as EditableTextObject),
    );
    const setObj = (obj as FabricObject & { set: (...args: unknown[]) => void })
      .set;
    setObj.call(obj, { borderColor: "rgba(0, 100, 200, 0.6)" });
    // Editable text form fields show a grey placeholder when empty. On entering
    // edit, clear it so the user types into an empty field (and restore the real
    // text colour), and remember (via originalContent="") that the baseline is
    // empty so an unchanged field is not treated as edited.
    if (
      obj.data?.type === "form_field" &&
      obj.data?.fieldShowingPlaceholder === true
    ) {
      const placeholder = obj.data?.fieldPlaceholder;
      if (typeof placeholder === "string" && currentText === placeholder) {
        const field = obj.data?.formFieldElement as
          | { style?: { textColor?: string } }
          | undefined;
        setObj.call(obj, {
          text: "",
          fill: field?.style?.textColor || "#0a3a8a",
        });
        obj.data.fieldShowingPlaceholder = false;
        if (elementId) originalContentRef.current.set(elementId, "");
      }
    }
    const canvas = (
      obj as FabricObject & { canvas?: { requestRenderAll?: () => void } }
    ).canvas;
    canvas?.requestRenderAll?.();
  }, [beginProgrammaticApply, endProgrammaticApply]);

  // Handler appele quand le texte change en temps reel
  const handleTextChanged = useCallback((e: { target?: FabricObject }) => {
    if (!e.target) return;
    const obj = e.target as FabricObjectWithData;
    const elementId = obj.data?.elementId;
    const currentText = (obj as FabricObjectWithData & { text?: string }).text || "";

    clientLogger.debug("[EditorCanvas] Text changed in real-time:", elementId, `"${currentText}"`);

    // Contraintes LIVE des champs de formulaire (UX Adobe) :
    //   - /MaxLen non-comb : la saisie est TRONQUÉE à la volée (les champs
    //     comb sont déjà clampés par leur layout par-cellule au round-trip) ;
    //   - single-line : si le texte déborde la largeur du widget, la taille de
    //     police RÉTRÉCIT en direct (auto-size Adobe) et regrandit vers la
    //     taille de base quand des caractères sont effacés.
    const data = obj.data;
    if (data?.type !== "form_field") return;
    const field = data.formFieldElement as FormFieldElement | undefined;
    if (!field) return;
    const isComb = field.properties?.comb === true;
    const isMultiline = field.properties?.multiline === true;
    const set = (obj as FabricObject & { set: (...args: unknown[]) => void }).set;
    const editable = obj as FabricObjectWithData & {
      text?: string;
      width?: number;
      fontSize?: number;
      selectionStart?: number;
      selectionEnd?: number;
      canvas?: { requestRenderAll?: () => void };
    };
    let dirty = false;

    const maxLength = field.properties?.maxLength ?? null;
    if (
      !isComb &&
      typeof maxLength === "number" &&
      maxLength > 0 &&
      currentText.length > maxLength
    ) {
      set.call(obj, { text: currentText.slice(0, maxLength) });
      editable.selectionStart = Math.min(
        editable.selectionStart ?? maxLength,
        maxLength,
      );
      editable.selectionEnd = Math.min(
        editable.selectionEnd ?? maxLength,
        maxLength,
      );
      dirty = true;
    }

    if (!isComb && !isMultiline) {
      const widgetBounds =
        (data.fieldWidgetBounds as { width: number } | undefined) ??
        field.bounds;
      const avail = Math.max(4, (widgetBounds?.width ?? 0) - 4);
      const base =
        typeof data.fieldBaseFontSize === "number"
          ? data.fieldBaseFontSize
          : (editable.fontSize ?? 12);
      const measured = editable.width ?? 0;
      const current = editable.fontSize ?? base;
      if (measured > avail && current > 4) {
        // Déborde : rétrécir proportionnellement (plancher 4pt lisible).
        const next = Math.max(4, current * (avail / measured));
        if (next < current - 0.1) {
          set.call(obj, { fontSize: next });
          dirty = true;
        }
      } else if (current < base && measured > 0 && measured < avail) {
        // Regrandir vers la taille de base quand la place le permet.
        const grown = Math.min(base, current * (avail / measured));
        if (grown > current + 0.1) {
          set.call(obj, { fontSize: grown });
          dirty = true;
        }
      }
    }

    if (dirty) editable.canvas?.requestRenderAll?.();
  }, []);

  // Word-like partial formatting: the IText caret/selection moved while editing
  // (Fabric `text:selection:changed`) — push the aggregated style of the new
  // range up so the formatting toolbar reflects the right active state. `null`
  // (no edit / caret-only) tells the toolbar to fall back to the element style.
  const handleTextSelectionChanged = useCallback(
    (e: { target?: FabricObject }) => {
      if (!onTextSelectionStyleChangedRef.current) return;
      const obj = (e.target ?? editingTextRef.current) as
        | EditableTextObject
        | null;
      onTextSelectionStyleChangedRef.current(aggregateSelectionStyle(obj));
    },
    [],
  );

  // Handler appele quand un texte sort du mode edition.
  // 1:1 mode: revert overlay back to invisible IF the user did not change
  // the content. If they DID change it, keep the new text visible (with
  // its solid background) since the PDF native text underneath is now stale.
  //
  // CRITICAL: when the content changed, we MUST also notify the parent
  // (onElementModified) so the new text gets queued for the PDF bake.
  // Fabric does NOT emit `object:modified` after an inline text edit
  // (only `text:editing:exited` + `text:changed`), so without this
  // explicit forward the edit never reaches apply-elements and the
  // modification is silently lost on reload.
  const handleTextEditingExited = useCallback((e: { target?: FabricObject }) => {
    if (!e.target) return;
    const obj = e.target as FabricObjectWithData;
    // No longer the live edit target — clear the toolbar's live selection style
    // so it reverts to the whole-element state.
    if (editingTextRef.current === obj) editingTextRef.current = null;
    onTextSelectionStyleChangedRef.current?.(null);

    if (deletingObjectsRef.current.has(obj)) {
      if (obj.data?.isParagraphSession === true) {
        sealParagraphEditSession(obj as unknown as FabricObject);
      }
      if (obj.data?.isOcrLineEditSession === true) {
        sealOcrLineEditSession(obj as unknown as FabricObject);
      }
      return;
    }

    if (obj.data?.isOcrLineEditSession === true) {
      const session = getOcrLineEditSessionData(obj as FabricObject);
      const sessionCanvas = fabricRef.current;
      if (!session || !sessionCanvas) return;
      const currentText =
        (obj as FabricObjectWithData & { text?: string }).text || "";
      const restore = () => {
        if (fabricRef.current !== sessionCanvas) return;
        beginProgrammaticApply();
        try {
          restoreOcrLineEditSession(
            sessionCanvas,
            obj as unknown as FabricObject,
          );
        } finally {
          endProgrammaticApply();
        }
      };
      if (obj.data.ocrLineFontPending === true) {
        onOcrLineEditRejectedRef.current?.("font-loading");
        restore();
        return;
      }
      if (currentText === session.originalText) {
        restore();
        return;
      }
      const commit = onOcrLineEditCommitRef.current;
      if (!commit || obj.data.ocrLineCommitting === true) {
        restore();
        return;
      }
      obj.data.ocrLineCommitting = true;
      obj.set({ editable: false, selectable: false, evented: false });
      sessionCanvas.discardActiveObject();
      void (async () => {
        try {
          const measured = obj as FabricObjectWithData & {
            width?: number;
            scaleX?: number;
            fontFamily?: string;
            fontWeight?: string | number;
            fontStyle?: string;
            fill?: unknown;
          };
          const replacementWidth =
            (measured.width ?? 0) * Math.abs(measured.scaleX ?? 1) * 1.05 + 1;
          const liveWeight = measured.fontWeight;
          const textStyle = {
            fontFamily:
              measured.fontFamily ?? session.textStyle.fontFamily,
            fontWeight:
              liveWeight === "bold" || Number(liveWeight) >= 600
                ? ("bold" as const)
                : ("normal" as const),
            fontStyle:
              measured.fontStyle === "italic"
                ? ("italic" as const)
                : ("normal" as const),
          };
          const textColor =
            typeof measured.fill === "string"
              ? measured.fill
              : session.textColor;
          await commit(currentText, {
            ...session,
            textStyle,
            textColor,
            replacementWidth,
          });
          sealOcrLineEditSession(obj as unknown as FabricObject);
          // The post-commit history entry is captured AFTER the bake reload
          // (pendingOcrBakeHistoryRef, consumed by the loadPage callers): a
          // snapshot taken HERE would serialize the old raster without the
          // line — session/mask are excludeFromExport — and Ctrl+Y would
          // restore that stale state over the baked background.
          pendingOcrBakeHistoryRef.current = true;
        } catch {
          restore();
        } finally {
          delete obj.data?.ocrLineCommitting;
        }
      })();
      return;
    }

    // An invisible OCR run must never fall through to the generic text update
    // path (redact + add), which would destroy pixels from the scanned page.
    if (obj.data?.isOcrInvisible === true) return;

    // PARAGRAPH EDIT SESSION exit (edit-intent model):
    //   - UNMODIFIED → put the original per-run objects back exactly as they
    //     were (zero write, zero re-render of the group);
    //   - MODIFIED   → commit through the standard queue: same line count ⇒
    //     per-line in-place updates (replaceText on the line's first run +
    //     erase of its siblings / pure moves); line count changed ⇒ reflow
    //     (removeElement of EVERY source run + one added run per re-wrapped
    //     line). The box then stays on canvas as the edited paragraph until
    //     the post-apply re-render re-forms the group from the fresh parse.
    if (obj.data?.isParagraphSession === true) {
      const sessionCanvas = fabricRef.current;
      const commit = commitParagraphSession(obj);
      if (commit.kind === "unchanged") {
        if (sessionCanvas) {
          beginProgrammaticApply();
          try {
            restoreParagraphEditSession(
              sessionCanvas,
              obj as unknown as FabricObject,
            );
          } finally {
            endProgrammaticApply();
          }
        }
        return;
      }
      const sessionElementId = obj.data?.elementId as string | undefined;
      if (commit.kind === "update") {
        for (const element of commit.elements) {
          const oldBounds = lastKnownBoundsRef.current.get(element.elementId);
          lastKnownBoundsRef.current.set(element.elementId, element.bounds);
          onElementModifiedRef.current?.(element, oldBounds);
        }
      } else {
        // Reflow: removals first (apply-operations orders the removeElement
        // calls in descending index itself), then the re-wrapped lines as
        // brand-new runs (no engine index → add path).
        for (const removedId of commit.removedElementIds) {
          onElementRemovedRef.current?.(removedId);
        }
        for (const element of commit.addedElements) {
          lastKnownBoundsRef.current.set(element.elementId, element.bounds);
          onElementAddedRef.current?.(element);
        }
      }
      // The commit supersedes the lifted per-run objects — never restore them.
      sealParagraphEditSession(obj as unknown as FabricObject);
      // Re-anchor the session snapshot so a follow-up edit (before the
      // re-render) maps against the freshly-committed baseline.
      refreshParagraphSessionAfterCommit(obj, commit);
      if (sessionElementId) {
        originalContentRef.current.set(
          sessionElementId,
          (obj as FabricObjectWithData & { text?: string }).text || "",
        );
        // The object:modified Fabric fires right after exitEditing() must not
        // re-queue the same commit.
        recentlyForwardedTextEditRef.current.set(sessionElementId, Date.now());
      }
      const setSession = (
        obj as FabricObject & { set: (...args: unknown[]) => void }
      ).set;
      setSession.call(obj, { borderColor: "rgba(0, 100, 200, 0.75)" });
      sessionCanvas?.requestRenderAll();
      if (sessionCanvas) saveHistory(sessionCanvas);
      return;
    }

    const elementId = obj.data?.elementId;
    const currentText = (obj as FabricObjectWithData & { text?: string }).text || "";
    const originalText = elementId ? originalContentRef.current.get(elementId) : undefined;
    const contentChanged = originalText !== undefined && originalText !== currentText;
    // A pure character-level style change (bold/colour on a sub-selection)
    // leaves `content` untouched but mutates Fabric's per-character `styles`
    // map, which `selectionStyleDirtyRef` flags. Forward those edits too so the
    // new `runs` reach the scene graph + apply payload (otherwise a partial
    // restyle would be silently lost on reload — same class of bug as inline
    // text edits, which Fabric also reports only via text:editing:exited).
    const styleChanged =
      elementId !== undefined &&
      selectionStyleDirtyRef.current.delete(elementId);

    // DIRECT-TEXT model: the text stays VISIBLE in its real colour whether or
    // not it changed (no mask, never invisible — the raster under it has no
    // text). Only reset the edit border.
    const set = (obj as FabricObject & { set: (...args: unknown[]) => void }).set;
    set.call(obj, { borderColor: "rgba(0, 100, 200, 0.75)" });
    // Editable text form field left empty → restore the grey placeholder. The
    // serialised value stays "" (readFormFieldValue treats text===placeholder as
    // empty), so the placeholder is never persisted as a real value.
    if (
      obj.data?.type === "form_field" &&
      typeof obj.data?.fieldPlaceholder === "string" &&
      currentText.length === 0
    ) {
      set.call(obj, {
        text: obj.data.fieldPlaceholder,
        fill: "rgba(0,0,0,0.4)",
      });
      obj.data.fieldShowingPlaceholder = true;
    }
    const canvas = (obj as FabricObject & { canvas?: { requestRenderAll?: () => void } }).canvas;
    canvas?.requestRenderAll?.();

    // Forward the edit to the parent so it can be queued for the PDF bake.
    // Without this, an inline text edit produces no `object:modified` event
    // (Fabric only fires `text:editing:exited`), and the change vanishes on
    // reload. We pass the OLD bounds tracked since the last render so the
    // bake can clear the original glyph zone before painting the new text.
    if ((contentChanged || styleChanged) && elementId) {
      // Forward the edit (a coalesced paragraph Textbox decomposes into its
      // line runs here — each with its own tracked oldBounds). Tracking is
      // refreshed per element inside forwardElementModified. Covers both a
      // text change AND a pure per-character style change (the serialised
      // element now carries `runs` from the Fabric `styles` map).
      const forwarded = forwardElementModified(obj);
      if (forwarded.length > 0) {
        // Mark this elementId so the object:modified that Fabric fires
        // immediately after exitEditing() (because we mutate fill/bg here)
        // does NOT re-queue the same edit a second time.
        recentlyForwardedTextEditRef.current.set(elementId, Date.now());
      }
    }
  }, [forwardElementModified, beginProgrammaticApply, endProgrammaticApply, saveHistory]);

  const handleObjectModified = useCallback(
    (e: { target?: FabricObject }) => {
      if (!e.target) return;
      const obj = e.target as FabricObjectWithData;
      if (
        obj.data?.isOcrLineEditSession === true ||
        obj.data?.isOcrLineEditMask === true ||
        obj.data?.isOcrInvisible === true
      ) {
        return;
      }
      const elementId = obj.data?.elementId;
      // Use Fabric `type` (stable across minification) — see fabricObjectToElement above.
      const typeName = (obj as FabricObject & { type?: string }).type ?? "";

      // MULTI-SELECTION transform (block selection / marquee): Fabric fires ONE
      // object:modified with the ActiveSelection as target — and the children
      // inside it carry coordinates RELATIVE to the selection centre, so
      // serialising them directly would persist garbage bounds. Discarding the
      // selection makes Fabric bake the group transform back into every child
      // (absolute scene coords); each child is then forwarded through the SAME
      // per-element pipeline as a single-object move, and the selection is
      // re-created so the user keeps it (selection events suppressed — the net
      // selection is unchanged, the panel must not flash).
      if (typeName === "activeselection") {
        const canvas = fabricRef.current;
        const children =
          (
            obj as unknown as { getObjects?: () => FabricObject[] }
          ).getObjects?.() ?? [];
        if (!canvas || children.length === 0) return;
        suppressSelectionEventsRef.current = true;
        try {
          canvas.discardActiveObject();
          for (const child of children) {
            forwardElementModified(child as FabricObjectWithData);
          }
          const fabricModule = fabricModuleRef.current;
          if (fabricModule) {
            canvas.setActiveObject(
              new fabricModule.ActiveSelection(children, { canvas }),
            );
          }
        } finally {
          suppressSelectionEventsRef.current = false;
        }
        canvas.requestRenderAll();
        saveHistory(canvas);
        return;
      }

      // Skip the duplicate fired by Fabric immediately after exitEditing()
      // mutates the IText (we set fill/textBackgroundColor in
      // handleTextEditingExited and that triggers another object:modified
      // for the same edit). Without this guard apply-elements bakes the
      // same text twice in two different fontFaces.
      if (elementId && (typeName === "i-text" || typeName === "textbox" || typeName === "text")) {
        const lastEditAt = recentlyForwardedTextEditRef.current.get(elementId);
        if (lastEditAt && Date.now() - lastEditAt < TEXT_EDIT_DEDUPE_WINDOW_MS) {
          recentlyForwardedTextEditRef.current.delete(elementId);
          clientLogger.debug(
            "[EditorCanvas] Skip object:modified (just forwarded via text:editing:exited)",
            elementId,
          );
          return;
        }
      }

      // Detecter le TYPE de modification
      let modificationType: ModificationType = 'position';

      // Verifier si c'est un objet texte et si le contenu a change
      if (typeName === "i-text" || typeName === "textbox" || typeName === "text") {
        const originalText = elementId ? originalContentRef.current.get(elementId) : undefined;
        const currentText = (obj as FabricObjectWithData & { text?: string }).text || "";

        if (originalText !== undefined && originalText !== currentText) {
          modificationType = 'content';
          clientLogger.debug(`[EditorCanvas] Text content MODIFIED: "${originalText}" -> "${currentText}"`);
          // Mettre a jour le contenu original pour les prochaines comparaisons
          if (elementId) {
            originalContentRef.current.set(elementId, currentText);
          }
        } else {
          clientLogger.debug("[EditorCanvas] Element position/style changed only (no content change)");
        }
      } else {
        clientLogger.debug("[EditorCanvas] Non-text element modified (position/style)");
      }

      // Forward the modification (a coalesced paragraph Textbox decomposes into
      // its line runs). Each forwarded element carries the OLD bounds tracked
      // before this change so updateText clears the original zone (no post-bake
      // doubling); tracking is refreshed per element inside the helper.
      const forwarded = forwardElementModified(obj);
      if (forwarded.length > 0) {
        clientLogger.debug(
          "[EditorCanvas] Object modified:",
          forwarded.map((el) => `${el.elementId}:${el.type}`).join(","),
          "modification:",
          modificationType,
        );
      }
      if (fabricRef.current) {
        saveHistory(fabricRef.current);
      }
    },
    [forwardElementModified, saveHistory]
  );

  const handleObjectAdded = useCallback(
    (e: { target?: FabricObject }) => {
      if (isUpdatingHistoryRef.current) return;
      if (!e.target) return;
      // Ignorer le fond PDF (image non-éditable ajoutée en arrière-plan)
      if ((e.target as FabricObjectWithData).data?.isPdfBackground) return;
      // Ignorer les masques de visibilité (Rect opaques posés par le toggle œil) :
      // ce ne sont pas des éléments du scene graph, ils ne doivent jamais être
      // queués/bakés ni remontés à page.tsx.
      if ((e.target as FabricObjectWithData).data?.isHideMask) return;
      // Tombstone raster : décoration d'écran, jamais un élément du scene graph.
      if ((e.target as FabricObjectWithData).data?.isRasterTombstone) return;
      // Ignorer les zones de rédaction (Rect semi-noirs posés par l'outil
      // « Rédaction ») : ce sont des marqueurs transitoires, jamais des
      // éléments du scene graph — ils ne doivent ni être queués/bakés ni
      // remontés à page.tsx. Leur application passe par redactPii (moteur).
      if ((e.target as FabricObjectWithData).data?.redactionMark) return;
      // Ignorer les décorations de verrou collaboratif (overlay + badge de nom
      // posés par applyCollabLocks) : ce ne sont pas des éléments du scene graph
      // (défense en profondeur — elles sont déjà ajoutées sous begin/end).
      if ((e.target as FabricObjectWithData).data?.__collabLock) return;
      // A coalesced paragraph Textbox (e.g. a duplicated paragraph) decomposes
      // into its line runs so each is queued as its own add — a multi-line
      // `content` would otherwise lose every line but the first at bake time.
      const added = fabricObjectToElementsImpl(
        e.target as FabricObjectWithData,
      );
      for (const element of added) {
        clientLogger.debug("[EditorCanvas] Object added:", element.elementId, element.type);
        // Mémoriser les bounds initiales (utilisé par handleObjectModified)
        lastKnownBoundsRef.current.set(element.elementId, element.bounds);
        onElementAddedRef.current?.(element);
      }
    },
    []
  );

  const handleObjectRemoved = useCallback(
    (e: { target?: FabricObject }) => {
      if (isUpdatingHistoryRef.current) return;
      if (!e.target) return;
      const targetData = (e.target as FabricObjectWithData).data;
      if (
        targetData?.isOcrLineEditSession === true ||
        targetData?.isOcrLineEditMask === true
      ) {
        return;
      }
      // A redaction marker was deleted (e.g. selected + Delete) — refresh the
      // toolbar count; markers never reach the scene-graph removal path.
      if ((e.target as FabricObjectWithData).data?.redactionMark) {
        const count =
          fabricRef.current
            ?.getObjects()
            .filter((o) => (o as FabricObjectWithData).data?.redactionMark === true)
            .length ?? 0;
        onRedactionMarksChangedRef.current?.(count);
        return;
      }
      if (deletingObjectsRef.current.has(e.target)) return;
      // Un tombstone raster retiré (idempotence, undo/redo) n'est pas une
      // suppression d'élément : aucun onElementRemoved ne doit remonter.
      if ((e.target as FabricObjectWithData).data?.isRasterTombstone) return;
      const removedData = (e.target as FabricObjectWithData).data;
      // A coalesced paragraph holds several source runs; deleting the block must
      // remove EVERY run (each by its own elementId), not just the first.
      const paragraphRuns = removedData?.paragraphRuns as
        | Array<{ elementId: string }>
        | undefined;
      if (
        removedData?.isParagraph === true &&
        Array.isArray(paragraphRuns) &&
        paragraphRuns.length > 0
      ) {
        for (const run of paragraphRuns) {
          if (run.elementId) {
            clientLogger.debug("[EditorCanvas] Paragraph run removed:", run.elementId);
            onElementRemovedRef.current?.(run.elementId);
          }
        }
        return;
      }
      const elementId = removedData?.elementId;
      if (elementId) {
        clientLogger.debug("[EditorCanvas] Object removed:", elementId);
        onElementRemovedRef.current?.(elementId);
      }
    },
    []
  );

  // Update event handlers when they change
  useEffect(() => {
    if (!fabricRef.current) return;
    const canvas = fabricRef.current;

    // Remove old handlers
    canvas.off("selection:created");
    canvas.off("selection:updated");
    canvas.off("selection:cleared");
    canvas.off("object:modified");
    canvas.off("object:added");
    canvas.off("object:removed");
    canvas.off("text:editing:entered");
    canvas.off("text:changed");
    canvas.off("text:editing:exited");
    canvas.off("text:selection:changed");

    // Re-attach updated handlers
    canvas.on("selection:created", handleSelectionChange);
    canvas.on("selection:updated", handleSelectionChange);
    canvas.on("selection:cleared", handleSelectionChange);
    canvas.on("object:modified", handleObjectModified as (e: unknown) => void);
    canvas.on("object:added", handleObjectAdded as (e: unknown) => void);
    canvas.on("object:removed", handleObjectRemoved as (e: unknown) => void);
    // Handlers pour detecter les modifications de contenu texte
    canvas.on("text:editing:entered", handleTextEditingEntered as (e: unknown) => void);
    canvas.on("text:changed", handleTextChanged as (e: unknown) => void);
    canvas.on("text:editing:exited", handleTextEditingExited as (e: unknown) => void);
    // Word-like partial formatting: live character-selection style → toolbar.
    canvas.on("text:selection:changed", handleTextSelectionChanged as (e: unknown) => void);
  }, [handleSelectionChange, handleObjectModified, handleObjectAdded, handleObjectRemoved, handleTextEditingEntered, handleTextChanged, handleTextEditingExited, handleTextSelectionChanged]);

  // Initialiser Fabric.js
  useEffect(() => {
    if (!containerRef.current) return;
    let removeNativeOcrDoubleClick: (() => void) | undefined;

    // Import dynamique de Fabric.js pour éviter les erreurs SSR
    import("fabric").then((fabricModule) => {
      // Conservé pour la construction hors-loadPage (session de paragraphe).
      fabricModuleRef.current = fabricModule;
      const { Canvas, Rect, Circle, Ellipse, Triangle, Line, IText, Group, FabricText, Polyline } = fabricModule;

      const host = containerRef.current;
      // Le container a pu se démonter pendant l'import async (mode continu :
      // la page sort de la fenêtre de virtualisation). Ne rien créer alors.
      if (!host) return;

      // Re-init propre : disposer une éventuelle instance Fabric précédente puis
      // retirer son <canvas> impératif du DOM (dispose() est ASYNC en fabric v7 —
      // on ne l'attend pas, mais on détache nous-mêmes le nœud pour éviter
      // l'empilement de canvases au ré-init in-place).
      if (fabricRef.current) {
        try { fabricRef.current.dispose(); } catch { /* dispose best-effort */ }
        fabricRef.current = null;
      }
      if (canvasRef.current && canvasRef.current.parentNode) {
        canvasRef.current.parentNode.removeChild(canvasRef.current);
      }

      // Création IMPÉRATIVE du <canvas> : fabric.Canvas() le déplacera dans un
      // wrapper `.canvas-container` qu'il injecte dans `host`. React ne connaît
      // que `host` (containerRef) et ne touchera jamais à ce canvas → pas de
      // removeChild fantôme au démontage.
      const el = document.createElement("canvas");
      host.appendChild(el);
      canvasRef.current = el;

      const canvas = new Canvas(el, {
        width: (page?.dimensions?.width || width) * zoom,
        height: (page?.dimensions?.height || height) * zoom,
        backgroundColor: "#ffffff",
        selection: tool === "select",
        preserveObjectStacking: true,
        // Tactile : sans ce flag, Fabric preventDefault CHAQUE touchstart/
        // touchmove (listeners passive:false) + pose touch-action:none inline
        // sur les canvases → scroll au doigt ET pinch morts sur toute la
        // surface de la page. `true` pose touch-action:manipulation sur les
        // canvases ; le gating par outil (tracé = pas de scroll) est porté par
        // le wrapper (`touchActionForTool`) + le toggle JS runtime ci-dessous.
        allowTouchScrolling: true,
      });
      // Outils de tracé (draw/shape/…): Fabric doit re-preventDefault et
      // streamer les touchmove (le crayon libre en dépend). Propriété lue à
      // CHAQUE touchstart → toggle runtime sûr (l'effet [tool] la maintient).
      canvas.allowTouchScrolling = allowTouchScrollingForTool(toolRef.current);
      // Architecture scale-pur dès l'init : sans ça, un zoom initial ≠ 1
      // (mode fit restauré) rendrait le contenu non-scalé dans un canvas
      // DOM déjà dimensionné à page×zoom.
      canvas.setViewportTransform([
        zoomRef.current, 0, 0, zoomRef.current, 0, 0,
      ]);

      fabricRef.current = canvas;

      // Remplir & Signer : stamp initial des flags live (le canvas naît APRÈS
      // le render courant ; l'effet de sync ne tournera qu'au prochain render).
      const gigaCanvas = canvas as typeof canvas & {
        _gigaFillSignMode?: boolean;
        _gigaOnSignatureFieldClick?: (element: unknown) => void;
        _gigaCurrentTool?: string;
      };
      gigaCanvas._gigaFillSignMode = fillSignActiveRef.current;
      gigaCanvas._gigaOnSignatureFieldClick = (element: unknown) =>
        onSignatureFieldClickRef.current?.(element as FormFieldElement);
      // Outil courant, lu au moment de l'événement par les handlers souris de
      // render-elements (sélection de bloc / affordance de survol : actifs
      // uniquement en outil "select"). Maintenu par l'effet [tool] ci-dessous.
      gigaCanvas._gigaCurrentTool = toolRef.current;

      // Event handlers
      canvas.on("selection:created", handleSelectionChange);
      canvas.on("selection:updated", handleSelectionChange);
      canvas.on("selection:cleared", handleSelectionChange);
      canvas.on("object:modified", handleObjectModified as (e: unknown) => void);
      canvas.on("object:added", handleObjectAdded as (e: unknown) => void);
      canvas.on("object:removed", handleObjectRemoved as (e: unknown) => void);
      // Handlers pour detecter les modifications de contenu texte
      canvas.on("text:editing:entered", handleTextEditingEntered as (e: unknown) => void);
      canvas.on("text:changed", handleTextChanged as (e: unknown) => void);
      canvas.on("text:editing:exited", handleTextEditingExited as (e: unknown) => void);
      // Word-like partial formatting: live character-selection style → toolbar.
      canvas.on("text:selection:changed", handleTextSelectionChanged as (e: unknown) => void);

      // R7: Hit-target image hover reveal — parsed images are opacity:0 hit-
      // targets; on mouse:over we briefly show a subtle outline (opacity 0.15)
      // so the user sees where the clickable zone is, restored on mouse:out.
      canvas.on("mouse:over", (opt) => {
        const target = opt.target as FabricObjectWithData | undefined;
        if (!target?.data) return;
        if (target.data.type !== "image" || target.data.isPdfBackground) return;
        // Only reveal hit-targets (opacity 0), not user-added visible images.
        if (typeof target.opacity !== "number" || target.opacity > 0.01) return;
        target.set({ opacity: 0.15 });
        canvas.requestRenderAll();
      });
      canvas.on("mouse:out", (opt) => {
        const target = opt.target as FabricObjectWithData | undefined;
        if (!target?.data) return;
        if (target.data.type !== "image" || target.data.isPdfBackground) return;
        // Restore to invisible hit-target only if it was revealed by us (0.15).
        if (typeof target.opacity === "number" && target.opacity > 0.01 && target.opacity < 0.2) {
          target.set({ opacity: 0 });
          canvas.requestRenderAll();
        }
      });

      // Mouse down for creating objects - using refs to get current values
      canvas.on("mouse:down", (e) => {
        if (!fabricRef.current || !e.scenePoint) return;
        const currentCanvas = fabricRef.current;

        // Si on clique sur un objet existant, ne rien créer
        if (e.target) return;

        const pointer = e.scenePoint;
        const currentTool = toolRef.current;
        const currentShapeType = shapeTypeRef.current;
        const currentAnnotationType = annotationTypeRef.current;
        const currentStrokeColor = strokeColorRef.current;
        const currentFillColor = fillColorRef.current;
        const currentStrokeWidth = strokeWidthRef.current;

        clientLogger.debug("[EditorCanvas] mouse:down - tool:", currentTool);

        // Freehand pencil ("draw" tool): begin capturing a polyline in scene
        // coords (origin top-left). It is baked as a real `/Ink` annotation
        // (addInk) on pointer-up; the transient preview here is removed once the
        // re-parse brings the real ink back. `skipTargetFind` (set per-tool) makes
        // e.target null so the stroke can start over any content.
        if (currentTool === "draw") {
          isInkingRef.current = true;
          inkScenePointsRef.current = [pointer.x, pointer.y];
          const preview = new Polyline([{ x: pointer.x, y: pointer.y }], {
            stroke: currentStrokeColor,
            strokeWidth: currentStrokeWidth || 2,
            fill: "transparent",
            strokeLineCap: "round",
            strokeLineJoin: "round",
            selectable: false,
            evented: false,
            objectCaching: false,
            excludeFromExport: true,
          });
          (preview as FabricObjectWithData).data = { inkPreview: true };
          inkPreviewRef.current = preview;
          currentCanvas.add(preview);
          currentCanvas.renderAll();
          return;
        }

        let newObj: FabricObject | null = null;

        try {
          switch (currentTool) {
            case "text": {
              clientLogger.debug("[EditorCanvas] Creating IText with:", { pointer, strokeColor: currentStrokeColor });
              newObj = new IText(t("defaultText") || "Text", {
                left: pointer.x,
                top: pointer.y,
                fontSize: 16,
                // Famille dominante du document (memoïsée) — un nouveau texte
                // doit ressembler au reste de la page, pas à un Arial générique.
                fontFamily: documentDefaultFontFamilyRef.current,
                fill: currentStrokeColor,
              });
              (newObj as FabricObjectWithData).data = { elementId: generateId() };
              clientLogger.debug("[EditorCanvas] IText created successfully:", newObj);
              break;
            }

          case "shape": {
            const shapeOptions = {
              left: pointer.x,
              top: pointer.y,
              fill: currentFillColor,
              stroke: currentStrokeColor,
              strokeWidth: currentStrokeWidth,
            };

            switch (currentShapeType) {
              case "rectangle":
                newObj = new Rect({
                  ...shapeOptions,
                  width: 100,
                  height: 80,
                });
                break;
              case "circle":
                newObj = new Circle({
                  ...shapeOptions,
                  radius: 50,
                });
                break;
              case "ellipse":
                newObj = new Ellipse({
                  ...shapeOptions,
                  rx: 60,
                  ry: 40,
                });
                break;
              case "triangle":
                newObj = new Triangle({
                  ...shapeOptions,
                  width: 100,
                  height: 100,
                });
                break;
              case "line":
              case "arrow":
                newObj = new Line([0, 0, 100, 0], shapeOptions);
                break;
            }
            if (newObj) {
              (newObj as FabricObjectWithData).data = { elementId: generateId() };
            }
            break;
          }

          case "annotation": {
            switch (currentAnnotationType) {
              case "highlight":
                newObj = new Rect({
                  left: pointer.x,
                  top: pointer.y,
                  width: 100,
                  height: 20,
                  fill: "rgba(255, 255, 0, 0.3)",
                  stroke: "transparent",
                });
                break;
              case "underline":
                newObj = new Line([0, 0, 100, 0], {
                  left: pointer.x,
                  top: pointer.y,
                  stroke: "#ff0000",
                  strokeWidth: 2,
                });
                break;
              case "strikeout":
              case "strikethrough":
                newObj = new Line([0, 0, 100, 0], {
                  left: pointer.x,
                  top: pointer.y,
                  stroke: "#ff0000",
                  strokeWidth: 1,
                });
                break;
              case "squiggly":
                // Wavy text-markup under the run — drawn flat here (the baked
                // /Annot renders the squiggle); colour mirrors underline.
                newObj = new Line([0, 0, 100, 0], {
                  left: pointer.x,
                  top: pointer.y,
                  stroke: "#2196f3",
                  strokeWidth: 2,
                });
                break;
              case "freetext":
                // Editable free-text annotation box; the typed content is
                // baked via addFreeText (see annotation-renderer).
                newObj = new IText(t("defaultText") || "Text", {
                  left: pointer.x,
                  top: pointer.y,
                  fontSize: 14,
                  fontFamily: documentDefaultFontFamilyRef.current,
                  fill: currentStrokeColor,
                });
                break;
              case "note":
                newObj = new Rect({
                  left: pointer.x,
                  top: pointer.y,
                  width: 30,
                  height: 30,
                  fill: "#ffeb3b",
                  stroke: "#ffc107",
                  strokeWidth: 1,
                });
                break;
              case "comment":
                newObj = new Circle({
                  left: pointer.x,
                  top: pointer.y,
                  radius: 15,
                  fill: "#2196f3",
                  stroke: "#1976d2",
                  strokeWidth: 1,
                });
                break;
              case "stamp":
                newObj = new Rect({
                  left: pointer.x,
                  top: pointer.y,
                  width: 120,
                  height: 36,
                  fill: "rgba(192, 0, 0, 0.12)",
                  stroke: "#c00000",
                  strokeWidth: 2,
                });
                break;
              case "line":
              case "arrow":
                newObj = new Line([0, 0, 120, 0], {
                  left: pointer.x,
                  top: pointer.y,
                  stroke: currentStrokeColor,
                  strokeWidth: currentStrokeWidth || 2,
                });
                break;
            }
            if (newObj) {
              // Real PDF annotations require data.annotationType so the
              // object→element mapping classifies them as AnnotationElement
              // (not a shape). Without it the backend never emits a /Annot.
              const annData: FabricObjectWithData["data"] = {
                elementId: generateId(),
                annotationType: currentAnnotationType,
              };
              if (currentAnnotationType === "stamp") {
                annData.content = "APPROVED";
              }
              if (currentAnnotationType === "arrow" || currentAnnotationType === "line") {
                annData.strokeWidth = currentStrokeWidth || 2;
              }
              (newObj as FabricObjectWithData).data = annData;
            }
            break;
          }

          case "form_field": {
            // Crée le champ selon la VARIANTE sélectionnée dans la palette
            // (fieldKind) : text / multiligne / date / case à cocher /
            // groupe radio / liste déroulante. Chaque variante a un visuel
            // distinct pour être identifiable au coup d'œil.
            const currentKind = fieldKindRef.current;

            if (currentKind === "radio_group") {
              // Création différée : un mini-formulaire demande le nom du
              // groupe + les options, puis pose N boutons partageant le
              // même fieldName (voir handleConfirmRadioGroup).
              openRadioPromptRef.current?.(pointer.x, pointer.y);
              break;
            }

            const fieldElementId = generateId();
            const placeholderText =
              currentKind === "text"
                ? t("textPlaceholder")
                : currentKind === "multiline"
                  ? t("multilinePlaceholder")
                  : currentKind === "date"
                    ? t("dateHint")
                    : null;
            const fieldElement = createFormFieldElement({
              elementId: fieldElementId,
              kind: currentKind,
              x: pointer.x,
              y: pointer.y,
              placeholder: placeholderText,
              options:
                currentKind === "dropdown" || currentKind === "listbox"
                  ? [1, 2, 3].map((n) => `${t("defaultOption")} ${n}`)
                  : undefined,
            });

            let formFieldGroup: InstanceType<typeof Group>;
            switch (currentKind) {
              case "checkbox": {
                formFieldGroup = new Group(
                  [
                    new Rect({
                      left: 0,
                      top: 0,
                      width: 20,
                      height: 20,
                      fill: "#ffffff",
                      stroke: "#555555",
                      strokeWidth: 1.5,
                      rx: 2,
                      ry: 2,
                    }),
                  ],
                  { left: pointer.x, top: pointer.y },
                );
                break;
              }
              case "dropdown": {
                formFieldGroup = new Group(
                  [
                    new Rect({
                      left: 0,
                      top: 0,
                      width: 200,
                      height: 30,
                      fill: "#ffffff",
                      stroke: "#cccccc",
                      strokeWidth: 1,
                      rx: 4,
                      ry: 4,
                    }),
                    new FabricText(t("selectPlaceholder"), {
                      left: 10,
                      top: 8,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#999999",
                    }),
                    new FabricText("▾", {
                      left: 175,
                      top: 6,
                      fontSize: 14,
                      fontFamily: "Arial",
                      fill: "#666666",
                    }),
                  ],
                  { left: pointer.x, top: pointer.y },
                );
                break;
              }
              case "listbox": {
                // Liste à sélection visible : plusieurs options affichées d'un
                // coup (pas de chevron, à la différence de la combo). La 1re
                // ligne est « surlignée » pour signaler la sélection.
                formFieldGroup = new Group(
                  [
                    new Rect({
                      left: 0,
                      top: 0,
                      width: 200,
                      height: 76,
                      fill: "#ffffff",
                      stroke: "#cccccc",
                      strokeWidth: 1,
                      rx: 4,
                      ry: 4,
                    }),
                    // Bande de sélection sur la première option.
                    new Rect({
                      left: 2,
                      top: 2,
                      width: 196,
                      height: 22,
                      fill: "#e0ecff",
                    }),
                    new FabricText(`${t("defaultOption")} 1`, {
                      left: 10,
                      top: 6,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#1f2937",
                    }),
                    new FabricText(`${t("defaultOption")} 2`, {
                      left: 10,
                      top: 30,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#374151",
                    }),
                    new FabricText(`${t("defaultOption")} 3`, {
                      left: 10,
                      top: 54,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#374151",
                    }),
                  ],
                  { left: pointer.x, top: pointer.y },
                );
                break;
              }
              case "multiline": {
                formFieldGroup = new Group(
                  [
                    new Rect({
                      left: 0,
                      top: 0,
                      width: 200,
                      height: 80,
                      fill: "#ffffff",
                      stroke: "#cccccc",
                      strokeWidth: 1,
                      rx: 4,
                      ry: 4,
                    }),
                    new FabricText(t("multilinePlaceholder"), {
                      left: 10,
                      top: 8,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#999999",
                    }),
                    // Lignes d'écriture simulées — identifie la zone
                    // multiligne au premier regard.
                    new Line([10, 40, 190, 40], { stroke: "#e5e7eb", strokeWidth: 1 }),
                    new Line([10, 58, 190, 58], { stroke: "#e5e7eb", strokeWidth: 1 }),
                  ],
                  { left: pointer.x, top: pointer.y },
                );
                break;
              }
              case "date": {
                formFieldGroup = new Group(
                  [
                    new Rect({
                      left: 0,
                      top: 0,
                      width: 200,
                      height: 30,
                      fill: "#ffffff",
                      stroke: "#cccccc",
                      strokeWidth: 1,
                      rx: 4,
                      ry: 4,
                    }),
                    new FabricText(t("dateHint"), {
                      left: 10,
                      top: 8,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#999999",
                    }),
                    new FabricText("📅", {
                      left: 176,
                      top: 7,
                      fontSize: 13,
                      fontFamily: "Arial",
                      fill: "#666666",
                    }),
                  ],
                  { left: pointer.x, top: pointer.y },
                );
                break;
              }
              case "text":
              default: {
                formFieldGroup = new Group(
                  [
                    new Rect({
                      left: 0,
                      top: 0,
                      width: 200,
                      height: 30,
                      fill: "#ffffff",
                      stroke: "#cccccc",
                      strokeWidth: 1,
                      rx: 4,
                      ry: 4,
                    }),
                    new FabricText(t("textPlaceholder"), {
                      left: 10,
                      top: 8,
                      fontSize: 12,
                      fontFamily: "Arial",
                      fill: "#999999",
                    }),
                  ],
                  { left: pointer.x, top: pointer.y },
                );
                break;
              }
            }

            (formFieldGroup as FabricObjectWithData).data = {
              elementId: fieldElementId,
              formFieldType: fieldElement.fieldType,
              fieldName: fieldElement.fieldName,
              required: false,
              placeholder: fieldElement.placeholder ?? "",
              // Source de vérité complète pour le round-trip Fabric→Element
              // (multiline, format date, options, style…).
              formFieldElement: fieldElement,
            };
            newObj = formFieldGroup;
            break;
          }

          // NOTE: the "draw" tool is the freehand pencil — handled by the
          // ink-capture branch above (before this switch) + the mouse:move /
          // pointer-up handlers, never as a one-shot object here.

          case "redact": {
            // Zone de rédaction — Rect semi-noir (preview AVANT application).
            // Marqué data.redactionMark : ce n'est PAS un élément du scene
            // graph (jamais queué/baké). L'application réelle (suppression du
            // texte + écrasement des pixels image + cache noir opaque,
            // irréversible) passe par le moteur (redactPii) sur « Appliquer ».
            const redactRect = new Rect({
              left: pointer.x,
              top: pointer.y,
              width: 120,
              height: 24,
              fill: "rgba(0, 0, 0, 0.55)",
              stroke: "#000000",
              strokeWidth: 1,
              // Coins corner pour distinguer du contenu, sélectionnable et
              // redimensionnable comme une forme.
              originX: "left",
              originY: "top",
            });
            (redactRect as FabricObjectWithData).data = {
              redactionMark: true,
              elementId: generateId(),
            };
            newObj = redactRect;
            break;
          }
          }
        } catch (error) {
          clientLogger.error("[EditorCanvas] Error creating object:", error);
        }

        if (newObj) {
          clientLogger.debug("[EditorCanvas] Adding new object to canvas:", currentTool, (newObj as FabricObjectWithData).data?.elementId);
          currentCanvas.add(newObj);
          currentCanvas.setActiveObject(newObj);
          currentCanvas.renderAll();
          saveHistory(currentCanvas);
          // Redaction markers are not scene-graph elements; report their live
          // count so the toolbar can enable Apply/Clear.
          if ((newObj as FabricObjectWithData).data?.redactionMark) {
            const count = currentCanvas
              .getObjects()
              .filter((o) => (o as FabricObjectWithData).data?.redactionMark === true)
              .length;
            onRedactionMarksChangedRef.current?.(count);
          }
          clientLogger.debug("[EditorCanvas] Object added to canvas, total objects:", currentCanvas.getObjects().length);
        } else {
          clientLogger.debug("[EditorCanvas] mouse:down - newObj is null for tool:", currentTool);
        }
      });

      // Molette :
      //   - Ctrl/Cmd + molette → zoom centré sur le curseur (le point sous
      //     la souris reste sous la souris — applyZoomAtClientPoint ajuste
      //     le scroll après le resize DOM).
      //   - Shift + molette → scroll horizontal (les navigateurs ne
      //     convertissent pas tous deltaY→horizontal sur un canvas).
      //   - Molette seule → scroll vertical NATIF du wrapper (on ne
      //     preventDefault pas : l'événement bulle jusqu'au overflow-auto).
      canvas.on("mouse:wheel", (opt) => {
        const event = opt.e as WheelEvent;

        // Mode intégré : le scroll ET le zoom appartiennent au scroller parent.
        // On ne preventDefault rien → l'événement bulle (ctrl+molette = zoom
        // parent, molette seule = scroll continu). Pas de wrapper local à
        // piloter ici.
        if (embeddedRef.current) {
          return;
        }

        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          event.stopPropagation();
          const currentZoom = canvas.getZoom();
          const factor =
            event.deltaY > 0 ? 1 / WHEEL_ZOOM_FACTOR : WHEEL_ZOOM_FACTOR;
          const newZoom = clampZoom(currentZoom * factor);
          if (newZoom === currentZoom) return;
          applyZoomAtClientPointRef.current(newZoom, {
            x: event.clientX,
            y: event.clientY,
          });
          // Le useEffect [zoom] ne doit pas ré-appliquer (déjà fait ici) ;
          // le parent remet aussi fitMode à null (zoom manuel).
          zoomFromWheelRef.current = true;
          onZoomChangedRef.current?.(newZoom);
          return;
        }

        if (event.shiftKey) {
          const wrapper = scrollWrapperRef.current;
          if (wrapper && event.deltaY !== 0 && event.deltaX === 0) {
            event.preventDefault();
            wrapper.scrollLeft += event.deltaY;
          }
          return;
        }
        // Pas de preventDefault : scroll vertical natif.
      });

      // Pan handlers — activated by:
      //   - the "hand" tool from the toolbar (toolRef.current === 'hand')
      //   - holding Space (any tool)
      //   - middle-click drag (any tool)
      // Drives the wrapper scroll directly so the existing overflow:auto
      // behaviour stays consistent (scrollbars visible, keyboard arrows still
      // work for fine adjustment).
      canvas.on("mouse:down", (opt) => {
        // Fabric (mode touch events) forwarde des TouchEvent bruts : lire
        // clientX dessus donne undefined → NaN dans le pan. Normalisation
        // Mouse/Pointer/Touch via clientPointFromEvent (touches[0]).
        const e = opt.e as MouseEvent | TouchEvent;
        const point = clientPointFromEvent(e);
        const shouldPan =
          (e as MouseEvent).button === 1 || // middle-click (undefined on touch)
          isSpaceDownRef.current ||
          toolRef.current === "hand";
        if (!shouldPan || !point) return;
        const wrapper = scrollWrapperRef.current;
        isPanningRef.current = true;
        panStartRef.current = {
          clientX: point.x,
          clientY: point.y,
          scrollLeft: wrapper?.scrollLeft ?? 0,
          scrollTop: wrapper?.scrollTop ?? 0,
        };
        canvas.defaultCursor = "grabbing";
        canvas.selection = false;
        e.preventDefault();
      });

      canvas.on("mouse:move", (opt) => {
        // Freehand pencil: extend the live preview while a stroke is in flight.
        // The EMITTED geometry comes from inkScenePointsRef (raw scene coords);
        // the Polyline below is a transient cosmetic preview only.
        if (isInkingRef.current && inkPreviewRef.current) {
          const sp = opt.scenePoint;
          if (sp) {
            inkScenePointsRef.current.push(sp.x, sp.y);
            const poly = inkPreviewRef.current as unknown as {
              points: { x: number; y: number }[];
            };
            poly.points.push({ x: sp.x, y: sp.y });
            canvas.renderAll();
          }
          return;
        }
        if (!isPanningRef.current || !panStartRef.current) return;
        // Même normalisation Mouse/Pointer/Touch que le mouse:down du pan.
        const point = clientPointFromEvent(opt.e);
        const wrapper = scrollWrapperRef.current;
        if (!wrapper || !point) return;
        wrapper.scrollLeft =
          panStartRef.current.scrollLeft - (point.x - panStartRef.current.clientX);
        wrapper.scrollTop =
          panStartRef.current.scrollTop - (point.y - panStartRef.current.clientY);
      });

      // Snap léger (4 px) des champs de formulaire sur les bords des autres
      // champs pendant le drag — alignement rapide sans système de guides.
      canvas.on("object:moving", (opt) => {
        const target = opt.target as FabricObjectWithData | undefined;
        if (!target?.data) return;
        const isFormField = (d: FabricObjectWithData["data"]): boolean =>
          Boolean(d && (d.formFieldElement || d.formFieldType || d.type === "form_field"));
        if (!isFormField(target.data)) return;
        const others = canvas.getObjects().filter((o) => {
          if (o === target) return false;
          return isFormField((o as FabricObjectWithData).data);
        });
        // Garde perf : au-delà de 200 champs le snap n'apporte plus rien.
        if (others.length === 0 || others.length > 200) return;
        const targetW = (target.width ?? 0) * (target.scaleX ?? 1);
        const targetH = (target.height ?? 0) * (target.scaleY ?? 1);
        const left = target.left ?? 0;
        const top = target.top ?? 0;
        let bestDx: number | null = null;
        let bestDy: number | null = null;
        for (const other of others) {
          const ol = other.left ?? 0;
          const ot = other.top ?? 0;
          const ow = (other.width ?? 0) * (other.scaleX ?? 1);
          const oh = (other.height ?? 0) * (other.scaleY ?? 1);
          for (const edge of [ol, ol + ow]) {
            for (const myEdge of [left, left + targetW]) {
              const delta = edge - myEdge;
              if (
                Math.abs(delta) <= FIELD_SNAP_DISTANCE &&
                (bestDx === null || Math.abs(delta) < Math.abs(bestDx))
              ) {
                bestDx = delta;
              }
            }
          }
          for (const edge of [ot, ot + oh]) {
            for (const myEdge of [top, top + targetH]) {
              const delta = edge - myEdge;
              if (
                Math.abs(delta) <= FIELD_SNAP_DISTANCE &&
                (bestDy === null || Math.abs(delta) < Math.abs(bestDy))
              ) {
                bestDy = delta;
              }
            }
          }
        }
        if (bestDx !== null) target.set({ left: left + bestDx });
        if (bestDy !== null) target.set({ top: top + bestDy });
      });

      const endPan = () => {
        // Freehand pencil: finalise the stroke on pointer-up / pointer-out.
        // Lower the captured scene polyline to PDF user space (the same flip as
        // every other bake) and emit it; the real `/Ink` annotation comes back on
        // re-parse, so the cosmetic preview is dropped here.
        if (isInkingRef.current) {
          isInkingRef.current = false;
          if (inkPreviewRef.current) {
            canvas.remove(inkPreviewRef.current);
            inkPreviewRef.current = null;
          }
          const scenePts = inkScenePointsRef.current;
          inkScenePointsRef.current = [];
          canvas.renderAll();
          // Need at least two distinct points (4 numbers) to form a stroke.
          if (scenePts.length >= 4) {
            const geo = pageDimsRef.current;
            const pdfPts: number[] = [];
            for (let i = 0; i + 1 < scenePts.length; i += 2) {
              const [px, py] = sceneToPdfUserPoint(scenePts[i]!, scenePts[i + 1]!, geo);
              pdfPts.push(px, py);
            }
            onInkDrawnRef.current?.(pdfPts);
          }
          return;
        }
        if (!isPanningRef.current) return;
        isPanningRef.current = false;
        panStartRef.current = null;
        const tool = toolRef.current;
        canvas.defaultCursor =
          isSpaceDownRef.current || tool === "hand"
            ? "grab"
            : tool === "select"
              ? "default"
              : "crosshair";
        canvas.selection = tool === "select";
      };
      canvas.on("mouse:up", endPan);
      canvas.on("mouse:out", endPan);

      // Double-click for hyperlinks - using refs
      canvas.on("mouse:dblclick", (e) => {
        if (!e.target) return;
        const obj = e.target as FabricObjectWithData;
        const data = obj.data;
        if (
          data?.isOcrInvisible === true &&
          toolRef.current === "select" &&
          !fillSignActiveRef.current
        ) {
          openOcrLineEditSessionRef.current?.(obj);
          return;
        }
        if (data?.linkUrl || data?.linkPage) {
          onHyperlinkClickRef.current?.(data.linkUrl as string | null, data.linkPage as number | null);
          return;
        }
        // Open a coherent paragraph directly from its block selection. This
        // avoids the former single-run drill-down/microtask hop, so the canvas,
        // properties panel and editing surface all keep the same whole phrase.
        if (
          (obj as FabricObject & { type?: string }).type === "activeselection" &&
          toolRef.current === "select" &&
          !fillSignActiveRef.current
        ) {
          const canvas = fabricRef.current;
          const fabricModule = fabricModuleRef.current;
          if (canvas && fabricModule) {
            let session: FabricObject | null = null;
            beginProgrammaticApply();
            try {
              session = beginParagraphEditSession(
                canvas,
                fabricModule,
                obj,
                getFontFaceNameRef.current
                  ? { getFontFaceName: getFontFaceNameRef.current }
                  : {},
              );
            } finally {
              endProgrammaticApply();
            }
            if (session) {
              if (e.e) {
                (session as FabricObject & {
                  setCursorByClick?: (event: Event) => void;
                }).setCursorByClick?.(e.e as Event);
              }
              canvas.requestRenderAll();
              return;
            }
          }
        }
        // EXPLICIT RUN EDIT: Alt+click targets an individual member. Kick its
        // inline editing here — text:editing:entered routes a sessionable group
        // to the complete Textbox and a gate-rejected one to the single run.
        if (
          toolRef.current === "select" &&
          !fillSignActiveRef.current &&
          typeof data?.paragraphGroupId === "string" &&
          data?.isParagraphSession !== true
        ) {
          const editable = obj as FabricObjectWithData & {
            isEditing?: boolean;
            editable?: boolean;
            enterEditing?: () => void;
            setCursorByClick?: (ev: Event) => void;
          };
          if (
            editable.isEditing === true ||
            editable.editable === false ||
            typeof editable.enterEditing !== "function"
          ) {
            return;
          }
          fabricRef.current?.setActiveObject(obj as FabricObject);
          editable.enterEditing();
          if (e.e) editable.setCursorByClick?.(e.e as Event);
          fabricRef.current?.requestRenderAll();
        }
      });

      const upperCanvas = canvas.upperCanvasEl;
      if (upperCanvas) {
        const handleNativeOcrDoubleClick = (event: MouseEvent) => {
          if (
            toolRef.current !== "select" ||
            fillSignActiveRef.current
          ) {
            return;
          }
          const foundTarget = canvas.findTarget(event).target ??
            canvas.getActiveObject();
          const target = foundTarget as FabricObjectWithData | null;
          if (target?.data?.isOcrInvisible !== true) return;
          event.preventDefault();
          openOcrLineEditSessionRef.current?.(target);
        };
        upperCanvas.addEventListener("dblclick", handleNativeOcrDoubleClick);
        removeNativeOcrDoubleClick = () => {
          upperCanvas.removeEventListener(
            "dblclick",
            handleNativeOcrDoubleClick,
          );
        };
      }

      // Charger la page initiale via loadPage (inclut fond PDF).
      // On doit le faire ici car le useEffect [page, loadPage] vérifie
      // fabricRef.current synchroniquement AVANT que l'import("fabric") se
      // résout → il est déjà sorti sans rien faire.
      if (page) {
        previousPageRef.current = page.pageId;
        loadPage(page, fabricModule).then(() => {
          // A remount during an in-flight OCR commit lands here: this entry
          // already captures the fresh scene — consume the deferred flag.
          pendingOcrBakeHistoryRef.current = false;
          saveHistory(canvas);
        }).catch(() => {
          pendingOcrBakeHistoryRef.current = false;
          saveHistory(canvas);
        });
      } else {
        // Sauvegarder l'état initial du canvas vide
        saveHistory(canvas);
      }
    });

    return () => {
      // Démontage : plus personne ne regardera cette page. On abandonne le raster
      // déporté encore en vol (le worker arrête un travail devenu inutile) et on
      // invalide les loadPage en cours pour qu'aucune réponse tardive ne touche
      // un canvas déjà disposé.
      cancelPendingRaster();
      loadPageGenerationRef.current += 1;
      removeNativeOcrDoubleClick?.();
      // dispose() est ASYNC en fabric v7 (la restauration du DOM par Fabric
      // n'aura pas lieu avant le démontage React) — on ne l'attend pas.
      try { fabricRef.current?.dispose(); } catch { /* dispose best-effort */ }
      fabricRef.current = null;
      // Détacher le canvas impératif de SON wrapper Fabric. Sûr car
      // canvasRef.current vit dans le wrapper `.canvas-container` créé par
      // Fabric (son vrai parent), que React ne gère pas. Au démontage React
      // retire containerRef en entier ; ce retrait manuel sert surtout au
      // ré-init in-place pour ne pas empiler les canvases.
      if (canvasRef.current && canvasRef.current.parentNode) {
        canvasRef.current.parentNode.removeChild(canvasRef.current);
      }
      canvasRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Renders real PDF elements (text/image/shape/annotation/form_field) from the scene graph
   * onto the Fabric canvas, layered above the PDF background image.
   *
   * Performance note: images are loaded in parallel via Promise.all to stay within 500ms
   * for typical 100-element pages. The canvas is rendered once after all sync objects are
   * added; async image loads each trigger a targeted renderAll on completion.
   */
  // useCallback (et non simple const) : référencé par le useEffect qui expose
  // EditorCanvasHandle — sans identité stable, le handle serait reconstruit à
  // chaque render. Seule dépendance réelle : getFontFaceName (fonts embarquées).
  const renderElementsOverlay = useCallback(
    async (
      canvas: FabricCanvas,
      elements: Element[],
      fabricModule: typeof import("fabric"),
      blockGroups?: PageObject["blockGroups"],
    ): Promise<void> => {
      // Delegate to the single canonical overlay renderer (render-elements.ts).
      // The continuous view (PageCanvasHost) calls the SAME function, so both
      // surfaces build the Fabric overlay identically (invisible 1:1-fidelity
      // hit-targets). We inject the single-page editor's embedded-font resolver
      // and edit-time hide-mask; and the native engine's structural `blockGroups`
      // (when the page carries them) so paragraphs/headings coalesce from the lib
      // instead of the positional heuristic. Everything else lives in one place.
      await renderElementsOverlayShared(canvas, elements, fabricModule, {
        applyHideMask,
        ...(getFontFaceName ? { getFontFaceName } : {}),
        ...(blockGroups && blockGroups.length > 0 ? { blockGroups } : {}),
      });
    },
    [getFontFaceName, applyHideMask],
  );

  // Ref bridge: `loadPage` is memoised with `[]` (stable identity), so its
  // closure captures the FIRST-render `renderElementsOverlay` — whose embedded
  // `getFontFaceName` had ZERO fonts loaded. Reading the resolver through this
  // ref makes every (re)load use the CURRENT resolver instead, so embedded fonts
  // apply on page navigation (not only on the initial font-finish re-render).
  const renderElementsOverlayRef = useRef(renderElementsOverlay);
  renderElementsOverlayRef.current = renderElementsOverlay;

  // Charger une page dans le canvas
  const loadPage = useCallback(
    async (pageData: PageObject, fabricModule: typeof import("fabric")) => {
      if (!fabricRef.current) return;
      const canvas = fabricRef.current;
      const generation = ++loadPageGenerationRef.current;
      // La page (ou les bytes vivants) vient de changer : le raster déporté de
      // la génération précédente est devenu inutile — on l'abandonne pour que le
      // worker n'y passe plus de temps et ne bloque pas sa file.
      cancelPendingRaster();
      loadedPageIdRef.current = pageData.pageId;
      // Les bounds d'origine du raster valent pour LA page chargée.
      rasterBoundsRef.current.clear();

      try {
        // Bloquer les événements object:added/removed pendant le chargement pour
        // éviter d'envoyer des appels API pour des éléments déjà existants
        beginProgrammaticApply();

        canvas.clear();
        canvas.backgroundColor = "#ffffff";

        // --- Rendu du fond PDF ---
        // On rend la page PDF comme une image Fabric.js non-sélectionnable à
        // l'index 0, de sorte qu'elle soit affectée par canvas.setZoom() comme
        // tous les autres objets (backgroundImage ne l'est pas).
        const docId = documentIdRef.current;
        if (docId) {
          if (loadPageGenerationRef.current === generation) {
            setIsRenderingBackground(true);
          }
          try {
            // Document partagé via le cache module-level : UN fetch + UN parse
            // par documentId, réutilisé à chaque changement de page. Les bytes
            // vivants (pdfFile) sont prioritaires : après un bake, le fond
            // actif suit le binaire courant sans re-téléchargement.
            const pdfDoc = await getPdfDocument(docId, pdfFileRef.current);
            pdfDoc.activeRenders += 1;
            try {
              const renderer = pdfDoc.renderer;
              // Rendre à une résolution plus élevée (HiDPI) pour un rendu net,
              // puis réduire l'image via scaleX/scaleY pour garder les dimensions PDF correctes.
              const renderScale = backgroundRenderScale(window.devicePixelRatio);

              // Helper: render + validate + add background. Returns true on success.
              // Some scanned PDFs produce an empty/invalid raster when skipText:true
              // (engine silently fails on certain encodings). We detect that and let
              // the caller retry with skipText:false as a degraded-but-visible fallback.
              const MIN_VALID_DATA_URL_LENGTH = 100;
              const tryRenderBackground = async (skipText: boolean): Promise<boolean> => {
                // Une loadPage plus récente (changement de page OU de bytes
                // vivants) a pu évincer ce renderer pendant l'await : ne jamais
                // rendre sur une génération périmée (renderer potentiellement
                // disposé par retirePdfDocumentEntry).
                if (loadPageGenerationRef.current !== generation) return false;
                // Cette demande devient la demande annulable de la génération :
                // `cancelPendingRaster` (changement de page, démontage) l'abandonne.
                pendingRasterRef.current = {
                  token: generation,
                  renderer,
                  pageNumber: pageData.pageNumber,
                  scale: renderScale,
                };
                try {
                  // Fast path: raw RGBA for the plain text-free background (no H/F
                  // band). Same render pass as the PNG path — pixels bit-identical —
                  // but skips the PNG encode → base64 → browser decode round-trip.
                  //
                  // The raster runs in a Web Worker (`renderPageToRgbaAsync`): the
                  // wasm raster never blocks the main thread. Renderers that don't
                  // expose it (remote raster, lighter SharedRenderer stubs) keep the
                  // historical synchronous `renderPageToRgba`; both return `null` on
                  // an empty raster → fall through to the PNG path.
                  if (skipText && !headerFooterActiveRef.current) {
                    const rgbaOptions = { scale: renderScale };
                    const rgba = renderer.renderPageToRgbaAsync
                      ? await renderer.renderPageToRgbaAsync(pageData.pageNumber, rgbaOptions)
                      : (renderer.renderPageToRgba?.(pageData.pageNumber, rgbaOptions) ?? null);
                    // Une loadPage plus récente a pu prendre la main pendant
                    // l'await (ou annuler cette demande) : ne jamais peindre un
                    // raster périmé sur son canvas.
                    if (loadPageGenerationRef.current !== generation) return false;
                    if (rgba) {
                      const bg = addPdfBackgroundFromRgba(
                        canvas,
                        fabricModule,
                        rgba.rgba,
                        rgba.width,
                        rgba.height,
                        renderScale,
                      );
                      if (bg !== null) {
                        return true;
                      }
                    }
                  }
                  const dataUrl = await renderer.renderPageToDataURL(pageData.pageNumber, {
                    scale: renderScale,
                    // Text-free raster: the engine renders everything EXCEPT text
                    // (vector art, gradients/shadings, IMAGES and SHAPES stay 1:1).
                    // The REAL editable text is painted as a visible Fabric overlay on
                    // top, so editing is direct and works on any background — no colour
                    // mask. SHAPES stay in this raster (= visual ground truth) and the
                    // overlay paints them as transparent, editable hit-targets revealed
                    // on selection (render-elements.ts). We deliberately do NOT pass
                    // `excludeIndices` for shapes: `renderPageExcluding` is fed by the
                    // unified element index, but the engine honours it only for SOME
                    // vector paths (e.g. it drops index 34 yet keeps 101 on real docs),
                    // and mixing in the text-run ordinals (a different index space)
                    // over-excludes unrelated content — both left whole colored
                    // section backgrounds blank. Keeping shapes in the raster makes
                    // their fidelity exact and independent of that engine quirk.
                    skipText,
                    // In Word-like H/F edit mode, drop the baked `/GPHF` band so the
                    // editable HeaderFooterZone overlaid on top never doubles it.
                    ...(headerFooterActiveRef.current
                      ? { excludeMarkedContent: true }
                      : {}),
                    // SharedRenderer (interface du pool) ne déclare pas
                    // `excludeMarkedContent` ; le PDFRenderer concret l'accepte.
                  } as Parameters<SharedRenderer["renderPageToDataURL"]>[1]);

                  // Re-check après le raster : une loadPage plus récente a pu
                  // prendre la main pendant l'await — ne pas décoder/ajouter un
                  // fond périmé sur son canvas.
                  if (loadPageGenerationRef.current !== generation) return false;
                  if (!dataUrl || typeof dataUrl !== "string" || dataUrl.length < MIN_VALID_DATA_URL_LENGTH) {
                    return false;
                  }

                  // La garde est re-vérifiée DANS addPdfBackground après le
                  // décodage async de l'image, juste avant canvas.add.
                  const bg = await addPdfBackground(
                    canvas,
                    fabricModule,
                    dataUrl,
                    renderScale,
                    () => loadPageGenerationRef.current === generation,
                  );
                  return bg !== null;
                } catch (renderErr) {
                  clientLogger.warn(
                    `[EditorCanvas] renderPageToDataURL failed (skipText=${skipText}):`,
                    renderErr,
                  );
                  return false;
                } finally {
                  // Seule la génération qui a inscrit la demande peut la
                  // désinscrire : une génération plus récente a pu la remplacer.
                  if (pendingRasterRef.current?.token === generation) {
                    pendingRasterRef.current = null;
                  }
                }
              };

              // Primary attempt: text-free raster for the editable-overlay workflow.
              let bgOk = await tryRenderBackground(true);

              // Fallback: if skipText:true produced nothing (scanned PDF encoding issue),
              // retry with the full page raster so the user at least sees the content.
              // JAMAIS après une annulation : la génération est périmée (page
              // changée, démontage), ce second raster serait à son tour annulé.
              if (!bgOk && loadPageGenerationRef.current === generation) {
                clientLogger.warn(
                  "[EditorCanvas] skipText:true background invalid, falling back to full raster",
                );
                bgOk = await tryRenderBackground(false);
              }

              // PAS de renderer.dispose() ici : le renderer est partagé via le
              // cache module-level et disposé uniquement quand plus aucun
              // EditorCanvas ne consomme ce document (TTL d'oisiveté / LRU).
              if (!bgOk) {
                clientLogger.warn("[EditorCanvas] PDF background render failed after fallback");
              }
            } finally {
              pdfDoc.activeRenders -= 1;
            }
          } catch (e) {
            clientLogger.warn("[EditorCanvas] Could not render PDF background:", e);
          }
        }

        // Re-check après le bloc fond / avant l'overlay : une loadPage plus
        // récente (changement de page OU de bytes vivants) a pu prendre la main
        // pendant le rendu du fond. Sans ça, cette génération périmée ajouterait
        // son overlay (et ses collab locks) par-dessus le canvas de la génération
        // courante. On sort proprement : endProgrammaticApply équilibre le begin
        // du début (sinon programmaticApplyDepthRef fuiterait), et le finally
        // ne touche pas l'indicateur (la génération courante le pilote).
        if (loadPageGenerationRef.current !== generation) {
          endProgrammaticApply();
          return;
        }

        // --- Charger les éléments éditables par-dessus le fond PDF ---
        // renderElementsOverlay handles all element types (text/image/shape/annotation/form_field),
        // attaches rich metadata to each Fabric object's .data property, and awaits async image loads
        // before the final canvas.renderAll() — so the canvas is fully populated in one shot.
        if (pageData.elements && pageData.elements.length > 0) {
          // Capturer les bounds initiaux POUR CHAQUE élément. Sans ça
          // la première modification d'un élément parsé efface la NOUVELLE
          // zone (oldBounds undefined → fallback element.bounds) et le
          // glyphe original reste visible.
          for (const el of pageData.elements) {
            if (el.elementId && el.bounds) {
              lastKnownBoundsRef.current.set(el.elementId, el.bounds);
              // Même capture pour le raster : c'est la zone que le fond
              // continue de peindre si l'élément est supprimé.
              rasterBoundsRef.current.set(el.elementId, { ...el.bounds });
            }
          }
          await renderElementsOverlayRef.current(
            canvas,
            pageData.elements,
            fabricModule,
            pageData.blockGroups,
          );
        } else {
          canvas.renderAll();
        }

        // Ré-appliquer les tombstones raster de CETTE page : le fond vient
        // d'être re-rendu depuis les MÊMES bytes (changement de page, remontage),
        // il repeint donc les éléments supprimés. On abandonne en revanche ceux
        // dont la révision de raster a changé (bake : le binaire ne contient
        // plus l'élément) ou dont l'élément est revenu dans le scene graph.
        const rasterToken = pdfFileRef.current;
        const presentIds = new Set(
          (pageData.elements ?? []).map((el) => el.elementId),
        );
        for (const [elementId, entry] of [
          ...rasterTombstonesRef.current.entries(),
        ]) {
          if (entry.token !== rasterToken || presentIds.has(elementId)) {
            rasterTombstonesRef.current.delete(elementId);
            continue;
          }
          if (entry.pageId !== pageData.pageId) continue;
          applyRasterTombstone(canvas, entry.pageId, elementId, entry.bounds);
        }

        // Re-apply collaborative soft-locks onto the freshly-built objects: the
        // badges/overlays were wiped by canvas.clear() above, but the store still
        // holds the peers' locks for elements on this page. Inside the
        // programmatic-apply window so the badge adds never emit element events.
        applyCollabLocksRef.current?.();

        endProgrammaticApply();
      } finally {
        if (loadPageGenerationRef.current === generation) {
          setIsRenderingBackground(false);
        }
      }
    },
    // beginProgrammaticApply/endProgrammaticApply/renderElementsOverlay sont
    // référencés via la closure du premier render (deps [] volontaires,
    // pattern existant) — begin/end sont stables, renderElementsOverlay ne
    // varie qu'avec getFontFaceName.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Mettre à jour la page quand elle change — OU quand les bytes vivants
  // changent (bake adoptModifiedPdf) : le fond actif doit suivre le binaire
  // courant même si page.pageId est stable (re-parse à ids stables, ou bake
  // sans re-parse). L'identité du File/Blob sert de jeton de révision.
  useEffect(() => {
    if (!fabricRef.current || !page) return;
    const pdfFileChanged = previousPdfFileRef.current !== pdfFile;
    if (previousPageRef.current === page.pageId && !pdfFileChanged) return;
    previousPageRef.current = page.pageId;
    previousPdfFileRef.current = pdfFile;

    import("fabric").then(async (fabricModule) => {
      const canvas = fabricRef.current;
      await loadPage(page, fabricModule);
      // Post-OCR-commit bake reload: NOW the canvas holds the baked raster +
      // the fresh scene graph — capture the history entry the commit deferred
      // (Ctrl+Z/Ctrl+Y stay in sync with the binary, no stale session/mask).
      if (
        pendingOcrBakeHistoryRef.current &&
        canvas &&
        fabricRef.current === canvas
      ) {
        pendingOcrBakeHistoryRef.current = false;
        saveHistory(canvas);
      }
    });
  }, [page, pdfFile, loadPage, saveHistory]);

  // Rebuild ONLY the editable overlay (keep the index-0 text-free PDF background
  // — no re-fetch, no flash) with the CURRENT embedded-font resolver. Used by the
  // font loading→ready one-shot below to swap fallback metrics for the exact
  // embedded subsets. Wrapped in begin/endProgrammaticApply so the remove/add
  // churn fires no scene-graph mutations (no save loop, no history entry).
  const reRenderOverlayForFonts = useCallback(async () => {
    const canvas = fabricRef.current;
    if (!canvas || !page) return;
    const fabricModule = await import("fabric");
    beginProgrammaticApply();
    try {
      const overlay = canvas
        .getObjects()
        .filter((o) => {
          const data = (o as FabricObjectWithData).data;
          // Le fond PDF ET les tombstones raster restent en place : les
          // tombstones masquent la zone d'origine d'un élément supprimé ou
          // déplacé, les retirer ferait réapparaître le raster d'origine.
          return (
            data?.isPdfBackground !== true && data?.isRasterTombstone !== true
          );
        });
      for (const o of overlay) canvas.remove(o);
      if (page.elements && page.elements.length > 0) {
        await renderElementsOverlay(
          canvas,
          page.elements,
          fabricModule,
          page.blockGroups,
        );
      } else {
        canvas.renderAll();
      }
    } finally {
      endProgrammaticApply();
    }
  }, [page, renderElementsOverlay, beginProgrammaticApply, endProgrammaticApply]);

  // ── Targeted font reload ─────────────────────────────────────────────────────
  // Instead of re-rendering the entire overlay when ALL fonts finish loading
  // (legacy `fontsLoading` boolean flip), track individual fontIds as they
  // become available and update ONLY the Fabric objects that use each newly-
  // loaded font. This eliminates flash/re-render storms on documents with many
  // embedded subsets that load progressively.
  //
  // Fallback: when `embeddedFonts` is not provided (caller hasn't been updated),
  // the legacy global re-render on `fontsLoading` edge is preserved below.

  // Set of fontIds whose FontFace has already been applied to canvas objects.
  // Prevents re-processing the same font on subsequent renders or re-mounts.
  const loadedFontIdsRef = useRef<Set<string>>(new Set());

  // Pending fontIds batched within the same animation frame. Multiple fonts
  // often complete in the same tick (concurrency=4 worker pool); coalescing
  // them into a single requestRenderAll avoids N redundant repaints.
  const pendingFontIdsRef = useRef<Set<string>>(new Set());
  const fontRafScheduledRef = useRef(false);

  // Apply a batch of newly-loaded fontIds to matching canvas objects.
  // Runs inside a rAF callback so multiple completions in one tick are
  // coalesced into a single requestRenderAll().
  const applyLoadedFontsBatch = useCallback(() => {
    fontRafScheduledRef.current = false;
    const canvas = fabricRef.current;
    if (!canvas) return;

    const batch = pendingFontIdsRef.current;
    if (batch.size === 0) return;
    pendingFontIdsRef.current = new Set();

    let dirty = false;
    for (const fontId of batch) {
      // Resolve the registered CSS font-family name for this fontId via the
      // current getFontFaceName bridge. We pass the fontId as both originalName
      // (identity match) and fontId arg so the resolver picks it up even when
      // no `/BaseFont` alias matches.
      if (!getFontFaceName) continue;
      const match = getFontFaceName(fontId, undefined, undefined, fontId);
      if (!match) continue;

      // Find every non-background object tagged with this fontId and swap its
      // fontFamily to the resolved embedded face. Mark each as dirty so Fabric
      // re-measures and re-renders only those glyphs.
      for (const obj of canvas.getObjects()) {
        const data = (obj as { data?: { fontId?: string; isPdfBackground?: boolean } }).data;
        if (!data || data.isPdfBackground === true) continue;
        if (data.fontId !== fontId) continue;

        // Only update text-bearing objects (IText / Textbox). Shapes/images
        // carry fontId metadata but don't render text themselves.
        if ("fontFamily" in obj) {
          (obj as unknown as { fontFamily: string }).fontFamily = match.name;
          obj.set("dirty", true);
          dirty = true;
        }
      }
    }

    if (dirty) {
      canvas.requestRenderAll();
    }
  }, [getFontFaceName]);

  // Watch the granular `embeddedFonts` array for newly-loaded fontIds.
  // When a font transitions to 'loaded', schedule a batched update that
  // targets only the objects using that font. Falls back to the legacy
  // global re-render when `embeddedFonts` is absent.
  useEffect(() => {
    if (!embeddedFonts || embeddedFonts.length === 0) return;
    const canvas = fabricRef.current;
    if (!canvas) return;

    let hasNew = false;
    for (const f of embeddedFonts) {
      if (f.status !== "loaded") continue;
      if (loadedFontIdsRef.current.has(f.metadata.fontId)) continue;

      // First time seeing this fontId as loaded — queue it.
      loadedFontIdsRef.current.add(f.metadata.fontId);
      pendingFontIdsRef.current.add(f.metadata.fontId);
      hasNew = true;
    }

    if (!hasNew) return;

    // Coalesce into a single rAF when multiple fonts complete in the same tick.
    if (!fontRafScheduledRef.current) {
      fontRafScheduledRef.current = true;
      requestAnimationFrame(applyLoadedFontsBatch);
    }
  }, [embeddedFonts, applyLoadedFontsBatch]);

  // Reset tracked fontIds when the page changes — objects from the previous
  // page no longer exist on the canvas, and the new page's elements will be
  // rendered fresh by loadPage with whatever fonts are already loaded.
  useEffect(() => {
    loadedFontIdsRef.current.clear();
    pendingFontIdsRef.current.clear();
    fontRafScheduledRef.current = false;
  }, [page?.pageId]);

  // LEGACY FALLBACK: when `embeddedFonts` is not provided, preserve the
  // original behaviour — re-render the full overlay once on the
  // fontsLoading true→false edge. This ensures backward compatibility with
  // callers that haven't yet passed the granular prop.
  const prevFontsLoadingRef = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    // Skip legacy path when granular tracking is active.
    if (embeddedFonts && embeddedFonts.length > 0) return;

    const wasLoading = prevFontsLoadingRef.current;
    prevFontsLoadingRef.current = fontsLoading;
    if (wasLoading !== true || fontsLoading) return;
    if (!fabricRef.current || !page) return;
    void reRenderOverlayForFonts();
  }, [fontsLoading, page, reRenderOverlayForFonts, embeddedFonts]);

  // Mettre à jour le zoom (changement venant du store : toolbar, presets,
  // raccourcis, modes fit).
  //
  // - Changement issu de la molette (zoomFromWheelRef=true) : le handler a
  //   déjà tout appliqué de façon ancrée sur le curseur — on consomme juste
  //   le flag.
  // - Sinon : zoom ancré sur le CENTRE du viewport visible, pour que le
  //   point focal de l'utilisateur ne saute pas au coin (0,0).
  useEffect(() => {
    if (!fabricRef.current || !page) return;
    if (zoomFromWheelRef.current) {
      zoomFromWheelRef.current = false;
      return;
    }
    const wrapper = scrollWrapperRef.current;
    let anchor: { x: number; y: number } | null = null;
    if (wrapper) {
      const rect = wrapper.getBoundingClientRect();
      anchor = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    applyZoomAtClientPoint(zoom, anchor);
  }, [zoom, page, applyZoomAtClientPoint]);

  // Mettre à jour les options de l'outil
  useEffect(() => {
    if (!fabricRef.current) return;
    fabricRef.current.selection = tool === "select";
    fabricRef.current.defaultCursor =
      tool === "hand" ? "grab" : tool === "select" ? "default" : "crosshair";
    // Freehand pencil: skip hit-testing so a stroke can be drawn ANYWHERE
    // (including over existing text/images) without selecting/dragging the
    // object underneath — the Fabric-native equivalent of isDrawingMode for our
    // manual polyline capture.
    fabricRef.current.skipTargetFind = tool === "draw";
    // Tactile : outils de tracé → Fabric preventDefault + streame les
    // touchmove (crayon libre) ; outils de navigation → scroll natif au doigt.
    // Le gating CSS équivalent vit sur le wrapper (touchActionForTool en JSX).
    fabricRef.current.allowTouchScrolling = allowTouchScrollingForTool(tool);
    // Stamp live lu par les handlers souris de render-elements (sélection de
    // bloc de paragraphe / affordance de survol : outil "select" uniquement).
    (
      fabricRef.current as FabricCanvas & { _gigaCurrentTool?: string }
    )._gigaCurrentTool = tool;
    fabricRef.current.renderAll();
  }, [tool]);

  // Pinch-to-zoom applicatif (mode standalone uniquement — en mode intégré le
  // défileur continu possède le zoom et attache son propre pinch sur son
  // scroll root). Deux pointeurs TOUCH sur le viewport → zoom borné
  // [MIN_ZOOM, MAX_ZOOM] ancré au midpoint des doigts, via le MÊME chemin que
  // le Ctrl+molette (applyZoomAtClientPoint + zoomFromWheelRef + onZoomChanged
  // → le parent remet fitMode à null). Souris/stylet ignorés (desktop intact).
  useEffect(() => {
    if (embedded) return;
    const wrapper = scrollWrapperRef.current;
    if (!wrapper) return;
    return attachPinchZoom(wrapper, {
      getZoom: () => fabricRef.current?.getZoom() || zoomRef.current || 1,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      onPinchZoom: (nextZoom, center) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const currentZoom = canvas.getZoom() || 1;
        if (Math.abs(nextZoom - currentZoom) < 0.0005) return;
        const applied = applyZoomAtClientPointRef.current(nextZoom, center);
        zoomFromWheelRef.current = true;
        onZoomChangedRef.current?.(applied);
      },
    });
  }, [embedded]);

  // Hold-Space-to-pan : track Space key globally so the user can grab the
  // page from any tool without switching. We ignore the keystroke when an
  // editable element is focused (typing inside an IText overlay, a form
  // field, the search bar, etc.) so the user can still type spaces.
  useEffect(() => {
    const isTextInputFocused = (): boolean => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (el.isContentEditable) return true;
      // Fabric's IText editing creates a hidden textarea — guard against it.
      if (el.classList?.contains("upper-canvas")) return false;
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (isTextInputFocused()) return;
      if (isSpaceDownRef.current) return;
      isSpaceDownRef.current = true;
      const canvas = fabricRef.current;
      if (canvas) {
        canvas.defaultCursor = "grab";
        canvas.selection = false;
      }
      e.preventDefault();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      isSpaceDownRef.current = false;
      const canvas = fabricRef.current;
      if (!canvas) return;
      const t = toolRef.current;
      canvas.defaultCursor =
        t === "hand" ? "grab" : t === "select" ? "default" : "crosshair";
      canvas.selection = t === "select";
    };

    // Perte de focus fenêtre pendant un Espace maintenu (Alt+Tab, devtools) :
    // sans ce reset le keyup est raté et le curseur reste bloqué en "grab".
    const onWindowBlur = () => {
      if (!isSpaceDownRef.current) return;
      isSpaceDownRef.current = false;
      const canvas = fabricRef.current;
      if (!canvas) return;
      const t = toolRef.current;
      canvas.defaultCursor =
        t === "hand" ? "grab" : t === "select" ? "default" : "crosshair";
      canvas.selection = t === "select";
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  // Exposer les méthodes via callback
  useEffect(() => {
    if (!onCanvasReady) return;

    const handle: EditorCanvasHandle = {
      addImage: (
        dataUrl: string,
        _width?: number,
        _height?: number,
        target?: {
          x: number;
          y: number;
          width: number;
          height: number;
          widgetId?: string;
        },
      ) => {
        if (!fabricRef.current) return;
        import("fabric").then(({ FabricImage }) => {
          FabricImage.fromURL(dataUrl).then((img) => {
            const naturalW =
              (img as unknown as { width: number }).width || 400;
            const naturalH =
              (img as unknown as { height: number }).height || 400;
            let left = 50;
            let top = 50;
            let scaleX = Math.min(1, 400 / naturalW);
            let scaleY = Math.min(1, 400 / naturalH);
            if (target && target.width > 0 && target.height > 0) {
              // Remplir & Signer : ajuster l'image DANS le rect du widget
              // signature — ratio préservé, centrée dans le rect.
              const fit = Math.min(
                target.width / naturalW,
                target.height / naturalH,
              );
              scaleX = fit;
              scaleY = fit;
              left = target.x + (target.width - naturalW * fit) / 2;
              top = target.y + (target.height - naturalH * fit) / 2;
            }
            img.set({
              left,
              top,
              // Fabric v6 defaults originX/Y to 'center'; force 'left'/'top'
              // so left/top reference the corner, not the centre.
              originX: "left",
              originY: "top",
              scaleX,
              scaleY,
            });
            (img as FabricObjectWithData).data = {
              elementId: generateId(),
              // Remplir & Signer : lie l'image posée à SON widget signature —
              // le routage clic (render-elements) sélectionne alors l'image au
              // lieu de rouvrir le dialog tant qu'elle existe sur le canvas.
              ...(target?.widgetId ? { signedWidgetId: target.widgetId } : {}),
            };
            fabricRef.current?.add(img);
            // Z-order : l'image DOIT rester au-dessus du rect du widget
            // signature (et de tout hit-target plein rect) pour être saisie
            // directement — l'ordre d'insertion suffit en général, l'assert
            // explicite couvre tout ré-empilement ultérieur.
            fabricRef.current?.bringObjectToFront(img);
            fabricRef.current?.setActiveObject(img);
            fabricRef.current?.renderAll();
            if (fabricRef.current) {
              saveHistory(fabricRef.current);
            }
          });
        });
      },
      undo: () => {
        if (historyIndex <= 0 || !fabricRef.current) return;
        const newIndex = historyIndex - 1;
        const json = historyStack[newIndex];
        if (!json) return;
        beginProgrammaticApply();
        fabricRef.current.loadFromJSON(JSON.parse(json)).then(() => {
          rebuildIndexRef.current();
          fabricRef.current?.renderAll();
          setHistoryIndex(newIndex);
          endProgrammaticApply();
        });
      },
      redo: () => {
        if (historyIndex >= historyStack.length - 1 || !fabricRef.current)
          return;
        const newIndex = historyIndex + 1;
        const json = historyStack[newIndex];
        if (!json) return;
        beginProgrammaticApply();
        fabricRef.current.loadFromJSON(JSON.parse(json)).then(() => {
          rebuildIndexRef.current();
          fabricRef.current?.renderAll();
          setHistoryIndex(newIndex);
          endProgrammaticApply();
        });
      },
      canUndo: () => historyIndex > 0,
      canRedo: () => historyIndex < historyStack.length - 1,
      deleteSelected: () => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const activeObjects = canvas.getActiveObjects();
        const removedIds = Array.from(
          new Set(
            activeObjects.flatMap((obj) =>
              removedElementIds(obj as FabricObjectWithData),
            ),
          ),
        );
        // EVERY object of a deleted element, not only the selected ones. A run
        // carrying `segments` (a `TJ`-positioned / justified run — a legal
        // footer, a table row) is painted as ONE IText per fragment, and every
        // fragment carries the run's elementId. Removing only the selected
        // fragment left its siblings on the canvas while `onElementRemoved`
        // dropped the whole run from the scene graph: the text looked like it
        // had merely MOVED, and only the export was correct.
        const removedIdSet = new Set(removedIds);
        const targets: FabricObject[] = [
          ...activeObjects,
          ...canvas
            .getObjects()
            .filter((obj) => {
              if (activeObjects.includes(obj)) return false;
              const id = (obj as FabricObjectWithData).data?.elementId;
              return typeof id === "string" && removedIdSet.has(id);
            }),
        ];
        // Éléments dont le VISUEL vient du raster de fond : leur suppression
        // doit être peinte (tombstone), sinon l'écran continue de les montrer
        // alors que l'export les retire bien.
        const tombstoneTargets: Array<{ elementId: string; bounds: Bounds }> = [];
        for (const obj of targets) {
          const data = (obj as FabricObjectWithData).data;
          if (!isRasterTruthData(data)) continue;
          const elementId = data?.elementId;
          if (typeof elementId !== "string") continue;
          tombstoneTargets.push({
            elementId,
            bounds:
              rasterBoundsRef.current.get(elementId) ??
              fabricObjectBounds(obj as FabricObject),
          });
        }
        for (const obj of targets) deletingObjectsRef.current.add(obj);
        try {
          for (const obj of targets) {
            const data = (obj as FabricObjectWithData).data;
            if (data?.isOcrLineEditSession === true) {
              const masks = canvas
                .getObjects()
                .filter(
                  (candidate) =>
                    (candidate as FabricObjectWithData).data?.isOcrLineEditMask === true,
                );
              if (masks.length > 0) canvas.remove(...masks);
            }
            canvas.remove(obj);
          }
          for (const id of removedIds) {
            removeFieldHitTwin(canvas, id);
          }
          const tombstonePageId = loadedPageIdRef.current ?? "";
          for (const target of tombstoneTargets) {
            applyRasterTombstone(
              canvas,
              tombstonePageId,
              target.elementId,
              target.bounds,
            );
          }
          canvas.discardActiveObject();
          canvas.renderAll();
          saveHistory(canvas);
          for (const id of removedIds) {
            onElementRemovedRef.current?.(id);
          }
        } finally {
          for (const obj of targets) deletingObjectsRef.current.delete(obj);
        }
      },
      duplicateSelected: () => {
        if (!fabricRef.current) return;
        const activeObjects = fabricRef.current.getActiveObjects();
        fabricRef.current.discardActiveObject();
        activeObjects.forEach((obj) => {
          const srcData = (obj as FabricObjectWithData).data;
          obj.clone().then((cloned: FabricObject) => {
            cloned.set({
              left: (cloned.left || 0) + 20,
              top: (cloned.top || 0) + 20,
            });
            // Preserve the source's editing metadata (type, originalFont,
            // formFieldElement…) so the duplicate round-trips as the SAME
            // element kind, but give it a FRESH elementId and DROP the engine
            // `index`/`rotation0`: a duplicate is brand-new content with no
            // original engine element, so it must take the `add` path (never an
            // in-place transform of the original it was copied from).
            const { index: _index, rotation0: _rotation0, ...keep } =
              (srcData ?? {}) as FabricObjectWithData["data"] & {
                index?: number;
                rotation0?: number;
              };
            void _index;
            void _rotation0;
            // For a coalesced PARAGRAPH, also strip the per-run engine indices
            // and re-id the stashed runs: the duplicate is brand-new content,
            // so its lines must take the `add` path and must NEVER `replaceText`
            // the ORIGINAL runs they were copied from.
            const keepRuns = keep as {
              isParagraph?: boolean;
              paragraphRuns?: unknown;
              isParagraphSession?: unknown;
              lineRuns?: unknown;
              paragraphGroupId?: unknown;
              paragraphGroup?: unknown;
              paragraphSessionable?: unknown;
              sessionLineTexts?: unknown;
              sessionOriginalText?: unknown;
              sessionOrigin?: unknown;
            };
            if (keepRuns.isParagraph && Array.isArray(keepRuns.paragraphRuns)) {
              keepRuns.paragraphRuns = (
                keepRuns.paragraphRuns as Array<{
                  index?: number;
                  bounds: { x: number; y: number; width: number; height: number };
                  content: string;
                }>
              ).map((r) => ({
                elementId: generateId(),
                bounds: { ...r.bounds },
                content: r.content,
              }));
            }
            // EDIT-INTENT markers must NEVER survive duplication: a clone is
            // brand-new content, not a member of the source paragraph group
            // nor a live edit session (its lines must take the `add` path).
            delete keepRuns.isParagraphSession;
            delete keepRuns.lineRuns;
            delete keepRuns.paragraphGroupId;
            delete keepRuns.paragraphGroup;
            delete keepRuns.paragraphSessionable;
            delete keepRuns.sessionLineTexts;
            delete keepRuns.sessionOriginalText;
            delete keepRuns.sessionOrigin;
            (cloned as FabricObjectWithData).data = {
              ...keep,
              elementId: generateId(),
            };
            // `canvas.add` fires `object:added` → handleObjectAdded →
            // onElementAdded → queueAdd, so the duplicate PERSISTS on save
            // (previously it was Fabric-only and vanished on reload).
            fabricRef.current?.add(cloned);
            fabricRef.current?.setActiveObject(cloned);
            fabricRef.current?.requestRenderAll();
          });
        });
        fabricRef.current.renderAll();
        if (fabricRef.current) {
          saveHistory(fabricRef.current);
        }
      },
      bringToFront: (elementId: string) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const obj = canvas
          .getObjects()
          .find(
            (o) => (o as FabricObjectWithData).data?.elementId === elementId,
          ) as FabricObjectWithData | undefined;
        if (!obj) return;
        // Fabric v6 renamed the z-order API to the `*Object*` form.
        canvas.bringObjectToFront(obj);
        canvas.requestRenderAll();
        // A pure reorder changes ONLY the stacking, never the bounds — so we
        // emit ONLY the dedicated `reorder` op (queueReorder → engine
        // `reorderElement` bake), which survives reload. We deliberately do NOT
        // also emit onElementModified: that would queue a redundant `update`
        // (redact + re-add) op for unchanged bounds — wasteful, and worse, the
        // redact+readd re-adds the element ON TOP, which can contradict a
        // sendToBack. The PDF binary z-order is persisted by the reorder op alone.
        const element = fabricObjectToElement(obj);
        if (element) {
          onElementReorderedRef.current?.(element, true);
        }
        saveHistory(canvas);
      },
      sendToBack: (elementId: string) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const obj = canvas
          .getObjects()
          .find(
            (o) => (o as FabricObjectWithData).data?.elementId === elementId,
          ) as FabricObjectWithData | undefined;
        if (!obj) return;
        canvas.sendObjectToBack(obj);
        canvas.requestRenderAll();
        // Pure reorder (see bringToFront): emit ONLY the dedicated `reorder` op,
        // never onElementModified — a redact+readd `update` would re-add the
        // element on top and contradict this sendToBack, besides being redundant
        // for unchanged bounds.
        const element = fabricObjectToElement(obj);
        if (element) {
          onElementReorderedRef.current?.(element, false);
        }
        saveHistory(canvas);
      },
      getSelectedIds: () => {
        if (!fabricRef.current) return [];
        return fabricRef.current
          .getActiveObjects()
          .map((obj) => (obj as FabricObjectWithData).data?.elementId)
          .filter(Boolean) as string[];
      },
      applyTextFormat: (action: TextFormatAction) => {
        if (!fabricRef.current) return;
        const canvas = fabricRef.current;
        // getActiveObjects() aplatit une ActiveSelection en ses enfants —
        // sélection simple et multiple sont donc traitées uniformément.
        const textObjects = canvas.getActiveObjects().filter((obj) => {
          const typeName = (obj as FabricObject & { type?: string }).type ?? "";
          return typeName === "i-text" || typeName === "text" || typeName === "textbox";
        }) as Array<
          FabricObjectWithData & {
            fontWeight?: string | number;
            fontStyle?: string;
            underline?: boolean;
          }
        >;
        if (textObjects.length === 0) return;

        for (const obj of textObjects) {
          switch (action) {
            case "bold":
              obj.set({
                fontWeight: isBoldFontWeight(obj.fontWeight) ? "normal" : "bold",
              });
              break;
            case "italic":
              obj.set({
                fontStyle: obj.fontStyle === "italic" ? "normal" : "italic",
              });
              break;
            case "underline":
              obj.set({ underline: !obj.underline });
              break;
            case "alignLeft":
              obj.set({ textAlign: "left" });
              break;
            case "alignCenter":
              obj.set({ textAlign: "center" });
              break;
            case "alignRight":
              obj.set({ textAlign: "right" });
              break;
          }
        }
        canvas.requestRenderAll();

        // MÊME synchronisation scene-graph que handleObjectModified (souris) :
        // conversion objet→element + oldBounds trackés AVANT la modification
        // (zone à effacer côté apply-elements) + onElementModified, puis un
        // snapshot d'historique unique pour toute l'action.
        for (const obj of textObjects) {
          const element = fabricObjectToElement(obj);
          if (!element) continue;
          const oldBounds = lastKnownBoundsRef.current.get(element.elementId);
          // Changement de style pur : le glyphe ne bouge pas. Dans une
          // ActiveSelection, obj.left/top sont RELATIFS à la sélection —
          // des bounds recalculées seraient fausses ; on réutilise alors
          // les bounds trackées.
          const bounds = obj.group && oldBounds ? oldBounds : element.bounds;
          const syncedElement = { ...element, bounds };
          lastKnownBoundsRef.current.set(element.elementId, bounds);
          onElementModifiedRef.current?.(syncedElement, oldBounds);
        }
        saveHistory(canvas);
      },

      getOcrLineEditElement: (): TextElement | null => {
        const obj = fabricRef.current
          ?.getObjects()
          .find(
            (candidate) =>
              (candidate as FabricObjectWithData).data
                ?.isOcrLineEditSession === true,
          ) as FabricObjectWithData | undefined;
        if (!obj) return null;
        const session = getOcrLineEditSessionData(obj as FabricObject);
        if (!session) return null;
        const live = obj as FabricObjectWithData & {
          text?: string;
          fontFamily?: string;
          fontWeight?: string | number;
          fontStyle?: string;
          fill?: unknown;
        };
        const currentText = live.text ?? session.originalText;
        const built = buildOcrLineCommit(
          session.lineRuns,
          session.originalText,
          {
            pageNumber: session.pageNumber,
            pageRotation: session.pageRotation,
            rotation: session.rotation,
            textStyle: session.textStyle,
            textColor: session.textColor,
          },
        );
        if (!built.ok) return null;
        const model = built.operations.at(-1)!.element as TextElement;
        return {
          ...model,
          elementId: String(obj.data?.elementId ?? ""),
          content: currentText,
          style: {
            ...model.style,
            fontFamily:
              live.fontFamily ?? session.textStyle.fontFamily ?? model.style.fontFamily,
            fontWeight:
              live.fontWeight === "bold" || Number(live.fontWeight) >= 600
                ? "bold"
                : "normal",
            fontStyle: live.fontStyle === "italic" ? "italic" : "normal",
            color:
              typeof live.fill === "string" ? live.fill : session.textColor,
          },
        };
      },

      updateOcrLineStyle: (
        elementId: string,
        patch: Partial<TextStyle>,
      ): boolean => {
        const obj = fabricRef.current
          ?.getObjects()
          .find(
            (candidate) =>
              (candidate as FabricObjectWithData).data
                ?.isOcrLineEditSession === true &&
              (candidate as FabricObjectWithData).data?.elementId === elementId,
          ) as
          | (FabricObjectWithData & { initDimensions?: () => void })
          | undefined;
        if (!obj?.data) return false;
        const currentStyle = (obj.data.ocrLineTextStyle ?? {}) as OcrLineTextStyle;
        const appliedStyle = (obj.data.ocrLineAppliedTextStyle ??
          currentStyle) as OcrLineTextStyle;
        const nextStyle: OcrLineTextStyle = { ...currentStyle };
        const fabricPatch: Record<string, unknown> = {};
        if (patch.fontFamily !== undefined) {
          nextStyle.fontFamily = patch.fontFamily;
          fabricPatch["fontFamily"] = patch.fontFamily;
        }
        if (patch.fontWeight !== undefined) {
          nextStyle.fontWeight = patch.fontWeight;
          fabricPatch["fontWeight"] = patch.fontWeight;
        }
        if (patch.fontStyle !== undefined) {
          nextStyle.fontStyle = patch.fontStyle;
          fabricPatch["fontStyle"] = patch.fontStyle;
        }
        if (patch.color !== undefined) {
          obj.data.ocrLineTextColor = patch.color;
          fabricPatch["fill"] = patch.color;
        }
        if (Object.keys(fabricPatch).length === 0) return false;
        obj.data.ocrLineTextStyle = nextStyle;
        const apply = () => {
          if (!obj.data || !fabricRef.current?.getObjects().includes(obj)) return;
          const loadedStyle = {
            fontFamily: nextStyle.fontFamily ?? OCR_LINE_FONT_FAMILY,
            fontWeight: nextStyle.fontWeight ?? ("normal" as const),
            fontStyle: nextStyle.fontStyle ?? ("normal" as const),
          };
          obj.data.ocrLineAppliedTextStyle = loadedStyle;
          if (patch.color !== undefined) obj.data.ocrLineTextColor = patch.color;
          obj.set({
            ...loadedStyle,
            ...(patch.color !== undefined ? { fill: patch.color } : {}),
          });
          obj.initDimensions?.();
          fabricRef.current.requestRenderAll();
          onSelectionChangedRef.current?.([elementId]);
        };
        const fontChanged =
          patch.fontFamily !== undefined ||
          patch.fontWeight !== undefined ||
          patch.fontStyle !== undefined;
        if (!fontChanged) {
          if (patch.color !== undefined) {
            obj.data.ocrLineTextColor = patch.color;
            obj.set({ fill: patch.color });
            fabricRef.current?.requestRenderAll();
            onSelectionChangedRef.current?.([elementId]);
          }
          return true;
        }
        const request = Number(obj.data.ocrLineFontRequest ?? 0) + 1;
        obj.data.ocrLineFontRequest = request;
        obj.data.ocrLineFontPending = true;
        void ensureOcrLineFontLoaded(
          nextStyle.fontFamily ?? OCR_LINE_FONT_FAMILY,
          nextStyle.fontWeight ?? "normal",
          nextStyle.fontStyle ?? "normal",
        ).then((loaded) => {
          if (obj.data?.ocrLineFontRequest !== request) return;
          delete obj.data.ocrLineFontPending;
          if (!loaded) {
            obj.data.ocrLineTextStyle = appliedStyle;
            onSelectionChangedRef.current?.([elementId]);
            onOcrLineEditRejectedRef.current?.("font-unavailable");
            return;
          }
          apply();
        });
        return true;
      },

      applySelectionStyle: (patch: Partial<TextStyle>): boolean => {
        const editing = editingTextRef.current as EditableTextObject | null;
        if (
          (editing as FabricObjectWithData | null)?.data
            ?.isOcrLineEditSession === true
        ) {
          return false;
        }
        // Only act when a text object is in inline-edit mode with a real
        // (non-empty) character sub-selection. Caret-only or no-edit ⇒ defer to
        // the whole-element style path.
        if (
          !editing ||
          editing.isEditing !== true ||
          typeof editing.selectionStart !== "number" ||
          typeof editing.selectionEnd !== "number" ||
          editing.selectionStart >= editing.selectionEnd ||
          typeof editing.setSelectionStyles !== "function"
        ) {
          return false;
        }
        const fabricStyle = modelStyleToFabricChar(patch);
        if (Object.keys(fabricStyle).length === 0) return false;
        editing.setSelectionStyles(
          fabricStyle,
          editing.selectionStart,
          editing.selectionEnd,
        );
        const elementId = (editing as FabricObjectWithData).data?.elementId;
        if (elementId) selectionStyleDirtyRef.current.add(elementId);
        fabricRef.current?.requestRenderAll();
        // Reflect the new selection style in the toolbar immediately (the
        // selection range itself is unchanged, so Fabric fires no
        // text:selection:changed here).
        onTextSelectionStyleChangedRef.current?.(
          aggregateSelectionStyle(editing),
        );
        return true;
      },

      getActiveTextSelectionStyle: (): Partial<TextStyle> | null =>
        aggregateSelectionStyle(
          editingTextRef.current as EditableTextObject | null,
        ),

      // Fabric lower canvas of this page (the rendered PDF background). The
      // content-edit overlay samples it behind text zones. Lazy getter: returns
      // whatever canvas is mounted now (the active page in the continuous view).
      getPdfCanvas: (): HTMLCanvasElement | null => canvasRef.current,

      // --- Application des événements de collaboration distants ---
      // Ces trois méthodes reproduisent l'effet d'une action utilisateur SANS
      // repasser par les callbacks Fabric : beginProgrammaticApply bloque
      // handleObjectAdded/Removed pendant l'opération, donc AUCUN
      // onElementAdded/onElementRemoved ne remonte à page.tsx → pas de
      // queueAdd/queueUpdate/queueDelete, pas de save, pas de réémission
      // socket (anti-boucle d'écho). Le scene graph React est mis à jour par
      // l'appelant (page.tsx) AVANT l'appel.
      applyRemoteElementCreate: (element: Element) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        void (async () => {
          beginProgrammaticApply();
          try {
            const fabricModule = await import("fabric");
            // Double délivrance réseau : si l'objet existe déjà, le retirer
            // d'abord au lieu d'empiler un doublon visuel.
            const existing = canvas
              .getObjects()
              .find(
                (o) =>
                  (o as FabricObjectWithData).data?.elementId ===
                  element.elementId,
              );
            if (existing) canvas.remove(existing);
            // Le hit-target plein rect d'un champ est re-créé par le render —
            // retirer l'ancien pour ne pas empiler des Rects orphelins.
            removeFieldHitTwin(canvas, element.elementId);
            // Même tracking qu'au load : bounds initiales pour que la
            // première modification locale efface la bonne zone au bake.
            lastKnownBoundsRef.current.set(element.elementId, element.bounds);
            if (element.type === "text") {
              originalContentRef.current.set(
                element.elementId,
                element.content || "",
              );
            }
            // Réutilise le MÊME convertisseur element→Fabric que le render
            // initial (z-order, data.elementId, originX/Y 'left'/'top',
            // baseline texte, fonts embarquées).
            await renderElementsOverlay(canvas, [element], fabricModule);
          } catch (err) {
            clientLogger.error(
              "[EditorCanvas] applyRemoteElementCreate failed:",
              element.elementId,
              err,
            );
          } finally {
            endProgrammaticApply();
          }
        })();
      },
      applyRemoteElementUpdate: (element: Element) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const existing = canvas
          .getObjects()
          .find(
            (o) =>
              (o as FabricObjectWithData).data?.elementId === element.elementId,
          ) as (FabricObjectWithData & { isEditing?: boolean }) | undefined;
        // L'édition locale gagne : un élément sélectionné ou en cours
        // d'édition inline n'est PAS écrasé par l'update distant (dernière
        // écriture au save).
        if (existing) {
          const isSelectedLocally = canvas
            .getActiveObjects()
            .some(
              (o) =>
                (o as FabricObjectWithData).data?.elementId ===
                element.elementId,
            );
          if (isSelectedLocally || Boolean(existing.isEditing)) {
            clientLogger.debug(
              "[EditorCanvas] Remote update ignored (element locally selected/editing):",
              element.elementId,
            );
            return;
          }
        }
        void (async () => {
          beginProgrammaticApply();
          try {
            const fabricModule = await import("fabric");
            // Retirer/re-créer via le convertisseur : plus sûr que muter
            // propriété par propriété (offsets baseline/descender, fonts
            // embarquées et mode "1:1 fidelity" recalculés comme au load).
            // La sélection locale d'AUTRES objets n'est pas affectée.
            if (existing) canvas.remove(existing);
            // Retirer aussi le hit-target apparié (re-créé par le render).
            removeFieldHitTwin(canvas, element.elementId);
            lastKnownBoundsRef.current.set(element.elementId, element.bounds);
            if (element.type === "text") {
              originalContentRef.current.set(
                element.elementId,
                element.content || "",
              );
            }
            await renderElementsOverlay(canvas, [element], fabricModule);
            promoteRecreatedElement(canvas, element.elementId);
          } catch (err) {
            clientLogger.error(
              "[EditorCanvas] applyRemoteElementUpdate failed:",
              element.elementId,
              err,
            );
          } finally {
            endProgrammaticApply();
          }
        })();
      },
      // Variante LOCALE de applyRemoteElementUpdate pour les éditions du
      // panneau propriétés : même retire/re-crée via le convertisseur, mais
      // SANS la garde "élément sélectionné = ignoré" (les éléments du panel
      // SONT sélectionnés par construction) et en restaurant la sélection
      // après re-création — y compris les multi-sélections (ActiveSelection).
      applyLocalElementUpdate: (element: Element) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        void (async () => {
          beginProgrammaticApply();
          suppressSelectionEventsRef.current = true;
          try {
            const fabricModule = await import("fabric");
            const existing = canvas
              .getObjects()
              .find(
                (o) =>
                  (o as FabricObjectWithData).data?.elementId ===
                  element.elementId,
              ) as
              | (FabricObjectWithData & {
                  isEditing?: boolean;
                  exitEditing?: () => void;
                })
              | undefined;

            // Capture la sélection active AVANT le retire/re-crée pour la
            // restaurer à l'identique (mono ou multi-sélection).
            const activeIds = canvas
              .getActiveObjects()
              .map((o) => (o as FabricObjectWithData).data?.elementId)
              .filter((id): id is string => Boolean(id));
            const wasSelected = activeIds.includes(element.elementId);

            if (existing) {
              // Texte en cours d'édition inline : sortir du mode édition
              // SANS forwarder de modification (le panel est la source de
              // cette mise à jour, pas l'IText).
              if (
                existing.isEditing &&
                typeof existing.exitEditing === "function"
              ) {
                originalContentRef.current.delete(element.elementId);
                existing.exitEditing();
              }
              if (wasSelected) canvas.discardActiveObject();
              canvas.remove(existing);
            }
            // Retirer aussi le hit-target apparié (re-créé par le render).
            removeFieldHitTwin(canvas, element.elementId);

            lastKnownBoundsRef.current.set(element.elementId, element.bounds);
            if (element.type === "text") {
              originalContentRef.current.set(
                element.elementId,
                element.content || "",
              );
            }
            await renderElementsOverlay(canvas, [element], fabricModule);
            promoteRecreatedElement(canvas, element.elementId);

            // Restaurer la sélection sur l'objet re-créé (et les éventuels
            // autres membres d'une multi-sélection, intacts sur le canvas).
            if (wasSelected) {
              const toSelect = activeIds
                .map((id) =>
                  canvas
                    .getObjects()
                    .find(
                      (o) =>
                        (o as FabricObjectWithData).data?.elementId === id,
                    ),
                )
                .filter((o): o is FabricObject => Boolean(o));
              if (toSelect.length === 1) {
                canvas.setActiveObject(toSelect[0]!);
              } else if (toSelect.length > 1) {
                canvas.setActiveObject(
                  new fabricModule.ActiveSelection(toSelect, { canvas }),
                );
              }
            }
            canvas.requestRenderAll();
          } catch (err) {
            clientLogger.error(
              "[EditorCanvas] applyLocalElementUpdate failed:",
              element.elementId,
              err,
            );
          } finally {
            suppressSelectionEventsRef.current = false;
            endProgrammaticApply();
          }
        })();
      },
      applyRemoteElementDelete: (elementId: string) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const target = canvas
          .getObjects()
          .find(
            (o) => (o as FabricObjectWithData).data?.elementId === elementId,
          ) as
          | (FabricObjectWithData & {
              isEditing?: boolean;
              exitEditing?: () => void;
            })
          | undefined;
        if (!target) return; // pas rendu sur la page affichée — rien à retirer
        const targetData = (target as FabricObjectWithData).data;
        const needsTombstone = isRasterTruthData(targetData);
        const tombstoneBounds =
          rasterBoundsRef.current.get(elementId) ??
          fabricObjectBounds(target as FabricObject);
        beginProgrammaticApply();
        try {
          // Si le texte supprimé est en cours d'édition locale : sortir du
          // mode édition SANS forwarder de modification. exitEditing()
          // déclenche handleTextEditingExited, qui ne forward que si
          // originalContentRef contient l'ancienne valeur — on la retire
          // AVANT pour que contentChanged === false.
          if (target.isEditing && typeof target.exitEditing === "function") {
            originalContentRef.current.delete(elementId);
            target.exitEditing();
          }
          // Désélectionner si l'objet fait partie de la sélection active,
          // sinon Fabric garde des contrôles orphelins sur un objet retiré.
          const isSelected = canvas
            .getActiveObjects()
            .some(
              (o) => (o as FabricObjectWithData).data?.elementId === elementId,
            );
          if (isSelected) canvas.discardActiveObject();
          canvas.remove(target);
          // Retirer aussi le hit-target plein rect apparié (champ form).
          removeFieldHitTwin(canvas, elementId);
          // Suppression distante d'un élément raster-truth : même exigence que
          // pour une suppression locale, le raster continue de le peindre.
          if (needsTombstone) {
            applyRasterTombstone(
              canvas,
              loadedPageIdRef.current ?? "",
              elementId,
              tombstoneBounds,
            );
          }
          // Nettoyage des refs de tracking pour cet élément.
          lastKnownBoundsRef.current.delete(elementId);
          originalContentRef.current.delete(elementId);
          recentlyForwardedTextEditRef.current.delete(elementId);
          canvas.requestRenderAll();
        } finally {
          endProgrammaticApply();
        }
      },

      // --- Visibilité / verrouillage des calques (panneau calques) ---
      // Mutations programmatiques pures, même contrat que les applyRemote* :
      // beginProgrammaticApply bloque les callbacks Fabric pendant
      // l'opération → aucun onElementAdded/Modified parasite ne remonte.
      // L'appelant (page.tsx) met à jour le scene graph et déclenche le
      // save lui-même. Au re-render d'une page (loadPage), les états sont
      // ré-appliqués depuis element.visible/element.locked par
      // renderElementsOverlay (baseOptions) — rien à re-faire ici.
      setElementVisibility: (elementId: string, visible: boolean) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const target = canvas
          .getObjects()
          .find(
            (o) =>
              (o as FabricObjectWithData).data?.elementId === elementId &&
              (o as FabricObjectWithData).data?.isHideMask !== true,
          ) as
          | (FabricObjectWithData & {
              isEditing?: boolean;
              exitEditing?: () => void;
              locked?: boolean;
            })
          | undefined;
        if (!target) return;
        // Texte en cours d'édition inline : committer l'édition via le flux
        // normal AVANT de masquer (hors garde programmatique, pour que
        // handleTextEditingExited forwarde le changement de contenu).
        if (
          !visible &&
          target.isEditing &&
          typeof target.exitEditing === "function"
        ) {
          target.exitEditing();
        }
        // L'objet reste-t-il sélectionnable une fois visible ? Dépend de son
        // verrou (un élément verrouillé ne redevient pas evented en réaffichant).
        const lockedState =
          (target as FabricObjectWithData).data?.locked === true;
        beginProgrammaticApply();
        const finishVisibilityChange = async () => {
          try {
            if (!visible) {
              // Désélectionner avant de masquer, sinon Fabric garde des
              // contrôles orphelins sur un objet invisible.
              const isSelected = canvas
                .getActiveObjects()
                .some(
                  (o) =>
                    (o as FabricObjectWithData).data?.elementId === elementId,
                );
              if (isSelected) canvas.discardActiveObject();
              // Poser le masque opaque sur le raster PUIS neutraliser l'overlay :
              // invisible + non-evented (sinon un double-clic entrerait encore en
              // édition sur un élément censé être caché).
              await applyHideMask(canvas, target);
              target.set({
                visible: false,
                evented: false,
                selectable: false,
              });
            } else {
              // Réafficher : retirer le masque et restaurer l'interactivité
              // selon l'état de verrou (un élément verrouillé reste non-evented).
              removeHideMask(canvas, elementId);
              target.set({
                visible: true,
                evented: !lockedState,
                selectable: !lockedState,
              });
            }
            // Le hit-target plein rect d'un champ de formulaire suit la
            // visibilité de son contenu (sinon un champ caché reste cliquable).
            const hitTwin = canvas
              .getObjects()
              .find(
                (o) =>
                  (o as FabricObjectWithData).data?.hitForElementId ===
                  elementId,
              );
            if (hitTwin) {
              hitTwin.set({ visible, evented: visible && !lockedState });
            }
            canvas.requestRenderAll();
          } finally {
            endProgrammaticApply();
          }
        };
        void finishVisibilityChange();
      },
      setElementLocked: (elementId: string, locked: boolean) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const target = canvas
          .getObjects()
          .find(
            (o) =>
              (o as FabricObjectWithData).data?.elementId === elementId &&
              (o as FabricObjectWithData).data?.isHideMask !== true,
          ) as
          | (FabricObjectWithData & {
              isEditing?: boolean;
              exitEditing?: () => void;
              visible?: boolean;
            })
          | undefined;
        if (!target) return;
        // Committer une édition inline en cours avant de verrouiller
        // (même raison que setElementVisibility).
        if (
          locked &&
          target.isEditing &&
          typeof target.exitEditing === "function"
        ) {
          target.exitEditing();
        }
        // Un élément actuellement masqué reste non-evented quel que soit son
        // verrou : le réafficher (toggle œil) ré-évaluera l'interactivité via
        // data.locked. On ne le rend donc evented ici que s'il est visible.
        const isHidden = target.visible === false;
        beginProgrammaticApply();
        try {
          if (locked) {
            const isSelected = canvas
              .getActiveObjects()
              .some(
                (o) =>
                  (o as FabricObjectWithData).data?.elementId === elementId,
              );
            if (isSelected) canvas.discardActiveObject();
          }
          target.set({
            selectable: !locked,
            evented: !locked && !isHidden,
            hasControls: !locked,
            hasBorders: !locked,
            lockMovementX: locked,
            lockMovementY: locked,
          });
          // Persiste l'état de verrou sur l'objet (lu par setElementVisibility
          // pour décider de l'interactivité au réaffichage).
          (target as FabricObjectWithData).data = {
            ...(target as FabricObjectWithData).data,
            locked,
          };
          canvas.requestRenderAll();
        } finally {
          endProgrammaticApply();
        }
      },
      selectElement: (elementId: string): boolean => {
        const canvas = fabricRef.current;
        if (!canvas) return false;
        const target = canvas
          .getObjects()
          .find(
            (o) =>
              (o as FabricObjectWithData).data?.elementId === elementId &&
              (o as FabricObjectWithData).data?.isHideMask !== true,
          );
        // Élément absent de CETTE page (mode continu : ce handle ne pilote que la
        // page active). On le signale au lieu d'un no-op silencieux pour que
        // l'appelant active la page propriétaire puis re-tente.
        if (!target) return false;
        // Rendre l'objet actif puis forwarder l'id : le setActiveObject
        // programmatique de Fabric ne fire pas selection:created, donc on
        // notifie onSelectionChanged nous-mêmes (même chemin que la souris)
        // pour synchroniser store + panneau propriétés. Un objet verrouillé
        // (selectable=false / hasControls=false) devient bien actif — sans
        // poignées — ce qui suffit à le mettre en évidence.
        canvas.setActiveObject(target);
        canvas.requestRenderAll();
        onSelectionChangedRef.current?.([elementId]);
        return true;
      },
      selectElements: (elementIds: string[]) => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        // Résout chaque id en son objet Fabric (hors masques de masquage).
        // Garde l'ordre des ids fournis et ignore ceux absents de la page.
        const targets = elementIds
          .map((id) =>
            canvas
              .getObjects()
              .find(
                (o) =>
                  (o as FabricObjectWithData).data?.elementId === id &&
                  (o as FabricObjectWithData).data?.isHideMask !== true,
              ),
          )
          .filter((o): o is FabricObject => Boolean(o));
        const foundIds = targets.map(
          (o) => (o as FabricObjectWithData).data!.elementId as string,
        );

        if (targets.length === 0) {
          // Aucun membre rendu sur la page : désélection nette.
          canvas.discardActiveObject();
          canvas.requestRenderAll();
          onSelectionChangedRef.current?.([]);
          return;
        }
        if (targets.length === 1) {
          canvas.setActiveObject(targets[0]!);
          canvas.requestRenderAll();
          onSelectionChangedRef.current?.(foundIds);
          return;
        }
        // Multi-sélection : ActiveSelection (même primitive que la restauration
        // multi de applyLocalElementUpdate). fabric est importé dynamiquement
        // comme dans les autres méthodes du handle. Le setActiveObject
        // programmatique ne fire pas selection:created → on forwarde nous-mêmes.
        void import("fabric").then((fabricModule) => {
          const live = fabricRef.current;
          if (!live) return;
          live.setActiveObject(
            new fabricModule.ActiveSelection(targets, { canvas: live }),
          );
          live.requestRenderAll();
          onSelectionChangedRef.current?.(foundIds);
        });
      },
      getRedactionMarks: () => {
        const canvas = fabricRef.current;
        if (!canvas) return [];
        // Fabric object props (left/top/width/scaleX…) are in SCENE space,
        // independent of the viewport zoom — so they already match the page's
        // PDF-point coordinate system (the canvas is set up scale-pure at
        // page×zoom). Multiply width/height by the live scale to honour any
        // resize the user dragged on the marker.
        return canvas
          .getObjects()
          .filter(
            (o) => (o as FabricObjectWithData).data?.redactionMark === true,
          )
          .map((o) => {
            const left = o.left ?? 0;
            const top = o.top ?? 0;
            const w = (o.width ?? 0) * (o.scaleX ?? 1);
            const h = (o.height ?? 0) * (o.scaleY ?? 1);
            return { x: left, y: top, width: w, height: h };
          });
      },
      clearRedactionMarks: () => {
        const canvas = fabricRef.current;
        if (!canvas) return;
        const marks = canvas
          .getObjects()
          .filter(
            (o) => (o as FabricObjectWithData).data?.redactionMark === true,
          );
        if (marks.length === 0) return;
        // beginProgrammaticApply so the removals don't fire onElementRemoved
        // (markers are not scene-graph elements anyway, but stay consistent
        // with the hide-mask / programmatic-mutation pattern).
        beginProgrammaticApply();
        for (const m of marks) canvas.remove(m);
        canvas.discardActiveObject();
        canvas.requestRenderAll();
        endProgrammaticApply();
        onRedactionMarksChangedRef.current?.(0);
      },
    };

    onCanvasReady(handle);
  }, [historyIndex, historyStack, onCanvasReady, fabricObjectToElement, saveHistory, renderElementsOverlay, beginProgrammaticApply, endProgrammaticApply, applyHideMask, removeHideMask, applyRasterTombstone, promoteRecreatedElement]);

  // Calculer les dimensions du canvas basées sur la page
  const canvasWidth = page?.dimensions?.width || width;
  const canvasHeight = page?.dimensions?.height || height;

  // Conteneur canvas + overlays — IDENTIQUE dans les deux modes (standalone et
  // intégré). En mode intégré il est rendu seul (le slot du défileur est déjà
  // dimensionné à page×zoom) ; en standalone il est enveloppé dans le viewport
  // scrollable ci-dessous.
  const canvasContainer = (
    <div
      ref={(node) => {
        // Merge refs: containerRef (existing imperative init) + canvasWrapperRef
        // (keyboard accessibility layer attaches its keydown listener here).
        containerRef.current = node;
        canvasWrapperRef(node);
      }}
      role="application"
      aria-label="Éditeur PDF - utilisez Tab pour naviguer entre les éléments"
      tabIndex={0}
      className="canvas-container relative bg-white shadow-lg rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      style={{
        width: canvasWidth * zoom,
        height: canvasHeight * zoom,
        // Tactile : gate le geste par outil. Fabric pose `manipulation` inline
        // sur ses canvases (allowTouchScrolling:true) ; l'intersection avec ce
        // wrapper donne : tracé → none (le doigt dessine, pas de scroll) ;
        // select/hand/… → pan-x pan-y (scroll natif, pinch capté par l'app).
        touchAction: touchActionForTool(tool),
      }}
    >
      {/* Screen-reader live region: announces selection, moves, deletions and
          editing state changes. Visually hidden via sr-only utility. */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {ariaLiveText}
      </div>
      {/* Le <canvas> Fabric est créé IMPÉRATIVEMENT et attaché à containerRef
          dans l'effet d'init (voir plus bas). Il n'est PAS rendu en JSX : fabric
          v7 le déplace dans un wrapper `.canvas-container` qu'il injecte lui-même,
          ce que React ignore. Si React gérait le <canvas> (ref JSX), son
          removeChild au démontage échouerait (NotFoundError) car le nœud a été
          déplacé par Fabric. En le créant nous-mêmes, React ne gère que ce div :
          au démontage il retire containerRef en entier (canvas + wrapper Fabric
          inclus) sans removeChild individuel → plus de crash. */}

      {/* Overlay applicatif (ex: surlignage des champs en mode Remplir).
          Positionné dans le repère page×zoom, défile avec la page. */}
      {overlay ? (
        <div className="absolute inset-0 z-10 pointer-events-none">
          {overlay}
        </div>
      ) : null}

      {/* Indicateur discret pendant le raster WASM du fond PDF (loadPage) :
          spinner + libellé, disparaît dès le fond prêt (succès ou échec).
          pointer-events-none : n'intercepte aucun événement outil. */}
      {isRenderingBackground ? (
        <div
          role="status"
          className="absolute inset-0 z-20 flex items-center justify-center bg-white/60 pointer-events-none"
        >
          <div className="flex flex-col items-center gap-2">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
            <span className="text-xs text-gray-600">
              {t("renderingBackground")}
            </span>
          </div>
        </div>
      ) : null}

      {/* Téléchargement du binaire PDF (étape absente des phases du hook de
          chargement) : sans cet overlay, un gros scan laisse un canvas blanc
          sans étape ni aperçu. */}
      {downloadProgress && !downloadProgress.done && !downloadProgress.error ? (
        <div
          role="status"
          className="absolute inset-0 z-30 flex items-center justify-center bg-white/80 pointer-events-none"
        >
          <div className="flex flex-col items-center gap-2">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
            <span className="text-xs text-gray-600">
              {t("downloadingPdf")}
            </span>
            <span className="text-xs text-gray-500 tabular-nums">
              {downloadProgress.total
                ? t("downloadingPdfProgress", {
                    loaded: (downloadProgress.loaded / 1_000_000).toFixed(1),
                    total: (downloadProgress.total / 1_000_000).toFixed(1),
                  })
                : t("downloadingPdfUnknown", {
                    loaded: (downloadProgress.loaded / 1_000_000).toFixed(1),
                  })}
            </span>
          </div>
        </div>
      ) : null}

      {downloadProgress?.error ? (
        <div
          role="alert"
          className="absolute inset-0 z-30 flex items-center justify-center bg-white/90 p-6"
        >
          <p className="max-w-md text-center text-xs text-red-600">
            {t("downloadFailed", { reason: downloadProgress.error })}
          </p>
        </div>
      ) : null}

      {/* Règles Word-like + marges draggables (single-page uniquement). Montées
          DANS le sheet position:relative — les barres se placent dans la gouttière
          au-dessus/à gauche via bottom:100%/right:100% (le padding du viewport
          standalone fournit la place). En mode `embedded`, la vue continue les
          monte déjà via PageSlot : on ne les rend donc jamais ici pour éviter le
          doublon. Marges draggables si connues + commit fourni, sinon règles
          passives (mêmes composants/flux que la vue continue). */}
      {showRulers && !embedded ? (
        margins != null && onMarginsCommit ? (
          <PageMarginOverlay
            width={canvasWidth * zoom}
            height={canvasHeight * zoom}
            zoom={zoom}
            unit={rulerUnit}
            margins={margins}
            rotation={page?.dimensions?.rotation ?? 0}
            onCommit={onMarginsCommit}
          />
        ) : (
          <PageRulers
            pageWidthPts={canvasWidth}
            pageHeightPts={canvasHeight}
            zoom={zoom}
            unit={rulerUnit}
          />
        )
      ) : null}

      {/* Mini-formulaire de création d'un groupe de boutons radio. */}
      {radioPrompt ? (
        <div
          className="absolute z-20 w-64 rounded-lg border bg-background p-3 shadow-xl"
          style={{
            left: Math.max(0, radioPrompt.x * zoom),
            top: Math.max(0, radioPrompt.y * zoom),
          }}
        >
          <h4 className="text-sm font-medium mb-2">
            {t("radioPrompt.title")}
          </h4>
          <label className="block text-xs text-muted-foreground mb-1">
            {t("radioPrompt.groupName")}
          </label>
          <input
            type="text"
            value={radioGroupName}
            onChange={(e) => setRadioGroupName(e.target.value)}
            className="w-full h-8 px-2 mb-2 rounded border bg-background text-sm"
          />
          <label className="block text-xs text-muted-foreground mb-1">
            {t("radioPrompt.options")}
          </label>
          <textarea
            value={radioOptionsText}
            onChange={(e) => setRadioOptionsText(e.target.value)}
            rows={4}
            className="w-full px-2 py-1 mb-1 rounded border bg-background text-sm resize-y"
          />
          <p className="text-[10px] text-muted-foreground mb-2">
            {t("radioPrompt.optionsHint")}
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRadioPrompt(null)}
              className="px-2.5 py-1.5 rounded text-xs border hover:bg-muted transition-colors"
            >
              {t("radioPrompt.cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                void handleConfirmRadioGroup();
              }}
              className="px-2.5 py-1.5 rounded text-xs bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              {t("radioPrompt.create")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );

  // Mode intégré : pas de viewport scrollable, pas de centrage, pas de padding.
  // Le slot du défileur continu mesure exactement page×zoom ; on rend donc le
  // conteneur canvas directement (aucun scrollbar imbriqué). `scrollWrapperRef`
  // reste non attaché — toutes les lectures du wrapper sont déjà gardées.
  if (embedded) {
    return canvasContainer;
  }

  return (
    // Viewport scrollable : le contenu interne prend page×zoom (+ padding),
    // les scrollbars natives apparaissent dans les 2 axes dès que la page
    // déborde. PAS de items-center/justify-center ici : avec un contenu en
    // overflow, le centrage flex rend le haut/gauche de page inatteignable
    // au scroll (c'était le bug « impossible de bouger dans la page »).
    <div
      ref={scrollWrapperRef}
      className="editor-canvas-wrapper h-full w-full flex overflow-auto overscroll-contain bg-gray-100 dark:bg-gray-900"
    >
      {/* m-auto : centre la page quand elle est plus petite que le viewport
          (les marges auto se replient à 0 en cas d'overflow → coin haut-
          gauche toujours accessible). Le padding vit ICI pour faire partie
          de la zone scrollable : marge confortable aux 4 bords, même
          zoomé à fond. */}
      <div className="m-auto" style={{ padding: CANVAS_VIEWPORT_PADDING }}>
        {canvasContainer}
      </div>
    </div>
  );
}
