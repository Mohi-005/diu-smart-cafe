"use client";

import { useCallback, useEffect, useState } from "react";

type CafeReviewSummary = {
  cafe_id: string;
  cafe_name: string;
  logo_url: string | null;
  status: string;
  comment_count: number;
  rating_count: number;
  average_rating: number | null;
  latest_comment_at: string | null;
};

type AdminComment = {
  comment_id: string;
  food_rating_id: string;
  cafe_id: string;
  cafe_name: string;
  order_id: string;
  token_code: string;
  menu_item_id: string;
  food_name: string;
  rating: number;
  comment: string;
  student_id: string;
  student_nickname: string;
  student_email: string;
  created_at: string;
};

function formatDateTime(iso: string) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function AdminCommentsPanel() {
  const [phase36Ready, setPhase36Ready] = useState(true);
  const [cafes, setCafes] = useState<CafeReviewSummary[]>([]);
  const [selectedCafe, setSelectedCafe] = useState<CafeReviewSummary | null>(
    null
  );
  const [comments, setComments] = useState<AdminComment[]>([]);
  const [loadingCafes, setLoadingCafes] = useState(true);
  const [loadingComments, setLoadingComments] = useState(false);
  const [error, setError] = useState("");

  const loadCafes = useCallback(async () => {
    setLoadingCafes(true);
    setError("");
    try {
      const res = await fetch("/api/admin/reviews", { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "Unable to load cafe reviews.");
        setLoadingCafes(false);
        return;
      }
      setPhase36Ready(json?.phase36Ready !== false);
      setCafes(Array.isArray(json?.cafes) ? json.cafes : []);
    } catch {
      setError("Network error while loading cafe reviews.");
    } finally {
      setLoadingCafes(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadCafes();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loadCafes]);

  async function openCafe(cafe: CafeReviewSummary) {
    setSelectedCafe(cafe);
    setComments([]);
    setLoadingComments(true);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/reviews?cafeId=${encodeURIComponent(cafe.cafe_id)}`,
        { cache: "no-store" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "Unable to load comments for this cafe.");
        setLoadingComments(false);
        return;
      }
      setPhase36Ready(json?.phase36Ready !== false);
      setComments(Array.isArray(json?.comments) ? json.comments : []);
    } catch {
      setError("Network error while loading comments.");
    } finally {
      setLoadingComments(false);
    }
  }

  return (
    <div className="p-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <h3 className="text-xl font-black text-slate-950">
            Comments / Reviews
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            Private written student comments visible exclusively to Admin.
          </p>
        </div>

        {selectedCafe && (
          <button
            type="button"
            onClick={() => {
              setSelectedCafe(null);
              setComments([]);
            }}
            className="w-fit rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
          >
            ← All Cafes
          </button>
        )}
      </div>

      {!phase36Ready && (
        <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Phase 36 private review migration has not been applied to this
          database yet.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700"
        >
          {error}
        </div>
      )}

      {!selectedCafe ? (
        loadingCafes ? (
          <p className="mt-6 text-sm text-slate-500">Loading cafes...</p>
        ) : cafes.length === 0 ? (
          <p className="mt-6 text-sm text-slate-500">No cafes found.</p>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {cafes.map((cafe) => (
              <button
                key={cafe.cafe_id}
                type="button"
                onClick={() => openCafe(cafe)}
                className="flex flex-col items-start rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:border-amber-400 hover:shadow-md"
              >
                <div className="flex w-full items-center justify-between gap-3">
                  <p className="text-base font-black text-slate-950">
                    {cafe.cafe_name}
                  </p>
                  <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-black text-amber-700">
                    {cafe.comment_count}{" "}
                    {cafe.comment_count === 1 ? "comment" : "comments"}
                  </span>
                </div>

                <p className="mt-2 text-xs text-slate-500">
                  {cafe.rating_count > 0 && cafe.average_rating !== null
                    ? `★ ${cafe.average_rating.toFixed(1)}/5 (${cafe.rating_count} ${cafe.rating_count === 1 ? "rating" : "ratings"})`
                    : "No ratings yet"}
                </p>

                <span className="mt-4 text-xs font-bold text-emerald-700">
                  View reviews →
                </span>
              </button>
            ))}
          </div>
        )
      ) : (
        <div className="mt-6">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 px-5 py-4">
            <h4 className="text-lg font-black text-slate-950">
              {selectedCafe.cafe_name}
            </h4>
            <p className="mt-1 text-xs text-slate-500">
              Sorted newest first · {comments.length}{" "}
              {comments.length === 1 ? "comment" : "comments"}
            </p>
          </div>

          {loadingComments ? (
            <p className="mt-6 text-sm text-slate-500">Loading reviews...</p>
          ) : comments.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <p className="text-sm font-bold text-slate-700">
                No written comments for this cafe yet.
              </p>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {comments.map((entry) => (
                <article
                  key={entry.comment_id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-base font-black text-slate-950">
                        {entry.student_nickname}
                      </p>
                      <p className="text-xs text-slate-500">
                        {entry.student_email}
                      </p>
                    </div>

                    <div className="text-right">
                      <p className="text-xs font-semibold text-slate-500">
                        {formatDateTime(entry.created_at)}
                      </p>
                      <p className="mt-1 text-xs font-bold text-amber-600">
                        ★ {entry.rating}/5 · {entry.food_name}
                      </p>
                    </div>
                  </div>

                  <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-800">
                    {entry.comment}
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
