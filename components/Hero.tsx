"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import FavoriteFoodButton from "@/components/student/FavoriteFoodButton";

type Recommendation = {
  id: string;
  name: string;
  price: number;
  cafeId: string;
  cafeName: string;
  imageUrl?: string | null;
  available?: boolean;
};

type RecommendationRow = {
  food_id: string;
  food_name: string;
  food_price: number;
  food_image_url: string | null;
  food_is_available: boolean;
  cafe_id: string;
  cafe_name: string;
};

type HeroProps = {
  recommendation?: Recommendation | null;
  recommendationEnabled?: boolean;
};

const supabase = createClient();

function isRecommendationWindowOpen() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date());

  const hour = Number(
    parts.find((part) => part.type === "hour")?.value ?? "0"
  );

  return hour >= 6 && hour < 24;
}

function mapRecommendation(
  row: RecommendationRow | null
): Recommendation | null {
  if (!row) {
    return null;
  }

  return {
    id: row.food_id,
    name: row.food_name,
    price: Number(row.food_price),
    imageUrl: row.food_image_url,
    cafeId: row.cafe_id,
    cafeName: row.cafe_name,
    available: row.food_is_available,
  };
}

function getRecommendationRow(data: unknown) {
  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }

  return (data[0] ?? null) as RecommendationRow | null;
}

