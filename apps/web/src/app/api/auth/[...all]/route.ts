import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";
import { getPrisma } from "@/lib/prisma";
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
  if (url.pathname.endsWith("/sign-up/email")) {
    const refused = await refuseExistingEmail(request);
    if (refused) return refused;
  }
  return handlers.POST(request);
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
