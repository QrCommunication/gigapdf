import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reveal } from '../reveal';

class IntersectionObserverMock {
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    this.callback([{ isIntersecting: true }]);
  }
  disconnect() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Reveal responsive containment', () => {
  it('allows its content to shrink inside responsive grid tracks', () => {
    vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
    const { container } = render(<Reveal>content</Reveal>);

    expect(container.firstElementChild).toHaveClass('min-w-0', 'max-w-full');
  });

  it('shows the content when IntersectionObserver is unavailable', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const { container } = render(<Reveal>content</Reveal>);

    expect(container.firstElementChild).toHaveClass('lp-visible');
  });
});
