"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { signUp, signIn, checkEmail } from "@/lib/auth-client";
import {
  Button,
  Input,
  Label,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Alert,
  AlertDescription,
} from "@giga-pdf/ui";
import { Link } from "@/i18n/navigation";
import { PublicLanguageSwitcher } from "@/components/public-language-switcher";

// Google Icon Component
function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width="20" height="20">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  );
}

export function RegisterForm() {
  const t = useTranslations("auth.register");
  const tCommon = useTranslations("common");
  const [name, setName] = useState("");
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);

  useEffect(() => {
    const oauthError = searchParams?.get("error");
    if (!oauthError) return;
    setError(
      oauthError.includes("not_linked") || oauthError.includes("account_not_linked")
        ? t("errors.alreadyRegisteredWithPassword")
        : t("errors.generic"),
    );
  }, [searchParams, t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (password !== confirmPassword) {
      setError(t("errors.passwordMismatch"));
      return;
    }

    if (password.length < 8) {
      setError(t("errors.passwordTooShort"));
      return;
    }

    setIsLoading(true);

    try {
      // An address already registered through Google is already verified, so
      // sign-up would create a second method silently and send NO verification
      // mail — the visitor waits for a mail that never comes. Say which method
      // to use instead.
      const existing = await checkEmail(email);
      if (existing.exists) {
        setError(
          existing.providers.includes("credential")
            ? t("errors.alreadyRegisteredWithPassword")
            : t("errors.alreadyRegisteredWithGoogle"),
        );
        setIsLoading(false);
        return;
      }

      const result = await signUp.email({
        email,
        password,
        name,
      });

      if (result.error) {
        // The server refuses an address that already exists (the unique index
        // rejects the insert, and Better Auth used to swallow that and answer
        // 200). Name the method the address already uses.
        const message = result.error.message || "";
        if (message.includes("already_registered_password")) {
          setError(t("errors.alreadyRegisteredWithPassword"));
        } else if (message.includes("already_registered_google")) {
          setError(t("errors.alreadyRegisteredWithGoogle"));
        } else if (message.includes("already_registered")) {
          setError(t("errors.emailExists"));
        } else {
          setError(message || t("errors.generic"));
        }
        setIsLoading(false);
      } else {
        // The server flags a verification mail it could not deliver. Say so
        // instead of landing on a page that promises a mail which never left.
        const undelivered =
          (result.data as { verificationEmailSent?: boolean } | null)?.verificationEmailSent ===
          false;
        window.location.href = `/verify-email?email=${encodeURIComponent(email)}${
          undelivered ? "&sent=0" : ""
        }`;
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : t("errors.generic");
      setError(errorMessage);
      setIsLoading(false);
    }
  };

  const handleGoogleSignUp = async () => {
    setIsGoogleLoading(true);
    setError("");

    try {
      await signIn.social({
        provider: "google",
        callbackURL: "/dashboard",
        errorCallbackURL: window.location.pathname,
      });
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : t("errors.generic");
      setError(errorMessage);
      setIsGoogleLoading(false);
    }
  };

  const isAnyLoading = isLoading || isGoogleLoading;

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="space-y-1">
        <div className="flex items-center justify-between">
          <CardTitle className="text-2xl font-bold">{t("title")}</CardTitle>
          <PublicLanguageSwitcher />
        </div>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Google Sign Up Button */}
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={handleGoogleSignUp}
          disabled={isAnyLoading}
        >
          {isGoogleLoading ? (
            <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
          ) : (
            <GoogleIcon className="mr-2" />
          )}
          {t("signUpWithGoogle")}
        </Button>

        {/* Divider */}
        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <span className="w-full border-t" />
          </div>
          <div className="relative flex justify-center text-xs uppercase">
            <span className="bg-background px-2 text-muted-foreground">
              {tCommon("or")}
            </span>
          </div>
        </div>
      </CardContent>

      <form onSubmit={handleSubmit}>
        <CardContent className="space-y-4 pt-0">
          <div className="space-y-2">
            <Label htmlFor="name">{t("name")}</Label>
            <Input
              id="name"
              type="text"
              autoComplete="name"
              placeholder={t("namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              disabled={isAnyLoading}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">{t("email")}</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              placeholder={t("emailPlaceholder")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              disabled={isAnyLoading}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">{t("password")}</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              placeholder={t("passwordPlaceholder")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={isAnyLoading}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirmPassword">{t("confirmPassword")}</Label>
            <Input
              id="confirmPassword"
              type="password"
              autoComplete="new-password"
              placeholder={t("confirmPasswordPlaceholder")}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              disabled={isAnyLoading}
            />
          </div>
        </CardContent>
        <CardFooter className="flex flex-col space-y-4">
          <Button type="submit" className="w-full" disabled={isAnyLoading}>
            {isLoading ? t("submitting") : t("submit")}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            {t("hasAccount")}{" "}
            <Link href="/login" className="text-primary hover:underline">
              {t("signIn")}
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
