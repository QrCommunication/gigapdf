import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";
import { getPrisma } from "@/lib/prisma";
import { withEmailDelivery, createEmailDeliveryState } from "@/lib/email-delivery";
import { serverLogger } from "@/lib/server-logger";

const handlers = toNextJsHandler(auth);

export const GET = handlers.GET;

/**
 * A sign-up on an address that already exists must FAIL.
 *
 * The `users_email_key` unique index rejects the insert, but Better Auth
 * swallows that and answers **200 with a user object** — so the form redirected
 * to the verification page and the visitor waited for a mail that is never sent
 * (a Google account is already verified, so none is due). `databaseHooks` does
 * not fire on this path in better-auth 1.7, so the guard lives here, in front of
 * the handler.
 */
export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const isSignUp = url.pathname.endsWith("/sign-up/email");
  if (isSignUp) {
    const refused = await refuseExistingEmail(request);
    if (refused) return refused;
  }

  const delivery = createEmailDeliveryState();
  const response = await withEmailDelivery(delivery, () => handlers.POST(request));

  // Better Auth sends the verification mail from an after-commit hook that can
  // only log a failure: the sign-up still answers 200. Without this the form
  // promises a mail that never left while the account sits unverified.
  if (isSignUp && response.ok && delivery.verificationEmailUndelivered) {
    return flagUndelivered(response);
  }
  return response;
}

/** Same status, headers (cookies included) and body, plus the delivery flag. */
async function flagUndelivered(response: Response): Promise<Response> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(text, { status: response.status, headers: response.headers });
  }
  if (!body || typeof body !== "object") {
    return new Response(text, { status: response.status, headers: response.headers });
  }
  return NextResponse.json(
    { ...(body as Record<string, unknown>), verificationEmailSent: false },
    { status: response.status, headers: response.headers },
  );
}

async function refuseExistingEmail(request: Request): Promise<Response | null> {
  let email: unknown;
  try {
    ({ email } = (await request.clone().json()) as { email?: unknown });
  } catch {
    return null; // not JSON — let Better Auth answer
  }
  if (typeof email !== "string" || email.trim().length === 0) return null;

  try {
    const existing = await getPrisma().user.findFirst({
      where: { email: { equals: email.trim().toLowerCase(), mode: "insensitive" } },
      select: { id: true, accounts: { select: { providerId: true } } },
    });
    if (!existing) return null;
    const hasPassword = existing.accounts.some((a) => a.providerId === "credential");
    const hasGoogle = existing.accounts.some((a) => a.providerId === "google");
    return NextResponse.json(
      {
        code: hasPassword
          ? "already_registered_password"
          : hasGoogle
            ? "already_registered_google"
            : "already_registered",
        message: hasPassword
          ? "already_registered_password"
          : hasGoogle
            ? "already_registered_google"
            : "already_registered",
      },
      { status: 409 },
    );
  } catch (error) {
    // A failed lookup must not block a legitimate sign-up: Better Auth still
    // rejects a duplicate on its own (the unique index).
    serverLogger.error("auth.sign-up.guard-failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
