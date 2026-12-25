"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  calculateDiscountedPrice,
  clampDiscountPercentage,
  isMissingSchemaError,
} from "@/lib/categories";
import StudentHeader from "@/components/student/StudentHeader";
import AddToCartButton from "@/components/student/AddToCartButton";
import FavoriteFoodButton from "@/components/student/FavoriteFoodButton";
import FavoriteCafeButton from "@/components/student/FavoriteCafeButton";
import CafeCard from "@/components/CafeCard";

type StudentProfile = {
  role: string;
  full_name: string | null;
  username: string | null;
  is_frozen?: boolean | null;
};

type FavoriteFoodRow = {
  menu_item_id: string;
  created_at: string;
};

type MenuItemRow = {
  id: string;
  name: string;
  description: string | null;
  price: number | string;
  discount_percentage?: number | string | null;
  image_url: string | null;
  is_available: boolean;
  is_active: boolean;
  cafe_id: string;
};

type CafeRow = {
  id: string;
  name: string;
  description: string | null;
  location: string | null;
  logo_url: string | null;
  status: string | null;
  is_active: boolean;
};

type RatingSummary = {
  menu_item_id: string;
  average_rating: number;
  rating_count: number;
};

type FavoriteCafeRating = {
  cafe_id: string;
  average_rating: number;
  rating_count: number;
};

type ActiveTab = "foods" | "cafes";

