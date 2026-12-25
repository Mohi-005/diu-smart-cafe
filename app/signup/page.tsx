"use client";

import Link from "next/link";
import { FormEvent, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]+$/;

function getSafeRedirectPath(value: string | null) {
  if (!value) {
    return "/student";
  }

  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/student";
  }

  return value;
}

export default function SignupPage() {
  const router = useRouter();

  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  async function handleSignup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const redirectPath = getSafeRedirectPath(
      new URLSearchParams(window.location.search).get("redirect")
    );

    setErrorMessage("");
    setSuccessMessage("");

    const supabase = createClient();

    const cleanName = fullName.trim();
    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phoneNumber.trim().replace(/[\s-]/g, "");

    if (!cleanName) {
      setErrorMessage("Please enter your full name.");
      return;
    }

    if (cleanUsername.length < 3 || cleanUsername.length > 30) {
      setErrorMessage("Username must contain 3 to 30 characters.");
      return;
    }

    if (!USERNAME_PATTERN.test(cleanUsername)) {
      setErrorMessage(
        "Username may contain only letters, numbers, dot, underscore and hyphen."
      );
      return;
    }

    if (!cleanEmail) {
      setErrorMessage("Please enter your email address.");
      return;
    }

    if (!/^01[3-9]\d{8}$/.test(cleanPhone)) {
      setErrorMessage(
        "Please enter a valid Bangladesh mobile number, e.g. 01712345678."
      );
      return;
    }

    if (password.length < 6) {
      setErrorMessage("Password must be at least 6 characters.");
      return;
    }

    if (password !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setLoading(true);

    const {
      data: usernameAvailable,
      error: usernameCheckError,
    } = await supabase.rpc("check_username_available", {
      p_username: cleanUsername,
    });

    if (usernameCheckError) {
      setErrorMessage(
        "We could not validate the username right now. Please try again."
      );
      setLoading(false);
      return;
    }

    if (!usernameAvailable) {
      setErrorMessage(
        "This username is already taken. Please choose another one."
      );
      setLoading(false);
      return;
    }

    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: {
          full_name: cleanName,
          username: cleanUsername,
          phone_number: cleanPhone,
          role: "student",
        },
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(redirectPath)}`,
      },
    });

    if (error) {
      const message = error.message.toLowerCase();

      if (
        message.includes("username") &&
        message.includes("unique")
      ) {
        setErrorMessage(
          "This username is already taken. Please choose another one."
        );
      } else {
        setErrorMessage(error.message);
      }

      setLoading(false);
      return;
    }

    if (data.session) {
      router.push(redirectPath);
      router.refresh();
      return;
    }

    setSuccessMessage(
      "Account created successfully. Please check your email and confirm your account before logging in."
    );

    setFullName("");
    setUsername("");
    setEmail("");
    setPhoneNumber("");
    setPassword("");
    setConfirmPassword("");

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
  const loginHref = `/login?redirect=${encodeURIComponent(redirectTarget)}`;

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
              DIU <span className="text-brand-red">Smart Cafe</span>
            </span>
          </Link>

          <p className="mt-2 text-sm text-brand-chocolate-soft">
            Student account registration
          </p>
        </div>

        <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-7 shadow-xl shadow-brand-chocolate/10 sm:p-9">
          <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
            Create account
          </p>

          <h1 className="mt-2 text-3xl font-black text-brand-chocolate">
            Join DIU Smart Cafe
          </h1>

          <p className="mt-3 text-sm leading-6 text-brand-chocolate-soft">
            Create your student account to place food pre-orders.
          </p>

          <form onSubmit={handleSignup} className="mt-8 space-y-5">
            <div>
              <label
                htmlFor="fullName"
                className="mb-2 block text-sm font-bold text-brand-chocolate"
              >
                Full Name
              </label>

              <input
                id="fullName"
                type="text"
                required
                autoComplete="name"
                value={fullName}
                onChange={(event) => {
                  setFullName(event.target.value);
                  setErrorMessage("");
                }}
                placeholder="Your full name"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />
            </div>

            <div>
              <label
                htmlFor="username"
                className="mb-2 block text-sm font-bold text-brand-chocolate"
              >
                Username
              </label>

              <input
                id="username"
                type="text"
                required
                autoComplete="username"
                minLength={3}
                maxLength={30}
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value.replace(/\s/g, ""));
                  setErrorMessage("");
                }}
                placeholder="e.g. mohidul_123"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />

              <p className="mt-2 text-xs text-slate-400">
                3–30 characters: letters, numbers, dot, underscore and hyphen.
              </p>
            </div>

            <div>
              <label
                htmlFor="phoneNumber"
                className="mb-2 block text-sm font-bold text-brand-chocolate"
              >
                Phone Number
              </label>

              <input
                id="phoneNumber"
                type="tel"
                required
                autoComplete="tel"
                inputMode="numeric"
                maxLength={11}
                value={phoneNumber}
                onChange={(event) => {
                  setPhoneNumber(
                    event.target.value.replace(/[^0-9]/g, "")
                  );
                  setErrorMessage("");
                }}
                placeholder="01712345678"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />

              <p className="mt-2 text-xs text-slate-400">
                Your phone number is saved with your student profile and order.
              </p>
            </div>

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
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setErrorMessage("");
                }}
                placeholder="your@email.com"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="mb-2 block text-sm font-bold text-brand-chocolate"
              >
                Password
              </label>

              <input
                id="password"
                type="password"
                required
                autoComplete="new-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setErrorMessage("");
                }}
                placeholder="At least 6 characters"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />
            </div>

            <div>
              <label
                htmlFor="confirmPassword"
                className="mb-2 block text-sm font-bold text-brand-chocolate"
              >
                Confirm Password
              </label>

              <input
                id="confirmPassword"
                type="password"
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  setErrorMessage("");
                }}
                placeholder="Re-enter your password"
                className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
              />
            </div>

            {errorMessage && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
                {errorMessage}
              </div>
            )}

            {successMessage && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">
                {successMessage}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-brand-red px-5 py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? "Creating account..." : "Create Account"}
            </button>
          </form>

          <div className="mt-7 border-t border-brand-cream-deep pt-6 text-center">
            <p className="text-sm text-brand-chocolate-soft">
              Already have an account?{" "}
              <Link
                href={loginHref}
                className="font-bold text-brand-red hover:text-brand-red-dark"
              >
                Login
              </Link>
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}