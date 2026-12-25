import { formatPublicDisplayToken } from "@/lib/display-token";

export type OrderLineItem = {
  menu_item_id: string;
  name: string;
  quantity: number;
  original_unit_price: number;
  discount_percentage: number;
  unit_price: number;
  subtotal: number;
};

export type CafePrintInfo = {
  id: string;
  name: string;
  logo_url: string | null;
  phone_number: string | null;
  preparation_capacity?: number;
};

export type OrderLifecycleStage =
  | "payment_unpaid"
  | "advance_submitted"
  | "advance_confirmed"
  | "preparing"
  | "ready_awaiting_remaining"
  | "remaining_submitted"
  | "fully_paid"
  | "collected"
  | "cancelled"
  | "refund_pending"
  | "refund_review"
  | "refunded";

export type ShopkeeperQueueOrder = {
  order_id: string;
  token_code: string;
  display_token_code: string | null;
  token_issue_date: string | null;
  cafe_id: string;
  status: string;
  lifecycle_stage?: OrderLifecycleStage;
  order_source: "student_online" | "shopkeeper_counter" | string;
  order_type: "instant" | "preorder" | string | null;
  pickup_mode: "fixed" | "flexible" | string;
  pickup_at: string | null;
  scheduled_start_at: string | null;
  estimated_ready_at: string | null;
  estimated_prep_minutes: number | null;
  total_amount: number;
  advance_paid: number;
  total_paid?: number;
  remaining_due: number;
  created_at: string;
  cancellation_deadline_at: string | null;
  cancellation_reason?: string | null;
  remaining_payment_requested_at?: string | null;
  fully_paid_at?: string | null;
  bill_slip_ready_at?: string | null;

  advance_payment_id: string | null;
  advance_payment_status: string | null;
  advance_payment_method: string | null;
  advance_transaction_id: string | null;
  advance_amount_submitted: number | null;
  advance_submitted_at?: string | null;
  advance_verified_at?: string | null;

  remaining_payment_id?: string | null;
  remaining_transaction_id: string | null;
  remaining_payment_method: string | null;
  remaining_payment_status: string | null;
  remaining_amount_submitted?: number | null;
  remaining_submitted_at?: string | null;
  remaining_verified_at?: string | null;

  refund_status?: string | null;

  student_id: string | null;
  student_name: string | null;
  student_phone: string | null;
  customer_name: string | null;
  customer_phone: string | null;

  items: OrderLineItem[];
  slot_adjusted?: boolean;
};

export type RefundReviewClaim = {
  payment_id: string;
  order_id: string;
  cafe_id: string;
  token_code: string;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  amount: number;
  charged_amount: number;
  payment_method: string | null;
  transaction_id: string | null;
  payment_status: string;
  refund_status: string | null;
  claim_type: "confirmed_refund_pending" | "unverified_claim";
  refund_note: string | null;
  submitted_at: string | null;
  refund_requested_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
};

export function deriveOrderLifecycleStage(input: {
  status: string;
  total_amount: number;
  total_paid?: number;
  advance_paid?: number;
  remaining_due?: number;
  advance_payment_status?: string | null;
  remaining_payment_status?: string | null;
  refund_status?: string | null;
}): OrderLifecycleStage {
  const refundStatus = (input.refund_status ?? "").toLowerCase();
  if (input.advance_payment_status === "refunded" || refundStatus === "refunded") {
    return "refunded";
  }
  if (
    input.advance_payment_status === "refund_pending" ||
    refundStatus === "refund_pending"
  ) {
    return "refund_pending";
  }
  if (refundStatus === "review_required") {
    return "refund_review";
  }
  if (input.status === "cancelled") {
    return "cancelled";
  }
  if (input.status === "collected") {
    return "collected";
  }

  const remainingDue =
    input.remaining_due !== undefined
      ? input.remaining_due
      : Math.max(input.total_amount - (input.total_paid ?? input.advance_paid ?? 0), 0);

  if (input.status === "ready") {
    if (remainingDue <= 0.01) {
      return "fully_paid";
    }
    if (input.remaining_payment_status === "submitted") {
      return "remaining_submitted";
    }
    return "ready_awaiting_remaining";
  }

  if (input.status === "preparing") {
    return "preparing";
  }

  if (input.status === "confirmed") {
    return remainingDue <= 0.01 ? "fully_paid" : "advance_confirmed";
  }

  if (input.advance_payment_status === "submitted") {
    return "advance_submitted";
  }

  return "payment_unpaid";
}

