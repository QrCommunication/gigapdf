"use client";

import { createAuthClient } from "better-auth/react";
import { jwtClient } from "better-auth/client/plugins";

const baseURL = process.env.NEXT_PUBLIC_APP_URL || "";

export const authClient: ReturnType<typeof createAuthClient<{ plugins: [ReturnType<typeof jwtClient>] }>> = createAuthClient({
  baseURL,
  plugins: [jwtClient()],
});

 
const client = authClient as any;
export const signIn = client.signIn;
export const signOut = client.signOut;
export const signUp = client.signUp;
export const useSession = client.useSession;
export const getSession = client.getSession;
export const updateUser = client.updateUser;
export const changePassword = client.changePassword;

/**
 * Which sign-in methods an address already has.
 *
 * Used by the sign-in and sign-up forms to tell a visitor which method to use
 * instead of letting them wait for a verification mail that will never come (a
 * Google account is already verified) or silently linking two methods.
 */
export const checkEmail = async (
  email: string,
): Promise<{ exists: boolean; providers: string[] }> => {
  try {
    const response = await fetch(`${baseURL}/api/auth/check-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
      credentials: "include",
    });
    if (!response.ok) return { exists: false, providers: [] };
    const data = (await response.json()) as { exists?: unknown; providers?: unknown };
    return {
      exists: data.exists === true,
      providers: Array.isArray(data.providers) ? (data.providers as string[]) : [],
    };
  } catch {
    // A failed probe must not block the form: the normal sign-up path still
    // rejects a duplicate on its own.
    return { exists: false, providers: [] };
  }
};

// Wrapper functions for email verification and password reset
// These call the Better Auth API endpoints directly

export const sendVerificationEmail = async (params: { email: string }) => {
  try {
    const response = await fetch(`${baseURL}/api/auth/send-verification-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      credentials: "include",
    });
    const data = await response.json();
    if (!response.ok) {
      return { data: null, error: { message: data.message || "verification_email_failed" } };
    }
    return { data, error: null };
  } catch (error) {
    return { data: null, error: { message: "verification_email_failed" } };
  }
};

// Better Auth >= 1.6 renamed POST /api/auth/forget-password to
// /api/auth/request-password-reset (the old path now returns 404).
export const forgetPassword = async (params: { email: string; redirectTo?: string }) => {
  try {
    const response = await fetch(`${baseURL}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      credentials: "include",
    });
    const data = await response.json();
    if (!response.ok) {
      return { data: null, error: { message: data.message || "reset_email_failed" } };
    }
    return { data, error: null };
  } catch (error) {
    return { data: null, error: { message: "reset_email_failed" } };
  }
};

export const resetPassword = async (params: { newPassword: string; token?: string }) => {
  try {
    const response = await fetch(`${baseURL}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      credentials: "include",
    });
    const data = await response.json();
    if (!response.ok) {
      return { data: null, error: { message: data.message || "password_reset_failed" } };
    }
    return { data, error: null };
  } catch (error) {
    return { data: null, error: { message: "password_reset_failed" } };
  }
};
