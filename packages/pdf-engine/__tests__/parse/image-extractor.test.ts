import { describe, it, expect } from 'vitest';
import type { ImageElement } from '@giga-pdf/types';
import { extractImageElements, extractImageElementsByPage } from '../../src/parse/image-extractor';
import { loadFixture, SIMPLE_PDF, MULTI_PAGE_PDF } from '../helpers';

// The native engine reads images straight from the PDF bytes (no pdfjs); bounds
// come back in web coordinates (top-left origin) already Y-flipped per page.
async function images(
  name: string,
  pageNumber = 1,
  baseUrl?: string | null,
  documentId?: string,
): Promise<ImageElement[]> {
  return extractImageElements(loadFixture(name), pageNumber, baseUrl, documentId);
}

describe('extractImageElements (native engine)', () => {
  describe('simple.pdf — vector-only content (no raster images)', () => {
    it('returns an empty array for vector-only content', async () => {
      expect(await images(SIMPLE_PDF)).toEqual([]);
    });

    it('returns an empty array with baseUrl + documentId too', async () => {
      expect(await images(SIMPLE_PDF, 1, 'https://api.example.com', 'doc-123')).toEqual([]);
    });
  });

  describe('multi-page.pdf — vector-only content (no raster images)', () => {
    it('returns an empty array for page 1', async () => {
      expect(await images(MULTI_PAGE_PDF, 1)).toEqual([]);
    });

    it('returns an empty array for page 5', async () => {
      expect(await images(MULTI_PAGE_PDF, 5)).toEqual([]);
    });
  });

  describe('element structure — conformance checks on any found images', () => {
    // Run vacuously on the vector-only fixtures, but guard the shape so a future
    // raster-image fixture can't regress the contract.
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    it('every image is a well-formed "image" element', async () => {
      for (const img of await images(SIMPLE_PDF)) {
        expect(img.type).toBe('image');
        expect(img.elementId).toMatch(uuid);
        expect(typeof img.bounds.x).toBe('number');
        expect(typeof img.bounds.y).toBe('number');
        expect(img.bounds.width).toBeGreaterThan(0);
        expect(img.bounds.height).toBeGreaterThan(0);
        expect(img.source.type).toBe('embedded');
        expect(img.source.originalDimensions.width).toBeGreaterThan(0);
        expect(img.source.originalDimensions.height).toBeGreaterThan(0);
        expect(img.style.blendMode).toBe('normal');
        expect(img.style.opacity).toBeGreaterThan(0);
        expect(img.style.opacity).toBeLessThanOrEqual(1);
        expect(img.transform.scaleX).toBe(1);
        expect(img.transform.scaleY).toBe(1);
        expect(img.locked).toBe(false);
        expect(img.visible).toBe(true);
        expect(img.crop).toBeNull();
      }
    });

    it('image elementIds are unique', async () => {
      const ids = (await images(SIMPLE_PDF)).map((i) => i.elementId);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  describe('coordinate conversion — web coordinates (top-left origin)', () => {
    it('bounds y is within [0, pageHeight) for any image', async () => {
      // US-Letter fixtures are 792 pt tall.
      for (const img of await images(SIMPLE_PDF)) {
        expect(img.bounds.y).toBeGreaterThanOrEqual(0);
        expect(img.bounds.y).toBeLessThan(792);
      }
    });
  });
});

/**
 * A one-page PDF whose only content is a 2×2 DeviceRGB image drawn with `Do`, so
 * the deferred-URL path can be asserted without a binary fixture.
 */
function pdfWithImage(): Uint8Array {
  const pixels = "\x00\x00\x00\xff\xff\xff\xff\x00\x00\x00\xff\xff\xff\xff\x00\x00\x00\xff";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R \
     /Resources << /XObject << /Im0 5 0 R >> >> >>",
    "<< /Length 32 >>\nstream\nq 100 0 0 100 50 50 cm /Im0 Do Q\nendstream",
    `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB \
     /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n${pixels}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

describe('extractImageElementsByPage — deferred bytes', () => {
  it('inlines the bytes by default', async () => {
    const byPage = await extractImageElementsByPage(pdfWithImage(), null, "doc-1", [1]);
    const [image] = byPage.get(1) ?? [];
    expect(image?.source?.dataUrl.startsWith("data:")).toBe(true);
  });

  it('points at the on-demand route when the bytes are deferred', async () => {
    const byPage = await extractImageElementsByPage(pdfWithImage(), null, "doc-1", [1], {
      inlineDataUrls: false,
    });
    const [image] = byPage.get(1) ?? [];
    expect(image?.source?.dataUrl).toBe("/api/pdf/images/doc-1/1/0");
  });

  it('inlines anyway without a documentId, since there is no route to defer to', async () => {
    const byPage = await extractImageElementsByPage(pdfWithImage(), null, undefined, [1], {
      inlineDataUrls: false,
    });
    const [image] = byPage.get(1) ?? [];
    expect(image?.source?.dataUrl.startsWith("data:")).toBe(true);
  });
});
