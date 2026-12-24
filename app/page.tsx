import Link from "next/link";

import { createClient } from "@/lib/supabase/server";
import { loadGlobalFoodCategories } from "@/lib/categories";
import { loadCafeRatingSummaries } from "@/lib/ratings";

import CafeCard from "@/components/CafeCard";
import FoodCard from "@/components/FoodCard";
import FoodMarquee from "@/components/FoodMarquee";
import Footer from "@/components/Footer";
import Hero from "@/components/Hero";
import HowItWorks from "@/components/HowItWorks";
import Navbar from "@/components/Navbar";
import ShopkeeperCTA from "@/components/ShopkeeperCTA";

type Cafe = {
  id: string;
  name: string;
  description: string | null;
  location: string | null;
  logo_url: string | null;
  status: string | null;
  is_active: boolean;
};

type Food = {
  id: string;
  name: string;
  price: number;
  discount_percentage: number;
  image_url: string | null;
  is_available: boolean;
  cafe_id: string;
  category_name: string;
  cafe_name: string;
  average_rating: number | null;
  rating_count: number;
};

type RatingSummary = {
  menu_item_id: string;
  average_rating: number;
  rating_count: number;
};

type PopularCafeSalesRow = {
  cafe_id: string;
  completed_order_count: number | string;
};

type Recommendation = {
  food_id: string;
  food_name: string;
  food_price: number;
  food_image_url: string | null;
  food_is_available: boolean;
  cafe_id: string;
  cafe_name: string;
  total_sold: number;
};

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

