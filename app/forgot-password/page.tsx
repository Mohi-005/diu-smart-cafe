"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [submitted, setSubmitted] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage("");

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setErrorMessage("Please enter your account email address.");
      return;
    }

    setLoading(true);

    try {
      const supabase = createClient();
      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(
        "/reset-password"
      )}`;

      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo,
      });

      if (error) {
        setErrorMessage(error.message);
        return;
      }

      setSubmitted(true);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to send password reset email right now."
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
          <p className="mt-2 text-sm text-brand-chocolate-soft">Account Recovery</p>
        </div>

        <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-7 shadow-xl shadow-brand-chocolate/10 sm:p-8">
          <h1 className="text-2xl font-black tracking-tight text-brand-chocolate">
            Forgot password?
          </h1>
          <p className="mt-2 text-sm leading-6 text-brand-chocolate-soft">
            Enter your registered email for your Student, Shopkeeper, or Admin
            account. We will send a secure link to reset your password without
            changing your role or data.
          </p>

          {submitted ? (
            <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm leading-6 text-emerald-800">
              <p className="font-bold">Check your email inbox</p>
              <p className="mt-1">
                If an account exists for <strong>{email.trim()}</strong>, a
                password recovery link has been sent. Open that link to choose a
                new password.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-5">
              <div>
                <label
                  htmlFor="recovery-email"
                  className="mb-2 block text-sm font-bold text-brand-chocolate"
                >
                  Email Address
                </label>
                <input
                  id="recovery-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setErrorMessage("");
                  }}
                  placeholder="your@email.com"
                  className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
                />
              </div>

              {errorMessage && (
                <div className="rounded-xl border border-brand-red/30 bg-red-50 p-4 text-sm text-brand-red-dark">
                  {errorMessage}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-brand-red px-5 py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? "Sending recovery link..." : "Send Reset Link"}
              </button>
            </form>
          )}

          <div className="mt-6 border-t border-brand-cream-deep pt-5 text-center text-sm text-brand-chocolate-soft">
            Remembered your password?{" "}
            <Link
              href="/login"
              className="font-bold text-brand-red hover:text-brand-red-dark"
            >
              Back to Login
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
