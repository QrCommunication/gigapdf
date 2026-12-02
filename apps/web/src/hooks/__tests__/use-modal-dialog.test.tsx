import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useModalDialog } from '../use-modal-dialog';

function TestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useModalDialog(open, onClose);
  if (!open) return null;
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true">
      <button>First</button>
      <button>Last</button>
    </div>
  );
}

describe('useModalDialog', () => {
  it('focuses the dialog, closes on Escape and restores the trigger focus', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(<TestDialog open onClose={onClose} />);
    expect(document.activeElement).toHaveTextContent('First');

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();

    rerender(<TestDialog open={false} onClose={onClose} />);
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('wraps Tab from the last control to the first', async () => {
    const user = userEvent.setup();
    render(<TestDialog open onClose={() => undefined} />);

    const last = document.querySelector('button:last-child') as HTMLButtonElement;
    last.focus();
    await user.tab();

    expect(document.activeElement).toHaveTextContent('First');
  });
});
