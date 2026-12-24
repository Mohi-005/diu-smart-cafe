import type { SupabaseClient } from "@supabase/supabase-js";

export type GlobalFoodCategory = {
  id: string;
  slug: string;
  name: string;
  description: string;
  default_image_path: string;
  display_order: number;
  is_active: boolean;
};

/**
 * Approved system-wide food categories matching Phase 34 SQL seed data.
 * These are kept strictly separate from each cafe's shop-specific menu_categories.
 */
export const DEFAULT_GLOBAL_FOOD_CATEGORIES: GlobalFoodCategory[] = [
  {
    id: "global-bangla-food",
    slug: "bangla-food",
    name: "Bangla Food",
    description: "Khichuri, rice platters, curries and traditional comfort meals.",
    default_image_path: "/images/categories/bangla-food.webp",
    display_order: 1,
    is_active: true,
  },
  {
    id: "global-fast-food",
    slug: "fast-food",
    name: "Fast Food",
    description: "Burgers, pizza, crispy fries and campus-favourite sandwiches.",
    default_image_path: "/images/categories/fast-food.webp",
    display_order: 2,
    is_active: true,
  },
  {
    id: "global-drinks",
    slug: "drinks",
    name: "Drinks",
    description: "Cold coffee, milkshakes, fresh juices and chilled beverages.",
    default_image_path: "/images/categories/drinks.webp",
    display_order: 3,
    is_active: true,
  },
  {
    id: "global-dessert",
    slug: "dessert",
    name: "Dessert",
    description: "Cakes, pastries, brownies and sweet treats after class.",
    default_image_path: "/images/categories/dessert.webp",
    display_order: 4,
    is_active: true,
  },
  {
    id: "global-snacks",
    slug: "snacks",
    name: "Snacks",
    description: "Singara, samosa, rolls and quick bites between lectures.",
    default_image_path: "/images/categories/snacks.webp",
    display_order: 5,
    is_active: true,
  },
];

const DESCRIPTION_BY_SLUG = new Map(
  DEFAULT_GLOBAL_FOOD_CATEGORIES.map((category) => [
    category.slug,
    category.description,
  ])
);

/**
 * Checks whether a PostgREST / PostgreSQL error indicates a Phase 34 table or column
 * has not been applied to the connected database yet.
 */
export function isMissingSchemaError(
  error: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!error) {
    return false;
  }

  const code = error.code ?? "";
  if (
    code === "42P01" ||
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205"
  ) {
    return true;
  }

  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("does not exist") ||
    message.includes("schema cache") ||
    message.includes("could not find the table") ||
    message.includes("could not find the column")
  );
}

/**
 * Loads active global food categories from Supabase when Phase 34 is available,
 * gracefully falling back to the 5 approved static category definitions otherwise.
 */
export async function loadGlobalFoodCategories(
  supabase: SupabaseClient
): Promise<{
  categories: GlobalFoodCategory[];
  fromDatabase: boolean;
}> {
  const { data, error } = await supabase
    .from("global_food_categories")
    .select("id, slug, name, default_image_path, display_order, is_active")
    .eq("is_active", true)
    .order("display_order", { ascending: true });

  if (error || !Array.isArray(data) || data.length === 0) {
    return {
      categories: DEFAULT_GLOBAL_FOOD_CATEGORIES,
      fromDatabase: false,
    };
  }

  return {
    categories: data.map((row) => {
      const slug = String(row.slug ?? "");
      return {
        id: String(row.id ?? slug),
        slug,
        name: String(row.name ?? slug),
        description:
          DESCRIPTION_BY_SLUG.get(slug) ??
          "Explore dishes in this category across DIU cafes.",
        default_image_path:
          typeof row.default_image_path === "string" &&
          row.default_image_path.trim().length > 0
            ? row.default_image_path
            : `/images/categories/${slug}.webp`,
        display_order: Number(row.display_order ?? 99),
        is_active: Boolean(row.is_active ?? true),
      };
    }),
    fromDatabase: true,
  };
}

export function clampDiscountPercentage(discount: number | null | undefined) {
  const value = Number(discount ?? 0);
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

export function calculateDiscountedPrice(
  price: number,
  discountPercentage: number | null | undefined
) {
  const safePrice = Number.isFinite(price) ? price : 0;
  const discount = clampDiscountPercentage(discountPercentage);
  return discount > 0 ? safePrice * (1 - discount / 100) : safePrice;
}
