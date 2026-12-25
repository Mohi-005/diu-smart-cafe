"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import CartButton from "./CartButton";

type StudentRole = "student" | "shopkeeper" | "admin";

type StudentHeaderProps = {
  username?: string | null;
  fullName?: string | null;
  email?: string | null;
  role?: StudentRole | null;
};

type NavItem = {
  href: string;
  label: string;
};

export default function StudentHeader({
  username,
  fullName,
  email,
  role = null,
}: StudentHeaderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  const displayName =
    fullName?.trim() ||
    username?.trim() ||
    email?.split("@")[0] ||
    "Student";

  const shortHandle =
    username?.trim() ||
    fullName?.trim() ||
    email?.split("@")[0] ||
    "Student";

  const isAuthenticated = Boolean(email);
  const isStudent = role === "student";

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setMenuOpen(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  async function handleLogout() {
    setMenuOpen(false);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  const navItems: NavItem[] = [
    { href: "/", label: "Home" },
    { href: "/cafes", label: "Cafes" },
    { href: "/menu", label: "Menu" },
    ...(isAuthenticated && isStudent
      ? [
          { href: "/student", label: "Dashboard" },
          { href: "/student/favorites", label: "Favorites" },
          { href: "/student/orders", label: "Order History" },
          { href: "/student/account", label: "My Account" },
        ]
      : []),
  ];

  function isActivePath(href: string): boolean {
    if (href === "/") return pathname === "/";
    if (href === "/student") return pathname === "/student";
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  return (
    <header className="sticky top-0 z-50 border-b border-brand-cream-deep bg-brand-cream/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-1.5 px-2.5 py-2.5 sm:gap-4 sm:px-5 sm:py-3.5 lg:px-8">
        {/* Brand */}
        <Link
          href="/"
          className="group min-w-0 shrink-0"
          aria-label="DIU Smart Cafe Home"
        >
          <p className="flex items-center gap-1 text-[13px] font-black tracking-tight text-brand-chocolate sm:gap-2 sm:text-xl">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brand-red text-[11px] font-black text-brand-yellow shadow-sm sm:h-8 sm:w-8 sm:rounded-xl sm:text-sm"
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

        {/* Desktop Nav */}
        <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
          {navItems.map((item) => {
            const active = isActivePath(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-xl px-3.5 py-2 text-sm font-bold transition ${
                  active
                    ? "bg-brand-cream-deep text-brand-red"
                    : "text-brand-chocolate-soft hover:bg-brand-cream-deep/70 hover:text-brand-chocolate"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <CartButton />

          {isAuthenticated ? (
            <>
              <div className="hidden text-right xl:block">
                <p className="max-w-44 truncate text-xs font-bold text-brand-chocolate">
                  {displayName}
                </p>
                <p className="max-w-44 truncate text-[11px] text-brand-chocolate-soft">
                  @{shortHandle}
                </p>
              </div>

              <button
                type="button"
                onClick={handleLogout}
                className="hidden rounded-xl border border-brand-chocolate/20 bg-white px-3.5 py-2 text-xs font-bold text-brand-chocolate transition hover:border-brand-red hover:text-brand-red sm:inline-flex"
              >
                Logout
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-lg border border-brand-chocolate/20 bg-white px-2 py-1.5 text-[11px] font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep sm:rounded-xl sm:px-3.5 sm:py-2 sm:text-sm"
              >
                Login
              </Link>

              <Link
                href="/signup"
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-lg bg-brand-red px-2 py-1.5 text-[11px] font-bold text-white shadow-sm transition hover:bg-brand-red-dark sm:rounded-xl sm:px-4 sm:py-2 sm:text-sm"
              >
                Register
              </Link>
            </>
          )}

          {/* Mobile / Tablet Menu Button */}
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            aria-controls="student-mobile-nav"
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-brand-chocolate/20 bg-white text-brand-chocolate transition hover:bg-brand-cream-deep sm:h-10 sm:w-10 sm:rounded-xl lg:hidden"
          >
            {menuOpen ? (
              <svg
                aria-hidden="true"
                className="h-4 w-4 sm:h-5 sm:w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            ) : (
              <svg
                aria-hidden="true"
                className="h-4 w-4 sm:h-5 sm:w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
              >
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Mobile / Tablet Navigation Drawer */}
      {menuOpen && (
        <nav
          id="student-mobile-nav"
          aria-label="Mobile navigation"
          className="border-t border-brand-cream-deep bg-white px-4 pb-4 pt-3 shadow-lg lg:hidden"
        >
          <div className="mx-auto max-w-7xl space-y-1.5">
            {navItems.map((item) => {
              const active = isActivePath(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMenuOpen(false)}
                  className={`flex min-h-11 items-center justify-between rounded-xl px-4 py-2.5 text-sm font-bold transition ${
                    active
                      ? "bg-brand-cream-deep text-brand-red"
                      : "text-brand-chocolate hover:bg-brand-cream"
                  }`}
                >
                  <span>{item.label}</span>
                  <span aria-hidden="true" className="text-xs opacity-60">
                    →
                  </span>
                </Link>
              );
            })}

            {isAuthenticated && isStudent && (
              <Link
                href="/cart"
                onClick={() => setMenuOpen(false)}
                className={`flex min-h-11 items-center justify-between rounded-xl px-4 py-2.5 text-sm font-bold transition ${
                  isActivePath("/cart")
                    ? "bg-brand-cream-deep text-brand-red"
                    : "text-brand-chocolate hover:bg-brand-cream"
                }`}
              >
                <span>My Cart</span>
                <span aria-hidden="true" className="text-xs opacity-60">
                  →
                </span>
              </Link>
            )}

            {isAuthenticated ? (
              <div className="mt-3 border-t border-brand-cream-deep pt-3">
                <div className="px-4 pb-2">
                  <p className="text-sm font-extrabold text-brand-chocolate">
                    {displayName}
                  </p>
                  {email && (
                    <p className="truncate text-xs text-brand-chocolate-soft">
                      {email}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex min-h-11 w-full items-center justify-center rounded-xl border border-brand-red/30 bg-red-50 px-4 py-2.5 text-sm font-bold text-brand-red transition hover:bg-brand-red hover:text-white"
                >
                  Logout
                </button>
              </div>
            ) : null}
          </div>
        </nav>
      )}
    </header>
  );
}
