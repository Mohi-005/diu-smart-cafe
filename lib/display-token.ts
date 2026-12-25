/**
 * Single authoritative public Display Token resolver used across
 * Student, Shopkeeper, Slips, Notifications, and Voice Callers.
 *
 * Rules:
 * - Never exposes internal UUID-derived tokens matching /^T-[A-F0-9]{6}$/i.
 * - Prefers `display_token_code` when present and non-internal.
 * - Falls back to verified historical snapshot (`token_prefix_snapshot` + `token_sequence`).
 * - Accepts `token_code` only when it is NOT an internal `T-XXXXXX` token.
 * - Otherwise returns a safe non-internal fallback ("Legacy Order").
 */

const INTERNAL_TOKEN_REGEX = /^T-[A-F0-9]{6}$/i;

export type DisplayTokenInput = {
  display_token_code?: string | null;
  token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
};

export function isInternalTokenCode(token: string | null | undefined): boolean {
  if (!token) return false;
  return INTERNAL_TOKEN_REGEX.test(token.trim());
}

export function formatPublicDisplayToken(
  order: DisplayTokenInput,
  fallback = "Legacy Order"
): string {
  const display = order.display_token_code?.trim();
  if (display && !isInternalTokenCode(display)) {
    return display;
  }

  const prefix = order.token_prefix_snapshot?.trim().toUpperCase();
  const seq = order.token_sequence;
  if (prefix && typeof seq === "number" && Number.isFinite(seq) && seq > 0) {
    return `${prefix}-${String(Math.floor(seq)).padStart(3, "0")}`;
  }

  const raw = order.token_code?.trim();
  if (raw && !isInternalTokenCode(raw)) {
    return raw;
  }

  return fallback;
}
