"use client";

import Link from "next/link";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useCart } from "./CartProvider";
import {
  type ReorderHistoryItem,
  type ReorderLiveCafe,
  type ReorderLiveMenuItem,
  type ReorderSkippedItem,
  planQuickReorder,
} from "./quick-reorder-helpers";

type QuickReorderButtonProps = {
  orderId: string;
  cafeId: string;
  className?: string;
};

/**
 * Populates the student's existing CartProvider from a collected order using
 * strictly current live menu prices, availability, and cafe status.
 * - Never creates an order automatically.
 * - Never bypasses single-cafe cart restriction (triggers global cross-cafe toast).
 */
export default function QuickReorderButton({
  orderId,
  cafeId,
  className = "",
}: QuickReorderButtonProps) {
  const { addToCart } = useCart();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<{
    addedCount: number;
    skipped: ReorderSkippedItem[];
    adjusted: Array<{ name: string; requested: number; applied: number }>;
  } | null>(null);

  async function handleReorder() {
    if (loading) return;
    setLoading(true);
    setError("");
    setSummary(null);

    try {
      const supabase = createClient();

      const { data: orderItemsData, error: itemsError } = await supabase
        .from("order_items")
        .select("menu_item_id, quantity")
        .eq("order_id", orderId);

      if (itemsError) {
        setError("Could not load items from this order.");
        return;
      }

      const historyItems = (orderItemsData ?? []) as ReorderHistoryItem[];
      if (historyItems.length === 0) {
        setError("No items were found for this order.");
        return;
      }

      const itemIds = Array.from(
        new Set(historyItems.map((row) => row.menu_item_id).filter(Boolean))
      );

      const [cafeRes, menuRes] = await Promise.all([
        supabase
          .from("cafes")
          .select("id, name, is_active, status")
          .eq("id", cafeId)
          .maybeSingle(),
        supabase
          .from("menu_items")
          .select(
            "id, name, price, discount_percentage, image_url, is_available, is_active, cafe_id"
          )
          .in("id", itemIds),
      ]);

      if (cafeRes.error || menuRes.error) {
        setError("Could not verify current menu availability.");
        return;
      }

      const liveItemsById = new Map<string, ReorderLiveMenuItem>();
      for (const row of (menuRes.data ?? []) as ReorderLiveMenuItem[]) {
        liveItemsById.set(row.id, row);
      }

      const plan = planQuickReorder(
        historyItems,
        liveItemsById,
        cafeRes.data as ReorderLiveCafe | null
      );

      if (!plan.cafeAvailable) {
        setError("This cafe is currently closed or unavailable for ordering.");
        return;
      }

      if (plan.itemsToAdd.length === 0) {
        setSummary({
          addedCount: 0,
          skipped: plan.skipped,
          adjusted: [],
        });
        return;
      }

      let addedCount = 0;
      for (const payload of plan.itemsToAdd) {
        const result = addToCart(payload);
        if (!result.success) {
          if (result.code === "CROSS_CAFE_CONFLICT") {
            // Global CartProvider cross-cafe warning toast already fired; keep cart untouched.
            return;
          }
          setError(result.message ?? "Unable to add items to cart.");
          return;
        }
        addedCount += 1;
      }

      setSummary({
        addedCount,
        skipped: plan.skipped,
        adjusted: plan.quantityAdjusted,
      });
    } catch {
      setError("Something went wrong while reordering. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => void handleReorder()}
        disabled={loading}
        className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-red/35 bg-brand-cream px-4 py-2.5 text-sm font-extrabold text-brand-red transition hover:border-brand-red hover:bg-brand-red hover:text-white disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
      >
        {loading ? "Checking menu..." : "Quick Reorder"}
      </button>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-brand-red/30 bg-red-50 px-3 py-2 text-xs font-semibold text-brand-red-dark"
        >
          {error}
        </p>
      )}

      {summary && (
        <div
          role="status"
          className="rounded-xl border border-brand-yellow/70 bg-brand-cream px-3.5 py-2.5 text-xs text-brand-chocolate"
        >
          {summary.addedCount > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold">
                Added {summary.addedCount} {summary.addedCount === 1 ? "item" : "items"} at current menu prices.
              </p>
              <Link
                href="/cart"
                className="font-extrabold text-brand-red underline underline-offset-2 hover:text-brand-red-dark"
              >
                View Cart →
              </Link>
            </div>
          ) : (
            <p className="font-bold text-brand-red-dark">
              None of the items from this order are currently available.
            </p>
          )}

          {summary.skipped.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-[11px] text-brand-chocolate-soft">
              {summary.skipped.map((item) => (
                <li key={item.menu_item_id}>
                  • Skipped <strong>{item.name}</strong> ({item.reason})
                </li>
              ))}
            </ul>
          )}

          {summary.adjusted.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-[11px] text-brand-chocolate-soft">
              {summary.adjusted.map((adj) => (
                <li key={adj.name}>
                  • <strong>{adj.name}</strong> capped at max qty {adj.applied} (was {adj.requested})
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
