"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

type RatingItem = {
  menu_item_id: string;
  food_name: string;
  rating: number | null;
  draftRating: number | null;
  comment: string;
  submitted: boolean;
};

type RawRatingRow = {
  menu_item_id: string;
  food_name: string;
  rating: number | null;
};

type StudentRatingFormProps = {
  orderId: string;
  onSubmitted?: () => void;
};

const SKIPPED_LOCAL_KEY = "diu-smart-cafe-skipped-review-orders";

function markLocalSkipped(orderId: string) {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(SKIPPED_LOCAL_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const set = new Set<string>(Array.isArray(list) ? list : []);
    set.add(orderId);
    window.localStorage.setItem(
      SKIPPED_LOCAL_KEY,
      JSON.stringify(Array.from(set).slice(-200))
    );
  } catch {
    // Ignore restricted storage errors.
  }
}

export default function StudentRatingForm({
  orderId,
  onSubmitted,
}: StudentRatingFormProps) {
  const [items, setItems] = useState<RatingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadRatings() {
      const supabase = createClient();
      setLoading(true);
      setError("");

      const { data, error: rpcError } = await supabase.rpc(
        "get_student_order_rating_items",
        { p_order_id: orderId }
      );

      if (!active) return;

      if (rpcError) {
        setError(rpcError.message);
        setLoading(false);
        return;
      }

      const rows = Array.isArray(data) ? (data as RawRatingRow[]) : [];
      setItems(
        rows.map((item) => {
          const existing =
            item.rating !== null && item.rating !== undefined
              ? Number(item.rating)
              : null;
          return {
            menu_item_id: item.menu_item_id,
            food_name: item.food_name,
            rating: existing,
            draftRating: existing,
            comment: "",
            submitted: existing !== null,
          };
        })
      );
      setLoading(false);
    }

    void loadRatings();
    return () => {
      active = false;
    };
  }, [orderId]);

  function updateItem(menuItemId: string, patch: Partial<RatingItem>) {
    setItems((current) =>
      current.map((item) =>
        item.menu_item_id === menuItemId ? { ...item, ...patch } : item
      )
    );
  }

  async function handleSkip() {
    setDismissed(true);
    markLocalSkipped(orderId);
    try {
      const supabase = createClient();
      await supabase.rpc("skip_order_review", { p_order_id: orderId });
    } catch {
      // Non-blocking
    }
  }

  async function submitRatings() {
    const supabase = createClient();
    setError("");
    setMessage("");

    const pendingToSubmit = items.filter(
      (item) => !item.submitted && item.draftRating !== null
    );

    if (pendingToSubmit.length === 0) {
      setError("Select at least one star rating, or click Skip.");
      return;
    }

    setSaving(true);

    const submittedIds = new Set<string>();
    for (const item of pendingToSubmit) {
      const { error: rpcError } = await supabase.rpc("submit_food_rating", {
        p_order_id: orderId,
        p_menu_item_id: item.menu_item_id,
        p_rating: item.draftRating,
        p_review: item.comment.trim() || null,
      });

      if (rpcError) {
        setError(rpcError.message);
        setSaving(false);
        return;
      }
      submittedIds.add(item.menu_item_id);
    }

    setItems((current) =>
      current.map((item) =>
        submittedIds.has(item.menu_item_id)
          ? {
              ...item,
              rating: item.draftRating,
              comment: "",
              submitted: true,
            }
          : item
      )
    );
    setMessage("Thank you! Your review has been submitted.");
    setSaving(false);
    onSubmitted?.();
  }

  if (dismissed || loading) {
    if (dismissed) return null;
    return (
      <section className="mt-8 rounded-2xl border border-brand-yellow/60 bg-amber-50 p-6">
        <p className="font-bold text-amber-800">Loading review form...</p>
      </section>
    );
  }

  if (error && items.length === 0) {
    return (
      <section className="mt-8 rounded-2xl border border-red-200 bg-red-50 p-6">
        <p className="font-bold text-red-800">Review unavailable</p>
        <p className="mt-2 text-sm text-red-700">{error}</p>
      </section>
    );
  }

  if (items.length === 0) {
    return null;
  }

  const allSubmitted = items.every((item) => item.submitted);
  const hasDraft = items.some(
    (item) => !item.submitted && item.draftRating !== null
  );

  return (
    <section className="mt-8 rounded-2xl border border-brand-yellow/60 bg-white p-6 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-amber-600">
            Optional Review
          </p>

          <h2 className="mt-1.5 text-2xl font-black text-brand-chocolate">
            Rate your collected food
          </h2>

          <p className="mt-2 text-sm leading-6 text-brand-chocolate-soft">
            Ratings are optional (1–5 stars). Written comments are optional and
            kept private for Admin review only.
          </p>
        </div>

        {!allSubmitted && (
          <button
            type="button"
            onClick={handleSkip}
            aria-label="Close review form"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-lg font-bold text-brand-chocolate-soft transition hover:bg-slate-50 hover:text-slate-900"
          >
            ×
          </button>
        )}
      </div>

      <div className="mt-6 space-y-4">
        {items.map((item) => (
          <div
            key={item.menu_item_id}
            className="rounded-2xl border border-slate-200 p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-bold text-brand-chocolate">{item.food_name}</h3>
              {item.submitted && item.rating !== null && (
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">
                  Rated ★ {item.rating}/5
                </span>
              )}
            </div>

            {!item.submitted && (
              <>
                <div className="mt-3 flex flex-wrap gap-2">
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() =>
                        updateItem(item.menu_item_id, { draftRating: value })
                      }
                      className={`h-10 w-10 rounded-xl text-lg font-black transition ${
                        item.draftRating !== null && value <= item.draftRating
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
                  value={item.comment}
                  onChange={(event) =>
                    updateItem(item.menu_item_id, {
                      comment: event.target.value,
                    })
                  }
                  rows={2}
                  maxLength={1000}
                  placeholder="Optional private comment (visible to Admin only)"
                  className="mt-3 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none focus:border-amber-500 focus:ring-4 focus:ring-amber-100"
                />
              </>
            )}
          </div>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {message && (
        <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">
          {message}
        </div>
      )}

      {!allSubmitted && (
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={submitRatings}
            disabled={saving || !hasDraft}
            className="rounded-xl bg-amber-500 px-5 py-3 text-sm font-black text-white transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? "Submitting..." : "Submit Review"}
          </button>

          <button
            type="button"
            onClick={handleSkip}
            disabled={saving}
            className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
          >
            Skip
          </button>
        </div>
      )}
    </section>
  );
}
