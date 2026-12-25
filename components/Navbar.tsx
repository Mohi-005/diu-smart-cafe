import Link from "next/link";
import CartButton from "@/components/student/CartButton";

type NavbarProps = {
  variant?: "default" | "hero";
};

export default function Navbar({ variant = "default" }: NavbarProps) {
  const isHero = variant === "hero";

  return (
    <header
      className={
        isHero
          ? "sticky top-0 z-50 border-b border-white/15 bg-[#B93622]/95 text-[#FFF8ED] backdrop-blur"
          : "sticky top-0 z-50 border-b border-brand-cream-deep bg-brand-cream/95 backdrop-blur"
      }
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-1.5 px-2.5 py-2.5 sm:gap-4 sm:px-5 sm:py-3.5 lg:px-8">
        {/* Brand */}
        <Link
          href="/"
          className="group min-w-0 shrink-0"
          aria-label="DIU Smart Cafe Home"
        >
          <div
            className={`flex items-center gap-1.5 text-[13px] font-black tracking-tight sm:gap-2 sm:text-xl ${
              isHero ? "text-[#FFF8ED]" : "text-brand-chocolate"
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[11px] font-black shadow-sm sm:h-8 sm:w-8 sm:rounded-xl sm:text-sm ${
                isHero
                  ? "bg-[#FFD34D] text-brand-chocolate"
                  : "bg-brand-red text-brand-yellow"
              }`}
            >
              D
            </span>
            <span className="whitespace-nowrap">
              DIU{" "}
              <span
                className={
                  isHero
                    ? "text-[#FFD34D] transition group-hover:text-white"
                    : "text-brand-red transition group-hover:text-brand-red-dark"
                }
              >
                Smart Cafe
              </span>
            </span>
          </div>

          <p
            className={`hidden text-[11px] font-medium sm:block ${
              isHero ? "text-[#FFF8ED]/80" : "text-brand-chocolate-soft"
            }`}
          >
            Hot food ordering for DIU students
          </p>
        </Link>

        {/* Desktop Navigation */}
        <nav
          aria-label="Primary"
          className="hidden items-center gap-5 text-sm font-bold lg:flex xl:gap-7"
        >
          {[
            ["/", "Home"],
            ["/cafes", "Cafes"],
            ["/menu", "Menu"],
            ["/#categories", "Categories"],
            ["/#how-it-works", "How it works"],
          ].map(([href, label]) => (
            <Link
              key={href}
              href={href}
              className={
                isHero
                  ? "text-[#FFF8ED]/90 transition hover:text-[#FFD34D]"
                  : "text-brand-chocolate-soft transition hover:text-brand-red"
              }
            >
              {label}
            </Link>
          ))}
        </nav>

        {/* Actions (Cart, Login & Register all visible on mobile and desktop) */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2.5">
          <CartButton />

          <Link
            href="/login"
            className={
              isHero
                ? "inline-flex shrink-0 items-center whitespace-nowrap rounded-lg border border-white/35 bg-white/10 px-2 py-1.5 text-[11px] font-bold text-[#FFF8ED] transition hover:border-[#FFD34D] hover:text-[#FFD34D] sm:rounded-xl sm:px-3.5 sm:py-2 sm:text-sm"
                : "inline-flex shrink-0 items-center whitespace-nowrap rounded-lg border border-brand-chocolate/20 bg-white px-2 py-1.5 text-[11px] font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep sm:rounded-xl sm:px-3.5 sm:py-2 sm:text-sm"
            }
          >
            Login
          </Link>

          <Link
            href="/signup"
            className={
              isHero
                ? "inline-flex shrink-0 items-center whitespace-nowrap rounded-lg bg-[#FFD34D] px-2.5 py-1.5 text-[11px] font-extrabold text-brand-chocolate shadow-sm transition hover:bg-[#ffe07a] sm:rounded-xl sm:px-5 sm:py-2 sm:text-sm"
                : "inline-flex shrink-0 items-center whitespace-nowrap rounded-lg bg-brand-red px-2.5 py-1.5 text-[11px] font-bold text-white shadow-sm transition hover:bg-brand-red-dark sm:rounded-xl sm:px-5 sm:py-2 sm:text-sm"
            }
          >
            Register
          </Link>
        </div>
      </div>
    </header>
  );
}
