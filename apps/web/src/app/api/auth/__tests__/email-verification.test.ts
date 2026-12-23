// @vitest-environment node
/**
 * Sign-up must always leave an account the visitor can activate.
 *
 * better-auth 1.7 mints the email-verification token as a stateless HS256 JWT
 * and hands it to `sendVerificationEmail` inside an after-commit hook — the
 * token exists nowhere else. `sendEmail()` (lib/email/mailer.ts) reports every
 * Resend failure by RETURNING false, so a provider outage used to destroy the
 * only copy of the link while the API still answered 200 and the UI promised a
 * mail. `requireEmailVerification: true` then refuses every sign-in: the
 * account is created but can never be activated.
 *
 * These tests drive the real chain — lib/auth.ts, the real better-auth prisma
 * adapter, the real route guard — against an in-memory Prisma double.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Must be set before lib/auth.ts is evaluated (it reads them at module scope).
vi.hoisted(() => {
  process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
  process.env.BETTER_AUTH_SECRET = "test-secret-for-email-verification-suite";
  process.env.BETTER_AUTH_URL = "https://giga-pdf.com/api/auth";
  process.env.NEXT_PUBLIC_APP_URL = "https://giga-pdf.com";
  process.env.NEXT_PUBLIC_API_URL = "https://api.giga-pdf.com";
  process.env.GOOGLE_CLIENT_ID = "google-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "google-client-secret";
  process.env.EMAIL_FROM = "noreply@giga-pdf.com";
});

const sendEmail = vi.hoisted(() => vi.fn());
const serverLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("pg", () => ({ Pool: class {} }));

vi.mock("@prisma/adapter-pg", () => ({ PrismaPg: class {} }));

vi.mock("@prisma/client", async () => {
  const { getSharedFakePrisma } = await import("./helpers/fake-prisma");
  return {
    PrismaClient: class {
      constructor() {
        return getSharedFakePrisma();
      }
    },
  };
});

vi.mock("@/lib/prisma", async () => {
  const { getSharedFakePrisma } = await import("./helpers/fake-prisma");
  return { getPrisma: () => getSharedFakePrisma() };
});

vi.mock("@/lib/server-logger", () => ({ serverLogger }));

vi.mock("@/lib/email/mailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email/mailer")>();
  return { ...actual, sendEmail };
});

import { POST, GET } from "../[...all]/route";
import { getSharedFakePrisma } from "./helpers/fake-prisma";

const db = getSharedFakePrisma();
const PASSWORD = "correct-horse-battery";
const NEW_USER = { email: "new@example.com", name: "Nouvelle", password: PASSWORD };

function post(path: string, body: unknown): Request {
  return new Request(`https://giga-pdf.com/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://giga-pdf.com" },
    body: JSON.stringify(body),
  });
}

function verificationRows(email: string) {
  return db.$rows("verification").filter((r) => r.identifier === `email-verification:${email}`);
}

function tokenOf(email: string): string {
  const rows = verificationRows(email);
  expect(rows).toHaveLength(1);
  return rows[0]!.value as string;
}

async function verify(token: string): Promise<Response> {
  return GET(
    new Request(`https://giga-pdf.com/api/auth/verify-email?token=${encodeURIComponent(token)}`),
  );
}

beforeEach(() => {
  db.$reset();
  sendEmail.mockReset();
});

describe("sign-up with a mail provider that refuses the send", () => {
  it("still creates a verification token the visitor can use", async () => {
    sendEmail.mockResolvedValue(false);

    const res = await POST(post("sign-up/email", NEW_USER));
    expect(res.status).toBe(200);

    // The account exists…
    const users = db.$rows("user");
    expect(users).toHaveLength(1);
    expect(users[0]!.emailVerified).toBe(false);

    // …and so does a token, even though nothing was delivered.
    const token = tokenOf(NEW_USER.email);
    expect(token.length).toBeGreaterThan(20);

    // …and that token really activates the account.
    const verified = await verify(token);
    expect(verified.status).toBe(200);
    await expect(verified.json()).resolves.toMatchObject({ status: true });
    expect(db.$rows("user")[0]!.emailVerified).toBe(true);
  });

  it("tells the caller the mail was not sent instead of promising one", async () => {
    sendEmail.mockResolvedValue(false);

    const res = await POST(post("sign-up/email", NEW_USER));
    const body = (await res.json()) as { verificationEmailSent?: boolean };

    expect(body.verificationEmailSent).toBe(false);
  });

  it("logs the delivery failure", async () => {
    sendEmail.mockResolvedValue(false);

    await POST(post("sign-up/email", NEW_USER));

    expect(serverLogger.error).toHaveBeenCalledWith(
      expect.stringContaining("verification"),
      expect.anything(),
    );
  });

  it("keeps the account when the provider throws instead of returning false", async () => {
    sendEmail.mockRejectedValue(new Error("RESEND_API_KEY environment variable is not set"));

    const res = await POST(post("sign-up/email", NEW_USER));
    expect(res.status).toBe(200);
    expect(db.$rows("user")).toHaveLength(1);
    expect(tokenOf(NEW_USER.email)).toBeTruthy();
  });
});

describe("sign-up when the mail provider works", () => {
  it("stores the token and sends the mail", async () => {
    sendEmail.mockResolvedValue(true);

    const res = await POST(post("sign-up/email", NEW_USER));
    expect(res.status).toBe(200);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: NEW_USER.email }));

    const token = tokenOf(NEW_USER.email);
    // The mail carries the very token that was stored.
    const html = sendEmail.mock.calls[0]![0].html as string;
    expect(html).toContain(token);

    const verified = await verify(token);
    expect(verified.status).toBe(200);
    expect(db.$rows("user")[0]!.emailVerified).toBe(true);
  });

  it("sends a link that lands on the confirmation page, not the home page", async () => {
    sendEmail.mockResolvedValue(true);

    await POST(post("sign-up/email", NEW_USER));

    const html = sendEmail.mock.calls[0]![0].html as string;
    // better-auth redirects to `callbackURL` once the token is accepted and
    // defaults to the site root, which used to dump a verified visitor on the
    // home page with no confirmation.
    const link = /https?:[^"'\s]*verify-email[^"'\s]*/.exec(html)?.[0] ?? "";
    expect(link).not.toBe("");
    const callback = new URL(link).searchParams.get("callbackURL");
    expect(callback).toBe("/fr/verify-email?verified=true");
  });

  it("does not flag the response as undelivered", async () => {
    sendEmail.mockResolvedValue(true);

    const res = await POST(post("sign-up/email", NEW_USER));
    const body = (await res.json()) as { verificationEmailSent?: boolean };

    expect(body.verificationEmailSent).not.toBe(false);
  });
});

