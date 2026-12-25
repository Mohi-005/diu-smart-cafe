"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatPublicDisplayToken } from "@/lib/display-token";

type PendingRatingItem = {
  order_id: string;
  token_code: string;
  menu_item_id: string;
  food_name: string;
  rating: number | null;
  order_created_at: string;
};

const SKIPPED_LOCAL_KEY = "diu-smart-cafe-skipped-review-orders";
const supabase = createClient();

function readLocalSkippedIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(SKIPPED_LOCAL_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function addLocalSkippedId(orderId: string) {
  if (typeof window === "undefined") return;
  try {
    const next = readLocalSkippedIds();
    next.add(orderId);
    window.localStorage.setItem(
      SKIPPED_LOCAL_KEY,
      JSON.stringify(Array.from(next).slice(-200))
    );
  } catch {
    // Ignore restricted storage errors.
  }
}

export default function StudentRatingGate() {
  const [checked, setChecked] = useState(false);
  const [items, setItems] = useState<PendingRatingItem[]>([]);
  const [dismissedOrderIds, setDismissedOrderIds] = useState<Set<string>>(
    () => new Set()
  );
  const [draftRatings, setDraftRatings] = useState<Record<string, number | null>>(
    {}
  );
  const [draftReviews, setDraftReviews] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadPendingRatings = useCallback(async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      setItems([]);
      setChecked(true);
      return;
    }

    const { data, error: rpcError } = await supabase.rpc(
      "get_student_pending_rating_items"
    );

    if (rpcError) {
      setChecked(true);
      return;
    }

    const localSkipped = readLocalSkippedIds();
    const nextItems = (Array.isArray(data) ? (data as PendingRatingItem[]) : [])
      .filter((item) => !localSkipped.has(item.order_id));

    setItems(nextItems);
    setChecked(true);
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => {
      void loadPendingRatings();
    }, 0);

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !saving) {
        void loadPendingRatings();
      }
    }, 5000);

    const visibilityHandler = () => {
      if (document.visibilityState === "visible" && !saving) {
        void loadPendingRatings();
      }
    };

    document.addEventListener("visibilitychange", visibilityHandler);

    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibilityHandler);
    };
  }, [loadPendingRatings, saving]);

  const visibleItems = useMemo(
    () => items.filter((item) => !dismissedOrderIds.has(item.order_id)),
    [items, dismissedOrderIds]
  );

  const pendingOrder = visibleItems[0] ?? null;

  const pendingItemsForOrder = useMemo(() => {
    if (!pendingOrder) return [];
    return visibleItems.filter(
      (item) => item.order_id === pendingOrder.order_id
    );
  }, [visibleItems, pendingOrder]);

  const hasAnyRating = pendingItemsForOrder.some((item) =>
    Boolean(draftRatings[item.menu_item_id] ?? item.rating)
  );

  async function handleSkip() {
    if (!pendingOrder) return;
    const orderId = pendingOrder.order_id;

    // Close immediately so navigation or future orders are never blocked.
    addLocalSkippedId(orderId);
    setDismissedOrderIds((current) => {
      const next = new Set(current);
      next.add(orderId);
      return next;
    });
    setItems((current) => current.filter((item) => item.order_id !== orderId));
    setError("");
    setMessage("");

    // Persist skip on server when Phase 36 RPC is active (best-effort, non-blocking).
    try {
      await supabase.rpc("skip_order_review", { p_order_id: orderId });
    } catch {
      // Local dismissal already keeps UX unblocked.
    }
  }

  async function submitRatings() {
    if (!hasAnyRating || saving || !pendingOrder) return;

    setSaving(true);
    setError("");
    setMessage("");

    const ratedItems = pendingItemsForOrder.filter((item) =>
      Boolean(draftRatings[item.menu_item_id] ?? item.rating)
    );

    for (const item of ratedItems) {
      const rating = draftRatings[item.menu_item_id] ?? item.rating;
      if (!rating) continue;

      const { error: rpcError } = await supabase.rpc("submit_food_rating", {
        p_order_id: item.order_id,
        p_menu_item_id: item.menu_item_id,
        p_rating: rating,
        p_review: draftReviews[item.menu_item_id]?.trim() || null,
      });

      if (rpcError) {
        setError(rpcError.message);
        setSaving(false);
        return;
      }
    }

    // Also mark unrated remaining items of this order as skipped so it won't re-prompt.
    if (ratedItems.length < pendingItemsForOrder.length) {
      addLocalSkippedId(pendingOrder.order_id);
      try {
        await supabase.rpc("skip_order_review", {
          p_order_id: pendingOrder.order_id,
        });
      } catch {
        // Non-blocking
      }
    }

    setMessage("Thank you! Your optional review has been saved.");
    setDismissedOrderIds((current) => {
      const next = new Set(current);
      next.add(pendingOrder.order_id);
      return next;
    });
    setItems((current) =>
      current.filter((item) => item.order_id !== pendingOrder.order_id)
    );
    setSaving(false);
  }

  if (!checked || !pendingOrder || pendingItemsForOrder.length === 0) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#3A1F16]/55 px-4 py-6 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="optional-rating-title"
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-brand-yellow/70 bg-white shadow-2xl"
      >
        <div className="border-b border-brand-cream-deep bg-brand-cream px-6 py-5 sm:px-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-amber-700">
                Optional Food Review
              </p>

              <h2
                id="optional-rating-title"
                className="mt-1.5 text-xl font-black text-brand-chocolate sm:text-2xl"
              >
                How was your collected order?
              </h2>
            </div>

            <button
              type="button"
              onClick={handleSkip}
              aria-label="Close review prompt"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-brand-yellow/70 bg-white text-lg font-bold text-slate-600 transition hover:bg-amber-100 hover:text-brand-chocolate"
            >
              ×
            </button>
          </div>

          <p className="mt-2 text-sm leading-6 text-amber-900">
            Rate any item from 1–5 stars or skip anytime. Written comments are
            optional and visible only to Admin.
          </p>

          <p className="mt-2 text-xs font-bold text-slate-700">
            Order Token: {formatPublicDisplayToken(pendingOrder)}
          </p>
        </div>

        <div className="overflow-y-auto px-6 py-5 sm:px-7">
          <div className="space-y-4">
            {pendingItemsForOrder.map((item) => {
              const selectedRating =
                draftRatings[item.menu_item_id] ?? item.rating ?? null;

              return (
                <div
                  key={item.menu_item_id}
                  className="rounded-2xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-black text-brand-chocolate">
                      {item.food_name}
                    </h3>
                    <span className="text-xs font-semibold text-brand-chocolate-soft">
                      {selectedRating ? `${selectedRating}/5` : "Optional"}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() =>
                          setDraftRatings((current) => ({
                            ...current,
                            [item.menu_item_id]: value,
                          }))
                        }
                        className={`h-10 w-10 rounded-xl text-lg font-black transition ${
                          selectedRating !== null &&
                          selectedRating !== undefined &&
                          value <= selectedRating
                            ? "bg-brand-yellow text-brand-chocolate"
                            : "border border-slate-300 bg-white text-slate-400 hover:bg-amber-50 hover:text-amber-500"
                        }`}
                        aria-label={`Rate ${item.food_name} ${value} out of 5`}
                      >
                        ★
                      </button>
                    ))}
                  </div>

                  <textarea
                    value={draftReviews[item.menu_item_id] ?? ""}
                    onChange={(event) =>
                      setDraftReviews((current) => ({
                        ...current,
                        [item.menu_item_id]: event.target.value,
                      }))
                    }
                    rows={2}
                    maxLength={1000}
                    placeholder="Optional private comment (visible to Admin only)"
                    className="mt-3 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-amber-500 focus:ring-4 focus:ring-amber-100"
                  />
                </div>
              );
            })}
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          {message && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-700">
              {message}
            </div>
          )}

          <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row">
            <button
              type="button"
              onClick={handleSkip}
              disabled={saving}
              className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50 sm:w-auto"
            >
              Skip
            </button>

            <button
              type="button"
              onClick={submitRatings}
              disabled={!hasAnyRating || saving}
              className="flex-1 rounded-xl bg-amber-500 px-5 py-3 text-sm font-black text-white transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving
                ? "Submitting..."
                : hasAnyRating
                  ? "Submit Review"
                  : "Select stars or click Skip"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
