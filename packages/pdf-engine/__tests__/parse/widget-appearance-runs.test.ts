import { describe, it, expect } from 'vitest';
import type { TextElement, FormFieldElement } from '@giga-pdf/types';
import { dropWidgetAppearanceRuns } from '../../src/parse/parser';

// A filled AcroForm widget draws its value through its `/AP /N` appearance
// stream, so the engine reports that value twice: as an annotation-appearance
// text run and as the `form_field` element the editor overlays. Keeping both
// paints the value twice.

function text(over: Partial<TextElement> & { bounds: TextElement['bounds'] }): TextElement {
  return {
    elementId: 'id',
    type: 'text',
    index: 0,
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    content: 'Belolo',
    style: {
      fontFamily: 'Helvetica',
      fontWeight: 'normal',
      fontStyle: 'normal',
      fontSize: 9,
      color: '#000000',
      opacity: 1,
      textAlign: 'left',
      lineHeight: 1.2,
      letterSpacing: 0,
      writingMode: 'horizontal-tb',
      direction: 'ltr',
      underline: false,
      strikethrough: false,
      backgroundColor: null,
      verticalAlign: 'baseline',
    },
    ocrConfidence: null,
    linkUrl: null,
    linkPage: null,
    ...over,
  } as TextElement;
}

function field(bounds: FormFieldElement['bounds']): FormFieldElement {
  return {
    elementId: 'f',
    type: 'form_field',
    bounds,
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    fieldType: 'text',
    fieldName: 'nom',
    value: 'Belolo',
    defaultValue: 'Belolo',
    onValue: null,
    options: null,
    properties: {
      required: false,
      readOnly: false,
      maxLength: null,
      multiline: false,
      password: false,
      comb: false,
    },
    style: {
      fontFamily: 'Helvetica',
      fontSize: 9,
      textColor: '#000000',
      backgroundColor: null,
      borderColor: null,
      borderWidth: 1,
      textAlign: 'left',
    },
    format: { type: 'none', pattern: null },
  } as unknown as FormFieldElement;
}

const WIDGET = { x: 100, y: 100, width: 200, height: 20 };

describe('dropWidgetAppearanceRuns', () => {
  it('drops an appearance run the page widget already covers', () => {
    const runs = [text({ bounds: { x: 120, y: 104, width: 40, height: 9 }, fromAnnotation: true })];
    expect(dropWidgetAppearanceRuns(runs, [field(WIDGET)])).toHaveLength(0);
  });

  it('keeps page-content text inside a widget box', () => {
    const runs = [text({ bounds: { x: 120, y: 104, width: 40, height: 9 } })];
    expect(dropWidgetAppearanceRuns(runs, [field(WIDGET)])).toHaveLength(1);
  });

  it('keeps an annotation run no widget covers (a stamp, a free-text note)', () => {
    const runs = [text({ bounds: { x: 400, y: 400, width: 40, height: 9 }, fromAnnotation: true })];
    expect(dropWidgetAppearanceRuns(runs, [field(WIDGET)])).toHaveLength(1);
  });

  it('is a no-op on a page without form fields', () => {
    const runs = [text({ bounds: { x: 120, y: 104, width: 40, height: 9 }, fromAnnotation: true })];
    expect(dropWidgetAppearanceRuns(runs, [])).toHaveLength(1);
  });
});
