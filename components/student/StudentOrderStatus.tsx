import { formatPublicDisplayToken } from "@/lib/display-token";

export const ACTIVE_ORDER_STATUSES = [
  "payment_pending",
  "confirmed",
  "preparing",
  "ready",
] as const;

export type StudentOrderPayment = {
  id: string;
  order_id: string;
  payment_stage: string;
  amount: number | string;
  status: string;
  payment_method: string | null;
};

export type StudentCafeSummary = {
  id: string;
  name: string;
  logo_url: string | null;
};

export function getStudentDisplayToken(order: {
  display_token_code?: string | null;
  token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
}): string {
  return formatPublicDisplayToken(order);
}

export function formatStudentOrderStatus(status: string): string {
  switch (status) {
    case "payment_pending":
      return "Payment Verification Pending";
    case "confirmed":
      return "Confirmed";
    case "preparing":
      return "Preparing";
    case "ready":
      return "Ready for Pickup";
    case "collected":
      return "Collected";
    case "cancelled":
      return "Cancelled";
    default:
      return status.replaceAll("_", " ");
  }
}

export function getStudentOrderStatusBadgeClass(status: string): string {
  switch (status) {
    case "payment_pending":
      return "border-brand-yellow bg-brand-yellow/25 text-brand-chocolate";
    case "confirmed":
      return "border-sky-200 bg-sky-50 text-sky-900";
    case "preparing":
      return "border-amber-300 bg-amber-50 text-amber-900";
    case "ready":
      return "border-emerald-300 bg-emerald-50 text-emerald-900";
    case "collected":
      return "border-brand-chocolate/15 bg-brand-cream-deep text-brand-chocolate";
    case "cancelled":
      return "border-brand-red/30 bg-red-50 text-brand-red-dark";
    default:
      return "border-brand-chocolate/15 bg-brand-cream text-brand-chocolate-soft";
  }
}

export function formatDhakaDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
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

export function formatDhakaDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function getPaymentSummary(
  totalAmount: number,
  payments: StudentOrderPayment[]
) {
  const advanceRow =
    payments.find((p) => p.payment_stage === "advance") ?? null;
  const remainingRow =
    payments.find((p) => p.payment_stage === "remaining") ?? null;

  const advancePaid = payments
    .filter((p) => p.payment_stage === "advance" && p.status === "paid")
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  const remainingPaid = payments
    .filter((p) => p.payment_stage === "remaining" && p.status === "paid")
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  const remainingDue = Math.max(totalAmount - advancePaid - remainingPaid, 0);

  let paymentBadge: { label: string; className: string } | null = null;
  if (payments.length > 0) {
    if (
      remainingRow?.status === "submitted" &&
      remainingRow.payment_method === "cash"
    ) {
      paymentBadge = {
        label: advancePaid > 0 ? "Partially Paid · Cash Due" : "Unpaid · Cash Due",
        className: "border-amber-300 bg-amber-50 text-amber-900",
      };
    } else if (
      advanceRow?.status === "submitted" ||
      remainingRow?.status === "submitted"
    ) {
      paymentBadge = {
        label: "Verification Pending",
        className: "border-brand-yellow bg-brand-yellow/25 text-brand-chocolate",
      };
    } else if (remainingDue <= 0.01 && totalAmount > 0) {
      paymentBadge = {
        label: "Paid",
        className: "border-emerald-200 bg-emerald-50 text-emerald-800",
      };
    } else if (advancePaid > 0) {
      paymentBadge = {
        label: "Partially Paid",
        className: "border-sky-200 bg-sky-50 text-sky-900",
      };
    } else if (advanceRow?.status === "failed") {
      paymentBadge = {
        label: "Payment Failed",
        className: "border-brand-red/30 bg-red-50 text-brand-red-dark",
      };
    } else if (advanceRow?.status === "unpaid") {
      paymentBadge = {
        label: "Unpaid",
        className: "border-brand-chocolate/20 bg-brand-cream text-brand-chocolate-soft",
      };
    }
  }

  let refundBadge: { status: "refund_pending" | "refunded" | "non_refundable"; label: string; className: string } | null = null;
  if (payments.some((p) => p.status === "refunded")) {
    refundBadge = {
      status: "refunded",
      label: "Refunded",
      className: "border-sky-200 bg-sky-50 text-sky-900",
    };
  } else if (payments.some((p) => p.status === "refund_pending")) {
    refundBadge = {
      status: "refund_pending",
      label: "Refund Pending",
      className: "border-amber-300 bg-amber-50 text-amber-900",
    };
  } else if (payments.some((p) => p.status === "non_refundable")) {
    refundBadge = {
      status: "non_refundable",
      label: "Non-refundable",
      className: "border-brand-chocolate/20 bg-brand-cream-deep text-brand-chocolate-soft",
    };
  }

  const advanceRequired = advanceRow ? Number(advanceRow.amount || 0) : 0;

  return {
    advancePaid,
    remainingPaid,
    remainingDue,
    advanceRequired,
    paymentBadge,
    refundBadge,
  };
}