export type PendingVerificationPayment = {
  payment_id: string;
  order_id: string;
  cafe_id: string;
  token_code: string;
  display_token_code: string | null;
  order_source: string;
  order_type: string | null;
  amount: number;
  total_amount: number;
  cashout_fee_amount: number;
  charged_amount: number;
  payment_method: string | null;
  transaction_id: string | null;
  submitted_at: string | null;
  pickup_at: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  items: OrderLineItem[];
};

export type ShopCategoryItem = {
  id: string;
  name: string;
  is_active: boolean;
};

export function getDisplayToken(order: {
  display_token_code?: string | null;
  token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
}): string {
  return formatPublicDisplayToken(order);
}

export function formatDhakaDate(isoString: string | null | undefined): string {
  if (!isoString) {
    return "—";
  }

  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatDhakaDateKey(isoString: string | null | undefined): string | null {
  if (!isoString) {
    return null;
  }

  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const d = parts.find((p) => p.type === "day")?.value;
  return y && m && d ? `${y}-${m}-${d}` : null;
}

export function formatDhakaDateTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return "—";
  }

  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

/**
 * Returns true strictly when pickup_at falls on a different Asia/Dhaka date
 * than the token issue date (or order creation date when snapshot is absent).
 */
export function isNextDayOrFuturePickup(
  tokenIssueDate: string | null | undefined,
  createdAt: string,
  pickupAt: string | null | undefined
): boolean {
  if (!pickupAt) {
    return false;
  }
  const issueKey = tokenIssueDate?.slice(0, 10) || formatDhakaDateKey(createdAt);
  const pickupKey = formatDhakaDateKey(pickupAt);
  return Boolean(issueKey && pickupKey && pickupKey !== issueKey);
}

export function getOrderChannelInfo(order: {
  order_source?: string | null;
  order_type?: string | null;
  advance_paid?: number;
  total_amount?: number;
}): {
  channel: "counter" | "instant" | "preorder";
  label: string;
  badgeClass: string;
} {
  if (order.order_source === "shopkeeper_counter") {
    return {
      channel: "counter",
      label: "COUNTER",
      badgeClass: "border-purple-200 bg-purple-50 text-purple-800",
    };
  }

  const isInstant =
    order.order_type === "instant" ||
    (Number(order.advance_paid ?? 0) > 0 &&
      Number(order.total_amount ?? 0) > 0 &&
      Number(order.advance_paid ?? 0) >= Number(order.total_amount ?? 0) - 0.01);

  if (isInstant) {
    return {
      channel: "instant",
      label: "INSTANT",
      badgeClass: "border-blue-200 bg-blue-50 text-blue-800",
    };
  }

  return {
    channel: "preorder",
    label: "PRE-ORDER",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-800",
  };
}

/**
 * Sorts active queue deterministically:
 * 1. Fixed pickup commitments first (earliest pickup_at first)
 * 2. Flexible orders next (earliest scheduled_start_at / estimated_ready_at)
 * 3. Fallback: created_at ascending (FIFO)
 */
export function sortOrdersBySchedule<T extends ShopkeeperQueueOrder>(
  orders: T[]
): T[] {
  return [...orders].sort((a, b) => {
    const aFixed = a.pickup_mode === "fixed" && Boolean(a.pickup_at);
    const bFixed = b.pickup_mode === "fixed" && Boolean(b.pickup_at);

    if (aFixed !== bFixed) {
      return aFixed ? -1 : 1;
    }

    if (aFixed && bFixed) {
      const aTime = new Date(a.pickup_at ?? 0).getTime();
      const bTime = new Date(b.pickup_at ?? 0).getTime();
      if (aTime !== bTime) {
        return aTime - bTime;
      }
    }

    const aSlot = new Date(
      a.scheduled_start_at ?? a.estimated_ready_at ?? a.created_at
    ).getTime();
    const bSlot = new Date(
      b.scheduled_start_at ?? b.estimated_ready_at ?? b.created_at
    ).getTime();

    if (aSlot !== bSlot) {
      return aSlot - bSlot;
    }

    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
}

export function formatPaymentMethodLabel(method?: string | null): string {
  if (!method) return "Not set";
  const lower = method.toLowerCase();
  if (lower === "bkash") return "bKash";
  if (lower === "nagad") return "Nagad";
  if (lower === "cash") return "Cash";
  return method;
}
