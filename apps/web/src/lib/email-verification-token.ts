import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * Durable copy of the email-verification token.
 *
 * better-auth 1.7 mints that token as a stateless HS256 JWT and hands it to
 * `emailVerification.sendVerificationEmail` from an after-commit hook — it never
 * writes it to the `verification` table (only password reset and account
 * deletion use that table). The token therefore lives nowhere but in the mail
 * we are about to send: when the provider refuses the send, the only copy of
 * the link is destroyed and, with `requireEmailVerification: true`, the account
 * can never be activated.
 *
 * Storing it before the send keeps the link recoverable. An operator can rebuild
 * it with:
 *
 *   SELECT value FROM verification WHERE identifier = 'email-verification:<email>';
 *   → https://<app>/api/auth/verify-email?token=<value>
 *     &callbackURL=%2F<locale>%2Fverify-email%3Fverified%3Dtrue
 *
 * (the callback is what makes the browser land on the confirmation page instead
 * of the site root)
 *
 * The row is replaced on every resend, so it always holds the token of the most
 * recent attempt.
 */
const IDENTIFIER_PREFIX = "email-verification:";

export function emailVerificationIdentifier(email: string): string {
  return `${IDENTIFIER_PREFIX}${email.trim().toLowerCase()}`;
}

export async function storeEmailVerificationToken({
  email,
  token,
  expiresAt,
}: {
  email: string;
  token: string;
  expiresAt: Date;
}): Promise<void> {
  const identifier = emailVerificationIdentifier(email);
  const prisma = getPrisma();

  const existing = await prisma.verification.findFirst({
    where: { identifier },
    select: { id: true },
  });

  if (existing) {
    await prisma.verification.update({
      where: { id: existing.id },
      data: { value: token, expiresAt },
    });
    return;
  }

  await prisma.verification.create({ data: { identifier, value: token, expiresAt } });
}
