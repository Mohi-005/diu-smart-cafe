import {
  calculateDiscountedPrice,
  clampDiscountPercentage,
} from "@/lib/categories";

export const MAX_REORDER_QUANTITY = 20;

export type ReorderHistoryItem = {
  menu_item_id: string;
  quantity: number;
};

export type ReorderLiveMenuItem = {
  id: string;
  name: string;
  price: number | string;
  discount_percentage?: number | string | null;
  image_url: string | null;
  is_available: boolean;
  is_active: boolean;
  cafe_id: string;
};

export type ReorderLiveCafe = {
  id: string;
  name: string;
  is_active: boolean;
  status: string | null;
};

export type ReorderCartPayload = {
  id: string;
  name: string;
  price: number;
  image_url: string | null;
  cafe_id: string;
  cafe_name: string;
  quantity: number;
};

export type ReorderSkippedItem = {
  menu_item_id: string;
  name: string;
  reason: string;
};

export type ReorderPlan = {
  cafeAvailable: boolean;
  itemsToAdd: ReorderCartPayload[];
  skipped: ReorderSkippedItem[];
  quantityAdjusted: Array<{ name: string; requested: number; applied: number }>;
};

export function isCafeOrderable(cafe: ReorderLiveCafe | null | undefined): boolean {
  if (!cafe) return false;
  if (!cafe.is_active) return false;
  if (cafe.status === "hidden" || cafe.status === "paused") return false;
  return true;
}

/**
 * Pure Quick Reorder planner.
 * - Always resolves live menu price & current discount (never historical price).
 * - Skips missing, inactive, or sold-out items with explicit reasons.
 * - Respects MAX_REORDER_QUANTITY (20) per item.
 */
export function planQuickReorder(
  orderItems: ReorderHistoryItem[],
  liveItemsById: Map<string, ReorderLiveMenuItem>,
  liveCafe: ReorderLiveCafe | null | undefined
): ReorderPlan {
  if (!isCafeOrderable(liveCafe) || !liveCafe) {
    return {
      cafeAvailable: false,
      itemsToAdd: [],
      skipped: orderItems.map((oi) => ({
        menu_item_id: oi.menu_item_id,
        name: liveItemsById.get(oi.menu_item_id)?.name ?? "Menu item",
        reason: "Cafe is currently unavailable",
      })),
      quantityAdjusted: [],
    };
  }

  const itemsToAdd: ReorderCartPayload[] = [];
  const skipped: ReorderSkippedItem[] = [];
  const quantityAdjusted: Array<{
    name: string;
    requested: number;
    applied: number;
  }> = [];

  for (const historyItem of orderItems) {
    const live = liveItemsById.get(historyItem.menu_item_id);

    if (!live || live.cafe_id !== liveCafe.id) {
      skipped.push({
        menu_item_id: historyItem.menu_item_id,
        name: live?.name ?? "Unavailable item",
        reason: "No longer on menu",
      });
      continue;
    }

    if (!live.is_active) {
      skipped.push({
        menu_item_id: live.id,
        name: live.name,
        reason: "Removed from active menu",
      });
      continue;
    }

    if (!live.is_available) {
      skipped.push({
        menu_item_id: live.id,
        name: live.name,
        reason: "Currently sold out",
      });
      continue;
    }

    const requestedQty = Math.max(1, Number(historyItem.quantity) || 1);
    const appliedQty = Math.min(MAX_REORDER_QUANTITY, requestedQty);
    if (appliedQty < requestedQty) {
      quantityAdjusted.push({
        name: live.name,
        requested: requestedQty,
        applied: appliedQty,
      });
    }

    const discount = clampDiscountPercentage(
      Number(live.discount_percentage ?? 0)
    );
    const livePrice = calculateDiscountedPrice(Number(live.price), discount);

    itemsToAdd.push({
      id: live.id,
      name: live.name,
      price: livePrice,
      image_url: live.image_url,
      cafe_id: liveCafe.id,
      cafe_name: liveCafe.name,
      quantity: appliedQty,
    });
  }

  return {
    cafeAvailable: true,
    itemsToAdd,
    skipped,
    quantityAdjusted,
  };
}
