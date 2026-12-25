import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import {
  calculateDiscountedPrice,
  clampDiscountPercentage,
} from "@/lib/categories";
import { loadCafeRatingSummaries } from "@/lib/ratings";
import StudentHeader from "@/components/student/StudentHeader";
import AddToCartButton from "@/components/student/AddToCartButton";
import FavoriteCafeButton from "@/components/student/FavoriteCafeButton";
import FavoriteFoodButton from "@/components/student/FavoriteFoodButton";
import Footer from "@/components/Footer";

type CafeDetailProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ section?: string }>;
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

function getStatusBadge(status: string | null, isActive: boolean) {
  if (!isActive || status === "hidden") {
    return {
      label: "Closed",
      className: "bg-red-50 text-brand-red border border-brand-red/25",
    };
  }
  if (status === "paused") {
    return {
      label: "Paused",
      className: "bg-amber-50 text-amber-800 border border-amber-300",
    };
  }
  return {
    label: "Open",
    className:
      "bg-brand-yellow/30 text-brand-chocolate border border-brand-yellow/60",
  };
}

export default async function CafeDetailPage({
  params,
  searchParams,
}: CafeDetailProps) {
  const { id: cafeId } = await params;
  const { section: activeSectionId } = await searchParams;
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

  const { data: cafe, error: cafeError } = await supabase
    .from("cafes")
    .select(
      "id, name, description, location, phone_number, logo_url, status, is_active"
    )
    .eq("id", cafeId)
    .eq("is_active", true)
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
              className="mt-6 inline-flex rounded-xl bg-brand-red px-5 py-3 text-sm font-bold text-white transition hover:bg-brand-red-dark"
            >
              Back to Cafes
            </Link>
          </div>
        </div>

        <Footer />
      </main>
    );
  }

  const [cafeRatingMap, { data: ratingData }, { data: categoryData }, { data: menuData }] =
    await Promise.all([
      loadCafeRatingSummaries(supabase, [cafe.id]),
      supabase.rpc("get_menu_item_rating_summary"),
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

  const cafeRating = cafeRatingMap.get(cafe.id);
  const badge = getStatusBadge(cafe.status, cafe.is_active);
  const shopCategories = (categoryData ?? []) as ShopCategory[];

  const ratingMap = new Map<string, RatingSummary>();
  for (const row of (ratingData ?? []) as RatingSummary[]) {
    ratingMap.set(row.menu_item_id, row);
  }

  const allItems = (menuData ?? []).map((item) => {
    const cat = Array.isArray(item.menu_categories)
      ? item.menu_categories[0]
      : item.menu_categories;

    return {
      id: item.id,
      name: item.name,
      description: item.description,
      price: Number(item.price),
      discount_percentage: clampDiscountPercentage(item.discount_percentage),
      image_url: item.image_url,
      is_available: item.is_available,
      category_id: item.category_id ?? cat?.id ?? null,
      category_name: cat?.name ?? "Uncategorized",
    };
  });

  const filteredItems = activeSectionId
    ? allItems.filter((item) => item.category_id === activeSectionId)
    : allItems;

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader {...headerProps} />

      {/* Cafe Details Banner */}
      <section className="border-b border-brand-cream-deep bg-white">
        <div className="mx-auto max-w-7xl px-5 py-10 lg:px-8">
          <Link
            href="/cafes"
            className="text-sm font-bold text-brand-red transition hover:text-brand-red-dark"
          >
            ← All DIU Cafes
          </Link>

          <div className="mt-6 flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
              <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-3xl border border-brand-cream-deep bg-brand-cream sm:h-28 sm:w-28">
                {cafe.logo_url ? (
                  <img
                    src={cafe.logo_url}
                    alt={`${cafe.name} logo`}
                    fetchPriority="high"
                    className="h-full w-full object-contain p-2.5"
                  />
                ) : (
                  <span className="text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft">
                    Cafe
                  </span>
                )}
              </div>

              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-extrabold ${badge.className}`}
                  >
                    {badge.label}
                  </span>

                  {cafeRating && cafeRating.rating_count > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-brand-cream px-3 py-1 text-xs font-extrabold text-brand-chocolate">
                      <span aria-hidden="true" className="text-brand-yellow">
                        ★
                      </span>
                      {cafeRating.average_rating.toFixed(1)}{" "}
                      <span className="font-semibold text-brand-chocolate-soft">
                        ({cafeRating.rating_count}{" "}
                        {cafeRating.rating_count === 1 ? "rating" : "ratings"})
                      </span>
                    </span>
                  ) : (
                    <span className="rounded-full bg-brand-cream px-3 py-1 text-xs font-semibold text-brand-chocolate-soft">
                      No ratings yet
                    </span>
                  )}
                </div>

                <h1 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
                  {cafe.name}
                </h1>

                {cafe.description && (
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-brand-chocolate-soft sm:text-base">
                    {cafe.description}
                  </p>
                )}

                <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-brand-chocolate-soft">
                  <p>
                    <span className="font-bold text-brand-chocolate">
                      Address:
                    </span>{" "}
                    {cafe.location || "Not listed"}
                  </p>
                  <p>
                    <span className="font-bold text-brand-chocolate">
                      Contact:
                    </span>{" "}
                    {cafe.phone_number || "Not listed"}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-3">
              <FavoriteCafeButton
                cafeId={cafe.id}
                redirectPath={`/cafes/${cafe.id}`}
              />
              <Link
                href={`/menu?cafe=${encodeURIComponent(cafe.id)}`}
                className="inline-flex h-10 items-center rounded-xl bg-brand-chocolate px-4 text-xs font-bold text-brand-cream transition hover:bg-brand-red"
              >
                Open in Full Menu
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Shop-Specific Menu Categories (separate from global food categories) */}
      <section className="mx-auto max-w-7xl px-5 py-10 lg:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
              Shop-specific categories
            </p>
            <h2 className="mt-1 text-2xl font-black text-brand-chocolate">
              Menu from {cafe.name}
            </h2>
          </div>

          <p className="text-xs font-semibold text-brand-chocolate-soft">
            Showing {filteredItems.length}{" "}
            {filteredItems.length === 1 ? "item" : "items"}
          </p>
        </div>

        {shopCategories.length > 0 && (
          <div className="mt-5 flex flex-wrap gap-2">
            <Link
              href={`/cafes/${encodeURIComponent(cafe.id)}`}
              className={`rounded-full px-4 py-2 text-xs font-extrabold transition ${
                !activeSectionId
                  ? "bg-brand-chocolate text-brand-cream"
                  : "border border-brand-chocolate/15 bg-white text-brand-chocolate hover:border-brand-red hover:text-brand-red"
              }`}
            >
              All Sections ({allItems.length})
            </Link>

            {shopCategories.map((cat) => {
              const count = allItems.filter(
                (item) => item.category_id === cat.id
              ).length;
              const isSelected = activeSectionId === cat.id;

              return (
                <Link
                  key={cat.id}
                  href={`/cafes/${encodeURIComponent(cafe.id)}?section=${encodeURIComponent(cat.id)}`}
                  className={`rounded-full px-4 py-2 text-xs font-extrabold transition ${
                    isSelected
                      ? "bg-brand-red text-white"
                      : "border border-brand-chocolate/15 bg-white text-brand-chocolate hover:border-brand-red hover:text-brand-red"
                  }`}
                >
                  {cat.name} ({count})
                </Link>
              );
            })}
          </div>
        )}

        {filteredItems.length === 0 ? (
          <div className="mt-8 rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
            <p className="text-xl font-black text-brand-chocolate">
              There is no food available right now.
            </p>
            <p className="mt-2 text-sm text-brand-chocolate-soft">
              {activeSectionId
                ? "No active food items exist in this shop section right now."
                : "This cafe has not published any active food items yet."}
            </p>
            {activeSectionId && (
              <Link
                href={`/cafes/${encodeURIComponent(cafe.id)}`}
                className="mt-5 inline-flex rounded-xl bg-brand-red px-5 py-2.5 text-xs font-bold text-white transition hover:bg-brand-red-dark"
              >
                Show All Menu Items
              </Link>
            )}
          </div>
        ) : (
          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredItems.map((item) => {
              const rating = ratingMap.get(item.id);
              const finalPrice = calculateDiscountedPrice(
                item.price,
                item.discount_percentage
              );

              return (
                <article
                  key={item.id}
                  className="flex flex-col overflow-hidden rounded-3xl border border-brand-chocolate/10 bg-white shadow-sm transition hover:border-brand-yellow hover:shadow-lg"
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
                      <FavoriteFoodButton
                        menuItemId={item.id}
                        foodName={item.name}
                        redirectPath={`/cafes/${encodeURIComponent(cafe.id)}`}
                      />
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
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-brand-red">
                      {item.category_name}
                    </p>

                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <h3 className="min-w-0 flex-1 text-lg font-black text-brand-chocolate">
                        {item.name}
                      </h3>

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

                    {item.description && (
                      <p className="mt-1.5 line-clamp-2 text-sm leading-6 text-brand-chocolate-soft">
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
                          cafeId={cafe.id}
                          cafeName={cafe.name}
                          available={item.is_available}
                        />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <Footer />
    </main>
  );
}
