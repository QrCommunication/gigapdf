/**
 * Account-existence probe for the sign-in / sign-up forms.
 *
 * POST /api/auth/check-email  { email }
 *   → { exists: boolean, providers: string[] }
 *
 * Why this exists: an address already registered through Google could be
 * "signed up" again with a password, and because the account is already
 * verified no verification mail is sent — the visitor waits for a mail that
 * never comes. The same happens in the other direction: a Google sign-in on an
 * address that already has a password silently links the two instead of telling
 * the visitor which method to use.
 *
 * The answer is deliberately coarse — which sign-in methods the address has,
 * never any account data. It IS an enumeration oracle, so it is rate limited
 * per IP (see RATE_LIMIT below): enough for a human filling a form, useless
 * for harvesting a list.
 */

import "server-only";

import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { serverLogger } from "@/lib/server-logger";

/** Attempts allowed per IP per window. A form needs one call; harvesting needs thousands. */
const RATE_LIMIT = 12;
const WINDOW_MS = 60_000;

const attempts = new Map<string, { count: number; resetAt: number }>();

function rateLimited(key: string): boolean {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT;
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return request.headers.get("x-real-ip") ?? "unknown";
}

/** Only the providers a visitor can actually sign in with. */
const SIGN_IN_PROVIDERS = new Set(["credential", "google"]);

export async function POST(request: Request): Promise<Response> {
  if (rateLimited(clientIp(request))) {
    return NextResponse.json(
      { exists: false, providers: [] },
      { status: 429, headers: { "Retry-After": String(WINDOW_MS / 1000) } },
    );
  }

  let email: unknown;
  try {
    ({ email } = (await request.json()) as { email?: unknown });
  } catch {
    return NextResponse.json({ exists: false, providers: [] }, { status: 400 });
  }
  if (typeof email !== "string" || email.trim().length === 0) {
    return NextResponse.json({ exists: false, providers: [] }, { status: 400 });
  }
  const normalized = email.trim().toLowerCase();

  try {
    const prisma = getPrisma();
    const user = await prisma.user.findFirst({
      where: { email: { equals: normalized, mode: "insensitive" } },
      select: { id: true, accounts: { select: { providerId: true } } },
    });
    if (!user) {
      return NextResponse.json({ exists: false, providers: [] });
    }
    const providers = Array.from(
      new Set(
        user.accounts
          .map((account) => account.providerId)
          .filter((provider) => SIGN_IN_PROVIDERS.has(provider)),
      ),
    );
    // A row with no usable provider still exists — the visitor must not be told
    // the address is free.
    return NextResponse.json({ exists: true, providers });
  } catch (error) {
    serverLogger.error("auth.check-email.failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    // Never fail the form on a database hiccup: the caller falls back to the
    // normal sign-up attempt, which still rejects a duplicate itself.
    return NextResponse.json({ exists: false, providers: [] }, { status: 503 });
  }
}
