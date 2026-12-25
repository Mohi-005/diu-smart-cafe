"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

type SessionState = "checking" | "ready" | "invalid";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [sessionState, setSessionState] = useState<SessionState>("checking");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  useEffect(() => {
    let active = true;
    const supabase = createClient();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY" || session?.user) {
        setSessionState("ready");
      }
    });

    async function verifySession() {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!active) return;
      setSessionState(user ? "ready" : "invalid");
    }

    void verifySession();

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage("");
    setSuccessMessage("");

    if (password.length < 8) {
      setErrorMessage("Password must contain at least 8 characters.");
      return;
    }

    if (password !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setLoading(true);

    try {
      const supabase = createClient();
      const { error } = await supabase.auth.updateUser({ password });

      if (error) {
        setErrorMessage(error.message);
        return;
      }

      setSuccessMessage(
        "Your password has been updated. Your account role and data remain unchanged. Redirecting to login..."
      );

      // Sign out the recovery session so user signs in cleanly with their new password.
      await supabase.auth.signOut();

      window.setTimeout(() => {
        router.push("/login");
        router.refresh();
      }, 1500);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to reset password."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-brand-cream px-5 py-12 text-brand-chocolate">
      <div className="mx-auto max-w-md">
        <div className="mb-8 text-center">
          <Link href="/" className="inline-flex items-center gap-2 text-2xl font-black text-brand-chocolate">
            <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-red text-sm font-black text-brand-yellow shadow-sm">
              D
            </span>
            <span>
              DIU <span className="text-brand-red">Smart Cafe</span>
            </span>
          </Link>
          <p className="mt-2 text-sm text-brand-chocolate-soft">Reset Password</p>
        </div>

        <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-7 shadow-xl shadow-brand-chocolate/10 sm:p-8">
          <h1 className="text-2xl font-black tracking-tight text-brand-chocolate">
            Set a new password
          </h1>

          {sessionState === "checking" && (
            <p className="mt-5 text-sm text-brand-chocolate-soft">
              Verifying your recovery link...
            </p>
          )}

          {sessionState === "invalid" && (
            <div className="mt-6 space-y-4">
              <div className="rounded-2xl border border-brand-red/30 bg-red-50 p-4 text-sm leading-6 text-brand-red-dark">
                This password recovery link is missing, expired, or invalid.
                Please request a new reset email.
              </div>
              <Link
                href="/forgot-password"
                className="block w-full rounded-xl bg-brand-red px-5 py-3 text-center text-sm font-extrabold text-white hover:bg-brand-red-dark"
              >
                Request New Reset Link
              </Link>
            </div>
          )}

          {sessionState === "ready" && (
            <form onSubmit={handleSubmit} className="mt-6 space-y-5">
              <div>
                <label
                  htmlFor="new-password"
                  className="mb-2 block text-sm font-bold text-brand-chocolate"
                >
                  New Password
                </label>
                <input
                  id="new-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMessage("");
                  }}
                  placeholder="Minimum 8 characters"
                  className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
                />
              </div>

              <div>
                <label
                  htmlFor="confirm-new-password"
                  className="mb-2 block text-sm font-bold text-brand-chocolate"
                >
                  Confirm New Password
                </label>
                <input
                  id="confirm-new-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setErrorMessage("");
                  }}
                  placeholder="Re-enter your new password"
                  className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
                />
              </div>

              {errorMessage && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                  {errorMessage}
                </div>
              )}

              {successMessage && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-700">
                  {successMessage}
                </div>
              )}

              <button
                type="submit"
                disabled={loading || Boolean(successMessage)}
                className="w-full rounded-xl bg-brand-red px-5 py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? "Updating password..." : "Update Password"}
              </button>
            </form>
          )}

          <div className="mt-6 border-t border-brand-cream-deep pt-5 text-center text-sm text-brand-chocolate-soft">
            <Link
              href="/login"
              className="font-bold text-brand-red hover:text-brand-red-dark"
            >
              ← Back to Login
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
