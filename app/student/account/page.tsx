"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import StudentHeader from "@/components/student/StudentHeader";

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]+$/;
const BD_PHONE_PATTERN = /^01[3-9]\d{8}$/;

type ProfileRecord = {
  role: string;
  full_name: string | null;
  username: string | null;
  phone_number: string | null;
  is_frozen: boolean;
};

export default function StudentAccountPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [savedProfile, setSavedProfile] = useState<ProfileRecord | null>(null);

  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");

  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        router.replace("/login?redirect=/student/account");
        return;
      }

      setUserId(user.id);
      setEmail(user.email ?? "");

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role, full_name, username, phone_number, is_frozen")
        .eq("id", user.id)
        .maybeSingle();

      if (profileError || !profile) {
        setErrorMessage("Could not load your account profile right now.");
        return;
      }

      if (profile.role === "shopkeeper") {
        router.replace("/shopkeeper");
        return;
      }

      if (profile.role === "admin") {
        router.replace("/admin");
        return;
      }

      if (profile.role !== "student" || profile.is_frozen === true) {
        router.replace("/login");
        return;
      }

      const typed = profile as ProfileRecord;
      setSavedProfile(typed);
      setFullName(typed.full_name ?? "");
      setUsername(typed.username ?? "");
      setPhoneNumber(typed.phone_number ?? "");
    } finally {
      setLoading(false);
    }
  }, [router, supabase]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAccount();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAccount]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!userId || !savedProfile || saving) return;

    setErrorMessage("");
    setSuccessMessage("");

    const cleanName = fullName.trim();
    const cleanUsername = username.trim();
    const cleanPhone = phoneNumber.trim().replace(/[\s-]/g, "");

    if (!cleanName) {
      setErrorMessage("Full name is required.");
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

    if (!BD_PHONE_PATTERN.test(cleanPhone)) {
      setErrorMessage(
        "Please enter a valid Bangladesh mobile number, e.g. 01712345678."
      );
      return;
    }

    setSaving(true);

    try {
      const previousUsername = (savedProfile.username ?? "").trim().toLowerCase();
      const usernameChanged = cleanUsername.toLowerCase() !== previousUsername;

      if (usernameChanged) {
        const { data: available, error: availError } = await supabase.rpc(
          "check_username_available",
          { p_username: cleanUsername }
        );

        if (availError) {
          setErrorMessage(
            "Unable to verify username availability right now. Please try again."
          );
          return;
        }

        if (!available) {
          setErrorMessage(
            "This username is already taken. Please choose another one."
          );
          return;
        }
      }

      // Strictly update ONLY student-editable profile fields (never id, role, or is_frozen)
      const { error: updateError } = await supabase
        .from("profiles")
        .update({
          full_name: cleanName,
          username: cleanUsername,
          phone_number: cleanPhone,
        })
        .eq("id", userId);

      if (updateError) {
        const msg = updateError.message.toLowerCase();
        if (msg.includes("username") && msg.includes("unique")) {
          setErrorMessage(
            "This username is already taken. Please choose another one."
          );
        } else {
          setErrorMessage(updateError.message);
        }
        return;
      }

      setSavedProfile({
        ...savedProfile,
        full_name: cleanName,
        username: cleanUsername,
        phone_number: cleanPhone,
      });
      setFullName(cleanName);
      setUsername(cleanUsername);
      setPhoneNumber(cleanPhone);
      setSuccessMessage("Your profile details have been updated.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader
        username={savedProfile?.username}
        fullName={savedProfile?.full_name}
        email={email}
        role="student"
      />

      {/* Warm V3 Header Banner */}
      <section className="border-b border-brand-red-dark/20 bg-[#B93622] text-[#FFF8ED]">
        <div className="mx-auto flex max-w-5xl flex-col gap-5 px-5 py-8 sm:py-10 lg:flex-row lg:items-end lg:justify-between lg:px-8">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-[#FFF8ED]">
              <span className="h-2 w-2 rounded-full bg-brand-yellow" />
              Account Center
            </span>
            <h1 className="mt-3 text-3xl font-black tracking-tight text-white sm:text-4xl">
              My Account
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-[#FFF8ED]/85 sm:text-base">
              Manage your student profile details and account security.
            </p>
          </div>

          <Link
            href="/student"
            className="inline-flex min-h-11 w-fit items-center justify-center rounded-xl border border-white/30 bg-white/10 px-5 py-2.5 text-sm font-bold text-white transition hover:border-brand-yellow hover:bg-white/20"
          >
            ← Back to Dashboard
          </Link>
        </div>
      </section>

      <div className="mx-auto max-w-5xl px-5 py-8 sm:py-10 lg:px-8">
        {loading ? (
          <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-brand-cream-deep border-t-brand-red" />
            <p className="mt-4 text-sm font-bold text-brand-chocolate-soft">
              Loading your account...
            </p>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
            {/* Profile Details Form */}
            <section className="rounded-3xl border border-brand-chocolate/10 bg-white p-6 shadow-sm sm:p-8">
              <div>
                <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
                  Profile Information
                </p>
                <h2 className="mt-1 text-2xl font-black text-brand-chocolate">
                  Personal Details
                </h2>
                <p className="mt-1 text-sm text-brand-chocolate-soft">
                  Keep your name, username, and Bangladesh mobile number up to
                  date.
                </p>
              </div>

              <form onSubmit={handleSave} className="mt-6 space-y-5">
                <div>
                  <label
                    htmlFor="account-email"
                    className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft"
                  >
                    Email Address (Read-only)
                  </label>
                  <input
                    id="account-email"
                    type="email"
                    value={email}
                    readOnly
                    disabled
                    className="w-full cursor-not-allowed rounded-xl border border-brand-cream-deep bg-brand-cream px-4 py-3 text-sm font-semibold text-brand-chocolate-soft"
                  />
                </div>

                <div>
                  <label
                    htmlFor="account-full-name"
                    className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft"
                  >
                    Full Name
                  </label>
                  <input
                    id="account-full-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      setErrorMessage("");
                      setSuccessMessage("");
                    }}
                    placeholder="Your full name"
                    className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
                  />
                </div>

                <div>
                  <label
                    htmlFor="account-username"
                    className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft"
                  >
                    Username
                  </label>
                  <input
                    id="account-username"
                    type="text"
                    required
                    minLength={3}
                    maxLength={30}
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value.replace(/\s/g, ""));
                      setErrorMessage("");
                      setSuccessMessage("");
                    }}
                    placeholder="e.g. mohidul_123"
                    className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
                  />
                  <p className="mt-1.5 text-xs text-brand-chocolate-soft/80">
                    3–30 characters: letters, numbers, dot, underscore and
                    hyphen. Checked case-insensitively.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="account-phone"
                    className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft"
                  >
                    Phone Number
                  </label>
                  <input
                    id="account-phone"
                    type="tel"
                    required
                    inputMode="numeric"
                    maxLength={11}
                    value={phoneNumber}
                    onChange={(e) => {
                      setPhoneNumber(e.target.value.replace(/[^0-9]/g, ""));
                      setErrorMessage("");
                      setSuccessMessage("");
                    }}
                    placeholder="01712345678"
                    className="w-full rounded-xl border border-brand-chocolate/20 bg-white px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:ring-4 focus:ring-brand-yellow/25"
                  />
                  <p className="mt-1.5 text-xs text-brand-chocolate-soft/80">
                    Valid 11-digit Bangladesh mobile number (e.g. 01712345678).
                  </p>
                </div>

                {errorMessage && (
                  <div
                    role="alert"
                    className="rounded-xl border border-brand-red/30 bg-red-50 px-4 py-3 text-sm font-semibold text-brand-red-dark"
                  >
                    {errorMessage}
                  </div>
                )}

                {successMessage && (
                  <div
                    role="status"
                    className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"
                  >
                    {successMessage}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-brand-red px-6 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                >
                  {saving ? "Saving changes..." : "Save Profile"}
                </button>
              </form>
            </section>

            {/* Right Column: Security & Quick Links */}
            <div className="space-y-6">
              <section className="rounded-3xl border border-brand-yellow/70 bg-brand-cream-deep/65 p-6 shadow-sm">
                <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
                  Account Security
                </p>
                <h2 className="mt-1 text-xl font-black text-brand-chocolate">
                  Password &amp; Recovery
                </h2>
                <p className="mt-2 text-sm leading-6 text-brand-chocolate-soft">
                  To change or reset your password safely, request a verified
                  recovery link sent to your email address.
                </p>
                <Link
                  href="/forgot-password"
                  className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-chocolate px-5 py-2.5 text-sm font-bold text-brand-cream transition hover:bg-brand-red"
                >
                  Reset / Change Password →
                </Link>
              </section>

              <section className="rounded-3xl border border-brand-chocolate/10 bg-white p-6 shadow-sm">
                <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
                  Shortcuts
                </p>
                <div className="mt-4 space-y-2.5">
                  {[
                    ["/student", "Dashboard"],
                    ["/student/orders", "Order History"],
                    ["/student/favorites", "My Favorites"],
                    ["/cart", "My Cart"],
                  ].map(([href, label]) => (
                    <Link
                      key={href}
                      href={href}
                      className="flex min-h-11 items-center justify-between rounded-xl border border-brand-cream-deep bg-brand-cream/60 px-4 py-2.5 text-sm font-bold text-brand-chocolate transition hover:border-brand-red hover:text-brand-red"
                    >
                      <span>{label}</span>
                      <span aria-hidden="true">→</span>
                    </Link>
                  ))}
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
