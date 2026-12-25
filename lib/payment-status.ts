export type ReceiptPaymentStatus =
  | "PAID"
  | "PARTIALLY PAID"
  | "UNPAID"
  | "CANCELLED"
  | "REFUNDED";

export type OrderReceiptPaymentInput = {
  orderStatus: string;
  totalAmount: number;
  advancePaid: number;
  remainingPaid?: number;
  totalPaid?: number;
  advancePaymentStatus?: string | null;
  remainingPaymentStatus?: string | null;
  remainingPaymentMethod?: string | null;
  refundStatus?: string | null;
};

export type OrderReceiptPaymentState = {
  status: ReceiptPaymentStatus;
  label: string;
  showPaidWatermark: boolean;
  totalAmount: number;
  advancePaid: number;
  remainingPaid: number;
  totalPaid: number;
  remainingDue: number;
  hasPendingRemainingCash: boolean;
  hasPendingRemainingBkash: boolean;
  note: string | null;
};

/**
 * Single authoritative payment-status resolver for individual payment rows.
 * Only server-confirmed `paid` records return "PAID".
 */
export function getSinglePaymentStatus(
  status: string | null | undefined
): "PAID" | "UNPAID" {
  return status === "paid" ? "PAID" : "UNPAID";
}

/**
 * Single authoritative payment-status resolver for a complete order bill/receipt.
 *
 * Rules:
 * - Never derives PAID from Student submit, CASH selection, or orders.status='collected'.
 * - PAID (and the large diagonal PAID watermark) require server-confirmed paid
 *   totals covering the entire order amount AND no unconfirmed submitted payments.
 * - Pending remaining CASH or bKash payments keep the bill UNPAID / PARTIALLY PAID.
 */
export function getOrderReceiptPaymentState(
  input: OrderReceiptPaymentInput
): OrderReceiptPaymentState {
  const totalAmount = Math.max(Number(input.totalAmount ?? 0), 0);
  const advancePaid = Math.max(Number(input.advancePaid ?? 0), 0);
  const remainingPaid =
    input.remainingPaid !== undefined
      ? Math.max(Number(input.remainingPaid), 0)
      : input.totalPaid !== undefined
        ? Math.max(Number(input.totalPaid) - advancePaid, 0)
        : 0;
  const totalPaid =
    input.totalPaid !== undefined
      ? Math.max(Number(input.totalPaid), 0)
      : advancePaid + remainingPaid;
  const remainingDue = Math.max(
    Math.round((totalAmount - totalPaid) * 100) / 100,
    0
  );

  const advanceStatus = (input.advancePaymentStatus ?? "").toLowerCase();
  const remainingStatus = (input.remainingPaymentStatus ?? "").toLowerCase();
  const remainingMethod = (input.remainingPaymentMethod ?? "").toLowerCase();
  const refundStatus = (input.refundStatus ?? "").toLowerCase();

  const hasPendingRemainingCash =
    remainingStatus === "submitted" && remainingMethod === "cash";
  const hasPendingRemainingBkash =
    remainingStatus === "submitted" && remainingMethod !== "cash";
  const hasPendingSubmitted =
    advanceStatus === "submitted" || remainingStatus === "submitted";

  if (advanceStatus === "refunded" || refundStatus === "refunded") {
    return {
      status: "REFUNDED",
      label: "REFUNDED",
      showPaidWatermark: false,
      totalAmount,
      advancePaid,
      remainingPaid,
      totalPaid,
      remainingDue,
      hasPendingRemainingCash: false,
      hasPendingRemainingBkash: false,
      note: null,
    };
  }

  if (input.orderStatus === "cancelled") {
    return {
      status: "CANCELLED",
      label: "CANCELLED",
      showPaidWatermark: false,
      totalAmount,
      advancePaid,
      remainingPaid,
      totalPaid,
      remainingDue,
      hasPendingRemainingCash: false,
      hasPendingRemainingBkash: false,
      note: null,
    };
  }

  if (totalAmount > 0 && remainingDue <= 0.01 && !hasPendingSubmitted) {
    return {
      status: "PAID",
      label: "PAID",
      showPaidWatermark: true,
      totalAmount,
      advancePaid,
      remainingPaid,
      totalPaid,
      remainingDue: 0,
      hasPendingRemainingCash: false,
      hasPendingRemainingBkash: false,
      note: null,
    };
  }

  const note = hasPendingRemainingCash
    ? "Cash payment is awaiting confirmation at collection."
    : hasPendingRemainingBkash
      ? "bKash payment is awaiting shopkeeper verification."
      : advanceStatus === "submitted"
        ? "Advance payment is awaiting shopkeeper confirmation."
        : remainingDue > 0.01 && totalPaid > 0.009
          ? `Balance due: ৳${remainingDue.toFixed(2)}`
          : null;

  if (totalPaid > 0.009) {
    return {
      status: "PARTIALLY PAID",
      label: "PARTIALLY PAID",
      showPaidWatermark: false,
      totalAmount,
      advancePaid,
      remainingPaid,
      totalPaid,
      remainingDue,
      hasPendingRemainingCash,
      hasPendingRemainingBkash,
      note,
    };
  }

  return {
    status: "UNPAID",
    label: "UNPAID",
    showPaidWatermark: false,
    totalAmount,
    advancePaid,
    remainingPaid,
    totalPaid,
    remainingDue,
    hasPendingRemainingCash,
    hasPendingRemainingBkash,
    note,
  };
}
