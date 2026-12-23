import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request record of an email that could NOT be delivered.
 *
 * `sendVerificationEmail` runs inside a better-auth after-commit hook whose
 * failure better-auth only logs: the sign-up still answers 200. The route that
 * called it needs to know, so the form stops promising a mail that never left.
 *
 * AsyncLocalStorage carries the flag from the hook back to the route without
 * any cross-request state — better-auth runs the hook inside its own async
 * context, nested in ours, so the store is still visible there. The route keeps
 * the state object itself: reading it back through the storage would happen
 * outside the `run()` scope and always answer false.
 */
export interface EmailDeliveryState {
  verificationEmailUndelivered: boolean;
}

const storage = new AsyncLocalStorage<EmailDeliveryState>();

export function createEmailDeliveryState(): EmailDeliveryState {
  return { verificationEmailUndelivered: false };
}

export function withEmailDelivery<T>(
  state: EmailDeliveryState,
  run: () => Promise<T>,
): Promise<T> {
  return storage.run(state, run);
}

export function markVerificationEmailUndelivered(): void {
  const state = storage.getStore();
  if (state) state.verificationEmailUndelivered = true;
}
