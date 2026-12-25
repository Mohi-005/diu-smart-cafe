import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import {
  calculateDiscountedPrice,
  clampDiscountPercentage,
  isMissingSchemaError,
  loadGlobalFoodCategories,
} from "@/lib/categories";
import StudentHeader from "@/components/student/StudentHeader";
import AddToCartButton from "@/components/student/AddToCartButton";
import FavoriteFoodButton from "@/components/student/FavoriteFoodButton";
import Footer from "@/components/Footer";

type MenuPageProps = {
  searchParams: Promise<{
    cafe?: string;
    category?: string;
    section?: string;
    item?: string;
  }>;
};

type MenuItem = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  discount_percentage: number;
  image_url: string | null;
  is_available: boolean;
  cafe_id: string;
  cafe_name: string;
  category_id: string | null;
  category_name: string;
  global_food_category_id: string | null;
};

type ShopCategory = {
  id: string;
  name: string;
};

type RatingSummary = {
  menu_item_id: string;
  average_rating: number;
  rating_count: number;
};

type RawCafeRel = {
  id?: string;
  name?: string;
};

type RawCategoryRel = {
  id?: string;
  name?: string;
};

type RawMenuRow = {
  id: string;
  name: string;
  description: string | null;
  price: number | string;
  discount_percentage?: number | string | null;
  image_url: string | null;
  is_available: boolean;
  cafe_id: string;
  category_id?: string | null;
  global_food_category_id?: string | null;
  cafes?: RawCafeRel | RawCafeRel[] | null;
  menu_categories?: RawCategoryRel | RawCategoryRel[] | null;
};

function renderEmptyFoodState(message: string, clearHref?: string, clearLabel?: string) {
  return (
    <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-cream text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft">
        Menu
      </div>
      <h2 className="mt-4 text-xl font-black text-brand-chocolate">
        There is no food available right now.
      </h2>
      <p className="mt-2 text-sm text-brand-chocolate-soft">{message}</p>
      {clearHref && clearLabel && (
        <Link
          href={clearHref}
          className="mt-5 inline-flex rounded-xl bg-brand-red px-5 py-2.5 text-xs font-bold text-white transition hover:bg-brand-red-dark"
        >
          {clearLabel}
        </Link>
      )}
    </div>
  );
}

