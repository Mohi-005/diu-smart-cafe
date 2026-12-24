"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import CartButton from "./CartButton";

type StudentRole = "student" | "shopkeeper" | "admin";

type StudentHeaderProps = {
  username?: string | null;
  fullName?: string | null;
  email?: string | null;
  role?: StudentRole | null;
};

export default function StudentHeader({
  username,
  fullName,
  email,
  role = null,
}: StudentHeaderProps) {
  const router = useRouter();

  const displayName =
    username?.trim() ||
    fullName?.trim() ||
    email?.split("@")[0] ||
    "Student";

  async function handleLogout() {
    const supabase = createClient();

    await supabase.auth.signOut();

    router.push("/login");
    router.refresh();
  }

  const isStudent = role === "student";

  return (
    <header className="sticky top-0 z-50 border-b border-brand-cream-deep bg-brand-cream/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3.5 py-3 sm:gap-4 sm:px-5 sm:py-3.5 lg:px-8">
        <Link href="/" className="group min-w-0 shrink-0">
          <p className="flex items-center gap-1.5 text-lg font-black tracking-tight text-brand-chocolate sm:gap-2 sm:text-xl">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-red text-xs font-black text-brand-yellow shadow-sm sm:h-8 sm:w-8 sm:rounded-xl sm:text-sm"
            >
              D
            </span>
            <span className="whitespace-nowrap">
              DIU{" "}
              <span className="text-brand-red transition group-hover:text-brand-red-dark">
                Smart Cafe
              </span>
            </span>
          </p>

          <p className="hidden text-[11px] font-medium text-brand-chocolate-soft sm:block">
            Hot food ordering for DIU students
          </p>
        </Link>

        <nav className="hidden items-center gap-6 md:flex">
          <Link
            href="/"
            className="text-sm font-bold text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Home
          </Link>

          <Link
            href="/cafes"
            className="text-sm font-bold text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Cafes
          </Link>

          <Link
            href="/menu"
            className="text-sm font-bold text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Menu
          </Link>

          {email && isStudent && (
            <Link
              href="/student"
              className="text-sm font-bold text-brand-chocolate-soft transition hover:text-brand-red"
            >
              My Account
            </Link>
          )}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <CartButton />

          {email ? (
            <>
              <div className="hidden text-right lg:block">
                <p className="text-xs font-bold text-brand-chocolate">
                  @{displayName}
                </p>

                <p className="max-w-52 truncate text-[11px] text-brand-chocolate-soft">
                  {email}
                </p>
              </div>

              <button
                type="button"
                onClick={handleLogout}
                className="rounded-xl border border-brand-chocolate/20 bg-white px-3 py-2 text-xs font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
              >
                Logout
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="hidden rounded-xl border border-brand-chocolate/20 bg-white px-4 py-2 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep sm:block"
              >
                Login
              </Link>

              <Link
                href="/signup"
                className="rounded-xl bg-brand-red px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-brand-red-dark sm:px-4 sm:text-sm"
              >
                Register
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
