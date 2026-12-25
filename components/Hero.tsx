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

      <div className="relative mx-auto grid max-w-7xl gap-10 px-5 py-12 sm:py-16 lg:grid-cols-[1.12fr_0.88fr] lg:items-center lg:gap-14 lg:px-8 lg:py-20">
        {/* Left Content */}
        <div className="flex flex-col justify-center">
          <span className="mb-5 inline-flex w-fit items-center gap-2 rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-xs font-extrabold uppercase tracking-wider text-[#FFF8ED] shadow-sm">
            <span className="h-2 w-2 rounded-full bg-[#FFD34D]" />
            Smarter food ordering at DIU
          </span>

          <h1 className="max-w-2xl text-5xl font-black leading-[1.03] tracking-tight text-[#FFF8ED] sm:text-6xl lg:text-7xl">
            Hot food.
            <span className="mt-1 block text-[#FFD34D]">Zero queue.</span>
          </h1>

          <Link
            href="/menu"
            className="hero-preorder-blink mt-4 inline-flex w-fit items-center gap-1.5 text-base font-extrabold tracking-wide text-[#FFD34D] underline decoration-[#FFD34D]/60 underline-offset-4 transition hover:text-white hover:decoration-white sm:text-lg"
          >
            <span>You can even pre-order now!</span>
            <span aria-hidden="true">→</span>
          </Link>

          <p className="mt-5 max-w-xl text-base leading-7 text-[#FFF8ED]/90 sm:text-lg">
            Browse real menus from DIU cafes, add meals to your cart without
            even signing in, and pre-order before your break so food is ready
            when you arrive.
          </p>

          {/* Main Actions */}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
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

        {/* Live Recommendation Card */}
        <div className="relative flex items-center justify-center">
          <div className="group relative block w-full max-w-md rounded-3xl border border-brand-chocolate/10 bg-white p-4 shadow-2xl shadow-brand-chocolate/15 transition duration-200 hover:-translate-y-1 hover:border-brand-yellow sm:p-5">
            <div className="rounded-2xl bg-gradient-to-br from-brand-chocolate via-[#52291c] to-brand-red p-6 text-brand-cream sm:p-7">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-bold uppercase tracking-wider text-brand-yellow">
                  Today&apos;s Recommendation
                </p>

                <span className="rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold text-brand-cream">
                  {showRecommendation ? "Live" : "Waiting"}
                </span>
              </div>

              <div className="relative mt-6 aspect-[16/10] w-full overflow-hidden rounded-2xl border border-white/15 bg-brand-cream/10">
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
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center text-brand-cream/85">
                      <span
                        aria-hidden="true"
                        className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/15 text-xl font-black text-brand-yellow"
                      >
                        DIU
                      </span>
                      <span className="text-xs font-semibold">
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
                  <div className="absolute right-3 top-3 z-10">
                    <FavoriteFoodButton
                      menuItemId={activeRecommendation.id}
                      foodName={activeRecommendation.name}
                      redirectPath="/"
                    />
                  </div>
                )}
              </div>

              <Link href={recommendationHref} className="block">
                <h2 className="mt-5 text-2xl font-black tracking-tight text-white sm:text-3xl">
                  {activeRecommendation?.name ??
                    (showRecommendation
                      ? "Today's Recommendation"
                      : "Waiting for Morning")}
                </h2>

                <p className="mt-1.5 text-sm font-medium text-brand-cream/85">
                  {activeRecommendation?.cafeName ??
                    (showRecommendation
                      ? "Explore active DIU cafes"
                      : "Recommendation starts at 6:00 AM")}
                </p>

                <div className="mt-5 flex items-end justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-brand-cream/75">
                      Price
                    </p>
                    <p className="mt-0.5 text-2xl font-black text-brand-yellow">
                      {activeRecommendation
                        ? `৳${activeRecommendation.price.toFixed(2)}`
                        : "—"}
                    </p>
                  </div>

                  <span className="rounded-full bg-brand-yellow px-3.5 py-1.5 text-xs font-black text-brand-chocolate">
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
              className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-brand-cream px-4 py-3.5 transition hover:bg-brand-cream-deep"
            >
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand-chocolate-soft">
                  Next step
                </p>
                <p className="mt-0.5 text-sm font-black text-brand-chocolate">
                  {activeRecommendation
                    ? "View item & add to cart"
                    : showRecommendation
                      ? "Open full live menu"
                      : "Check back at 6:00 AM"}
                </p>
              </div>

              <span className="shrink-0 rounded-xl bg-brand-chocolate px-3.5 py-2 text-xs font-bold text-brand-cream transition group-hover:bg-brand-red">
                {showRecommendation ? "Order →" : "Wait →"}
              </span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
