import { describe, expect, it, vi } from "vitest";
import type { FabricObject } from "fabric";
import type { TextElement } from "@giga-pdf/types";
import { buildOcrLineCommit } from "../ocr-line";
import {
  beginOcrLineEditSession,
  getOcrLineEditSessionData,
  restoreOcrLineEditSession,
  sealOcrLineEditSession,
} from "../ocr-line-session";

class FakeObject {
  data?: Record<string, unknown>;
  constructor(public opts: Record<string, unknown> = {}) {}
  set(patch: Record<string, unknown>) {
    Object.assign(this.opts, patch);
  }
}

class FakeText extends FakeObject {
  isEditing = false;
  constructor(public text: string, opts: Record<string, unknown>) {
    super(opts);
  }
  enterEditing = vi.fn(() => {
    this.isEditing = true;
  });
}

class FakeRect extends FakeObject {}
class FakePath extends FakeObject {
  constructor(public path: string, opts: Record<string, unknown>) {
    super(opts);
  }
}

const fabricModule = {
  IText: FakeText,
  Rect: FakeRect,
  Path: FakePath,
} as unknown as typeof import("fabric");

function makeCanvas() {
  const objects: FakeObject[] = [];
  let active: FakeObject | null = null;
  return {
    getObjects: () => objects,
    add: vi.fn((obj: FakeObject) => {
      objects.push(obj);
    }),
    remove: vi.fn((obj: FakeObject) => {
      const index = objects.indexOf(obj);
      if (index >= 0) objects.splice(index, 1);
    }),
    insertAt: vi.fn((index: number, ...inserted: FakeObject[]) => {
      objects.splice(index, 0, ...inserted);
    }),
    moveObjectTo: vi.fn((obj: FakeObject, index: number) => {
      const current = objects.indexOf(obj);
      if (current < 0) return;
      objects.splice(current, 1);
      objects.splice(index, 0, obj);
    }),
    setActiveObject: vi.fn((obj: FakeObject) => {
      active = obj;
    }),
    discardActiveObject: vi.fn(() => {
      active = null;
    }),
    requestRenderAll: vi.fn(),
    getActiveObject: () => active,
  };
}

