import Link from "next/link";
import { DEFAULT_GLOBAL_FOOD_CATEGORIES } from "@/lib/categories";

export default function Footer() {
  return (
    <footer className="border-t border-brand-chocolate/20 bg-brand-chocolate text-brand-cream/80">
      <div className="mx-auto max-w-7xl px-5 py-12 lg:px-8">
        <div className="grid gap-10 md:grid-cols-[1.3fr_1fr_1fr]">
          {/* Brand */}
          <div className="max-w-md">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-xl font-black tracking-tight text-white transition hover:text-brand-yellow"
            >
              <span
                aria-hidden="true"
                className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-red text-sm font-black text-brand-yellow"
              >
                D
              </span>
              <span>
                DIU <span className="text-brand-yellow">Smart Cafe</span>
              </span>
            </Link>

            <p className="mt-3 text-sm leading-6 text-brand-cream/75">
              Hot food. Zero queue. Browse real menus from DIU cafes, add your
              favourites to the cart, and pre-order ahead of your break.
            </p>
          </div>

          {/* Navigation */}
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-yellow">
              Explore
            </p>
            <ul className="mt-3 space-y-2.5 text-sm font-semibold">
              <li>
                <Link href="/" className="transition hover:text-white">
                  Home
                </Link>
              </li>
              <li>
                <Link href="/cafes" className="transition hover:text-white">
                  Cafes
                </Link>
              </li>
              <li>
                <Link href="/menu" className="transition hover:text-white">
                  Menu
                </Link>
              </li>
              <li>
                <Link href="/cart" className="transition hover:text-white">
                  Cart
                </Link>
              </li>
              <li>
                <Link href="/login" className="transition hover:text-white">
                  Login / Register
                </Link>
              </li>
            </ul>
          </div>

          {/* Categories */}
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-yellow">
              Categories
            </p>
            <ul className="mt-3 space-y-2.5 text-sm font-semibold">
              {DEFAULT_GLOBAL_FOOD_CATEGORIES.map((category) => (
                <li key={category.slug}>
                  <Link
                    href={`/menu?category=${encodeURIComponent(category.slug)}`}
                    className="transition hover:text-white"
                  >
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-2 border-t border-white/10 pt-6 text-xs text-brand-cream/60 sm:flex-row sm:items-center sm:justify-between">
          <p>© 2026 DIU Smart Cafe. All rights reserved.</p>
          <p>
            Built for smarter campus food ordering at Daffodil International
            University.
          </p>
        </div>
      </div>
    </footer>
  );
}
