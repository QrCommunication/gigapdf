import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Logo } from '../logo';

vi.mock('next/image', () => ({
  default: function Image({ priority: _priority, ...props }: React.ComponentProps<'img'> & { priority?: boolean }) {
    return <img {...props} />;
  },
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: React.PropsWithChildren<{ href: string }>) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));

describe('Logo', () => {
  it('keeps both dimensions responsive to preserve the source aspect ratio', () => {
    const { getByAltText } = render(<Logo />);

    expect(getByAltText('GigaPDF - Éditeur PDF Open Source')).toHaveClass(
      'h-auto',
      'w-auto',
    );
  });
});