function ocrRun(
  elementId: string,
  index: number,
  content: string,
  x: number,
  rotation = 0,
): TextElement {
  return {
    elementId,
    type: "text",
    index,
    bounds: { x, y: 30, width: 50, height: 14 },
    transform: { rotation, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    content,
    style: {
      fontFamily: "Helvetica",
      fontSize: 12,
      color: "#111111",
      renderingMode: 3,
    },
  } as TextElement;
}

function member(run: TextElement): FakeObject {
  const obj = new FakeText(run.content, {
    left: run.bounds.x,
    top: run.bounds.y,
    opacity: 0,
  });
  obj.data = { elementId: run.elementId, type: "text", isOcrInvisible: true };
  return obj;
}

describe("OCR line edit session", () => {
  it("replaces only the line's invisible hit-targets with a local mask and one visible editor", () => {
    const canvas = makeCanvas();
    const background = new FakeObject();
    background.data = { isPdfBackground: true };
    const runs = [ocrRun("a", 2, "Nom :", 20), ocrRun("b", 3, "DUPONT", 75)];
    const members = runs.map(member);
    const other = member(ocrRun("other", 4, "Other line", 20));
    other.data!.elementId = "other";
    canvas.add(background);
    members.forEach((obj) => canvas.add(obj));
    canvas.add(other);

    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      members[0] as never,
      runs,
      { pageNumber: 1, maskColor: "rgb(250, 250, 250)" },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const session = result.session as unknown as FakeText;
    expect(session.text).toBe("Nom : DUPONT");
    expect(session.opts.opacity).toBe(1);
    expect(session.opts.fill).toBe("#111111");
    expect(session.enterEditing).toHaveBeenCalledOnce();
    expect(canvas.getObjects()).not.toContain(members[0]);
    expect(canvas.getObjects()).not.toContain(members[1]);
    expect(canvas.getObjects()).toContain(other);
    const mask = canvas.getObjects().find((obj) => obj.data?.isOcrLineEditMask);
    expect(mask).toBeInstanceOf(FakeRect);
    expect(mask!.opts.fill).toBe("rgb(250, 250, 250)");
    expect(canvas.getObjects().indexOf(mask!)).toBe(1);
    expect(getOcrLineEditSessionData(session as never)?.originalText).toBe(
      "Nom : DUPONT",
    );
  });

  it("grows the session mask by the measured ink overflow and exposes it for the commit", () => {
    const openWith = (maskPad?: {
      left: number;
      top: number;
      right: number;
      bottom: number;
    }) => {
      const canvas = makeCanvas();
      const runs = [ocrRun("a", 2, "Nom :", 20), ocrRun("b", 3, "DUPONT", 75)];
      const members = runs.map(member);
      members.forEach((obj) => canvas.add(obj));
      const result = beginOcrLineEditSession(
        canvas as never,
        fabricModule,
        members[0] as never,
        runs,
        {
          pageNumber: 1,
          maskColor: "rgb(250, 250, 250)",
          ...(maskPad ? { maskPad } : {}),
        },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("expected ok");
      const mask = canvas
        .getObjects()
        .find((obj) => obj.data?.isOcrLineEditMask) as FakeRect;
      return { session: result.session as unknown as FakeText, mask };
    };

    const base = openWith();
    const grown = openWith({ left: 2, top: 3, right: 1, bottom: 4 });

    expect(Number(grown.mask.opts.width)).toBeCloseTo(
      Number(base.mask.opts.width) + 3,
      6,
    );
    expect(Number(grown.mask.opts.height)).toBeCloseTo(
      Number(base.mask.opts.height) + 7,
      6,
    );
    expect(Number(grown.mask.opts.left)).toBeCloseTo(
      Number(base.mask.opts.left) - 2,
      6,
    );
    expect(Number(grown.mask.opts.top)).toBeCloseTo(
      Number(base.mask.opts.top) - 3,
      6,
    );
    // Le commit doit réutiliser EXACTEMENT la même extension.
    expect(getOcrLineEditSessionData(grown.session as never)?.maskPad).toEqual({
      left: 2,
      top: 3,
      right: 1,
      bottom: 4,
    });
  });

  it("restores the exact original objects and z-order on a cancelled session", () => {
    const canvas = makeCanvas();
    const background = new FakeObject();
    background.data = { isPdfBackground: true };
    const runs = [ocrRun("a", 2, "Hello", 20), ocrRun("b", 3, "world", 75)];
    const members = runs.map(member);
    canvas.add(background);
    members.forEach((obj) => canvas.add(obj));
    const before = [...canvas.getObjects()];
    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      members[0] as never,
      runs,
      { pageNumber: 1, maskColor: "#ffffff" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    (result.session as unknown as FakeText).text = "Changed but cancelled";
    expect(
      restoreOcrLineEditSession(canvas as never, result.session as FabricObject),
    ).toBe(true);
    expect(canvas.getObjects()).toEqual(before);
    expect(canvas.getObjects()[0]).toBe(background);
    expect(canvas.getObjects()[1]).toBe(members[0]);
    expect(canvas.getObjects()[2]).toBe(members[1]);
    expect(
      canvas.getObjects().some(
        (obj) => obj.data?.isOcrLineEditMask || obj.data?.isOcrLineEditSession,
      ),
    ).toBe(false);
  });

  it("opens a visibly rotated editor and oriented polygon mask", () => {
    const canvas = makeCanvas();
    const run = ocrRun("a", 2, "Rotated", 20, 90);
    const obj = member(run);
    canvas.add(obj);

    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      obj as never,
      [run],
      { pageNumber: 1, maskColor: "#ffffff" },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.session as unknown as FakeText).opts.angle).toBe(90);
    const geometry = buildOcrLineCommit([run], "Rotated", { pageNumber: 1 });
    if (!geometry.ok) throw new Error("expected geometry");
    expect((result.session as unknown as FakeText).opts.top).toBeCloseTo(
      geometry.textBounds.y + geometry.fontSize * 1.251,
      6,
    );
    expect(canvas.getObjects()).not.toContain(obj);
    const mask = canvas.getObjects().find((item) => item.data?.isOcrLineEditMask);
    expect(mask).toBeInstanceOf(FakePath);
    expect((mask as FakePath).path).toMatch(/^M /);
  });

  it("accepts several Fabric fragments for one OCR run and restores all of them", () => {
    const canvas = makeCanvas();
    const run = ocrRun("a", 2, "FICHE DE CONTACT", 20);
    const first = member(run);
    const second = member(run);
    first.data!.isRunSegment = true;
    second.data!.isRunSegment = true;
    second.data!.segmentIndex = 1;
    canvas.add(first);
    canvas.add(second);

    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      first as never,
      [run],
      { pageNumber: 1, maskColor: "#ffffff" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(canvas.getObjects()).not.toContain(first);
    expect(canvas.getObjects()).not.toContain(second);
    expect(
      restoreOcrLineEditSession(canvas as never, result.session as FabricObject),
    ).toBe(true);
    expect(canvas.getObjects()).toEqual([first, second]);
  });

  it("does not resurrect stale members when the scene was rebuilt during the commit", () => {
    const canvas = makeCanvas();
    const background = new FakeObject();
    background.data = { isPdfBackground: true };
    const runs = [ocrRun("a", 2, "Hello", 20), ocrRun("b", 3, "world", 75)];
    const members = runs.map(member);
    canvas.add(background);
    members.forEach((obj) => canvas.add(obj));
    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      members[0] as never,
      runs,
      { pageNumber: 1, maskColor: "#ffffff" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // canvas.clear() + loadPage ran while the commit was in flight: the scene
    // now holds FRESH objects for the same elementIds.
    for (const obj of [...canvas.getObjects()]) canvas.remove(obj);
    const freshBackground = new FakeObject();
    freshBackground.data = { isPdfBackground: true };
    canvas.add(freshBackground);
    const fresh = runs.map(member);
    fresh.forEach((obj) => canvas.add(obj));

    expect(
      restoreOcrLineEditSession(canvas as never, result.session as FabricObject),
    ).toBe(false);
    expect(canvas.getObjects()).toEqual([freshBackground, ...fresh]);
    expect(canvas.getObjects()).not.toContain(members[0]);
    expect(canvas.getObjects()).not.toContain(members[1]);
    // A second restore is a no-op (the restore info was consumed).
    expect(
      restoreOcrLineEditSession(canvas as never, result.session as FabricObject),
    ).toBe(false);
  });

  it("skips members already re-created while the session is still on canvas", () => {
    const canvas = makeCanvas();
    const runs = [ocrRun("a", 2, "Hello", 20), ocrRun("b", 3, "world", 75)];
    const members = runs.map(member);
    members.forEach((obj) => canvas.add(obj));
    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      members[0] as never,
      runs,
      { pageNumber: 1, maskColor: "#ffffff" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // A partial overlay rebuild re-created run "a" while the session survived.
    const freshA = member(runs[0]!);
    canvas.add(freshA);

    expect(
      restoreOcrLineEditSession(canvas as never, result.session as FabricObject),
    ).toBe(true);
    expect(canvas.getObjects()).toContain(freshA);
    expect(canvas.getObjects()).not.toContain(members[0]);
    expect(canvas.getObjects()).toContain(members[1]);
    const ids = canvas.getObjects().map((obj) => obj.data?.elementId);
    expect(ids.filter((id) => id === "a")).toHaveLength(1);
    expect(ids.filter((id) => id === "b")).toHaveLength(1);
    expect(
      canvas.getObjects().some(
        (obj) => obj.data?.isOcrLineEditMask || obj.data?.isOcrLineEditSession,
      ),
    ).toBe(false);
  });

  it("seals a committed session so stale invisible runs cannot be resurrected", () => {
    const canvas = makeCanvas();
    const run = ocrRun("a", 2, "Hello", 20);
    const obj = member(run);
    canvas.add(obj);
    const result = beginOcrLineEditSession(
      canvas as never,
      fabricModule,
      obj as never,
      [run],
      { pageNumber: 1, maskColor: "#ffffff" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    sealOcrLineEditSession(result.session as FabricObject);
    expect((result.session as unknown as FakeText).opts.editable).toBe(false);
    expect((result.session as unknown as FakeText).opts.selectable).toBe(false);
    expect((result.session as unknown as FakeText).opts.evented).toBe(false);
    expect(
      restoreOcrLineEditSession(canvas as never, result.session as FabricObject),
    ).toBe(false);
    expect(canvas.getObjects()).not.toContain(obj);
  });
});