export default function Hero({
  recommendation = null,
  recommendationEnabled = true,
}: HeroProps) {
  const [showRecommendation, setShowRecommendation] = useState(
    recommendationEnabled && isRecommendationWindowOpen()
  );

  const [liveRecommendation, setLiveRecommendation] =
    useState<Recommendation | null>(recommendation);

  useEffect(() => {
    let cancelled = false;

    async function syncRecommendation() {
      const currentWindowState = isRecommendationWindowOpen();

      if (cancelled) {
        return;
      }

      setShowRecommendation(currentWindowState);

      if (!currentWindowState) {
        setLiveRecommendation(null);
      } else {
        const { data, error } = await supabase.rpc(
          "get_today_recommendation"
        );

        if (!cancelled && !error) {
          const row = getRecommendationRow(data);
          setLiveRecommendation(mapRecommendation(row));
        }
      }
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void syncRecommendation();
      }
    }, 60_000);

    const visibilityHandler = () => {
      if (document.visibilityState === "visible") {
        void syncRecommendation();
      }
    };

    document.addEventListener("visibilitychange", visibilityHandler);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibilityHandler);
    };
  }, [recommendationEnabled]);

  const activeRecommendation = showRecommendation ? liveRecommendation : null;

  const recommendationHref = activeRecommendation
    ? `/menu?cafe=${encodeURIComponent(
        activeRecommendation.cafeId
      )}&item=${encodeURIComponent(activeRecommendation.id)}`
    : "/menu";

  return (
    <section className="relative overflow-hidden bg-[#B93622] text-[#FFF8ED]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-[#FFD34D]/15 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 -left-20 h-72 w-72 rounded-full bg-black/15 blur-3xl"
      />

      <div className="relative mx-auto grid max-w-7xl grid-cols-[minmax(0,1.06fr)_minmax(0,0.94fr)] items-center gap-x-3 gap-y-5 px-4 py-8 sm:gap-x-6 sm:px-5 sm:py-12 lg:grid-cols-[1.12fr_0.88fr] lg:grid-rows-[auto_auto] lg:gap-x-14 lg:gap-y-0 lg:px-8 lg:py-20">
        {/* Top-Left: Badge + Main Heading */}
        <div className="flex min-w-0 flex-col justify-center lg:col-start-1 lg:row-start-1 lg:self-end">
          <span className="mb-3 inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-2.5 py-1 text-[8.5px] font-extrabold uppercase leading-tight tracking-wide text-[#FFF8ED] shadow-sm sm:mb-5 sm:gap-2 sm:px-4 sm:py-1.5 sm:text-xs sm:tracking-wider">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#FFD34D] sm:h-2 sm:w-2" />
            <span>Smarter food ordering at DIU</span>
          </span>

          <h1 className="max-w-2xl text-[1.95rem] font-black leading-[1.03] tracking-tight text-[#FFF8ED] sm:text-5xl lg:text-7xl">
            Hot food.
            <span className="mt-1 block text-[#FFD34D]">Zero queue.</span>
          </h1>
        </div>

        {/* Top-Right (mobile) / Full Right Column (desktop): Today's Recommendation Card */}
        <div className="relative flex min-w-0 items-center justify-center lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <div className="group relative block w-full max-w-md rounded-2xl border border-brand-chocolate/10 bg-white p-2 shadow-2xl shadow-brand-chocolate/15 transition duration-200 hover:-translate-y-1 hover:border-brand-yellow sm:rounded-3xl sm:p-4 lg:p-5">
            <div className="overflow-hidden rounded-xl bg-gradient-to-br from-brand-chocolate via-[#52291c] to-brand-red p-2.5 text-brand-cream sm:rounded-2xl sm:p-5 lg:p-7">
              <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <p className="min-w-0 text-[9px] font-bold uppercase leading-tight tracking-wide text-brand-yellow sm:text-xs sm:tracking-wider">
                  Today&apos;s Recommendation
                </p>

                <span className="shrink-0 rounded-full bg-white/15 px-2 py-0.5 text-[9px] font-bold text-brand-cream sm:px-3 sm:py-1 sm:text-[11px]">
                  {showRecommendation ? "Live" : "Waiting"}
                </span>
              </div>

              <div className="relative mt-2.5 aspect-[16/10] w-full overflow-hidden rounded-xl border border-white/15 bg-brand-cream/10 sm:mt-4 sm:rounded-2xl lg:mt-6">
                <Link
                  href={recommendationHref}
                  aria-label={
                    activeRecommendation
                      ? `Open ${activeRecommendation.name} in the menu`
                      : showRecommendation
                        ? "Browse today's live menu"
                        : "Today's recommendation starts at 6:00 AM"
                  }
                  className="block h-full w-full"
                >
                  {activeRecommendation?.imageUrl ? (
                    <img
                      src={activeRecommendation.imageUrl}
                      alt={activeRecommendation.name}
                      fetchPriority="high"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center text-brand-cream/85 sm:gap-2 sm:px-4">
                      <span
                        aria-hidden="true"
                        className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/15 text-xs font-black text-brand-yellow sm:h-12 sm:w-12 sm:rounded-2xl sm:text-xl"
                      >
                        DIU
                      </span>
                      <span className="hidden text-xs font-semibold sm:block">
                        {activeRecommendation
                          ? "No product photo uploaded yet"
                          : showRecommendation
                            ? "Explore active dishes from DIU cafes"
                            : "Daily highlight resumes at 6:00 AM"}
                      </span>
                    </div>
                  )}
                </Link>

                {activeRecommendation && (
                  <div className="absolute right-1.5 top-1.5 z-10 scale-75 origin-top-right sm:right-3 sm:top-3 sm:scale-100">
                    <FavoriteFoodButton
                      menuItemId={activeRecommendation.id}
                      foodName={activeRecommendation.name}
                      redirectPath="/"
                    />
                  </div>
                )}
              </div>

              <Link href={recommendationHref} className="block">
                <h2 className="mt-2 truncate text-sm font-black leading-tight tracking-tight text-white sm:mt-4 sm:text-2xl lg:mt-5 lg:text-3xl">
                  {activeRecommendation?.name ??
                    (showRecommendation
                      ? "Today's Recommendation"
                      : "Waiting for Morning")}
                </h2>

                <p className="mt-0.5 truncate text-[10px] font-medium text-brand-cream/85 sm:mt-1.5 sm:text-sm">
                  {activeRecommendation?.cafeName ??
                    (showRecommendation
                      ? "Explore active DIU cafes"
                      : "Recommendation starts at 6:00 AM")}
                </p>

                <div className="mt-2 flex items-end justify-between gap-2 sm:mt-4 sm:gap-4 lg:mt-5">
                  <div className="min-w-0">
                    <p className="text-[8px] font-semibold uppercase tracking-wider text-brand-cream/75 sm:text-[11px]">
                      Price
                    </p>
                    <p className="mt-0.5 text-sm font-black text-brand-yellow sm:text-2xl">
                      {activeRecommendation
                        ? `৳${activeRecommendation.price.toFixed(2)}`
                        : "—"}
                    </p>
                  </div>

                  <span className="shrink-0 rounded-full bg-brand-yellow px-2 py-0.5 text-[9px] font-black text-brand-chocolate sm:px-3.5 sm:py-1.5 sm:text-xs">
                    {activeRecommendation
                      ? activeRecommendation.available === false
                        ? "Sold Out"
                        : "Available"
                      : showRecommendation
                        ? "Browse"
                        : "Waiting"}
                  </span>
                </div>
              </Link>
            </div>

            <Link
              href={recommendationHref}
              className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-brand-cream px-2.5 py-2 transition hover:bg-brand-cream-deep sm:mt-4 sm:gap-3 sm:rounded-2xl sm:px-4 sm:py-3.5"
            >
              <div className="min-w-0">
                <p className="text-[8px] font-bold uppercase tracking-wider text-brand-chocolate-soft sm:text-[11px]">
                  Next step
                </p>
                <p className="mt-0.5 truncate text-[10px] font-black text-brand-chocolate sm:text-sm">
                  {activeRecommendation
                    ? "View item & add to cart"
                    : showRecommendation
                      ? "Open full live menu"
                      : "Check back at 6:00 AM"}
                </p>
              </div>

              <span className="shrink-0 rounded-lg bg-brand-chocolate px-2 py-1 text-[10px] font-bold text-brand-cream transition group-hover:bg-brand-red sm:rounded-xl sm:px-3.5 sm:py-2 sm:text-xs">
                {showRecommendation ? "Order →" : "Wait →"}
              </span>
            </Link>
          </div>
        </div>

        {/* Row 2 full-width on mobile, beneath heading in Column 1 on desktop */}
        <div className="col-span-2 flex min-w-0 flex-col justify-center lg:col-span-1 lg:col-start-1 lg:row-start-2 lg:self-start">
          <Link
            href="/menu"
            className="hero-preorder-blink inline w-fit max-w-full text-[1.45rem] font-black leading-[1.16] tracking-tight text-[#FFD34D] underline decoration-[#FFD34D]/65 underline-offset-[6px] transition hover:text-white hover:decoration-white sm:text-3xl lg:mt-4 lg:text-[2.6rem]"
          >
            You can even pre-order <span className="whitespace-nowrap">now!&nbsp;→</span>
          </Link>

          <p className="mt-4 max-w-xl text-sm leading-6 text-[#FFF8ED]/90 sm:mt-5 sm:text-base sm:leading-7 lg:text-lg">
            Browse real menus from DIU cafes, add meals to your cart without
            even signing in, and pre-order before your break so food is ready
            when you arrive.
          </p>

          {/* Main Actions */}
          <div className="mt-6 flex flex-col gap-3 sm:mt-8 sm:flex-row">
            <Link
              href="/menu"
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#FFD34D] px-7 py-4 text-sm font-extrabold text-brand-chocolate shadow-lg shadow-black/15 transition hover:bg-[#ffe07a]"
            >
              Browse Menu
              <span aria-hidden="true">→</span>
            </Link>

            <Link
              href="/cafes"
              className="inline-flex items-center justify-center gap-2 rounded-2xl border-2 border-white/35 bg-white/10 px-7 py-4 text-sm font-extrabold text-[#FFF8ED] transition hover:border-[#FFD34D] hover:bg-white/20"
            >
              Explore Cafes
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
