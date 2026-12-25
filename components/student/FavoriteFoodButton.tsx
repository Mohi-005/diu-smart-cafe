"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useFavoriteFoods } from "./FavoriteFoodsProvider";
import { isSafeLocalRedirect } from "./favorite-foods-helpers";

type FavoriteFoodButtonProps = {
  menuItemId: string;
  foodName: string;
  redirectPath?: string;
  onChanged?: (menuItemId: string, isNowFavorite: boolean) => void;
};

/**
 * Reusable pink heart button positioned at the upper-right corner of food images.
 * - Normal: outlined pink heart.
 * - Favorited: bold filled pink heart.
 * - Guest: redirects safely to /login?redirect=<current path>.
 * - Non-student (Shopkeeper / Admin / frozen): renders nothing.
 * - Error / unavailable: rolls back automatically and shows a compact non-blocking notice.
 */
export default function FavoriteFoodButton({
  menuItemId,
  foodName,
  redirectPath,
  onChanged,
}: FavoriteFoodButtonProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { state, isFavorite, isPending, toggleFavorite } = useFavoriteFoods();

  const [errorTip, setErrorTip] = useState("");
  const tipTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (tipTimerRef.current !== null) {
        window.clearTimeout(tipTimerRef.current);
      }
    };
  }, []);

  function showTip(message: string) {
    if (tipTimerRef.current !== null) {
      window.clearTimeout(tipTimerRef.current);
    }
    setErrorTip(message);
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null;
      setErrorTip("");
    }, 3000);
  }

  // Never expose Student food favorite buttons to Shopkeepers or Admins
  if (state === "not-student") {
    return null;
  }

  const favorited = state === "ready" && isFavorite(menuItemId);
  const pending = isPending(menuItemId);

  async function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();

    if (state === "guest") {
      const currentSearch =
        typeof window !== "undefined" ? window.location.search : "";
      const target = isSafeLocalRedirect(
        redirectPath ?? `${pathname}${currentSearch}`
      );
      router.push(`/login?redirect=${encodeURIComponent(target)}`);
      return;
    }

    if (state === "loading" || pending) {
      return;
    }

    const wasFavorited = isFavorite(menuItemId);
    const result = await toggleFavorite(menuItemId);

    if (!result.success) {
      if (result.message) {
        showTip(result.message);
      }
      return;
    }

    onChanged?.(menuItemId, !wasFavorited);
  }

  return (
    <div className="relative flex flex-col items-end">
      <button
        type="button"
        onClick={(e) => void handleClick(e)}
        disabled={pending}
        aria-pressed={favorited}
        aria-label={
          favorited
            ? `Remove ${foodName} from favorites`
            : `Add ${foodName} to favorites`
        }
        title={
          state === "unavailable"
            ? "Food favorites await database activation"
            : favorited
              ? "Remove from favorites"
              : "Save to favorites"
        }
        className={`flex h-9 w-9 items-center justify-center rounded-full border shadow-sm backdrop-blur transition-all duration-150 hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-65 ${
          favorited
            ? "border-[#E11D74]/40 bg-white text-[#E11D74]"
            : "border-brand-chocolate/15 bg-white/95 text-[#E11D74] hover:border-[#E11D74]/50 hover:bg-pink-50"
        }`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-5 w-5 transition-transform duration-150"
          fill={favorited ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth={favorited ? "1.8" : "2.1"}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 20.6s-7.4-4.5-9.6-8.9C.7 8.4 2.4 4.8 6 4.1c2-.4 4 .5 5.2 2.1.3.4.6.8.8 1.2.2-.4.5-.8.8-1.2 1.2-1.6 3.2-2.5 5.2-2.1 3.6.7 5.3 4.3 3.6 7.6-2.2 4.4-9.6 8.9-9.6 8.9Z" />
        </svg>
      </button>

      {errorTip && (
        <div
          role="alert"
          className="mt-1.5 w-48 rounded-xl border border-brand-yellow/60 bg-[#3A1F16] px-2.5 py-1.5 text-[11px] font-semibold leading-4 text-[#FFF8ED] shadow-lg"
        >
          {errorTip}
        </div>
      )}
    </div>
  );
}