export default async function Home() {
  const supabase = await createClient();

  // Load approved global food categories (gracefully falls back when Phase 34 is not applied)
  const { categories: globalCategories } =
    await loadGlobalFoodCategories(supabase);

  // Load active cafes
  const { data: cafeData, error: cafesError } = await supabase
    .from("cafes")
    .select("id, name, description, location, logo_url, status, is_active")
    .eq("status", "active")
    .eq("is_active", true)
    .order("name", { ascending: true });

  const cafes = (cafeData ?? []) as Cafe[];
  const cafeIds = cafes.map((cafe) => cafe.id);

  // Load real per-cafe ratings from public food_ratings
  const cafeRatingMap = await loadCafeRatingSummaries(supabase, cafeIds);

  // Load real active food items + per-item rating summaries
  let allFoods: Food[] = [];

  if (cafeIds.length > 0) {
    const [{ data: foodData }, { data: ratingData }] = await Promise.all([
      supabase
        .from("menu_items")
        .select(
          `
          id,
          name,
          price,
          discount_percentage,
          image_url,
          is_available,
          cafe_id,
          menu_categories (
            name
          )
          `
        )
        .in("cafe_id", cafeIds)
        .eq("is_active", true)
        .order("created_at", { ascending: false }),
      supabase.rpc("get_menu_item_rating_summary"),
    ]);

    const ratingMap = new Map<string, RatingSummary>();
    for (const row of (ratingData ?? []) as RatingSummary[]) {
      ratingMap.set(row.menu_item_id, row);
    }

    const cafeNameMap = new Map(cafes.map((cafe) => [cafe.id, cafe.name]));

    allFoods = (foodData ?? []).map((item) => {
      const categoryData = Array.isArray(item.menu_categories)
        ? item.menu_categories[0]
        : item.menu_categories;
      const rating = ratingMap.get(item.id);

      return {
        id: item.id,
        name: item.name,
        price: Number(item.price),
        discount_percentage: Number(item.discount_percentage ?? 0),
        image_url: item.image_url,
        is_available: item.is_available,
        cafe_id: item.cafe_id,
        category_name: categoryData?.name ?? "Uncategorized",
        cafe_name: cafeNameMap.get(item.cafe_id) ?? "Campus Cafe",
        average_rating:
          rating && rating.rating_count > 0
            ? Number(rating.average_rating)
            : null,
        rating_count: rating ? Number(rating.rating_count) : 0,
      };
    });
  }

  // Real popular food items sorted strictly by real rating count & average rating
  const popularFoods = [...allFoods]
    .sort((a, b) => {
      if (b.rating_count !== a.rating_count) {
        return b.rating_count - a.rating_count;
      }
      const avgDiff = (b.average_rating ?? 0) - (a.average_rating ?? 0);
      if (avgDiff !== 0) {
        return avgDiff;
      }
      return 0;
    })
    .slice(0, 8);

  // Load real completed-sales ranking for Popular Cafes (never falls back to ratings)
  const { data: popularSalesData, error: popularSalesError } =
    await supabase.rpc("get_popular_cafes_by_sales", { p_limit: 6 });

  const salesRpcAvailable = !popularSalesError && Array.isArray(popularSalesData);
  const cafeById = new Map(cafes.map((cafe) => [cafe.id, cafe]));
  const popularCafesBySales = salesRpcAvailable
    ? (popularSalesData as PopularCafeSalesRow[])
        .map((row) => {
          const cafe = cafeById.get(String(row.cafe_id));
          const count = Number(row.completed_order_count ?? 0);
          if (!cafe || !Number.isFinite(count) || count <= 0) {
            return null;
          }
          return { cafe, completedOrders: count };
        })
        .filter(
          (entry): entry is { cafe: Cafe; completedOrders: number } =>
            entry !== null
        )
    : [];

  // Marquee uses real active food item names only
  const marqueeItems = allFoods.map((food) => ({
    id: food.id,
    name: food.name,
    cafeId: food.cafe_id,
  }));

  // Real best-selling recommendation
  const recommendationWindowOpen = isRecommendationWindowOpen();
  const { data: recommendationData } = recommendationWindowOpen
    ? await supabase.rpc("get_today_recommendation")
    : { data: null };

  const recommendationRow =
    Array.isArray(recommendationData) && recommendationData.length > 0
      ? (recommendationData[0] as Recommendation)
      : null;

  const heroRecommendation = recommendationRow
    ? {
        id: recommendationRow.food_id,
        name: recommendationRow.food_name,
        price: Number(recommendationRow.food_price),
        imageUrl: recommendationRow.food_image_url,
        cafeId: recommendationRow.cafe_id,
        cafeName: recommendationRow.cafe_name,
        available: recommendationRow.food_is_available,
      }
    : null;

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <Navbar />

      {/* 1. Hero — "Hot food. Zero queue." */}
      <Hero
        recommendation={heroRecommendation}
        recommendationEnabled={recommendationWindowOpen}
        activeCafeCount={cafes.length}
        activeFoodCount={allFoods.length}
      />

      {/* 2. DIU Cafes */}
      <section
        id="cafes"
        className="scroll-mt-20 border-t border-brand-cream-deep bg-white"
      >
        <div className="mx-auto max-w-7xl px-5 py-16 sm:py-20 lg:px-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="max-w-2xl">
              <span className="inline-flex rounded-full bg-brand-yellow/25 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
                DIU Cafes
              </span>

              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
                Choose your campus cafe
              </h2>

              <p className="mt-3 text-base leading-7 text-brand-chocolate-soft">
                Open a cafe to inspect its address, contact info, real ratings,
                and shop-specific menu.
              </p>
            </div>

            <Link
              href="/cafes"
              className="inline-flex w-fit items-center justify-center rounded-xl border border-brand-chocolate/20 bg-brand-cream px-5 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-red hover:bg-brand-red hover:text-white"
            >
              View all cafes
              <span aria-hidden="true" className="ml-2">
                →
              </span>
            </Link>
          </div>

          {cafesError ? (
            <div className="mt-8 rounded-2xl border border-brand-red/30 bg-red-50 p-6 text-brand-red">
              <p className="font-bold">Unable to load cafes.</p>
              <p className="mt-1 text-sm">{cafesError.message}</p>
            </div>
          ) : cafes.length === 0 ? (
            <div className="mt-8 rounded-3xl border border-brand-chocolate/10 bg-brand-cream p-10 text-center">
              <p className="text-lg font-black text-brand-chocolate">
                No Active Cafe Available
              </p>
              <p className="mt-2 text-sm text-brand-chocolate-soft">
                Please check again later.
              </p>
            </div>
          ) : (
            <div className="mt-10 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {cafes.slice(0, 6).map((cafe) => {
                const rating = cafeRatingMap.get(cafe.id);
                return (
                  <CafeCard
                    key={cafe.id}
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
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 3. Pre-order Message */}
      <section className="bg-brand-red px-5 py-10 text-white lg:px-8">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 md:flex-row md:items-center">
          <div className="max-w-2xl">
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-yellow">
              Pre-order before the break rush
            </p>
            <h2 className="mt-2 text-2xl font-black tracking-tight sm:text-3xl">
              Order from class. Pick up hot food without waiting in line.
            </h2>
            <p className="mt-2 text-sm leading-6 text-white/90 sm:text-base">
              Browse cafes and add items to your cart as a guest — you only need
              to log in or register when you proceed to checkout.
            </p>
          </div>

          <Link
            href="/menu"
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-2xl bg-brand-yellow px-6 py-3.5 text-sm font-black text-brand-chocolate shadow-md transition hover:bg-[#ffca45]"
          >
            Start Ordering
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </section>

      {/* 4. Real Food-Name Marquee */}
      <FoodMarquee items={marqueeItems} />

      {/* 5. Real Popular Food Items */}
      <section id="menu" className="scroll-mt-20 bg-brand-cream">
        <div className="mx-auto max-w-7xl px-5 py-16 sm:py-20 lg:px-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="max-w-2xl">
              <span className="inline-flex rounded-full bg-brand-red/10 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-red">
                Live menu
              </span>

              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
                Popular food items
              </h2>

              <p className="mt-3 text-base leading-7 text-brand-chocolate-soft">
                Real dishes uploaded by DIU cafes, ordered by verified student
                ratings.
              </p>
            </div>

            <Link
              href="/menu"
              className="inline-flex w-fit items-center justify-center rounded-xl bg-brand-chocolate px-5 py-3 text-sm font-bold text-brand-cream transition hover:bg-brand-red"
            >
              Explore full menu
              <span aria-hidden="true" className="ml-2">
                →
              </span>
            </Link>
          </div>

          {popularFoods.length === 0 ? (
            <div className="mt-10 rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-cream text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft">
                Menu
              </div>
              <p className="mt-4 text-xl font-black text-brand-chocolate">
                There is no food available right now.
              </p>
              <p className="mt-2 text-sm text-brand-chocolate-soft">
                Active cafes have not published any food items yet. Please check
                back shortly.
              </p>
            </div>
          ) : (
            <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {popularFoods.map((food) => (
                <FoodCard
                  key={food.id}
                  id={food.id}
                  name={food.name}
                  category={food.category_name}
                  price={food.price}
                  cafe={food.cafe_name}
                  cafeId={food.cafe_id}
                  available={food.is_available}
                  imageUrl={food.image_url}
                  discountPercentage={food.discount_percentage}
                  averageRating={food.average_rating}
                  ratingCount={food.rating_count}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 6. Five Global Food Categories */}
      <section
        id="categories"
        className="scroll-mt-20 border-t border-brand-cream-deep bg-white"
      >
        <div className="mx-auto max-w-7xl px-5 py-16 sm:py-20 lg:px-8">
          <div className="max-w-2xl">
            <span className="inline-flex rounded-full bg-brand-yellow/25 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
              Browse by category
            </span>

            <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
              Explore five global food categories
            </h2>

            <p className="mt-3 text-base leading-7 text-brand-chocolate-soft">
              Global categories group dishes across all DIU cafes separately
              from each cafe&apos;s own menu sections. Category collages are
              illustrative only.
            </p>
          </div>

          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
            {globalCategories.map((category) => (
              <Link
                key={category.slug}
                href={`/menu?category=${encodeURIComponent(category.slug)}`}
                className="group flex flex-col overflow-hidden rounded-3xl border border-brand-chocolate/10 bg-brand-cream shadow-sm transition duration-200 hover:-translate-y-1 hover:border-brand-red hover:shadow-xl hover:shadow-brand-chocolate/10"
              >
                <div className="aspect-[3/2] overflow-hidden bg-brand-cream-deep">
                  <img
                    src={category.default_image_path}
                    alt={`${category.name} collage`}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                </div>

                <div className="flex flex-1 flex-col p-4">
                  <h3 className="text-lg font-black text-brand-chocolate transition group-hover:text-brand-red">
                    {category.name}
                  </h3>
                  <p className="mt-1 flex-1 text-xs leading-5 text-brand-chocolate-soft">
                    {category.description}
                  </p>
                  <span className="mt-3 inline-flex items-center gap-1 text-xs font-extrabold text-brand-red">
                    Explore
                    <span aria-hidden="true">→</span>
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* 7. Popular Cafes */}
      <section className="border-t border-brand-cream-deep bg-brand-cream">
        <div className="mx-auto max-w-7xl px-5 py-16 sm:py-20 lg:px-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="max-w-2xl">
              <span className="inline-flex rounded-full bg-brand-red/10 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-red">
                Completed sales ranking
              </span>

              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
                Popular cafes
              </h2>

              <p className="mt-3 text-base leading-7 text-brand-chocolate-soft">
                Ranked strictly by completed order sales — never by ratings or
                estimated counts.
              </p>
            </div>

            <Link
              href="/cafes"
              className="inline-flex w-fit items-center justify-center rounded-xl border border-brand-chocolate/20 bg-white px-5 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-chocolate hover:text-brand-cream"
            >
              All cafes
              <span aria-hidden="true" className="ml-2">
                →
              </span>
            </Link>
          </div>

          {!salesRpcAvailable ? (
            <div className="mt-10 rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm">
              <p className="text-lg font-black text-brand-chocolate">
                Sales ranking is not available yet
              </p>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-brand-chocolate-soft">
                The public completed-sales aggregate RPC is not active in the
                connected database yet, so cafes are not ranked here using
                ratings or private order records. Browse all active campus cafes
                above.
              </p>
            </div>
          ) : popularCafesBySales.length === 0 ? (
            <div className="mt-10 rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm">
              <p className="text-lg font-black text-brand-chocolate">
                No completed sales yet
              </p>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-brand-chocolate-soft">
                Popular cafes will appear here automatically once orders are
                completed and collected.
              </p>
            </div>
          ) : (
            <div className="mt-10 grid gap-6 md:grid-cols-3">
              {popularCafesBySales.map(({ cafe, completedOrders }) => {
                const rating = cafeRatingMap.get(cafe.id);
                return (
                  <div key={cafe.id} className="flex flex-col gap-2">
                    <div className="inline-flex w-fit items-center gap-1.5 rounded-full bg-brand-yellow/30 px-3 py-1 text-xs font-extrabold text-brand-chocolate">
                      <span>{completedOrders}</span>
                      <span>
                        completed {completedOrders === 1 ? "order" : "orders"}
                      </span>
                    </div>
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
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 8. How It Works */}
      <HowItWorks />

      {/* Shopkeeper CTA */}
      <ShopkeeperCTA />

      {/* 9. Footer */}
      <Footer />
    </main>
  );
}