export function getOrderTypeLabel(
  orderType: string | null | undefined,
  totalAmount: number,
  advancePaid: number,
  advanceRequired: number
): "Instant Buy" | "Pre-order" | null {
  if (orderType === "instant") return "Instant Buy";
  if (orderType === "preorder") return "Pre-order";
  // Legacy fallback when order_type column is null
  if (totalAmount > 0 && advanceRequired >= totalAmount - 0.01) {
    return "Instant Buy";
  }
  if (totalAmount > 0 && advancePaid >= totalAmount - 0.01) {
    return "Instant Buy";
  }
  if (advanceRequired > 0 || advancePaid > 0) {
    return "Pre-order";
  }
  return null;
}

const PROGRESS_STEPS = [
  { key: "confirmed", label: "Confirmed" },
  { key: "preparing", label: "Preparing" },
  { key: "ready", label: "Ready" },
  { key: "collected", label: "Collected" },
] as const;

export function OrderProgressStepper({ status }: { status: string }) {
  if (status === "payment_pending") {
    return (
      <div className="rounded-2xl border border-brand-yellow/70 bg-brand-yellow/15 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
            Step 0 · Payment Verification Pending
          </p>
          <span className="rounded-full bg-brand-yellow px-2.5 py-0.5 text-[10px] font-black text-brand-chocolate">
            Waiting for staff
          </span>
        </div>
        <p className="mt-1 text-xs text-brand-chocolate-soft">
          Your order will enter preparation once payment is verified by the cafe.
        </p>
      </div>
    );
  }

  if (status === "cancelled") {
    return null;
  }

  const activeIndex = PROGRESS_STEPS.findIndex((s) => s.key === status);

  return (
    <div aria-label="Order progress" className="w-full">
      <ol className="grid grid-cols-4 gap-2">
        {PROGRESS_STEPS.map((step, index) => {
          const isCompleted = activeIndex > index || status === "collected";
          const isCurrent = activeIndex === index && status !== "collected";

          return (
            <li key={step.key} className="flex flex-col items-center text-center">
              <div className="relative flex w-full items-center justify-center">
                {index > 0 && (
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 right-1/2 top-1/2 h-1 -translate-y-1/2 rounded-full ${
                      activeIndex >= index ? "bg-brand-red" : "bg-brand-cream-deep"
                    }`}
                  />
                )}
                {index < PROGRESS_STEPS.length - 1 && (
                  <span
                    aria-hidden="true"
                    className={`absolute left-1/2 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full ${
                      activeIndex > index ? "bg-brand-red" : "bg-brand-cream-deep"
                    }`}
                  />
                )}
                <span
                  className={`relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-[11px] font-black transition ${
                    isCompleted
                      ? "border-brand-red bg-brand-red text-white"
                      : isCurrent
                        ? "border-brand-red bg-brand-yellow text-brand-chocolate ring-4 ring-brand-yellow/30"
                        : "border-brand-chocolate/15 bg-white text-brand-chocolate-soft"
                  }`}
                >
                  {isCompleted ? "✓" : index + 1}
                </span>
              </div>
              <span
                className={`mt-1.5 text-[11px] font-bold leading-tight ${
                  isCompleted || isCurrent
                    ? "text-brand-chocolate"
                    : "text-brand-chocolate-soft/70"
                }`}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
