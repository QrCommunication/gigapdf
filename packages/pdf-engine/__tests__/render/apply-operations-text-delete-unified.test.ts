/**
 * In-place TEXT delete index mapping (text-relative → unified).
 *
 * `textElements().index` is the text-relative run index, but `removeElement`
 * takes the UNIFIED image+path+text index. `applyOperations` maps a text delete
 * via the paint-order `elements()` listing (kind==="text" entries align 1:1 with
 * `textElements()`), so the right run is removed under ARBITRARY interleaving —
 * not a blind global offset. These tests mix image/path/text in several orders
 * (including two non-text elements before the text, where a +1 offset would fail)
 * and exercise descending batch removes plus a stable replace alongside a delete.
 */
import { describe, it, expect } from 'vitest';
import { getEngine } from '../../src/wasm';
import { applyOperations, type ElementOperation } from '../../src/render/apply-operations';

const PAGE_W = 612;
const PAGE_H = 792;

/** A small PNG (white page with a black block) to embed as a real image element. */
async function makeImagePng(): Promise<Uint8Array> {
  const giga = await getEngine();
  const seed = giga.open(giga.txtToPdf('seed'));
  seed.addPage(PAGE_W, PAGE_H, 1);
  seed.addRectangle(2, 0, 0, PAGE_W, PAGE_H, null, 0xffffff, 0, 1);
  seed.addRectangle(2, 100, 100, 200, 200, null, 0x000000, 0, 1);
  const png = seed.renderPage(2, 1);
  seed.close();
  return png;
}

/**
 * Build a mixed page. `order` lists the paint order of elements:
 *   'image' | 'shape' | text content string.
 * Text runs are added left→right at y=700,650,600 (12pt Helvetica).
 */
async function buildMixed(order: Array<'image' | 'shape' | string>): Promise<Uint8Array> {
  const giga = await getEngine();
  const png = await makeImagePng();
  const doc = giga.open(giga.txtToPdf('seed'));
  doc.addPage(PAGE_W, PAGE_H, 1);
  const font = doc.embedFont('Helvetica', new Uint8Array(0));
  let textY = 700;
  let shapeX = 20;
  for (const item of order) {
    if (item === 'image') {
      doc.addImage(2, png, 0, 0, PAGE_W, PAGE_H, 1);
    } else if (item === 'shape') {
      doc.addRectangle(2, shapeX, 20, 40, 40, null, 0xff0000, 0, 1);
      shapeX += 60;
    } else {
      doc.addText(2, 72, textY, 12, item, font, 0x000000, 1, 0);
      textY -= 50;
    }
  }
  doc.deletePage(1);
  const bytes = doc.save();
  doc.close();
  return bytes;
}

/** Read text-relative indexes (content→index) and unified indexes from a PDF. */
async function readIndexes(bytes: Uint8Array) {
  const giga = await getEngine();
  const doc = giga.open(bytes);
  const text = doc.textElements(1).map((e) => ({ content: e.text, textIndex: e.index }));
  const elements = doc.elements(1).map((e) => ({ index: e.index, kind: e.kind, label: e.label }));
  const images = doc.imageElements(1).map((e) => e.index);
  const paths = doc.vectorPaths(1).map((e) => e.index);
  doc.close();
  return { text, elements, images, paths };
}

const textDelete = (textIndex: number, bounds = { x: 72, y: 0, width: 100, height: 12 }): ElementOperation => ({
  action: 'delete',
  pageNumber: 1,
  element: { type: 'text', index: textIndex, bounds },
});

