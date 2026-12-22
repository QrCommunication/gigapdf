/**
 * Tests for POST /api/auth/check-email — which sign-in methods an address has.
 *
 * The route answers a coarse question the forms need: an address already
 * registered through Google must not be "signed up" again with a password (the
 * account is already verified, so no verification mail is sent and the visitor
 * waits for a mail that never comes). It must also never leak account data, and
 * must not become a harvesting oracle.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const prisma = vi.hoisted(() => ({ findFirst: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ user: { findFirst: prisma.findFirst } }) }));
vi.mock("@/lib/server-logger", () => ({
  serverLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

import { POST } from "../check-email/route";

function request(body: unknown, ip = "203.0.113.1"): Request {
  return new Request("https://giga-pdf.com/api/auth/check-email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  prisma.findFirst.mockReset();
});

describe("POST /api/auth/check-email", () => {
  it("reports a free address", async () => {
    prisma.findFirst.mockResolvedValue(null);
    const res = await POST(request({ email: "new@example.com" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ exists: false, providers: [] });
  });

  it("reports a Google-only account", async () => {
    prisma.findFirst.mockResolvedValue({
      id: "u1",
      accounts: [{ providerId: "google" }],
    });
    const res = await POST(request({ email: "g@example.com" }));
    await expect(res.json()).resolves.toEqual({ exists: true, providers: ["google"] });
  });

  it("reports a password account", async () => {
    prisma.findFirst.mockResolvedValue({
      id: "u1",
      accounts: [{ providerId: "credential" }],
    });
    const res = await POST(request({ email: "p@example.com" }));
    await expect(res.json()).resolves.toEqual({ exists: true, providers: ["credential"] });
  });

  it("lists both methods when the account has both", async () => {
    prisma.findFirst.mockResolvedValue({
      id: "u1",
      accounts: [{ providerId: "google" }, { providerId: "credential" }],
    });
    const res = await POST(request({ email: "both@example.com" }));
    await expect(res.json()).resolves.toEqual({
      exists: true,
      providers: ["google", "credential"],
    });
  });

  it("says the address exists even when it has no usable provider", async () => {
    prisma.findFirst.mockResolvedValue({ id: "u1", accounts: [{ providerId: "expo" }] });
    const res = await POST(request({ email: "odd@example.com" }));
    // Never "free": a second sign-up would fail anyway, and telling the visitor
    // the address is free would be wrong.
    await expect(res.json()).resolves.toEqual({ exists: true, providers: [] });
  });

  it("looks the address up case-insensitively and trimmed", async () => {
    prisma.findFirst.mockResolvedValue(null);
    await POST(request({ email: "  Mixed@Example.COM " }));
    expect(prisma.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: { equals: "mixed@example.com", mode: "insensitive" } },
      }),
    );
  });

  it("rejects a missing or non-string email", async () => {
    const res = await POST(request({}));
    expect(res.status).toBe(400);
    expect(prisma.findFirst).not.toHaveBeenCalled();
  });

  it("never leaks account data", async () => {
    prisma.findFirst.mockResolvedValue({
      id: "u1",
      accounts: [{ providerId: "google" }],
    });
    const body = await (await POST(request({ email: "g@example.com" }))).json();
    expect(Object.keys(body).sort()).toEqual(["exists", "providers"]);
  });

  it("fails the form open on a database error rather than claiming the address is free", async () => {
    prisma.findFirst.mockRejectedValue(new Error("db down"));
    const res = await POST(request({ email: "x@example.com" }));
    expect(res.status).toBe(503);
  });

  it("rate limits a harvesting client", async () => {
    prisma.findFirst.mockResolvedValue(null);
    const ip = "198.51.100.7";
    let limited = false;
    for (let i = 0; i < 20; i++) {
      const res = await POST(request({ email: `probe${i}@example.com` }, ip));
      if (res.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited).toBe(true);
  });
});
