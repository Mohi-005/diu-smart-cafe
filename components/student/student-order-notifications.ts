import { formatPublicDisplayToken } from "@/lib/display-token";

export const ORDER_NOTIFICATION_DURATION_MS = 3500;
export const ORDER_NOTIFICATION_GAP_MS = 180;
export const ORDER_NOTIFICATION_POLL_MS = 8000;
export const ORDER_NOTIFICATION_ACTIVE_STATUSES = [
  "payment_pending",
  "confirmed",
  "preparing",
  "ready",
] as const;

export const ORDER_NOTIFICATION_STORAGE_PREFIX =
  "diu-smart-cafe-order-notified:";

export type ObservedOrderSnapshot = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  status: string;
};

export type OrderNotificationKind = "preparing" | "ready";

export type OrderNotificationItem = {
  key: string;
  orderId: string;
  tokenCode: string;
  kind: OrderNotificationKind;
  title: string;
  message: string;
};

export type TransitionEvaluationResult = {
  nextStatuses: Map<string, string>;
  nextNotifiedKeys: Set<string>;
  emitted: OrderNotificationItem[];
};

export function resolveOrderDisplayToken(order: {
  token_code?: string | null;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
}): string {
  return formatPublicDisplayToken(order);
}

export function buildNotificationKey(
  orderId: string,
  newStatus: OrderNotificationKind
): string {
  return `${orderId}:${newStatus}`;
}

export function buildOrderNotification(
  order: ObservedOrderSnapshot,
  kind: OrderNotificationKind
): OrderNotificationItem {
  const tokenCode = resolveOrderDisplayToken(order);
  const key = buildNotificationKey(order.id, kind);

  if (kind === "preparing") {
    return {
      key,
      orderId: order.id,
      tokenCode,
      kind,
      title: "Your order is preparing",
      message: `Token ${tokenCode} is now being prepared.`,
    };
  }

  return {
    key,
    orderId: order.id,
    tokenCode,
    kind,
    title: "Your order is ready!",
    message: `Token ${tokenCode} is ready for pickup.`,
  };
}

/**
 * Pure, deterministic status-transition evaluator for Student order popups.
 *
 * Rules:
 * - Initial load (isInitialBaseline = true) silently records statuses and emits nothing.
 * - Only exact transitions emit popups:
 *     confirmed -> preparing
 *     preparing -> ready
 * - Skipped intermediate states (e.g. confirmed -> ready) never emit missed notifications.
 * - Deduplicates strictly by `${orderId}:${newStatus}` across rerenders/polls/refreshes.
 * - Never emits for payment_pending, confirmed alone, collected, or cancelled.
 */
export function evaluateOrderStatusTransitions(
  prevStatuses: Map<string, string>,
  notifiedKeys: Set<string>,
  incomingOrders: ObservedOrderSnapshot[],
  isInitialBaseline: boolean
): TransitionEvaluationResult {
  const nextStatuses = new Map<string, string>();
  const nextNotifiedKeys = new Set<string>(notifiedKeys);
  const emitted: OrderNotificationItem[] = [];

  for (const order of incomingOrders) {
    if (!order || !order.id) continue;

    const currentStatus = String(order.status);
    const previousStatus = prevStatuses.get(order.id);
    nextStatuses.set(order.id, currentStatus);

    if (isInitialBaseline) {
      continue;
    }

    let transitionKind: OrderNotificationKind | null = null;
    if (previousStatus === "confirmed" && currentStatus === "preparing") {
      transitionKind = "preparing";
    } else if (previousStatus === "preparing" && currentStatus === "ready") {
      transitionKind = "ready";
    }

    if (!transitionKind) {
      continue;
    }

    const key = buildNotificationKey(order.id, transitionKind);
    if (nextNotifiedKeys.has(key)) {
      continue;
    }

    nextNotifiedKeys.add(key);
    emitted.push(buildOrderNotification(order, transitionKind));
  }

  return {
    nextStatuses,
    nextNotifiedKeys,
    emitted,
  };
}

export function buildCrossCafeWarningMessage(currentCafeName: string): string {
  const safeCafe = currentCafeName.trim() || "another cafe";
  return `Your cart already has food from ${safeCafe}. Please complete or clear that cart before ordering from another cafe.`;
}