describe('applyOperations — text delete maps text-relative index to unified', () => {
  it('image-before-text: deletes the intended run, image + other runs intact', async () => {
    const bytes = await buildMixed(['image', 'Alpha', 'Beta', 'Delta']);
    const { text } = await readIndexes(bytes);
    const delta = text.find((t) => t.content === 'Delta')!;
    expect(delta.textIndex).toBe(2); // text-relative

    const res = await applyOperations(bytes, [textDelete(delta.textIndex)]);
    expect(res.inPlaceRemoved).toBe(1);
    expect(res.redactionTargetsCount).toBe(0);

    const after = await readIndexes(res.bytes);
    expect(after.text.map((t) => t.content)).toEqual(['Alpha', 'Beta']);
    expect(after.images.length).toBe(1); // scan image untouched
  }, 120_000);

  it('TWO non-text elements before text (offset 2): a blind +1 offset would fail', async () => {
    // paint order: image(0), shape(1), Alpha(2), Beta(3), Delta(4), shape(5)
    const bytes = await buildMixed(['image', 'shape', 'Alpha', 'Beta', 'Delta', 'shape']);
    const { text, elements } = await readIndexes(bytes);
    const delta = text.find((t) => t.content === 'Delta')!;
    expect(delta.textIndex).toBe(2); // text-relative
    // Delta's UNIFIED index is 4 (two non-text elements precede the text).
    expect(elements.filter((e) => e.kind === 'text').map((e) => e.index)).toEqual([2, 3, 4]);

    const res = await applyOperations(bytes, [textDelete(delta.textIndex)]);
    expect(res.inPlaceRemoved).toBe(1);
    expect(res.redactionTargetsCount).toBe(0);

    const after = await readIndexes(res.bytes);
    expect(after.text.map((t) => t.content)).toEqual(['Alpha', 'Beta']); // Delta gone, not Beta
    expect(after.images.length).toBe(1);
    expect(after.paths.length).toBe(2); // both shapes intact
  }, 120_000);

  it('shape-before-text, image-after-text: interleaving honoured', async () => {
    // paint order: shape(0), Alpha(1), Beta(2), Delta(3), image(4)
    const bytes = await buildMixed(['shape', 'Alpha', 'Beta', 'Delta', 'image']);
    const { text } = await readIndexes(bytes);
    const beta = text.find((t) => t.content === 'Beta')!;
    expect(beta.textIndex).toBe(1);

    const res = await applyOperations(bytes, [textDelete(beta.textIndex)]);
    expect(res.inPlaceRemoved).toBe(1);
    const after = await readIndexes(res.bytes);
    expect(after.text.map((t) => t.content)).toEqual(['Alpha', 'Delta']);
    expect(after.images.length).toBe(1);
    expect(after.paths.length).toBe(1);
  }, 120_000);

  it('descending batch: text + shape + image deletes each target the right element', async () => {
    const bytes = await buildMixed(['image', 'shape', 'Alpha', 'Beta', 'Delta', 'shape']);
    const { text, images, paths } = await readIndexes(bytes);
    const delta = text.find((t) => t.content === 'Delta')!;
    const lastShape = paths[paths.length - 1]!; // unified 5
    const image = images[0]!; // unified 0

    // Queued ascending; applyOperations must process removes descending by unified.
    const ops: ElementOperation[] = [
      { action: 'delete', pageNumber: 1, element: { type: 'image', index: image, bounds: { x: 0, y: 0, width: PAGE_W, height: PAGE_H } } },
      textDelete(delta.textIndex),
      { action: 'delete', pageNumber: 1, element: { type: 'shape', index: lastShape, bounds: { x: 0, y: 0, width: 40, height: 40 } } },
    ];
    const res = await applyOperations(bytes, ops);
    expect(res.inPlaceRemoved).toBe(3);
    expect(res.redactionTargetsCount).toBe(0);

    const after = await readIndexes(res.bytes);
    expect(after.text.map((t) => t.content)).toEqual(['Alpha', 'Beta']); // Delta gone
    expect(after.images.length).toBe(0); // image gone
    expect(after.paths.length).toBe(1); // one shape gone, one remains
  }, 120_000);

  it('deduplicates repeated deletes so the next run is not removed after index shifting', async () => {
    const bytes = await buildMixed(['image', 'Alpha', 'Beta', 'Delta']);
    const { text } = await readIndexes(bytes);
    const beta = text.find((t) => t.content === 'Beta')!;

    const res = await applyOperations(bytes, [
      textDelete(beta.textIndex),
      textDelete(beta.textIndex),
    ]);
    expect(res.inPlaceRemoved).toBe(1);

    const after = await readIndexes(res.bytes);
    expect(after.text.map((t) => t.content)).toEqual(['Alpha', 'Delta']);
    expect(after.images.length).toBe(1);
  }, 120_000);

  it('stable replace + delete on a mixed page: replace hits the right run, delete the right run', async () => {
    const bytes = await buildMixed(['image', 'shape', 'Alpha', 'Beta', 'Delta']);
    const { text } = await readIndexes(bytes);
    const beta = text.find((t) => t.content === 'Beta')!;
    const delta = text.find((t) => t.content === 'Delta')!;

    const ops: ElementOperation[] = [
      textDelete(delta.textIndex),
      {
        action: 'update',
        pageNumber: 1,
        oldBounds: { x: 72, y: 0, width: 100, height: 12 },
        element: {
          type: 'text',
          index: beta.textIndex,
          content: 'BETA-EDITED',
          bounds: { x: 72, y: 0, width: 100, height: 12 },
          style: { fontFamily: 'Helvetica', fontSize: 12, fontWeight: 'normal', fontStyle: 'normal', color: '#000000' },
        },
      },
    ];
    const res = await applyOperations(bytes, ops);
    expect(res.inPlaceRemoved).toBe(1);
    expect(res.inPlaceReplaced).toBe(1);

    const after = await readIndexes(res.bytes);
    expect(after.text.map((t) => t.content)).toEqual(['Alpha', 'BETA-EDITED']); // Delta gone, Beta replaced
    expect(after.images.length).toBe(1);
    expect(after.paths.length).toBe(1);
  }, 120_000);
});