import Link from "next/link";

export default function ShopkeeperCTA() {
  return (
    <section className="mx-auto max-w-7xl px-5 py-14 sm:py-18 lg:px-8">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-brand-chocolate via-[#4a261b] to-[#632419] px-6 py-10 text-brand-cream shadow-xl sm:px-10 sm:py-12 lg:px-12">
        <div
          aria-hidden="true"
          className="absolute -right-20 -top-20 h-64 w-64 rounded-full bg-brand-yellow/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-brand-red/20 blur-3xl"
        />

        <div className="relative grid gap-8 lg:grid-cols-[1fr_auto] lg:items-center lg:gap-12">
          <div>
            <span className="inline-flex rounded-full bg-brand-yellow/20 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-yellow">
              For shopkeepers
            </span>

            <h2 className="mt-4 max-w-2xl text-3xl font-black tracking-tight text-white sm:text-4xl">
              Manage your cafe menu and orders from one place.
            </h2>

            <p className="mt-4 max-w-2xl text-sm leading-7 text-brand-cream/80 sm:text-base">
              Add food items, update prices, mark food as sold out and handle
              incoming student pre-orders smoothly from your cafe dashboard.
            </p>

            <div className="mt-6 flex flex-wrap gap-2.5 text-xs font-bold text-brand-cream/90">
              <span className="rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5">
                Menu management
              </span>
              <span className="rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5">
                Order management
              </span>
              <span className="rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5">
                Payment tracking
              </span>
            </div>
          </div>

          <div className="shrink-0">
            <Link
              href="/login"
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-yellow px-6 py-3.5 text-sm font-black text-brand-chocolate shadow-lg transition hover:bg-[#ffca45] sm:w-auto"
            >
              Shopkeeper Login
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
