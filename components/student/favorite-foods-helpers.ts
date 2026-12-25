export type FavoriteFoodState =
  | "loading"
  | "guest"
  | "not-student"
  | "unavailable"
  | "ready";

export function isSafeLocalRedirect(path: string | null | undefined): string {
  if (!path) return "/menu";
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return "/menu";
  }
  return path;
}

export function applyOptimisticFavoriteToggle(
  currentIds: Set<string>,
  menuItemId: string
): { nextIds: Set<string>; shouldAdd: boolean } {
  const nextIds = new Set<string>(currentIds);
  if (nextIds.has(menuItemId)) {
    nextIds.delete(menuItemId);
    return { nextIds, shouldAdd: false };
  }
  nextIds.add(menuItemId);
  return { nextIds, shouldAdd: true };
}

export function rollbackFavoriteToggle(
  currentIds: Set<string>,
  menuItemId: string,
  wasAdded: boolean
): Set<string> {
  const nextIds = new Set<string>(currentIds);
  if (wasAdded) {
    nextIds.delete(menuItemId);
  } else {
    nextIds.add(menuItemId);
  }
  return nextIds;
}

export function isDuplicateFavoriteError(
  error: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!error) return false;
  if (error.code === "23505") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("duplicate key") || msg.includes("unique constraint");
}
