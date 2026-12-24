import type { SupabaseClient } from "@supabase/supabase-js";

export type CafeRatingSummary = {
  cafe_id: string;
  average_rating: number;
  rating_count: number;
};

/**
 * Computes real per-cafe average rating & count directly from public `food_ratings`
 * rows (RLS allows public SELECT) joined in memory with `menu_items`.
 * Never invents placeholder scores; cafes without ratings are omitted from the map.
 */
export async function loadCafeRatingSummaries(
  supabase: SupabaseClient,
  cafeIds: string[]
): Promise<Map<string, CafeRatingSummary>> {
  const result = new Map<string, CafeRatingSummary>();

  if (cafeIds.length === 0) {
    return result;
  }

  const { data: itemRows, error: itemError } = await supabase
    .from("menu_items")
    .select("id, cafe_id")
    .in("cafe_id", cafeIds);

  if (itemError || !itemRows || itemRows.length === 0) {
    return result;
  }

  const cafeByItemId = new Map<string, string>();
  const itemIds: string[] = [];

  for (const row of itemRows) {
    if (row.id && row.cafe_id) {
      cafeByItemId.set(String(row.id), String(row.cafe_id));
      itemIds.push(String(row.id));
    }
  }

  if (itemIds.length === 0) {
    return result;
  }

  const { data: ratingRows, error: ratingError } = await supabase
    .from("food_ratings")
    .select("menu_item_id, rating")
    .in("menu_item_id", itemIds);

  if (ratingError || !ratingRows || ratingRows.length === 0) {
    return result;
  }

  const totals = new Map<string, { sum: number; count: number }>();

  for (const row of ratingRows) {
    const cafeId = cafeByItemId.get(String(row.menu_item_id ?? ""));
    const score = Number(row.rating);

    if (!cafeId || !Number.isFinite(score) || score <= 0) {
      continue;
    }

    const current = totals.get(cafeId) ?? { sum: 0, count: 0 };
    current.sum += score;
    current.count += 1;
    totals.set(cafeId, current);
  }

  for (const [cafeId, agg] of totals.entries()) {
    if (agg.count > 0) {
      result.set(cafeId, {
        cafe_id: cafeId,
        average_rating: agg.sum / agg.count,
        rating_count: agg.count,
      });
    }
  }

  return result;
}
