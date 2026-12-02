import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EmbeddedFilesPanel } from '../embedded-files-panel';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));

describe('EmbeddedFilesPanel action visibility', () => {
  it('keeps download and delete actions visible on touch and keyboard focus', () => {
    const { getByRole } = render(
      <EmbeddedFilesPanel
        files={[
          {
            fileId: 'file-1',
            name: 'evidence.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 42,
          } as never,
        ]}
        onRemoveFile={() => undefined}
      />,
    );

    for (const name of ['download', 'remove']) {
      expect(getByRole('button', { name })).toHaveClass(
        'max-md:opacity-100',
        'focus-visible:opacity-100',
      );
    }
  });
});
