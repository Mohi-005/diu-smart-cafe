"use client";

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import {
  type FavoriteFoodState,
  applyOptimisticFavoriteToggle,
  isDuplicateFavoriteError,
  rollbackFavoriteToggle,
} from "./favorite-foods-helpers";

type ToggleFavoriteResult = {
  success: boolean;
  message?: string;
};

type FavoriteFoodsContextValue = {
  state: FavoriteFoodState;
  favoriteIds: Set<string>;
  isFavorite: (menuItemId: string) => boolean;
  toggleFavorite: (menuItemId: string) => Promise<ToggleFavoriteResult>;
  isPending: (menuItemId: string) => boolean;
  refreshFavorites: () => Promise<void>;
};

const FavoriteFoodsContext = createContext<FavoriteFoodsContextValue | undefined>(
  undefined
);

/**
 * Global batched Food Favorites provider.
 *
 * - Issues ONE batched SELECT per authenticated student session (never 1 query per card).
 * - Never queries `student_favorite_menu_items` for guests, shopkeepers, admins, or frozen users.
 * - Cleans up state cleanly on logout / user switch.
 * - Uses optimistic updates with strict rollback on insert/delete failure.
 * - Keeps `student_favorite_cafes` completely separate and untouched.
 */
export function FavoriteFoodsProvider({
  children,
}: {
  children: ReactNode;
}) {
  const supabase = useMemo(() => createClient(), []);

  const [state, setState] = useState<FavoriteFoodState>("loading");
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

  const studentIdRef = useRef<string | null>(null);
  const favoriteIdsRef = useRef<Set<string>>(new Set());
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const loadGenRef = useRef(0);

  const loadFavorites = useCallback(async () => {
    const gen = ++loadGenRef.current;

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (gen !== loadGenRef.current) return;

    if (!user) {
      studentIdRef.current = null;
      const empty = new Set<string>();
      favoriteIdsRef.current = empty;
      setFavoriteIds(empty);
      setState("guest");
      return;
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role, is_frozen")
      .eq("id", user.id)
      .maybeSingle();

    if (gen !== loadGenRef.current) return;

    if (profile?.role !== "student" || profile.is_frozen === true) {
      studentIdRef.current = null;
      const empty = new Set<string>();
      favoriteIdsRef.current = empty;
      setFavoriteIds(empty);
      setState("not-student");
      return;
    }

    studentIdRef.current = user.id;

    const { data, error } = await supabase
      .from("student_favorite_menu_items")
      .select("menu_item_id")
      .eq("student_id", user.id);

    if (gen !== loadGenRef.current) return;

    if (error) {
      const empty = new Set<string>();
      favoriteIdsRef.current = empty;
      setFavoriteIds(empty);
      if (isMissingSchemaError(error)) {
        setState("unavailable");
      } else {
        setState("unavailable");
      }
      return;
    }

    const nextIds = new Set<string>(
      ((data ?? []) as Array<{ menu_item_id: string }>).map(
        (row) => row.menu_item_id
      )
    );
    favoriteIdsRef.current = nextIds;
    setFavoriteIds(nextIds);
    setState("ready");
  }, [supabase]);

  useEffect(() => {
    const initTimer = window.setTimeout(() => {
      void loadFavorites();
    }, 0);

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        loadGenRef.current += 1;
        studentIdRef.current = null;
        const empty = new Set<string>();
        favoriteIdsRef.current = empty;
        pendingIdsRef.current = new Set();
        setFavoriteIds(empty);
        setPendingIds(new Set());
        setState("guest");
        return;
      }

      if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        void loadFavorites();
      }
    });

    return () => {
      window.clearTimeout(initTimer);
      subscription.unsubscribe();
    };
  }, [supabase, loadFavorites]);

  const isFavorite = useCallback(
    (menuItemId: string) => favoriteIds.has(menuItemId),
    [favoriteIds]
  );

  const isPending = useCallback(
    (menuItemId: string) => pendingIds.has(menuItemId),
    [pendingIds]
  );

  const toggleFavorite = useCallback(
    async (menuItemId: string): Promise<ToggleFavoriteResult> => {
      const studentId = studentIdRef.current;

      if (state === "unavailable") {
        return {
          success: false,
          message:
            "Food favorites will be enabled after the Phase 37 database update is applied.",
        };
      }

      if (state !== "ready" || !studentId) {
        return {
          success: false,
          message: "Please log in as a student to save favorite foods.",
        };
      }

      if (pendingIdsRef.current.has(menuItemId)) {
        return { success: false };
      }

      const nextPending = new Set(pendingIdsRef.current);
      nextPending.add(menuItemId);
      pendingIdsRef.current = nextPending;
      setPendingIds(nextPending);

      const { nextIds, shouldAdd } = applyOptimisticFavoriteToggle(
        favoriteIdsRef.current,
        menuItemId
      );

      // Optimistic update for instant feedback across every visible card
      favoriteIdsRef.current = nextIds;
      setFavoriteIds(nextIds);

      try {
        if (shouldAdd) {
          const { error } = await supabase
            .from("student_favorite_menu_items")
            .insert({
              student_id: studentId,
              menu_item_id: menuItemId,
            });

          if (error) {
            if (isDuplicateFavoriteError(error)) {
              // Already saved — keep favorited state cleanly.
              return { success: true };
            }

            if (isMissingSchemaError(error)) {
              const rolledBack = rollbackFavoriteToggle(
                favoriteIdsRef.current,
                menuItemId,
                true
              );
              favoriteIdsRef.current = rolledBack;
              setFavoriteIds(rolledBack);
              setState("unavailable");
              return {
                success: false,
                message:
                  "Food favorites will be enabled after the Phase 37 database update is applied.",
              };
            }

            const rolledBack = rollbackFavoriteToggle(
              favoriteIdsRef.current,
              menuItemId,
              true
            );
            favoriteIdsRef.current = rolledBack;
            setFavoriteIds(rolledBack);
            return {
              success: false,
              message: "Could not save favorite. Please try again.",
            };
          }

          return { success: true };
        } else {
          const { error } = await supabase
            .from("student_favorite_menu_items")
            .delete()
            .eq("student_id", studentId)
            .eq("menu_item_id", menuItemId);

          if (error) {
            const rolledBack = rollbackFavoriteToggle(
              favoriteIdsRef.current,
              menuItemId,
              false
            );
            favoriteIdsRef.current = rolledBack;
            setFavoriteIds(rolledBack);
            return {
              success: false,
              message: "Could not remove favorite. Please try again.",
            };
          }

          return { success: true };
        }
      } finally {
        const donePending = new Set(pendingIdsRef.current);
        donePending.delete(menuItemId);
        pendingIdsRef.current = donePending;
        setPendingIds(donePending);
      }
    },
    [state, supabase]
  );

  const value = useMemo<FavoriteFoodsContextValue>(
    () => ({
      state,
      favoriteIds,
      isFavorite,
      toggleFavorite,
      isPending,
      refreshFavorites: loadFavorites,
    }),
    [state, favoriteIds, isFavorite, toggleFavorite, isPending, loadFavorites]
  );

  return (
    <FavoriteFoodsContext.Provider value={value}>
      {children}
    </FavoriteFoodsContext.Provider>
  );
}

export function useFavoriteFoods() {
  const ctx = useContext(FavoriteFoodsContext);
  if (!ctx) {
    throw new Error(
      "useFavoriteFoods must be used inside FavoriteFoodsProvider."
    );
  }
  return ctx;
}