export default function StudentFavoritesPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [email, setEmail] = useState("");
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("foods");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [foodsUnavailable, setFoodsUnavailable] = useState(false);
  const [cafesUnavailable, setCafesUnavailable] = useState(false);

  const [favoriteFoods, setFavoriteFoods] = useState<
    Array<{
      menu_item_id: string;
      item: MenuItemRow;
      cafe: CafeRow | null;
      rating: RatingSummary | null;
    }>
  >([]);

  const [favoriteCafes, setFavoriteCafes] = useState<
    Array<{
      cafe: CafeRow;
      rating: FavoriteCafeRating | null;
    }>
  >([]);

  const loadFavoritesPage = useCallback(async () => {
    setLoading(true);
    setError("");
    setFoodsUnavailable(false);
    setCafesUnavailable(false);

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        router.replace("/login?redirect=/student/favorites");
        return;
      }

      setEmail(user.email ?? "");

      const { data: profileData, error: profileError } = await supabase
        .from("profiles")
        .select("role, full_name, username, is_frozen")
        .eq("id", user.id)
        .maybeSingle();

      if (profileError) {
        setError(profileError.message);
        return;
      }

      if (profileData?.role === "shopkeeper") {
        router.replace("/shopkeeper");
        return;
      }

      if (profileData?.role === "admin") {
        router.replace("/admin");
        return;
      }

      if (profileData?.role !== "student" || profileData.is_frozen === true) {
        router.replace("/login");
        return;
      }

      setProfile(profileData as StudentProfile);

      // Load both saved Food Favorites (Phase 37) and Cafe Favorites (Phase 34) in parallel
      const [foodFavRes, cafeFavRes, itemRatingsRes] = await Promise.all([
        supabase
          .from("student_favorite_menu_items")
          .select("menu_item_id, created_at")
          .eq("student_id", user.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("student_favorite_cafes")
          .select("cafe_id, created_at")
          .eq("student_id", user.id)
          .order("created_at", { ascending: false }),
        supabase.rpc("get_menu_item_rating_summary"),
      ]);

      const ratingByItemId = new Map<string, RatingSummary>();
      for (const row of (itemRatingsRes.data ?? []) as RatingSummary[]) {
        ratingByItemId.set(row.menu_item_id, row);
      }

      // --- Favorite Foods ---
      let foodItemsList: MenuItemRow[] = [];
      let favFoodOrder: FavoriteFoodRow[] = [];

      if (foodFavRes.error) {
        if (isMissingSchemaError(foodFavRes.error)) {
          setFoodsUnavailable(true);
        } else {
          setError(foodFavRes.error.message);
        }
      } else {
        favFoodOrder = (foodFavRes.data ?? []) as FavoriteFoodRow[];
        const itemIds = favFoodOrder.map((row) => row.menu_item_id);

        if (itemIds.length > 0) {
          // Fetch live current menu prices/availability (do NOT filter is_active so inactive items stay clearly labelled)
          const { data: menuRows, error: menuError } = await supabase
            .from("menu_items")
            .select(
              "id, name, description, price, discount_percentage, image_url, is_available, is_active, cafe_id"
            )
            .in("id", itemIds);

          if (!menuError) {
            foodItemsList = (menuRows ?? []) as MenuItemRow[];
          }
        }
      }

      // --- Favorite Cafes ---
      let favCafeIds: string[] = [];
      if (cafeFavRes.error) {
        if (isMissingSchemaError(cafeFavRes.error)) {
          setCafesUnavailable(true);
        } else {
          setError((prev) => prev || cafeFavRes.error.message);
        }
      } else {
        favCafeIds = (
          (cafeFavRes.data ?? []) as Array<{ cafe_id: string }>
        ).map((row) => row.cafe_id);
      }

      const allCafeIds = Array.from(
        new Set([
          ...foodItemsList.map((item) => item.cafe_id).filter(Boolean),
          ...favCafeIds,
        ])
      );

      const cafeMap = new Map<string, CafeRow>();
      const cafeRatingMap = new Map<string, FavoriteCafeRating>();

      if (allCafeIds.length > 0) {
        const [{ data: cafeRows }, { data: cafeMenuRows }] = await Promise.all([
          supabase
            .from("cafes")
            .select(
              "id, name, description, location, logo_url, status, is_active"
            )
            .in("id", allCafeIds),
          favCafeIds.length > 0
            ? supabase
                .from("menu_items")
                .select("id, cafe_id")
                .in("cafe_id", favCafeIds)
            : Promise.resolve({ data: [] }),
        ]);

        for (const cafe of (cafeRows ?? []) as CafeRow[]) {
          cafeMap.set(cafe.id, cafe);
        }

        // Compute real per-cafe average ratings from item ratings
        const agg = new Map<string, { weightedSum: number; count: number }>();
        for (const m of (cafeMenuRows ?? []) as Array<{
          id: string;
          cafe_id: string;
        }>) {
          const itemRating = ratingByItemId.get(m.id);
          if (!itemRating || Number(itemRating.rating_count) <= 0) continue;
          const cnt = Number(itemRating.rating_count);
          const avg = Number(itemRating.average_rating);
          const prev = agg.get(m.cafe_id) ?? { weightedSum: 0, count: 0 };
          agg.set(m.cafe_id, {
            weightedSum: prev.weightedSum + avg * cnt,
            count: prev.count + cnt,
          });
        }
        for (const [cafeId, val] of agg.entries()) {
          if (val.count > 0) {
            cafeRatingMap.set(cafeId, {
              cafe_id: cafeId,
              average_rating: val.weightedSum / val.count,
              rating_count: val.count,
            });
          }
        }
      }

      const itemById = new Map(foodItemsList.map((item) => [item.id, item]));
      setFavoriteFoods(
        favFoodOrder
          .map((fav) => {
            const item = itemById.get(fav.menu_item_id);
            if (!item) return null;
            return {
              menu_item_id: fav.menu_item_id,
              item,
              cafe: cafeMap.get(item.cafe_id) ?? null,
              rating: ratingByItemId.get(item.id) ?? null,
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      );

      setFavoriteCafes(
        favCafeIds
          .map((cafeId) => {
            const cafe = cafeMap.get(cafeId);
            if (!cafe) return null;
            return {
              cafe,
              rating: cafeRatingMap.get(cafeId) ?? null,
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      );
    } catch (err) {
      console.error(err);
      setError("Unable to load your favorites right now.");
    } finally {
      setLoading(false);
    }
  }, [router, supabase]);

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      void loadFavoritesPage();
    }, 0);
    return () => window.clearTimeout(startTimer);
  }, [loadFavoritesPage]);

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader
        username={profile?.username}
        fullName={profile?.full_name}
        email={email}
        role="student"
      />

      {/* Warm V3 Header Banner */}
      <section className="border-b border-brand-red-dark/20 bg-[#B93622] text-[#FFF8ED]">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-5 py-8 sm:py-10 lg:flex-row lg:items-end lg:justify-between lg:px-8">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-[#FFF8ED]">
              <span aria-hidden="true" className="text-pink-200">
                ♥
              </span>
              Saved by you
            </span>

            <h1 className="mt-3 text-3xl font-black tracking-tight text-white sm:text-4xl">
              My Favorites
            </h1>

            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#FFF8ED]/85 sm:text-base">
              Quickly find your saved dishes and favorite DIU cafes with live
              menu prices and availability.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <Link
              href="/menu"
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand-yellow px-5 py-2.5 text-sm font-black text-brand-chocolate shadow-sm transition hover:bg-[#ffe07a]"
            >
              Browse Menu
            </Link>
            <Link
              href="/student"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/30 bg-white/10 px-5 py-2.5 text-sm font-bold text-white transition hover:border-brand-yellow hover:bg-white/20"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-5 py-8 sm:py-10 lg:px-8">
        {/* Two Tabs */}
        <div
          role="tablist"
          aria-label="Favorites sections"
          className="mb-8 inline-flex w-full gap-2 rounded-2xl border border-brand-chocolate/10 bg-white p-1.5 shadow-sm sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "foods"}
            onClick={() => setActiveTab("foods")}
            className={`flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-extrabold transition sm:flex-none ${
              activeTab === "foods"
                ? "bg-brand-red text-white shadow-sm"
                : "text-brand-chocolate-soft hover:bg-brand-cream hover:text-brand-chocolate"
            }`}
          >
            <span>Favorite Foods</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-black ${
                activeTab === "foods"
                  ? "bg-white/20 text-white"
                  : "bg-brand-cream-deep text-brand-chocolate"
              }`}
            >
              {favoriteFoods.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "cafes"}
            onClick={() => setActiveTab("cafes")}
            className={`flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-extrabold transition sm:flex-none ${
              activeTab === "cafes"
                ? "bg-brand-red text-white shadow-sm"
                : "text-brand-chocolate-soft hover:bg-brand-cream hover:text-brand-chocolate"
            }`}
          >
            <span>Favorite Cafes</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-black ${
                activeTab === "cafes"
                  ? "bg-white/20 text-white"
                  : "bg-brand-cream-deep text-brand-chocolate"
              }`}
            >
              {favoriteCafes.length}
            </span>
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-2xl border border-brand-red/30 bg-red-50 px-5 py-4 text-sm font-semibold text-brand-red-dark"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-brand-cream-deep border-t-brand-red" />
            <p className="mt-4 text-sm font-bold text-brand-chocolate-soft">
              Loading your favorites...
            </p>
          </div>
        ) : activeTab === "foods" ? (
          foodsUnavailable ? (
            <div className="rounded-3xl border border-brand-yellow/70 bg-brand-cream-deep p-8 text-center shadow-sm">
              <h2 className="text-xl font-black text-brand-chocolate">
                Food favorites await database activation
              </h2>
              <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-brand-chocolate-soft">
                The Phase 37 migration file has been prepared locally and has not
                been applied to the database yet. Once applied, your saved
                dishes will appear here automatically.
              </p>
              <Link
                href="/menu"
                className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-brand-red px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-red-dark"
              >
                Explore Menu
              </Link>
            </div>
          ) : favoriteFoods.length === 0 ? (
            <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm sm:p-12">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-pink-50 text-2xl text-[#E11D74]">
                ♡
              </div>
              <h2 className="mt-5 text-xl font-black text-brand-chocolate">
                Your favorite foods will appear here.
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-brand-chocolate-soft">
                Tap the pink heart icon on any dish card across the homepage,
                menu, or cafe page to save it for quick access later.
              </p>
              <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
                <Link
                  href="/menu"
                  className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand-red px-6 py-3 text-sm font-extrabold text-white transition hover:bg-brand-red-dark"
                >
                  Explore Menu
                </Link>
                <Link
                  href="/cafes"
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-brand-chocolate/20 bg-brand-cream px-6 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
                >
                  Explore Cafes
                </Link>
              </div>
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {favoriteFoods.map(({ menu_item_id, item, cafe, rating }) => {
                const discount = clampDiscountPercentage(
                  Number(item.discount_percentage ?? 0)
                );
                const livePrice = calculateDiscountedPrice(
                  Number(item.price),
                  discount
                );
                const cafeOpen =
                  Boolean(cafe) &&
                  cafe?.is_active === true &&
                  cafe?.status !== "hidden" &&
                  cafe?.status !== "paused";
                const isOrderable =
                  item.is_active && item.is_available && cafeOpen;

                const statusLabel = !item.is_active
                  ? "Inactive"
                  : !cafeOpen
                    ? "Cafe Unavailable"
                    : item.is_available
                      ? "Available"
                      : "Sold Out";

                return (
                  <article
                    key={menu_item_id}
                    className="flex flex-col overflow-hidden rounded-3xl border border-brand-chocolate/10 bg-white shadow-sm transition hover:border-brand-yellow hover:shadow-md"
                  >
                    <div className="relative aspect-[4/3] overflow-hidden bg-brand-cream">
                      {item.image_url ? (
                        <img
                          src={item.image_url}
                          alt={item.name}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center bg-gradient-to-br from-brand-cream to-brand-cream-deep px-4 text-center">
                          <span className="rounded-xl border border-brand-chocolate/15 bg-white/80 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-brand-chocolate-soft">
                            No image uploaded
                          </span>
                        </div>
                      )}

                      {discount > 0 && (
                        <span className="absolute left-3 top-3 rounded-full bg-brand-red px-2.5 py-1 text-[11px] font-extrabold text-white shadow-sm">
                          {discount}% OFF
                        </span>
                      )}

                      <div className="absolute right-3 top-3 z-10">
                        <FavoriteFoodButton
                          menuItemId={item.id}
                          foodName={item.name}
                          redirectPath="/student/favorites"
                          onChanged={(id, isNowFavorite) => {
                            if (!isNowFavorite) {
                              setFavoriteFoods((prev) =>
                                prev.filter((row) => row.menu_item_id !== id)
                              );
                            }
                          }}
                        />
                      </div>

                      <span
                        className={`absolute bottom-3 left-3 rounded-full px-2.5 py-1 text-[11px] font-extrabold shadow-sm ${
                          isOrderable
                            ? "bg-brand-yellow text-brand-chocolate"
                            : "bg-brand-chocolate text-brand-cream"
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </div>

                    <div className="flex flex-1 flex-col p-5">
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="min-w-0 flex-1 text-lg font-black text-brand-chocolate">
                          {item.name}
                        </h2>

                        {rating && Number(rating.rating_count) > 0 && (
                          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-extrabold text-brand-chocolate">
                            <span
                              aria-hidden="true"
                              className="text-brand-yellow"
                            >
                              ★
                            </span>
                            {Number(rating.average_rating).toFixed(1)}/5{" "}
                            <span className="font-semibold text-brand-chocolate-soft">
                              ({rating.rating_count})
                            </span>
                          </span>
                        )}
                      </div>

                      <p className="mt-1 text-xs font-semibold text-brand-chocolate-soft">
                        {cafe?.name ?? "Unavailable Cafe"}
                      </p>

                      <div className="mt-3 flex items-baseline gap-2">
                        <p className="text-xl font-black text-brand-chocolate">
                          ৳{livePrice.toFixed(2)}
                        </p>
                        {discount > 0 && (
                          <p className="text-xs font-semibold text-brand-chocolate-soft/70 line-through">
                            ৳{Number(item.price).toFixed(2)}
                          </p>
                        )}
                      </div>

                      <div className="mt-auto space-y-2.5 pt-4">
                        <AddToCartButton
                          id={item.id}
                          name={item.name}
                          price={livePrice}
                          imageUrl={item.image_url}
                          cafeId={item.cafe_id}
                          cafeName={cafe?.name ?? "Campus Cafe"}
                          available={isOrderable}
                        />

                        {cafe && (
                          <div className="flex gap-2">
                            <Link
                              href={`/menu?cafe=${encodeURIComponent(cafe.id)}&item=${encodeURIComponent(item.id)}`}
                              className="flex flex-1 items-center justify-center rounded-xl border border-brand-chocolate/15 bg-brand-cream px-3 py-2 text-xs font-bold text-brand-chocolate transition hover:border-brand-red hover:text-brand-red"
                            >
                              View Menu
                            </Link>
                            <Link
                              href={`/cafes/${encodeURIComponent(cafe.id)}`}
                              className="flex flex-1 items-center justify-center rounded-xl border border-brand-chocolate/15 bg-white px-3 py-2 text-xs font-bold text-brand-chocolate-soft transition hover:border-brand-chocolate hover:text-brand-chocolate"
                            >
                              View Cafe
                            </Link>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : cafesUnavailable ? (
          <div className="rounded-3xl border border-brand-yellow/70 bg-brand-cream-deep p-8 text-center shadow-sm">
            <h2 className="text-xl font-black text-brand-chocolate">
              Cafe favorites unavailable right now
            </h2>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-brand-chocolate-soft">
              Please ensure the Phase 34 database migration is active and try
              again.
            </p>
            <Link
              href="/cafes"
              className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-brand-red px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-red-dark"
            >
              Explore Cafes
            </Link>
          </div>
        ) : favoriteCafes.length === 0 ? (
          <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm sm:p-12">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-pink-50 text-2xl text-[#E11D74]">
              ♡
            </div>
            <h2 className="mt-5 text-xl font-black text-brand-chocolate">
              Your favorite cafes will appear here.
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-brand-chocolate-soft">
              Visit any cafe page and tap the Favourite button to save it here
              for fast ordering.
            </p>
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
              <Link
                href="/cafes"
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand-red px-6 py-3 text-sm font-extrabold text-white transition hover:bg-brand-red-dark"
              >
                Explore Cafes
              </Link>
              <Link
                href="/menu"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-brand-chocolate/20 bg-brand-cream px-6 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
              >
                Explore Menu
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {favoriteCafes.map(({ cafe, rating }) => (
              <div key={cafe.id} className="flex flex-col gap-2">
                <CafeCard
                  id={cafe.id}
                  name={cafe.name}
                  description={cafe.description}
                  location={cafe.location}
                  logoUrl={cafe.logo_url}
                  status={cafe.status}
                  isActive={cafe.is_active}
                  averageRating={rating?.average_rating ?? null}
                  ratingCount={rating?.rating_count ?? 0}
                />
                <div className="px-1">
                  <FavoriteCafeButton
                    cafeId={cafe.id}
                    redirectPath="/student/favorites"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
