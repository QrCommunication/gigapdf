/**
 * Tests for operations-store
 *
 * Guards the FIFO guarantees and drain-safety semantics the save flow
 * depends on. Without these, a single lost op silently wipes user edits
 * on the next reload.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { useOperationsStore } from "../stores/operations-store";
import type { Element, Bounds, UUID } from "@giga-pdf/types";

const BOUNDS: Bounds = { x: 10, y: 20, width: 100, height: 30 };

function makeTextElement(id: string): Element {
  return {
    elementId: id as UUID,
    type: "text",
    bounds: { ...BOUNDS },
    content: `Hello ${id}`,
    style: { fontSize: 12, fontFamily: "Helvetica", color: "#000000" },
  } as unknown as Element;
}

describe("useOperationsStore", () => {
  beforeEach(() => {
    useOperationsStore.getState().clear();
  });

  it("starts empty", () => {
    expect(useOperationsStore.getState().size()).toBe(0);
    expect(useOperationsStore.getState().peek()).toEqual([]);
  });

  it("queues add/update/delete in insertion order", () => {
    const store = useOperationsStore.getState();
    store.queueAdd(1, makeTextElement("a"));
    store.queueUpdate(2, makeTextElement("b"), BOUNDS);
    store.queueDelete(3, "c" as UUID, BOUNDS);

    const ops = useOperationsStore.getState().peek();
    expect(ops).toHaveLength(3);
    expect(ops[0]?.action).toBe("add");
    expect(ops[0]?.pageNumber).toBe(1);
    expect(ops[1]?.action).toBe("update");
    expect(ops[1]?.oldBounds).toEqual(BOUNDS);
    expect(ops[2]?.action).toBe("delete");
    expect(ops[2]?.pageNumber).toBe(3);
  });

  it("coalesces repeated updates to the same element (keeps first oldBounds, latest element)", () => {
    const store = useOperationsStore.getState();
    const FIRST_BOUNDS: Bounds = { x: 1, y: 2, width: 3, height: 4 };
    const LATER_BOUNDS: Bounds = { x: 9, y: 9, width: 9, height: 9 };
    store.queueUpdate(1, makeTextElement("same"), FIRST_BOUNDS);
    store.queueUpdate(
      1,
      { ...makeTextElement("same"), content: "edited" } as Element,
      LATER_BOUNDS,
    );

    const ops = useOperationsStore.getState().peek();
    expect(ops).toHaveLength(1);
    expect(ops[0]?.action).toBe("update");
    expect((ops[0]?.element as { content: string }).content).toBe("edited");
    // First oldBounds preserved — the original region to redact for the fallback.
    expect(ops[0]?.oldBounds).toEqual(FIRST_BOUNDS);
  });

  it("does not coalesce updates to different elements or different pages", () => {
    const store = useOperationsStore.getState();
    store.queueUpdate(1, makeTextElement("a"), BOUNDS);
    store.queueUpdate(1, makeTextElement("b"), BOUNDS); // different element
    store.queueUpdate(2, makeTextElement("a"), BOUNDS); // same element, other page
    expect(useOperationsStore.getState().peek()).toHaveLength(3);
  });

  it("drain returns all ops and empties the queue", () => {
    const store = useOperationsStore.getState();
    store.queueAdd(1, makeTextElement("a"));
    store.queueAdd(1, makeTextElement("b"));

    const drained = useOperationsStore.getState().drain();
    expect(drained).toHaveLength(2);
    expect(useOperationsStore.getState().size()).toBe(0);
  });

  it("prepend reinserts ops at the head preserving order", () => {
    const store = useOperationsStore.getState();
    store.queueAdd(1, makeTextElement("existing"));

    const requeued = [
      {
        action: "add" as const,
        pageNumber: 1,
        element: makeTextElement("first"),
      },
      {
        action: "add" as const,
        pageNumber: 1,
        element: makeTextElement("second"),
      },
    ];
    useOperationsStore.getState().prepend(requeued);

    const ops = useOperationsStore.getState().peek();
    expect(ops).toHaveLength(3);
    // Requeued ops should come BEFORE the existing one — save can retry them
    // without reversing user intent.
    expect((ops[0]?.element as Element).elementId).toBe("first");
    expect((ops[1]?.element as Element).elementId).toBe("second");
    expect((ops[2]?.element as Element).elementId).toBe("existing");
  });

  it("clear drops everything without returning ops", () => {
    const store = useOperationsStore.getState();
    store.queueAdd(1, makeTextElement("a"));
    store.queueAdd(2, makeTextElement("b"));

    useOperationsStore.getState().clear();
    expect(useOperationsStore.getState().size()).toBe(0);
  });

  it("queueDelete carries elementId + bounds in the op payload", () => {
    const store = useOperationsStore.getState();
    store.queueDelete(5, "target-id" as UUID, BOUNDS);

    const [op] = useOperationsStore.getState().peek();
    expect(op?.action).toBe("delete");
    expect(op?.pageNumber).toBe(5);
    expect((op?.element as { elementId: string }).elementId).toBe("target-id");
    expect(op?.oldBounds).toEqual(BOUNDS);
  });

  it("queueDelete threads the engine run index into the op payload", () => {
    const store = useOperationsStore.getState();
    store.queueDelete(2, "run-id" as UUID, BOUNDS, 7);

    const [op] = useOperationsStore.getState().peek();
    // index flows through so apply-operations can fire in-place removeElement.
    expect((op?.element as { index?: number }).index).toBe(7);
  });

  it("coalesces duplicate deletes without merging different elements or pages", () => {
    const store = useOperationsStore.getState();
    const source = makeTextElement("same");
    store.queueDelete(1, "same" as UUID, BOUNDS, 7, source);
    store.queueDelete(1, "same" as UUID, BOUNDS, 7, source);
    store.queueDelete(1, "other" as UUID, BOUNDS, 8);
    store.queueDelete(2, "same" as UUID, BOUNDS, 7, source);

    const ops = useOperationsStore.getState().peek();
    expect(ops).toHaveLength(3);
    expect(ops.map((op) => [op.pageNumber, (op.element as Element).elementId])).toEqual([
      [1, "same"],
      [1, "other"],
      [2, "same"],
    ]);
  });

  it("queueDelete preserves invisible OCR metadata from the source element", () => {
    const store = useOperationsStore.getState();
    const source = {
      ...makeTextElement("ocr-run"),
      style: { renderingMode: 3 },
    } as Element;
    store.queueDelete(2, "ocr-run" as UUID, BOUNDS, 7, source);

    const [op] = useOperationsStore.getState().peek();
    expect(op?.element).toMatchObject({
      type: "text",
      style: { renderingMode: 3 },
    });
  });

  it("queueDelete omits index entirely when not provided", () => {
    const store = useOperationsStore.getState();
    store.queueDelete(3, "added-id" as UUID, BOUNDS);

    const [op] = useOperationsStore.getState().peek();
    // No index key at all (not `undefined`) — added/non-text elements must
    // stay on the engine's redact+add fallback.
    expect(Object.prototype.hasOwnProperty.call(op?.element, "index")).toBe(
      false,
    );
  });

  it("queueReorder carries the element + toFront flag in the op payload", () => {
    const store = useOperationsStore.getState();
    store.queueReorder(4, makeTextElement("z"), true);

    const [op] = useOperationsStore.getState().peek();
    expect(op?.action).toBe("reorder");
    expect(op?.pageNumber).toBe(4);
    expect((op?.element as Element).elementId).toBe("z");
    expect(op?.reorder).toEqual({ toFront: true });
  });

  it("coalesces repeated reorders of the same element (last action wins)", () => {
    const store = useOperationsStore.getState();
    store.queueReorder(1, makeTextElement("same"), true);
    store.queueReorder(1, makeTextElement("same"), false);

    const ops = useOperationsStore.getState().peek();
    expect(ops).toHaveLength(1);
    expect(ops[0]?.action).toBe("reorder");
    expect(ops[0]?.reorder).toEqual({ toFront: false });
  });

  it("does not coalesce reorders of different elements or pages", () => {
    const store = useOperationsStore.getState();
    store.queueReorder(1, makeTextElement("a"), true);
    store.queueReorder(1, makeTextElement("b"), true); // different element
    store.queueReorder(2, makeTextElement("a"), true); // same element, other page
    expect(useOperationsStore.getState().peek()).toHaveLength(3);
  });

  it("handles rapid enqueue/drain cycles without losing ops", () => {
    const store = useOperationsStore.getState();
    for (let i = 0; i < 100; i++) {
      store.queueAdd(1, makeTextElement(`el-${i}`));
    }
    const drained = useOperationsStore.getState().drain();
    expect(drained).toHaveLength(100);
    // FIFO order preserved
    expect((drained[0]?.element as Element).elementId).toBe("el-0");
    expect((drained[99]?.element as Element).elementId).toBe("el-99");
  });
});