function renderFoodGrid(
  items: MenuItem[],
  ratingMap: Map<string, RatingSummary>,
  highlightedItemId: string | undefined,
  showCafeName: boolean
) {
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {items.map((item) => {
        const rating = ratingMap.get(item.id);
        const finalPrice = calculateDiscountedPrice(
          item.price,
          item.discount_percentage
        );
        const isHighlighted = highlightedItemId === item.id;

        return (
          <article
            key={item.id}
            id={`item-${item.id}`}
            className={`flex flex-col overflow-hidden rounded-3xl border bg-white shadow-sm transition hover:shadow-lg ${
              isHighlighted
                ? "border-brand-red ring-2 ring-brand-yellow"
                : "border-brand-chocolate/10 hover:border-brand-yellow"
            }`}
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

              {item.discount_percentage > 0 && (
                <span className="absolute left-3 top-3 rounded-full bg-brand-red px-2.5 py-1 text-[11px] font-extrabold text-white shadow-sm">
                  {item.discount_percentage}% OFF
                </span>
              )}

              <div className="absolute right-3 top-3 z-10">
                <FavoriteFoodButton menuItemId={item.id} foodName={item.name} />
              </div>

              <span
                className={`absolute bottom-3 left-3 rounded-full px-2.5 py-1 text-[11px] font-extrabold shadow-sm ${
                  item.is_available
                    ? "bg-brand-yellow text-brand-chocolate"
                    : "bg-brand-chocolate text-brand-cream"
                }`}
              >
                {item.is_available ? "Available" : "Sold Out"}
              </span>
            </div>

            <div className="flex flex-1 flex-col p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-brand-red">
                  {showCafeName ? item.cafe_name : item.category_name}
                </p>
                {showCafeName && (
                  <span className="text-[11px] font-semibold text-brand-chocolate-soft">
                    {item.category_name}
                  </span>
                )}
              </div>

              <div className="mt-1.5 flex items-center justify-between gap-2">
                <h2 className="min-w-0 flex-1 text-lg font-black text-brand-chocolate">
                  {item.name}
                </h2>

                {rating && rating.rating_count > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-extrabold text-brand-chocolate">
                    <span aria-hidden="true" className="text-brand-yellow">
                      ★
                    </span>
                    {Number(rating.average_rating).toFixed(1)}/5{" "}
                    <span className="font-semibold text-brand-chocolate-soft">
                      ({rating.rating_count})
                    </span>
                  </span>
                ) : (
                  <span className="shrink-0 whitespace-nowrap text-[11px] font-medium text-brand-chocolate-soft/80">
                    No ratings
                  </span>
                )}
              </div>

              {showCafeName && (
                <Link
                  href={`/cafes/${encodeURIComponent(item.cafe_id)}`}
                  className="mt-0.5 text-xs font-semibold text-brand-chocolate-soft transition hover:text-brand-red"
                >
                  Visit {item.cafe_name} →
                </Link>
              )}

              {item.description && (
                <p className="mt-2 line-clamp-2 text-sm leading-6 text-brand-chocolate-soft">
                  {item.description}
                </p>
              )}

              <div className="mt-auto pt-4">
                <div className="flex items-baseline gap-2">
                  <p className="text-xl font-black text-brand-chocolate">
                    ৳{finalPrice.toFixed(2)}
                  </p>
                  {item.discount_percentage > 0 && (
                    <p className="text-xs font-semibold text-brand-chocolate-soft/70 line-through">
                      ৳{item.price.toFixed(2)}
                    </p>
                  )}
                </div>

                <div className="mt-4">
                  <AddToCartButton
                    id={item.id}
                    name={item.name}
                    price={finalPrice}
                    imageUrl={item.image_url}
                    cafeId={item.cafe_id}
                    cafeName={item.cafe_name}
                    available={item.is_available}
                  />
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

export default async function MenuPage({ searchParams }: MenuPageProps) {
  const params = await searchParams;
  const cafeId = params.cafe;
  const categorySlug = params.category;
  const activeSectionId = params.section;
  const highlightedItemId = params.item;

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let username: string | null = null;
  let fullName: string | null = null;
  let role: "student" | "shopkeeper" | "admin" | null = null;

  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("username, full_name, role")
      .eq("id", user.id)
      .maybeSingle();

    username = profile?.username ?? null;
    fullName = profile?.full_name ?? null;
    role = (profile?.role as "student" | "shopkeeper" | "admin" | null) ?? null;
  }

  const headerProps = {
    username,
    fullName,
    email: user?.email ?? null,
    role,
  };

  const [{ data: ratingData }, { categories: globalCategories, fromDatabase: globalCatReady }] =
    await Promise.all([
      supabase.rpc("get_menu_item_rating_summary"),
      loadGlobalFoodCategories(supabase),
    ]);

  const ratingMap = new Map<string, RatingSummary>();
  for (const row of (ratingData ?? []) as RatingSummary[]) {
    ratingMap.set(row.menu_item_id, row);
  }

  const selectedGlobalCategory = categorySlug
    ? globalCategories.find((cat) => cat.slug === categorySlug) ?? null
    : null;

  // ---------------------------------------------------------
  // Single Cafe Menu View (/menu?cafe=<id>)
  // ---------------------------------------------------------
  if (cafeId) {
    const { data: cafe, error: cafeError } = await supabase
      .from("cafes")
      .select("id, name, logo_url, location, is_active, status")
      .eq("id", cafeId)
      .eq("is_active", true)
      .eq("status", "active")
      .maybeSingle();

    if (cafeError || !cafe) {
      return (
        <main className="min-h-screen bg-brand-cream text-brand-chocolate">
          <StudentHeader {...headerProps} />

          <div className="mx-auto max-w-4xl px-5 py-16">
            <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm">
              <h1 className="text-2xl font-black text-brand-chocolate">
                Cafe not found
              </h1>
              <p className="mt-3 text-sm text-brand-chocolate-soft">
                This cafe is unavailable or no longer active.
              </p>
              <Link
                href="/cafes"
                className="mt-6 inline-flex rounded-xl bg-brand-red px-5 py-3 text-sm font-bold text-white hover:bg-brand-red-dark"
              >
                Explore Cafes
              </Link>
            </div>
          </div>

          <Footer />
        </main>
      );
    }

    const [{ data: shopCatData }, { data: menuData, error: menuError }] =
      await Promise.all([
        supabase
          .from("menu_categories")
          .select("id, name")
          .eq("cafe_id", cafe.id)
          .order("name", { ascending: true }),
        supabase
          .from("menu_items")
          .select(
            `
            id,
            name,
            description,
            price,
            discount_percentage,
            image_url,
            is_available,
            is_active,
            cafe_id,
            category_id,
            menu_categories (
              id,
              name
            )
          `
          )
          .eq("cafe_id", cafe.id)
          .eq("is_active", true)
          .order("created_at", { ascending: false }),
      ]);

    if (menuError) {
      return (
        <main className="min-h-screen bg-brand-cream text-brand-chocolate">
          <StudentHeader {...headerProps} />
          <div className="mx-auto max-w-4xl px-5 py-16">
            <div className="rounded-3xl border border-brand-red/30 bg-white p-10 text-center shadow-sm">
              <h1 className="text-2xl font-black text-brand-red">
                Unable to load menu
              </h1>
              <p className="mt-3 text-sm text-brand-chocolate-soft">
                {menuError.message}
              </p>
            </div>
          </div>
          <Footer />
        </main>
      );
    }

    const shopCategories = (shopCatData ?? []) as ShopCategory[];
    const allItems: MenuItem[] = ((menuData ?? []) as RawMenuRow[]).map((item) => {
      const cat = Array.isArray(item.menu_categories)
        ? item.menu_categories[0]
        : item.menu_categories;

      return {
        id: item.id,
        name: item.name,
        description: item.description,
        price: Number(item.price),
        discount_percentage: clampDiscountPercentage(
          Number(item.discount_percentage ?? 0)
        ),
        image_url: item.image_url,
        is_available: item.is_available,
        cafe_id: item.cafe_id,
        cafe_name: cafe.name,
        category_id: item.category_id ?? cat?.id ?? null,
        category_name: cat?.name ?? "Uncategorized",
        global_food_category_id: null,
      };
    });

    const filteredItems = activeSectionId
      ? allItems.filter((item) => item.category_id === activeSectionId)
      : allItems;

    return (
      <main className="min-h-screen bg-brand-cream text-brand-chocolate">
        <StudentHeader {...headerProps} />

        <section className="border-b border-brand-cream-deep bg-white">
          <div className="mx-auto max-w-7xl px-5 py-10 lg:px-8">
            <div className="flex flex-wrap items-center gap-4 text-sm font-bold">
              <Link
                href="/cafes"
                className="text-brand-red transition hover:text-brand-red-dark"
              >
                ← Back to Cafes
              </Link>
              <Link
                href={`/cafes/${encodeURIComponent(cafe.id)}`}
                className="text-brand-chocolate-soft transition hover:text-brand-chocolate"
              >
                Cafe details
              </Link>
            </div>

            <div className="mt-5 flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-4">
                <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-brand-cream-deep bg-brand-cream">
                  {cafe.logo_url ? (
                    <img
                      src={cafe.logo_url}
                      alt={`${cafe.name} logo`}
                      className="h-full w-full object-contain p-2"
                    />
                  ) : (
                    <span className="text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft">
                      Cafe
                    </span>
                  )}
                </div>

                <div>
                  <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
                    Cafe Menu
                  </p>
                  <h1 className="mt-1 text-3xl font-black text-brand-chocolate sm:text-4xl">
                    {cafe.name}
                  </h1>
                  <p className="mt-1 text-sm text-brand-chocolate-soft">
                    {cafe.location
                      ? `${cafe.location} · Add items to cart with zero login required.`
                      : "Browse available dishes and add them to your cart."}
                  </p>
                </div>
              </div>

              <Link
                href="/menu"
                className="inline-flex w-fit rounded-xl border border-brand-chocolate/20 bg-brand-cream px-4 py-2.5 text-xs font-bold text-brand-chocolate transition hover:border-brand-chocolate"
              >
                See All Cafes&apos; Food
              </Link>
            </div>

            {shopCategories.length > 0 && (
              <div className="mt-6 flex flex-wrap gap-2">
                <Link
                  href={`/menu?cafe=${encodeURIComponent(cafe.id)}`}
                  className={`rounded-full px-4 py-2 text-xs font-extrabold transition ${
                    !activeSectionId
                      ? "bg-brand-chocolate text-brand-cream"
                      : "border border-brand-chocolate/15 bg-brand-cream text-brand-chocolate hover:border-brand-red hover:text-brand-red"
                  }`}
                >
                  All Sections ({allItems.length})
                </Link>

                {shopCategories.map((cat) => {
                  const count = allItems.filter(
                    (i) => i.category_id === cat.id
                  ).length;
                  return (
                    <Link
                      key={cat.id}
                      href={`/menu?cafe=${encodeURIComponent(cafe.id)}&section=${encodeURIComponent(cat.id)}`}
                      className={`rounded-full px-4 py-2 text-xs font-extrabold transition ${
                        activeSectionId === cat.id
                          ? "bg-brand-red text-white"
                          : "border border-brand-chocolate/15 bg-brand-cream text-brand-chocolate hover:border-brand-red hover:text-brand-red"
                      }`}
                    >
                      {cat.name} ({count})
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-5 py-10 lg:px-8">
          {filteredItems.length === 0
            ? renderEmptyFoodState(
                activeSectionId
                  ? "No active food items exist in this shop section right now."
                  : "This cafe has not published any active food items yet.",
                activeSectionId
                  ? `/menu?cafe=${encodeURIComponent(cafe.id)}`
                  : undefined,
                activeSectionId ? "View All Cafe Items" : undefined
              )
            : renderFoodGrid(filteredItems, ratingMap, highlightedItemId, false)}
        </section>

        <Footer />
      </main>
    );
  }

  // ---------------------------------------------------------
  // All Cafes Menu View (/menu or /menu?category=<slug>)
  // ---------------------------------------------------------
  let globalColumnAvailable = globalCatReady;
  let menuRows: RawMenuRow[] = [];
  let menuLoadError: string | null = null;

  if (globalCatReady) {
    const { data, error } = await supabase
      .from("menu_items")
      .select(
        `
        id,
        name,
        description,
        price,
        discount_percentage,
        image_url,
        is_available,
        is_active,
        cafe_id,
        category_id,
        global_food_category_id,
        cafes!inner (
          id,
          name,
          is_active,
          status
        ),
        menu_categories (
          id,
          name
        )
      `
      )
      .eq("is_active", true)
      .eq("cafes.is_active", true)
      .eq("cafes.status", "active")
      .order("created_at", { ascending: false });

    if (error && isMissingSchemaError(error)) {
      globalColumnAvailable = false;
    } else if (error) {
      menuLoadError = error.message;
    } else {
      menuRows = (data ?? []) as RawMenuRow[];
    }
  }

  // Fallback query without Phase 34 global_food_category_id column
  if (!globalColumnAvailable && !menuLoadError) {
    const { data, error } = await supabase
      .from("menu_items")
      .select(
        `
        id,
        name,
        description,
        price,
        discount_percentage,
        image_url,
        is_available,
        is_active,
        cafe_id,
        category_id,
        cafes!inner (
          id,
          name,
          is_active,
          status
        ),
        menu_categories (
          id,
          name
        )
      `
      )
      .eq("is_active", true)
      .eq("cafes.is_active", true)
      .eq("cafes.status", "active")
      .order("created_at", { ascending: false });

    if (error) {
      menuLoadError = error.message;
    } else {
      menuRows = (data ?? []) as RawMenuRow[];
    }
  }

  if (menuLoadError) {
    return (
      <main className="min-h-screen bg-brand-cream text-brand-chocolate">
        <StudentHeader {...headerProps} />
        <div className="mx-auto max-w-4xl px-5 py-16">
          <div className="rounded-3xl border border-brand-red/30 bg-white p-10 text-center shadow-sm">
            <h1 className="text-2xl font-black text-brand-red">
              Unable to load menu
            </h1>
            <p className="mt-3 text-sm text-brand-chocolate-soft">
              {menuLoadError}
            </p>
          </div>
        </div>
        <Footer />
      </main>
    );
  }

  const allItems: MenuItem[] = menuRows.map((item) => {
    const cafe = Array.isArray(item.cafes) ? item.cafes[0] : item.cafes;
    const cat = Array.isArray(item.menu_categories)
      ? item.menu_categories[0]
      : item.menu_categories;

    return {
      id: item.id,
      name: item.name,
      description: item.description,
      price: Number(item.price),
      discount_percentage: clampDiscountPercentage(
        Number(item.discount_percentage ?? 0)
      ),
      image_url: item.image_url,
      is_available: item.is_available,
      cafe_id: item.cafe_id,
      cafe_name: cafe?.name ?? "Campus Cafe",
      category_id: item.category_id ?? cat?.id ?? null,
      category_name: cat?.name ?? "Uncategorized",
      global_food_category_id: item.global_food_category_id ?? null,
    };
  });

  const filteredItems =
    selectedGlobalCategory && globalColumnAvailable
      ? allItems.filter(
          (item) => item.global_food_category_id === selectedGlobalCategory.id
        )
      : selectedGlobalCategory && !globalColumnAvailable
        ? []
        : allItems;

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader {...headerProps} />

      <section className="border-b border-brand-cream-deep bg-white">
        <div className="mx-auto max-w-7xl px-5 py-10 lg:px-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <span className="inline-flex rounded-full bg-brand-yellow/25 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
                Explore Menu
              </span>

              <h1 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
                {selectedGlobalCategory
                  ? selectedGlobalCategory.name
                  : "All Campus Food & Drinks"}
              </h1>

              <p className="mt-2 max-w-2xl text-sm leading-6 text-brand-chocolate-soft sm:text-base">
                {selectedGlobalCategory
                  ? selectedGlobalCategory.description
                  : "Browse live dishes from every active DIU cafe. Global categories are separate from each cafe's own menu sections."}
              </p>
            </div>

            <Link
              href="/cafes"
              className="inline-flex w-fit rounded-xl border border-brand-chocolate/20 bg-brand-cream px-5 py-2.5 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
            >
              Browse Cafes
            </Link>
          </div>

          {/* Global Food Category Filter Pills */}
          <div className="mt-6 flex flex-wrap gap-2">
            <Link
              href="/menu"
              className={`rounded-full px-4 py-2 text-xs font-extrabold transition ${
                !selectedGlobalCategory
                  ? "bg-brand-chocolate text-brand-cream"
                  : "border border-brand-chocolate/15 bg-brand-cream text-brand-chocolate hover:border-brand-red hover:text-brand-red"
              }`}
            >
              All Categories ({allItems.length})
            </Link>

            {globalCategories.map((category) => {
              const isActive = selectedGlobalCategory?.slug === category.slug;
              return (
                <Link
                  key={category.slug}
                  href={`/menu?category=${encodeURIComponent(category.slug)}`}
                  className={`rounded-full px-4 py-2 text-xs font-extrabold transition ${
                    isActive
                      ? "bg-brand-red text-white"
                      : "border border-brand-chocolate/15 bg-brand-cream text-brand-chocolate hover:border-brand-red hover:text-brand-red"
                  }`}
                >
                  {category.name}
                </Link>
              );
            })}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-5 py-10 lg:px-8">
        {selectedGlobalCategory && !globalColumnAvailable && (
          <div className="mb-6 rounded-2xl border border-brand-yellow/60 bg-brand-cream-deep px-5 py-4 text-sm text-brand-chocolate">
            <p className="font-extrabold">
              Global category filtering is awaiting database activation
            </p>
            <p className="mt-1 text-brand-chocolate-soft">
              The connected database has not applied the Phase 34 global
              category migration yet, so we do not guess or invent category
              matches. Use the button below to browse all live dishes.
            </p>
          </div>
        )}

        {filteredItems.length === 0
          ? renderEmptyFoodState(
              selectedGlobalCategory
                ? globalColumnAvailable
                  ? `No cafes have assigned dishes to ${selectedGlobalCategory.name} yet.`
                  : "No items are linked to this global category yet."
                : "No active food items are available across DIU cafes right now.",
              selectedGlobalCategory ? "/menu" : undefined,
              selectedGlobalCategory ? "View All Available Food" : undefined
            )
          : renderFoodGrid(filteredItems, ratingMap, highlightedItemId, true)}
      </section>

      <Footer />
    </main>
  );
}
