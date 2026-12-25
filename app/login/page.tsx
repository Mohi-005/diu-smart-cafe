"use client";

import Link from "next/link";
import {
  FormEvent,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

function getSafeRedirectPath(value: string | null) {
  if (!value) {
    return "/student";
  }

  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/student";
  }

  return value;
}

export default function LoginPage() {
  const router =
    useRouter();

  const [
    email,
    setEmail,
  ] = useState("");

  const [
    password,
    setPassword,
  ] = useState("");

  const [
    loading,
    setLoading,
  ] = useState(false);

  const [
    errorMessage,
    setErrorMessage,
  ] = useState("");

  useEffect(() => {
    const params =
      new URLSearchParams(
        window.location.search
      );

    const error =
      params.get("error");

    let message = "";
    if (error === "missing_auth_code") {
      message = "The email confirmation link is missing or invalid.";
    } else if (error === "confirmation_failed") {
      message =
        "Email confirmation failed. Please try again or request a new confirmation email.";
    }

    if (!error) {
      return;
    }

    window.history.replaceState({}, "", "/login");

    const timer = window.setTimeout(() => {
      setErrorMessage(message);
    }, 0);

    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  async function handleLogin(
    event: FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    const redirectPath = getSafeRedirectPath(
      new URLSearchParams(window.location.search).get("redirect")
    );

    setLoading(true);
    setErrorMessage("");

    const supabase =
      createClient();

    /* ---------------------------------------------------
       Sign in
    --------------------------------------------------- */

    const {
      data,
      error,
    } =
      await supabase.auth.signInWithPassword({
        email:
          email.trim(),

        password,
      });

    if (error) {
      setErrorMessage(
        error.message
      );

      setLoading(false);

      return;
    }

    if (!data.user) {
      setErrorMessage(
        "Login failed. User information was not returned."
      );

      setLoading(false);

      return;
    }

    /* ---------------------------------------------------
       Profile
    --------------------------------------------------- */

    const {
      data: profile,
      error:
        profileError,
    } =
      await supabase
        .from("profiles")
        .select(
          "role, username, is_frozen"
        )
        .eq(
          "id",
          data.user.id
        )
        .maybeSingle();

    if (profileError) {
      await supabase.auth.signOut();

      setErrorMessage(
        "Your account profile could not be loaded. Please contact support."
      );

      setLoading(false);

      return;
    }

    if (!profile) {
      await supabase.auth.signOut();

      setErrorMessage(
        "Your account profile could not be found."
      );

      setLoading(false);

      return;
    }

    /* ---------------------------------------------------
       Frozen student
    --------------------------------------------------- */

    if (
      profile.role ===
        "student" &&
      profile.is_frozen
    ) {
      await supabase.auth.signOut();

      setErrorMessage(
        "Your student account is currently frozen by an administrator. Please contact the administrator before trying again."
      );

      setLoading(false);

      return;
    }

    /* ---------------------------------------------------
       Role routing
    --------------------------------------------------- */

    if (
      profile.role ===
      "shopkeeper"
    ) {
      router.push(
        "/shopkeeper"
      );

      router.refresh();

      return;
    }

    if (
      profile.role ===
      "student"
    ) {
      router.push(
        redirectPath
      );

      router.refresh();

      return;
    }

    if (
      profile.role ===
      "admin"
    ) {
      router.push(
        "/admin"
      );

      router.refresh();

      return;
    }

    await supabase.auth.signOut();

    setErrorMessage(
      "Your account role is not configured correctly."
    );

    setLoading(false);
  }

  const search = useSyncExternalStore(
    () => () => {},
    () => window.location.search,
    () => ""
  );
  const redirectTarget = getSafeRedirectPath(
    new URLSearchParams(search).get("redirect")
  );
  const signupHref = `/signup?redirect=${encodeURIComponent(redirectTarget)}`;

  return (
    <main className="flex min-h-screen items-center justify-center bg-brand-cream px-5 py-12 text-brand-chocolate">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-2xl font-black tracking-tight text-brand-chocolate"
          >
            <span
              aria-hidden="true"
              className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-red text-sm font-black text-brand-yellow shadow-sm"
            >
              D
            </span>
            <span>
              DIU{" "}
              <span className="text-brand-red">
                Smart Cafe
              </span>
            </span>
          </Link>

          <p className="mt-2 text-sm text-brand-chocolate-soft">
            Secure account login
          </p>
        </div>

        <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-7 shadow-xl shadow-brand-chocolate/10 sm:p-9">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
              Welcome back
            </p>

            <h1 className="mt-2 text-3xl font-black text-brand-chocolate">
              Login to DIU Smart Cafe
            </h1>

            <p className="mt-3 text-sm leading-6 text-brand-chocolate-soft">
              Enter your email and password to continue.
            </p>
          </div>

          <form
            onSubmit={
              handleLogin
            }
            className="mt-8 space-y-5"
          >
            <div>
              <label
                htmlFor="email"
                className="mb-2 block text-sm font-bold text-brand-chocolate"
              >
                Email
              </label>

              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={
                  email
                }
                onChange={(
                  event
                ) => {
                  setEmail(
                    event.target
                      .value
                  );

                  setErrorMessage(
                    ""
                  );
                }}
                placeholder="your@email.com"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate caret-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <label
                  htmlFor="password"
                  className="block text-sm font-bold text-brand-chocolate"
                >
                  Password
                </label>
                <Link
                  href="/forgot-password"
                  className="text-xs font-bold text-brand-red transition hover:text-brand-red-dark"
                >
                  Forgot password?
                </Link>
              </div>

              <input
                id="password"
                type="password"
                required
                autoComplete="current-password"
                value={
                  password
                }
                onChange={(
                  event
                ) => {
                  setPassword(
                    event.target
                      .value
                  );

                  setErrorMessage(
                    ""
                  );
                }}
                placeholder="Enter your password"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate caret-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />
            </div>

            {errorMessage && (
              <div className="rounded-xl border border-brand-red/30 bg-red-50 p-4 text-sm leading-6 text-brand-red-dark">
                {errorMessage}
              </div>
            )}

            <button
              type="submit"
              disabled={
                loading
              }
              className="w-full rounded-xl bg-brand-red px-5 py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading
                ? "Signing in..."
                : "Login"}
            </button>
          </form>

          <div className="mt-6 text-center text-sm text-brand-chocolate-soft">
            Don&apos;t have a
            student account?{" "}
            <Link
              href={signupHref}
              className="font-bold text-brand-red transition hover:text-brand-red-dark"
            >
              Create one
            </Link>
          </div>

          <div className="mt-4 text-center">
            <Link
              href="/"
              className="text-xs font-semibold text-brand-chocolate-soft/80 transition hover:text-brand-chocolate"
            >
              ← Back to Home
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