describe("POST /api/auth/send-verification-email", () => {
  async function seedUnverifiedUser(email: string) {
    const user = await db.user.create({
      data: { email, name: "En attente", emailVerified: false },
    });
    await db.account.create({
      data: { userId: user.id, accountId: user.id, providerId: "credential", password: "hash" },
    });
    return user;
  }

  it("reports the failure instead of answering { status: true }", async () => {
    await seedUnverifiedUser("pending@example.com");
    sendEmail.mockResolvedValue(false);

    const res = await POST(post("send-verification-email", { email: "pending@example.com" }));

    expect(res.ok).toBe(false);
    await expect(res.json()).resolves.toMatchObject({ message: "verification_email_failed" });
  });

  it("keeps a usable token even when the resend fails", async () => {
    await seedUnverifiedUser("pending@example.com");
    sendEmail.mockResolvedValue(false);

    await POST(post("send-verification-email", { email: "pending@example.com" }));

    const token = tokenOf("pending@example.com");
    const verified = await verify(token);
    expect(verified.status).toBe(200);
    expect(db.$rows("user")[0]!.emailVerified).toBe(true);
  });

  it("sends and stores a fresh token when the provider works", async () => {
    await seedUnverifiedUser("pending@example.com");
    sendEmail.mockResolvedValue(true);

    const res = await POST(post("send-verification-email", { email: "pending@example.com" }));

    expect(res.ok).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(tokenOf("pending@example.com")).toBeTruthy();
  });
});

describe("what must keep working", () => {
  it("refuses a sign-up on an address that already has a password", async () => {
    sendEmail.mockResolvedValue(true);
    await POST(post("sign-up/email", NEW_USER));

    const res = await POST(post("sign-up/email", NEW_USER));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "already_registered_password" });
    expect(db.$rows("user")).toHaveLength(1);
    expect(verificationRows(NEW_USER.email)).toHaveLength(1);
  });

  it("refuses a sign-up on an address that signs in with Google", async () => {
    const user = await db.user.create({
      data: { email: "google@example.com", name: "Google", emailVerified: true },
    });
    await db.account.create({
      data: { userId: user.id, accountId: "google-sub", providerId: "google" },
    });
    sendEmail.mockResolvedValue(true);

    const res = await POST(
      post("sign-up/email", { email: "google@example.com", name: "Google", password: PASSWORD }),
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "already_registered_google" });
    expect(db.$rows("user")).toHaveLength(1);
    // No token is minted for an account that is already verified.
    expect(verificationRows("google@example.com")).toHaveLength(0);
  });

  it("keeps refusing sign-in until the address is verified", async () => {
    sendEmail.mockResolvedValue(true);
    await POST(post("sign-up/email", NEW_USER));

    const res = await POST(post("sign-in/email", { email: NEW_USER.email, password: PASSWORD }));

    expect(res.ok).toBe(false);
  });

  it("signs the user in once the stored token is used", async () => {
    sendEmail.mockResolvedValue(false);
    await POST(post("sign-up/email", NEW_USER));

    const verified = await verify(tokenOf(NEW_USER.email));
    expect(verified.headers.get("set-cookie")).toBeTruthy();

    // autoSignInAfterVerification already opened one session; signing in adds
    // another. What matters is that the credentials are accepted at all.
    const sessionsBefore = db.$rows("session").length;
    const res = await POST(post("sign-in/email", { email: NEW_USER.email, password: PASSWORD }));
    expect(res.ok).toBe(true);
    expect(db.$rows("session")).toHaveLength(sessionsBefore + 1);
  });

  it("still stores the password-reset token", async () => {
    sendEmail.mockResolvedValue(true);
    await POST(post("sign-up/email", NEW_USER));

    const res = await POST(post("request-password-reset", { email: NEW_USER.email }));

    expect(res.ok).toBe(true);
    const resets = db
      .$rows("verification")
      .filter((r) => String(r.identifier).startsWith("reset-password:"));
    expect(resets).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });
});
