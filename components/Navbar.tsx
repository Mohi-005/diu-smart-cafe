import Link from "next/link";
import CartButton from "@/components/student/CartButton";

export default function Navbar() {
  return (
    <header className="sticky top-0 z-50 border-b border-brand-cream-deep bg-brand-cream/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3.5 py-3 sm:gap-4 sm:px-5 sm:py-3.5 lg:px-8">
        {/* Brand */}
        <Link
          href="/"
          className="group min-w-0 shrink-0"
          aria-label="DIU Smart Cafe Home"
        >
          <div className="flex items-center gap-1.5 text-lg font-black tracking-tight text-brand-chocolate sm:gap-2 sm:text-xl">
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
          </div>

          <p className="hidden text-[11px] font-medium text-brand-chocolate-soft sm:block">
            Hot food ordering for DIU students
          </p>
        </Link>

        {/* Desktop Navigation */}
        <nav
          aria-label="Primary"
          className="hidden items-center gap-7 text-sm font-bold md:flex"
        >
          <Link
            href="/"
            className="text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Home
          </Link>

          <Link
            href="/cafes"
            className="text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Cafes
          </Link>

          <Link
            href="/menu"
            className="text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Menu
          </Link>

          <Link
            href="/#categories"
            className="text-brand-chocolate-soft transition hover:text-brand-red"
          >
            Categories
          </Link>

          <Link
            href="/#how-it-works"
            className="text-brand-chocolate-soft transition hover:text-brand-red"
          >
            How it works
          </Link>
        </nav>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <CartButton />

          <Link
            href="/login"
            className="hidden rounded-xl border border-brand-chocolate/20 bg-white px-3.5 py-2 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep sm:inline-flex"
          >
            Login
          </Link>

          <Link
            href="/signup"
            className="rounded-xl bg-brand-red px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-brand-red-dark sm:px-5 sm:text-sm"
          >
            Register
          </Link>
        </div>
      </div>
    </header>
  );
}
