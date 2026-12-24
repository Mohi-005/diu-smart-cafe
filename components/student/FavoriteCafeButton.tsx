"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";

type FavoriteCafeButtonProps = {
  cafeId: string;
  redirectPath?: string;
};

type FavState =
  | "loading"
  | "guest"
  | "unavailable"
  | "not-student"
  | "ready";

export default function FavoriteCafeButton({
  cafeId,
  redirectPath,
}: FavoriteCafeButtonProps) {
  const [state, setState] = useState<FavState>("loading");
  const [isFavorite, setIsFavorite] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function loadStatus() {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!active) {
        return;
      }

      if (!user) {
        setState("guest");
        return;
      }

      setUserId(user.id);

      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle();

      if (!active) {
        return;
      }

      if (profile?.role !== "student") {
        setState("not-student");
        return;
      }

      const { data, error } = await supabase
        .from("student_favorite_cafes")
        .select("cafe_id")
        .eq("student_id", user.id)
        .eq("cafe_id", cafeId)
        .maybeSingle();

      if (!active) {
        return;
      }

      if (error) {
        if (isMissingSchemaError(error)) {
          setState("unavailable");
        } else {
          setMessage("Could not check favourite status.");
          setState("unavailable");
        }
        return;
      }

      setIsFavorite(Boolean(data));
      setState("ready");
    }

    void loadStatus();

    return () => {
      active = false;
    };
  }, [cafeId]);

  async function handleToggle() {
    if (saving || state !== "ready" || !userId) {
      return;
    }

    setSaving(true);
    setMessage("");

    try {
      const supabase = createClient();

      if (isFavorite) {
        const { error } = await supabase
          .from("student_favorite_cafes")
          .delete()
          .eq("student_id", userId)
          .eq("cafe_id", cafeId);

        if (error) {
          if (isMissingSchemaError(error)) {
            setState("unavailable");
            return;
          }
          setMessage("Unable to remove favourite right now.");
          return;
        }

        setIsFavorite(false);
      } else {
        const { error } = await supabase
          .from("student_favorite_cafes")
          .insert({
            student_id: userId,
            cafe_id: cafeId,
          });

        if (error) {
          if (isMissingSchemaError(error)) {
            setState("unavailable");
            return;
          }
          setMessage("Unable to save favourite right now.");
          return;
        }

        setIsFavorite(true);
      }
    } finally {
      setSaving(false);
    }
  }

  if (state === "not-student") {
    return null;
  }

  if (state === "loading") {
    return (
      <span className="inline-flex h-10 items-center rounded-xl border border-brand-cream-deep bg-brand-cream px-4 text-xs font-bold text-brand-chocolate-soft">
        Loading...
      </span>
    );
  }

  if (state === "guest") {
    const target = redirectPath ?? `/cafes/${encodeURIComponent(cafeId)}`;
    return (
      <Link
        href={`/login?redirect=${encodeURIComponent(target)}`}
        className="inline-flex h-10 items-center gap-2 rounded-xl border border-brand-chocolate/20 bg-white px-4 text-xs font-bold text-brand-chocolate transition hover:border-brand-red hover:bg-brand-cream hover:text-brand-red"
      >
        <span aria-hidden="true">♡</span>
        Save Favourite
      </Link>
    );
  }

  if (state === "unavailable") {
    return (
      <span
        title="Favourites will be enabled once the Phase 34 database update is applied."
        className="inline-flex h-10 cursor-not-allowed items-center gap-2 rounded-xl border border-brand-chocolate/15 bg-brand-cream px-4 text-xs font-bold text-brand-chocolate-soft"
      >
        <span aria-hidden="true">♡</span>
        Favourites Coming Soon
      </span>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={handleToggle}
        disabled={saving}
        aria-pressed={isFavorite}
        className={`inline-flex h-10 items-center gap-2 rounded-xl border px-4 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-60 ${
          isFavorite
            ? "border-brand-red bg-brand-red text-white hover:bg-brand-red-dark"
            : "border-brand-chocolate/20 bg-white text-brand-chocolate hover:border-brand-red hover:bg-brand-cream hover:text-brand-red"
        }`}
      >
        <span aria-hidden="true">{isFavorite ? "♥" : "♡"}</span>
        {saving
          ? "Saving..."
          : isFavorite
            ? "Favourited"
            : "Add to Favourites"}
      </button>

      {message && (
        <p className="text-[11px] font-medium text-brand-red">{message}</p>
      )}
    </div>
  );
}
