"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import { formatPublicDisplayToken } from "@/lib/display-token";
import {
  type CafePrintInfo,
  type OrderLineItem,
  type ShopkeeperQueueOrder,
  formatDhakaDateTime,
} from "@/lib/shopkeeper-types";
import { formatCountdown } from "@/components/student/StudentOrderStatus";
import PrintOrderModal, {
  type PrintMode,
} from "@/components/shopkeeper/PrintOrderModal";
import StudentRatingForm from "@/components/student/StudentRatingForm";
import QuickReorderButton from "@/components/student/QuickReorderButton";

type Order = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  token_issue_date?: string | null;
  order_type?: string | null;
  pickup_mode?: string | null;
  pickup_at?: string | null;
  scheduled_start_at?: string | null;
  estimated_ready_at?: string | null;
  estimated_prep_minutes?: number | null;
  total_amount: number;
  status: string;
  cafe_id: string;
  created_at: string;
  cancellation_deadline_at?: string | null;
  cancellation_reason?: string | null;
  remaining_payment_requested_at?: string | null;
  fully_paid_at?: string | null;
  bill_slip_ready_at?: string | null;
};

type Cafe = {
  id: string;
  name: string;
  logo_url: string | null;
  phone_number: string | null;
  bkash_number: string | null;
};

type Payment = {
  id: string;
  payment_stage: string;
  amount: number;
  status: string;
  payment_method: string | null;
  transaction_id: string | null;
  rejection_reason?: string | null;
  refund_status?: string | null;
  refund_method: string | null;
  refund_transaction_id: string | null;
  submitted_at?: string | null;
  verified_at?: string | null;
};

type RefundHistory = {
  amount: number;
  cashout_fee_amount: number;
  payment_method: string | null;
  transaction_id: string | null;
  refund_method: string | null;
  refund_transaction_id: string | null;
  refunded_at: string;
};

type RemainingPaymentResult = {
  payment_stage?: string;
  payment_status?: string;
  amount?: number;
  cashout_fee_percentage?: number;
  cashout_fee_amount?: number;
  charged_amount?: number;
  payment_method?: string;
};

type RawOrderItemRow = {
  menu_item_id: string;
  quantity: number;
  unit_price: number;
  original_unit_price?: number | null;
  discount_percentage?: number | null;
  menu_items?: { name?: string | null } | Array<{ name?: string | null }> | null;
};

const BKASH_CASHOUT_FEE_PERCENTAGE = 1.85;

export default function OrderDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const orderId = params.id as string;

  const supabase = useMemo(() => createClient(), []);

  const [order, setOrder] = useState<Order | null>(null);
  const [cafe, setCafe] = useState<Cafe | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [orderItems, setOrderItems] = useState<OrderLineItem[]>([]);
  const [refundSecretCode, setRefundSecretCode] = useState<string | null>(null);
  const [refundHistory, setRefundHistory] = useState<RefundHistory[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [cancelMessage, setCancelMessage] = useState("");
  const [cancelError, setCancelError] = useState("");
  const [cancelling, setCancelling] = useState(false);

  const [remainingPaymentMethod, setRemainingPaymentMethod] =
    useState<"cash" | "bkash">("cash");
  const [remainingTransactionId, setRemainingTransactionId] = useState("");
  const [submittingRemainingPayment, setSubmittingRemainingPayment] =
    useState(false);
  const [remainingPaymentMessage, setRemainingPaymentMessage] = useState("");
  const [remainingPaymentError, setRemainingPaymentError] = useState("");

  const [printOpen, setPrintOpen] = useState(false);
  const [printMode, setPrintMode] = useState<PrintMode>("token");

  const [nowMs, setNowMs] = useState(() => Date.now());
  const orderExtendedSupportedRef = useRef(true);
  const paymentExtendedSupportedRef = useRef(true);
  const itemExtendedSupportedRef = useRef(true);

  const loadOrder = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) {
        setLoading(true);
      }
      setError("");

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        setError("You are not logged in.");
        setLoading(false);
        return;
      }

      let orderData: Order | null = null;
      let orderError: { message: string; code?: string } | null = null;

      if (orderExtendedSupportedRef.current) {
        const extRes = await supabase
          .from("orders")
          .select(
            "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, token_issue_date, order_type, pickup_mode, pickup_at, scheduled_start_at, estimated_ready_at, estimated_prep_minutes, total_amount, status, cafe_id, created_at, cancellation_deadline_at, cancellation_reason, remaining_payment_requested_at, fully_paid_at, bill_slip_ready_at"
          )
          .eq("id", orderId)
          .eq("student_id", user.id)
          .maybeSingle();

        if (!extRes.error) {
          orderData = extRes.data as Order | null;
        } else if (isMissingSchemaError(extRes.error)) {
          orderExtendedSupportedRef.current = false;
        } else {
          orderError = extRes.error;
        }
      }

      if (!orderExtendedSupportedRef.current && !orderError) {
        const fbRes = await supabase
          .from("orders")
          .select(
            "id, token_code, display_token_code, total_amount, status, cafe_id, created_at, cancellation_deadline_at"
          )
          .eq("id", orderId)
          .eq("student_id", user.id)
          .maybeSingle();

        if (!fbRes.error) {
          orderData = fbRes.data as Order | null;
        } else if (isMissingSchemaError(fbRes.error)) {
          const minRes = await supabase
            .from("orders")
            .select(
              "id, token_code, total_amount, status, cafe_id, created_at"
            )
            .eq("id", orderId)
            .eq("student_id", user.id)
            .maybeSingle();
          orderData = minRes.data as Order | null;
          orderError = minRes.error;
        } else {
          orderError = fbRes.error;
        }
      }

      if (orderError) {
        setError(orderError.message);
        setLoading(false);
        return;
      }

      if (!orderData) {
        setError("Order not found.");
        setLoading(false);
        return;
      }

      setOrder(orderData);

      const [cafeRes, itemsRes] = await Promise.all([
        supabase
          .from("cafes")
          .select("id, name, logo_url, phone_number, bkash_number")
          .eq("id", orderData.cafe_id)
          .maybeSingle(),
        itemExtendedSupportedRef.current
          ? supabase
              .from("order_items")
              .select(
                "menu_item_id, quantity, unit_price, original_unit_price, discount_percentage, menu_items(name)"
              )
              .eq("order_id", orderId)
          : supabase
              .from("order_items")
              .select("menu_item_id, quantity, unit_price, menu_items(name)")
              .eq("order_id", orderId),
      ]);

      if (!cafeRes.error && cafeRes.data) {
        setCafe(cafeRes.data as Cafe);
      }

      let rawItems: RawOrderItemRow[] = [];
      if (!itemsRes.error) {
        rawItems = (itemsRes.data ?? []) as unknown as RawOrderItemRow[];
      } else if (isMissingSchemaError(itemsRes.error) && itemExtendedSupportedRef.current) {
        itemExtendedSupportedRef.current = false;
        const fbItems = await supabase
          .from("order_items")
          .select("menu_item_id, quantity, unit_price, menu_items(name)")
          .eq("order_id", orderId);
        rawItems = (fbItems.data ?? []) as unknown as RawOrderItemRow[];
      }

      setOrderItems(
        rawItems.map((row) => {
          const itemObj = Array.isArray(row.menu_items)
            ? row.menu_items[0]
            : row.menu_items;
          const unitPrice = Number(row.unit_price ?? 0);
          const originalPrice = Number(row.original_unit_price ?? unitPrice);
          const qty = Number(row.quantity ?? 0);
          return {
            menu_item_id: row.menu_item_id,
            name: itemObj?.name ?? "Food Item",
            quantity: qty,
            original_unit_price: originalPrice,
            discount_percentage: Number(row.discount_percentage ?? 0),
            unit_price: unitPrice,
            subtotal: Math.round(unitPrice * qty * 100) / 100,
          };
        })
      );

      let loadedPayments: Payment[] = [];
      let paymentError: { message: string; code?: string } | null = null;

      if (paymentExtendedSupportedRef.current) {
        const payRes = await supabase
          .from("payments")
          .select(
            "id, payment_stage, amount, status, payment_method, transaction_id, rejection_reason, refund_status, refund_method, refund_transaction_id, submitted_at, verified_at"
          )
          .eq("order_id", orderId)
          .eq("student_id", user.id);

        if (!payRes.error) {
          loadedPayments = (payRes.data ?? []) as Payment[];
        } else if (isMissingSchemaError(payRes.error)) {
          paymentExtendedSupportedRef.current = false;
        } else {
          paymentError = payRes.error;
        }
      }

      if (!paymentExtendedSupportedRef.current && !paymentError) {
        const fbPayRes = await supabase
          .from("payments")
          .select(
            "id, payment_stage, amount, status, payment_method, transaction_id, refund_method, refund_transaction_id"
          )
          .eq("order_id", orderId)
          .eq("student_id", user.id);
        loadedPayments = (fbPayRes.data ?? []) as Payment[];
        paymentError = fbPayRes.error;
      }

      if (paymentError) {
        setError(paymentError.message);
        setLoading(false);
        return;
      }

      setPayments(loadedPayments);

      const advance = loadedPayments.find(
        (payment) => payment.payment_stage === "advance"
      );

      if (
        advance &&
        ["submitted", "paid", "refund_pending"].includes(advance.status)
      ) {
        const { data: secretCode } = await supabase.rpc(
          "get_student_refund_code",
          {
            p_payment_id: advance.id,
          }
        );

        setRefundSecretCode(secretCode || null);
      } else {
        setRefundSecretCode(null);
      }

      const { data: refundData, error: refundError } = await supabase.rpc(
        "get_student_refund_history",
        {
          p_order_id: orderId,
        }
      );

      if (!refundError) {
        setRefundHistory((refundData || []) as RefundHistory[]);
      } else {
        setRefundHistory([]);
      }

      setLoading(false);
    },
    [orderId, supabase]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadOrder();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loadOrder]);

  useEffect(() => {
    if (!order?.cancellation_deadline_at) return;
    if (["collected", "cancelled", "preparing", "ready"].includes(order.status)) {
      return;
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [order?.cancellation_deadline_at, order?.status]);

  useEffect(() => {
    if (!order?.status || ["collected", "cancelled"].includes(order.status)) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadOrder({ silent: true });
      }
    }, 10_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [order?.status, loadOrder]);

  function calculateBkashFee(amount: number) {
    return (
      Math.round(amount * (BKASH_CASHOUT_FEE_PERCENTAGE / 100) * 100) / 100
    );
  }

  function calculateBkashTotal(amount: number) {
    return Math.round((amount + calculateBkashFee(amount)) * 100) / 100;
  }

  async function handleCancelOrder() {
    if (!order || cancelling) return;
    setCancelError("");
    setCancelMessage("");

    const displayToken = formatPublicDisplayToken(order);
    const confirmed = window.confirm(
      `Cancel order ${displayToken}? If your advance payment is already confirmed, a refund request will be created. If it is unverified, it will be sent to Shopkeeper Refund Review.`
    );
    if (!confirmed) return;

    setCancelling(true);
    try {
      const { data, error: rpcError } = await supabase.rpc(
        "cancel_student_order",
        { p_order_id: order.id }
      );

      if (rpcError) {
        if (rpcError.message.includes("CANCELLATION_WINDOW_EXPIRED")) {
          setCancelError(
            "Cancellation period has ended. This order can no longer be cancelled by the student."
          );
        } else {
          setCancelError(rpcError.message);
        }
        await loadOrder({ silent: true });
        return;
      }

      const payload =
        data && typeof data === "object"
          ? (data as { success?: boolean; code?: string; message?: string })
          : null;

      if (payload?.success === false) {
        if (payload.code === "CANCELLATION_WINDOW_EXPIRED") {
          setCancelError(
            "Cancellation period has ended. This order can no longer be cancelled by the student."
          );
        } else {
          setCancelError(payload.message || "Unable to cancel this order.");
        }
      } else {
        setCancelMessage(
          payload?.message || `Order ${displayToken} has been cancelled.`
        );
      }

      await loadOrder({ silent: true });
    } finally {
      setCancelling(false);
    }
  }

  async function submitRemainingPayment() {
    setRemainingPaymentError("");
    setRemainingPaymentMessage("");

    const safeRemainingAmount = Math.max(Number(remainingAmount), 0);

    if (safeRemainingAmount <= 0) {
      setRemainingPaymentError(
        "There is no remaining payment due for this order."
      );
      return;
    }

    if (
      remainingPaymentMethod === "bkash" &&
      !remainingTransactionId.trim()
    ) {
      setRemainingPaymentError(
        "bKash payment-এর জন্য Transaction ID দিতে হবে."
      );
      return;
    }

    if (
      remainingPaymentMethod === "bkash" &&
      !cafe?.bkash_number?.trim()
    ) {
      setRemainingPaymentError(
        "এই cafe-এর bKash number সেট করা নেই. Payment করার আগে cafe-এর bKash number সেট করতে হবে."
      );
      return;
    }

    const bkashFee = calculateBkashFee(safeRemainingAmount);
    const chargedAmount =
      remainingPaymentMethod === "bkash"
        ? calculateBkashTotal(safeRemainingAmount)
        : safeRemainingAmount;

    const paymentDescription =
      remainingPaymentMethod === "bkash"
        ? `Remaining food amount ৳${safeRemainingAmount.toFixed(
            2
          )}\nbKash cash-out fee ৳${bkashFee.toFixed(
            2
          )}\nTotal payable ৳${chargedAmount.toFixed(2)}`
        : `Select Cash (৳${safeRemainingAmount.toFixed(
            2
          )}) to pay at the counter? Your payment stays UNPAID until the shopkeeper receives the cash and clicks Mark Collected.`;

    const confirmed = window.confirm(
      remainingPaymentMethod === "cash"
        ? paymentDescription
        : `${paymentDescription}\n\nPayment submit করবেন?`
    );

    if (!confirmed) {
      return;
    }

    setSubmittingRemainingPayment(true);
    setRemainingPaymentError("");
    setRemainingPaymentMessage("");

    const { data, error: paymentError } = await supabase.rpc(
      "submit_student_remaining_payment",
      {
        p_order_id: orderId,
        p_payment_method: remainingPaymentMethod,
        p_transaction_id:
          remainingPaymentMethod === "cash"
            ? null
            : remainingTransactionId.trim(),
      }
    );

    if (paymentError) {
      setRemainingPaymentError(paymentError.message);
      setSubmittingRemainingPayment(false);
      return;
    }

    const result: RemainingPaymentResult =
      data && typeof data === "object" ? (data as RemainingPaymentResult) : {};

    const serverAmount = Number(result.amount ?? safeRemainingAmount);
    const serverFee = Number(result.cashout_fee_amount ?? 0);
    const serverChargedAmount = Number(result.charged_amount ?? chargedAmount);

    setRemainingPaymentMessage(
      remainingPaymentMethod === "cash"
        ? `Cash payment of ৳${serverAmount.toFixed(
            2
          )} selected (UNPAID). Pay at the counter; your receipt updates to PAID after the shopkeeper clicks Mark Collected.`
        : `Payment submitted. Waiting for shopkeeper confirmation. Amount ৳${serverAmount.toFixed(
            2
          )}, bKash fee ৳${serverFee.toFixed(
            2
          )}, total sent ৳${serverChargedAmount.toFixed(2)}.`
    );

    setRemainingTransactionId("");
    await loadOrder({ silent: true });
    setSubmittingRemainingPayment(false);
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF8ED] px-5">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#FDEDD3] border-t-[#B93622]" />
          <p className="mt-4 text-sm font-bold text-[#6B4232]">
            Loading order...
          </p>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF8ED] px-5">
        <div className="w-full max-w-xl rounded-3xl border border-red-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-red-50 text-2xl font-black text-[#B93622]">
            !
          </div>

          <h1 className="mt-5 text-2xl font-black text-[#3A1F16]">
            Unable to load order
          </h1>

          <p className="mt-3 text-sm leading-6 text-[#6B4232]">{error}</p>

          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => void loadOrder()}
              className="rounded-xl bg-[#3A1F16] px-5 py-3 text-sm font-bold text-[#FFF8ED] transition hover:bg-[#B93622]"
            >
              Try Again
            </button>

            <button
              type="button"
              onClick={() => router.push("/student")}
              className="rounded-xl border border-[#E7D4BA] bg-white px-5 py-3 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FFF8ED]"
            >
              Student Dashboard
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!order) {
    return null;
  }

  const displayToken = formatPublicDisplayToken(order);
  const advancePayment = payments.find(
    (payment) => payment.payment_stage === "advance"
  );
  const remainingPayment = payments.find(
    (payment) => payment.payment_stage === "remaining"
  );

  const totalAmount = Number(order.total_amount ?? 0);
  const advancePaid =
    advancePayment?.status === "paid" ? Number(advancePayment.amount) : 0;
  const remainingPaid =
    remainingPayment?.status === "paid" ? Number(remainingPayment.amount) : 0;
  const totalPaid = advancePaid + remainingPaid;
  const remainingAmount = Math.max(totalAmount - totalPaid, 0);

  const orderStatus = String(order.status);
  const advanceStatus = advancePayment?.status ?? "unpaid";

  const isInstantOrder =
    order.order_type === "instant" ||
    (advancePayment && Number(advancePayment.amount) >= totalAmount - 0.01);

  const deadlineMs = order.cancellation_deadline_at
    ? new Date(order.cancellation_deadline_at).getTime()
    : NaN;
  const hasServerDeadline = !Number.isNaN(deadlineMs);
  const cancelSeconds = hasServerDeadline
    ? Math.max(0, Math.floor((deadlineMs - nowMs) / 1000))
    : 0;
  const showActiveCancelWindow =
    !isInstantOrder &&
    ["payment_pending", "confirmed"].includes(orderStatus) &&
    hasServerDeadline &&
    cancelSeconds > 0;
  const showExpiredCancelNotice =
    !isInstantOrder &&
    orderStatus === "payment_pending" &&
    hasServerDeadline &&
    cancelSeconds <= 0;

  const orderStatusInfo =
    orderStatus === "payment_pending"
      ? advanceStatus === "submitted"
        ? {
            label: "Waiting to Start Preparation",
            description:
              "Your payment reference has been submitted. The shopkeeper will confirm it when starting preparation.",
            badgeClass: "border-[#F4B41A] bg-[#FFF3DC] text-[#3A1F16]",
            statusClass: "text-[#B93622]",
          }
        : {
            label: "Advance Payment Pending",
            description: "Your advance payment is still pending.",
            badgeClass: "border-[#F4B41A] bg-[#FFF3DC] text-[#3A1F16]",
            statusClass: "text-amber-700",
          }
      : orderStatus === "confirmed"
        ? {
            label: "Order Confirmed",
            description:
              "Your payment has been confirmed and your order is queued for preparation.",
            badgeClass: "border-sky-200 bg-sky-50 text-sky-900",
            statusClass: "text-sky-800",
          }
        : orderStatus === "preparing"
          ? {
              label: "Order is Being Prepared",
              description: "The shopkeeper is currently preparing your food.",
              badgeClass: "border-amber-300 bg-amber-50 text-amber-900",
              statusClass: "text-amber-800",
            }
          : orderStatus === "ready"
            ? {
                label: "Ready for Pickup",
                description:
                  remainingAmount > 0.01
                    ? "Your food is ready. Complete the remaining payment before collection."
                    : "Your food is ready and fully paid. Please collect it at the counter.",
                badgeClass: "border-emerald-300 bg-emerald-50 text-emerald-900",
                statusClass: "text-emerald-800",
              }
            : orderStatus === "collected"
              ? {
                  label: "Order Collected",
                  description: "Your order has been successfully collected.",
                  badgeClass:
                    "border-emerald-300 bg-emerald-50 text-emerald-900",
                  statusClass: "text-emerald-800",
                }
              : orderStatus === "cancelled"
                ? {
                    label: "Order Cancelled",
                    description: order.cancellation_reason
                      ? `Your order has been cancelled. Reason: ${order.cancellation_reason}`
                      : "This order has been cancelled.",
                    badgeClass: "border-red-300 bg-red-50 text-[#9F1D20]",
                    statusClass: "text-[#9F1D20]",
                  }
                : {
                    label: orderStatus.replaceAll("_", " "),
                    description: "Your order status has been updated.",
                    badgeClass: "border-[#E7D4BA] bg-[#FFF8ED] text-[#3A1F16]",
                    statusClass: "text-[#3A1F16]",
                  };

  const paymentStatusInfo =
    advanceStatus === "paid"
      ? {
          title: isInstantOrder
            ? "Full Payment Completed ✓"
            : "Advance Payment Confirmed ✓",
          description: isInstantOrder
            ? "Your full payment has been confirmed."
            : "Your advance payment has been confirmed successfully.",
          className: "border-emerald-200 bg-emerald-50 text-emerald-900",
        }
      : advanceStatus === "submitted"
        ? {
            title: "Payment Submitted — Awaiting Preparation",
            description:
              "Your payment reference has been submitted. The shopkeeper will confirm it when starting preparation.",
            className: "border-[#F4B41A]/80 bg-[#FFF3DC] text-[#3A1F16]",
          }
        : advanceStatus === "refund_pending"
          ? {
              title: "Refund Pending",
              description:
                "Your confirmed payment is queued for refund processing. Show your Refund Secret Code when collecting the refund.",
              className: "border-amber-300 bg-amber-50 text-amber-900",
            }
          : advanceStatus === "refunded"
            ? {
                title: "Advance Payment Refunded",
                description: "Your advance payment has been refunded.",
                className: "border-sky-200 bg-sky-50 text-sky-900",
              }
            : advanceStatus === "failed"
              ? {
                  title:
                    advancePayment?.refund_status === "review_required"
                      ? "Payment Claim Under Review"
                      : "Advance Payment Not Confirmed",
                  description:
                    advancePayment?.refund_status === "review_required"
                      ? "Your unverified payment claim is under shopkeeper review before any refund decision."
                      : advancePayment?.rejection_reason ||
                        "The advance payment was not completed successfully.",
                  className: "border-red-200 bg-red-50 text-[#9F1D20]",
                }
              : {
                  title: "Advance Payment Pending",
                  description:
                    "Your advance payment has not been submitted yet.",
                  className: "border-[#E7D4BA] bg-[#FFF8ED] text-[#3A1F16]",
                };

  const remainingPaymentSubmitted = remainingPayment?.status === "submitted";
  const remainingPaymentPaid = remainingPayment?.status === "paid";
  const remainingPaymentRejected = remainingPayment?.status === "failed";

  const canSubmitRemainingPayment =
    orderStatus === "ready" &&
    remainingAmount > 0.01 &&
    !remainingPaymentSubmitted &&
    !remainingPaymentPaid;

  const printCafe: CafePrintInfo = {
    id: cafe?.id ?? order.cafe_id,
    name: cafe?.name ?? "DIU Smart Cafe",
    logo_url: cafe?.logo_url ?? null,
    phone_number: cafe?.phone_number ?? null,
  };

  const printOrder: ShopkeeperQueueOrder = {
    order_id: order.id,
    token_code: order.token_code,
    display_token_code: displayToken,
    token_issue_date: order.token_issue_date ?? null,
    cafe_id: order.cafe_id,
    status: order.status,
    order_source: "student_online",
    order_type: isInstantOrder ? "instant" : "preorder",
    pickup_mode: order.pickup_mode ?? "flexible",
    pickup_at: order.pickup_at ?? null,
    scheduled_start_at: order.scheduled_start_at ?? null,
    estimated_ready_at: order.estimated_ready_at ?? null,
    estimated_prep_minutes: order.estimated_prep_minutes ?? null,
    total_amount: totalAmount,
    advance_paid: advancePaid,
    total_paid: totalPaid,
    remaining_due: remainingAmount,
    created_at: order.created_at,
    cancellation_deadline_at: order.cancellation_deadline_at ?? null,
    cancellation_reason: order.cancellation_reason ?? null,
    remaining_payment_requested_at: order.remaining_payment_requested_at ?? null,
    fully_paid_at: order.fully_paid_at ?? null,
    bill_slip_ready_at: order.bill_slip_ready_at ?? null,
    advance_payment_id: advancePayment?.id ?? null,
    advance_payment_status: advancePayment?.status ?? null,
    advance_payment_method: advancePayment?.payment_method ?? null,
    advance_transaction_id: advancePayment?.transaction_id ?? null,
    advance_amount_submitted: advancePayment
      ? Number(advancePayment.amount ?? 0)
      : null,
    advance_submitted_at: advancePayment?.submitted_at ?? null,
    advance_verified_at: advancePayment?.verified_at ?? null,
    remaining_payment_id: remainingPayment?.id ?? null,
    remaining_transaction_id: remainingPayment?.transaction_id ?? null,
    remaining_payment_method: remainingPayment?.payment_method ?? null,
    remaining_payment_status: remainingPayment?.status ?? null,
    remaining_amount_submitted: remainingPayment
      ? Number(remainingPayment.amount ?? 0)
      : null,
    remaining_submitted_at: remainingPayment?.submitted_at ?? null,
    remaining_verified_at: remainingPayment?.verified_at ?? null,
    refund_status: advancePayment?.refund_status ?? null,
    student_id: null,
    student_name: null,
    student_phone: null,
    customer_name: null,
    customer_phone: null,
    items: orderItems,
  };

  return (
    <main className="min-h-screen bg-[#FFF8ED] px-4 py-8 text-[#3A1F16] sm:px-5 sm:py-10">
      <div className="mx-auto max-w-2xl">
        {/* Header */}
        <div className="mb-7 text-center">
          <span
            className={`inline-flex rounded-full border px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider ${orderStatusInfo.badgeClass}`}
          >
            {orderStatusInfo.label}
          </span>

          <h1 className="mt-4 text-3xl font-black tracking-tight text-[#3A1F16] sm:text-4xl">
            {orderStatusInfo.label}
          </h1>

          <p className="mx-auto mt-2.5 max-w-xl text-sm leading-6 text-[#6B4232]">
            {orderStatusInfo.description}
          </p>

          <p className="mt-2 text-sm font-bold text-[#3A1F16]">
            {cafe?.name || "DIU Cafe"}
          </p>
        </div>

        {/* Main Card */}
        <div className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-8">
          {/* Cancelled Reason Banner */}
          {orderStatus === "cancelled" && (
            <div className="mb-6 rounded-2xl border-2 border-red-300 bg-red-50 p-5 text-[#9F1D20]">
              <p className="text-xs font-black uppercase tracking-wider">
                Order Cancelled
              </p>
              <p className="mt-1.5 text-sm font-extrabold">
                {order.cancellation_reason
                  ? `Your order has been cancelled. Reason: ${order.cancellation_reason}`
                  : "Your order has been cancelled."}
              </p>
            </div>
          )}

          {/* Digital Token */}
          <div className="rounded-2xl border border-[#F2E2CC] bg-gradient-to-br from-[#FFF3DC] to-[#FDEDD3] p-6 text-center sm:p-8">
            <p className="text-xs font-black uppercase tracking-widest text-[#B93622]">
              Digital Order Token
            </p>

            <h2 className="mt-2.5 text-5xl font-black tracking-wider text-[#3A1F16]">
              {displayToken}
            </h2>

            <p className="mt-3 text-xs font-semibold leading-5 text-[#6B4232]">
              {["confirmed", "preparing", "ready", "collected"].includes(
                orderStatus
              )
                ? "Keep this token ready when collecting your food."
                : orderStatus === "payment_pending"
                  ? "Your token is assigned while waiting for preparation confirmation."
                  : "This token is permanently linked to your order."}
            </p>

            <div className="mt-5 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setPrintMode("token");
                  setPrintOpen(true);
                }}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#3A1F16]/20 bg-white px-4 py-2 text-xs font-extrabold text-[#3A1F16] shadow-sm transition hover:border-[#B93622] hover:text-[#B93622]"
              >
                View / Print Token Slip
              </button>
              <button
                type="button"
                onClick={() => {
                  setPrintMode("receipt");
                  setPrintOpen(true);
                }}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#B93622] px-4 py-2 text-xs font-extrabold text-white shadow-sm transition hover:bg-[#9F1D20]"
              >
                View / Print Payment Receipt
              </button>
            </div>
          </div>

          {/* 5-Minute Server Cancellation Window */}
          {showActiveCancelWindow && (
            <div className="mt-6 rounded-2xl border-2 border-[#C8282B]/30 bg-red-50 p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-black uppercase tracking-wider text-[#9F1D20]">
                    Pre-Order Cancellation Window
                  </p>
                  <p className="mt-1 text-sm font-bold text-[#3A1F16]">
                    Time remaining:{" "}
                    <span className="font-mono text-base font-black text-[#C8282B]">
                      {formatCountdown(cancelSeconds)}
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-[#6B4232]">
                    You can cancel while this server-tracked window is open and
                    before preparation starts.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void handleCancelOrder()}
                  disabled={cancelling}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-[#C8282B] px-5 py-2.5 text-sm font-extrabold text-white transition hover:bg-[#9F1D20] disabled:opacity-60"
                >
                  {cancelling ? "Cancelling..." : "Cancel Order"}
                </button>
              </div>
            </div>
          )}

          {showExpiredCancelNotice && (
            <div className="mt-6 rounded-2xl border border-[#E7D4BA] bg-[#FFF8ED] p-4 text-xs font-semibold text-[#6B4232]">
              Cancellation period has ended. Your order remains waiting for the
              shopkeeper to start preparing and confirm your payment.
            </div>
          )}

          {cancelError && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-[#9F1D20]">
              {cancelError}
            </div>
          )}

          {cancelMessage && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
              {cancelMessage}
            </div>
          )}

          {/* Order Status */}
          <div className="mt-6 rounded-2xl border border-[#F2E2CC] bg-[#FFFBF6] p-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm font-semibold text-[#6B4232]">
                Order Status
              </span>

              <span
                className={`w-fit font-black uppercase tracking-wide ${orderStatusInfo.statusClass}`}
              >
                {orderStatus.replaceAll("_", " ")}
              </span>
            </div>
            {order.pickup_at && (
              <div className="mt-3 flex flex-col gap-1 border-t border-[#F2E2CC] pt-3 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-xs font-semibold text-[#6B4232]">
                  Scheduled Pickup
                </span>
                <span className="text-xs font-extrabold text-[#3A1F16]">
                  {formatDhakaDateTime(order.pickup_at)}
                </span>
              </div>
            )}
          </div>

          {/* Ordered Items */}
          {orderItems.length > 0 && (
            <div className="mt-6 rounded-2xl border border-[#F2E2CC] bg-[#FFFBF6] p-5">
              <p className="text-xs font-black uppercase tracking-wider text-[#6B4232]">
                Items Ordered
              </p>
              <div className="mt-3 divide-y divide-[#F2E2CC]">
                {orderItems.map((item) => (
                  <div
                    key={item.menu_item_id}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-[#3A1F16]">
                        {item.quantity}× {item.name}
                      </p>
                      {item.discount_percentage > 0 && (
                        <p className="text-xs font-semibold text-emerald-700">
                          {item.discount_percentage}% discount applied
                        </p>
                      )}
                    </div>
                    <p className="shrink-0 font-black text-[#3A1F16]">
                      ৳{item.subtotal.toFixed(2)}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Order Information */}
          <div className="mt-6 space-y-3.5 rounded-2xl border border-[#F2E2CC] bg-white p-5">
            <div className="flex justify-between gap-5">
              <span className="text-sm text-[#6B4232]">Order Total</span>
              <span className="font-bold text-[#3A1F16]">
                ৳{totalAmount.toFixed(2)}
              </span>
            </div>

            <div className="flex justify-between gap-5">
              <span className="text-sm text-[#6B4232]">Advance Paid</span>
              <span className="font-bold text-emerald-700">
                ৳{advancePaid.toFixed(2)}
              </span>
            </div>

            {remainingPaid > 0 && (
              <div className="flex justify-between gap-5">
                <span className="text-sm text-[#6B4232]">Remaining Paid</span>
                <span className="font-bold text-emerald-700">
                  ৳{remainingPaid.toFixed(2)}
                </span>
              </div>
            )}

            <div className="flex justify-between gap-5 border-t border-[#F2E2CC] pt-3.5">
              <span className="font-bold text-[#3A1F16]">Remaining Due</span>
              <span
                className={`text-lg font-black ${
                  remainingAmount <= 0.01
                    ? "text-emerald-700"
                    : "text-[#B93622]"
                }`}
              >
                ৳{remainingAmount.toFixed(2)}
              </span>
            </div>
          </div>

          {/* Advance Payment Status */}
          <div
            className={`mt-6 rounded-2xl border p-5 ${paymentStatusInfo.className}`}
          >
            <p className="font-black">{paymentStatusInfo.title}</p>

            <p className="mt-2 text-sm leading-6">
              {paymentStatusInfo.description}
            </p>

            {advancePayment?.payment_method && (
              <p className="mt-3 text-xs font-semibold uppercase tracking-wide opacity-85">
                Advance Payment Method: {advancePayment.payment_method}
              </p>
            )}

            {advancePayment?.transaction_id && (
              <p className="mt-1.5 font-mono text-xs font-semibold opacity-85">
                Advance TrxID: {advancePayment.transaction_id}
              </p>
            )}
          </div>

          {/* Remaining Payment */}
          {orderStatus === "ready" && (
            <section className="mt-6 rounded-2xl border-2 border-[#F4B41A] bg-[#FFF3DC] p-5">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-[#B93622]">
                  Remaining Payment
                </p>

                <h3 className="mt-1.5 text-2xl font-black text-[#3A1F16]">
                  ৳{remainingAmount.toFixed(2)}
                </h3>

                <p className="mt-1.5 text-sm leading-6 text-[#6B4232]">
                  {remainingAmount <= 0.01
                    ? "Your order is fully paid. Please collect it at the counter."
                    : "Complete the remaining payment before collecting your order."}
                </p>
              </div>

              {remainingPaymentSubmitted && (
                <div className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-black text-amber-900">
                      {remainingPayment?.payment_method === "cash"
                        ? "Cash Payment Awaiting Confirmation at Collection"
                        : "Payment submitted. Waiting for shopkeeper confirmation."}
                    </p>
                    <span className="rounded-full border border-[#9F1D20]/30 bg-red-50 px-2.5 py-0.5 text-[10px] font-black uppercase text-[#9F1D20]">
                      UNPAID
                    </span>
                  </div>

                  <p className="mt-1.5 text-sm leading-6 text-amber-800">
                    {remainingPayment?.payment_method === "cash"
                      ? "Hand the remaining cash to the shopkeeper at pickup. Your receipt will show PAID only after they click Mark Collected."
                      : "The shopkeeper must confirm your remaining payment before handing over your order."}
                  </p>

                  {remainingPayment?.payment_method && (
                    <p className="mt-2 text-xs font-bold uppercase tracking-wide text-amber-800">
                      Method: {remainingPayment.payment_method}
                    </p>
                  )}

                  {remainingPayment?.transaction_id && (
                    <p className="mt-1 break-all font-mono text-xs font-semibold text-amber-800">
                      TrxID: {remainingPayment.transaction_id}
                    </p>
                  )}
                </div>
              )}

              {remainingPaymentPaid && (
                <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="font-black text-emerald-900">
                    Remaining Payment Completed ✓
                  </p>

                  <p className="mt-1.5 text-sm leading-6 text-emerald-800">
                    Your remaining payment has been confirmed. Please collect
                    your food at the counter.
                  </p>

                  {remainingPayment?.payment_method && (
                    <p className="mt-2 text-xs font-bold uppercase tracking-wide text-emerald-800">
                      Method: {remainingPayment.payment_method}
                    </p>
                  )}
                </div>
              )}

              {remainingPaymentRejected && !remainingPaymentPaid && (
                <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-xs leading-5 text-[#9F1D20]">
                  <p className="text-sm font-black">
                    Previous Remaining Payment Rejected
                  </p>
                  <p className="mt-1">
                    {remainingPayment?.rejection_reason ||
                      "Please check your transaction ID and resubmit, or pay with Cash."}
                  </p>
                </div>
              )}

              {canSubmitRemainingPayment && (
                <>
                  <div className="mt-5">
                    <p className="mb-3 text-sm font-bold text-[#3A1F16]">
                      Select Payment Method
                    </p>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRemainingPaymentMethod("cash");
                          setRemainingPaymentError("");
                          setRemainingTransactionId("");
                        }}
                        className={`rounded-xl border-2 px-4 py-3 text-sm font-black transition ${
                          remainingPaymentMethod === "cash"
                            ? "border-emerald-600 bg-emerald-50 text-emerald-800"
                            : "border-[#E7D4BA] bg-white text-[#3A1F16]"
                        }`}
                      >
                        Cash
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setRemainingPaymentMethod("bkash");
                          setRemainingPaymentError("");
                        }}
                        className={`rounded-xl border-2 px-4 py-3 text-sm font-black transition ${
                          remainingPaymentMethod === "bkash"
                            ? "border-pink-600 bg-pink-50 text-pink-800"
                            : "border-[#E7D4BA] bg-white text-[#3A1F16]"
                        }`}
                      >
                        bKash
                      </button>
                    </div>
                  </div>

                  {/* Cash */}
                  {remainingPaymentMethod === "cash" && (
                    <div className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4">
                      <p className="font-black text-amber-900">
                        Cash Remaining Payment (৳{remainingAmount.toFixed(2)}) — UNPAID Until Collection
                      </p>
                      <p className="mt-1.5 text-sm leading-6 text-amber-800">
                        Selecting Cash does not mark your order paid. Pay the
                        remaining cash directly to the shopkeeper at collection.
                      </p>
                      <p className="mt-1 text-xs leading-5 text-amber-800/90">
                        No cash-out fee applies. Your receipt will remain UNPAID
                        until the shopkeeper receives the cash and clicks Mark
                        Collected.
                      </p>
                    </div>
                  )}

                  {/* bKash Summary */}
                  {remainingPaymentMethod === "bkash" && (
                    <div className="mt-5 space-y-4">
                      <div className="rounded-2xl border border-pink-200 bg-pink-50 p-5">
                        <p className="text-sm font-bold uppercase tracking-wider text-pink-700">
                          bKash Payment Summary
                        </p>

                        <div className="mt-4 space-y-3">
                          <div className="flex justify-between gap-4">
                            <span className="text-sm text-[#6B4232]">
                              Remaining Food Amount
                            </span>
                            <span className="font-bold text-[#3A1F16]">
                              ৳{remainingAmount.toFixed(2)}
                            </span>
                          </div>

                          <div className="flex justify-between gap-4">
                            <span className="text-sm text-[#6B4232]">
                              Cash-out Fee (
                              {BKASH_CASHOUT_FEE_PERCENTAGE.toFixed(2)}%)
                            </span>
                            <span className="font-bold text-pink-700">
                              ৳{calculateBkashFee(remainingAmount).toFixed(2)}
                            </span>
                          </div>

                          <div className="border-t border-pink-200 pt-3">
                            <div className="flex justify-between gap-4">
                              <span className="font-bold text-[#3A1F16]">
                                Total Payable via bKash
                              </span>
                              <span className="text-xl font-black text-pink-700">
                                ৳{calculateBkashTotal(remainingAmount).toFixed(2)}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-2xl border border-[#F2E2CC] bg-white p-5">
                        <p className="text-xs font-bold uppercase tracking-wider text-[#6B4232]">
                          Send Money To
                        </p>
                        <p className="mt-2 break-all text-2xl font-black text-[#3A1F16]">
                          {cafe?.bkash_number || "bKash number unavailable"}
                        </p>
                        {cafe?.bkash_number ? (
                          <p className="mt-1.5 text-xs text-[#6B4232]">
                            Send exactly ৳
                            {calculateBkashTotal(remainingAmount).toFixed(2)} and
                            enter the TrxID below.
                          </p>
                        ) : (
                          <p className="mt-1.5 text-xs text-red-600">
                            Cafe bKash number is not available. Please pay with
                            Cash.
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {remainingPaymentMethod === "bkash" && (
                    <div className="mt-5">
                      <label
                        htmlFor="remainingTransactionId"
                        className="mb-2 block text-sm font-bold text-[#3A1F16]"
                      >
                        bKash Transaction ID
                      </label>

                      <input
                        id="remainingTransactionId"
                        type="text"
                        value={remainingTransactionId}
                        onChange={(event) =>
                          setRemainingTransactionId(event.target.value)
                        }
                        placeholder="Enter bKash Transaction ID"
                        disabled={submittingRemainingPayment}
                        className="w-full rounded-xl border border-[#E7D4BA] bg-white px-4 py-3 text-sm outline-none focus:border-[#B93622] focus:ring-2 focus:ring-[#F4B41A]/30 disabled:bg-slate-100"
                      />
                    </div>
                  )}

                  {remainingPaymentError && (
                    <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm leading-6 text-[#9F1D20]">
                      {remainingPaymentError}
                    </div>
                  )}

                  {remainingPaymentMessage && (
                    <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm leading-6 text-emerald-800">
                      {remainingPaymentMessage}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void submitRemainingPayment()}
                    disabled={
                      submittingRemainingPayment ||
                      (remainingPaymentMethod === "bkash" &&
                        !cafe?.bkash_number)
                    }
                    className="mt-6 w-full rounded-xl bg-[#B93622] px-5 py-3.5 text-sm font-extrabold text-white transition hover:bg-[#9F1D20] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {submittingRemainingPayment
                      ? "Submitting payment..."
                      : remainingPaymentMethod === "cash"
                        ? `Select Cash — Pay at Collection (৳${remainingAmount.toFixed(2)})`
                        : "Submit Remaining Payment"}
                  </button>
                </>
              )}
            </section>
          )}

          {/* Refund Secret Code */}
          {refundSecretCode && advanceStatus !== "refunded" && (
            <div className="mt-6 rounded-2xl border-2 border-indigo-200 bg-indigo-50 p-5">
              <p className="text-sm font-bold uppercase tracking-wider text-indigo-700">
                Refund Secret Code
              </p>
              <p className="mt-2 text-sm leading-6 text-indigo-700">
                Keep this 6-character code private. It is required when the
                shopkeeper processes your refund.
              </p>
              <div className="mt-4 rounded-xl bg-white px-5 py-4 text-center shadow-sm">
                <p className="font-mono text-3xl font-black tracking-[0.35em] text-indigo-700">
                  {refundSecretCode}
                </p>
              </div>
            </div>
          )}

          {order.status === "collected" && (
            <>
              <div className="mt-6">
                <QuickReorderButton
                  orderId={order.id}
                  cafeId={order.cafe_id}
                  className="w-full"
                />
              </div>
              <StudentRatingForm orderId={order.id} />
            </>
          )}

          {/* Refund History */}
          {advanceStatus === "refunded" && refundHistory.length > 0 && (
            <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
              <p className="font-black text-emerald-900">Refund History</p>
              <p className="mt-2 text-sm leading-6 text-emerald-800">
                The Refund Secret Code is hidden after a successful refund
                because the code is single-use and must not remain reusable.
              </p>

              {refundHistory.map((refund, index) => (
                <div
                  key={`${refund.refunded_at}-${index}`}
                  className="mt-4 space-y-3 rounded-xl bg-white p-4"
                >
                  <div className="flex justify-between gap-4">
                    <span className="text-sm text-[#6B4232]">
                      Refund Amount
                    </span>
                    <span className="font-bold text-[#3A1F16]">
                      ৳{Number(refund.amount).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-sm text-[#6B4232]">
                      Refund Method
                    </span>
                    <span className="font-bold text-[#3A1F16]">
                      {refund.refund_method || "Not available"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-sm text-[#6B4232]">
                      bKash cash-out fee
                    </span>
                    <span className="font-bold text-[#3A1F16]">
                      ৳{Number(refund.cashout_fee_amount || 0).toFixed(2)}
                    </span>
                  </div>
                  {refund.refund_method === "bkash" && (
                    <div className="flex justify-between gap-4">
                      <span className="text-sm text-[#6B4232]">
                        Refund TrxID
                      </span>
                      <span className="break-all text-right font-bold text-[#3A1F16]">
                        {refund.refund_transaction_id || "Not available"}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-4">
                    <span className="text-sm text-[#6B4232]">Refunded At</span>
                    <span className="text-right text-sm font-semibold text-[#3A1F16]">
                      {formatDhakaDateTime(refund.refunded_at)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Created Time */}
          <div className="mt-6 rounded-2xl border border-[#F2E2CC] bg-[#FFFBF6] p-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm text-[#6B4232]">Order created</span>
              <span className="text-sm font-semibold text-[#3A1F16] sm:text-right">
                {formatDhakaDateTime(order.created_at)}
              </span>
            </div>
          </div>

          {/* Actions */}
          <div className="mt-7 flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={() => router.push("/student")}
              className="flex-1 rounded-xl bg-[#3A1F16] px-5 py-3 text-sm font-bold text-[#FFF8ED] transition hover:bg-[#B93622]"
            >
              Student Dashboard
            </button>

            <button
              type="button"
              onClick={() => router.push("/student/orders")}
              className="flex-1 rounded-xl border border-[#E7D4BA] bg-white px-5 py-3 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FFF8ED]"
            >
              My Orders
            </button>
          </div>
        </div>
      </div>

      <PrintOrderModal
        open={printOpen}
        mode={printMode}
        cafe={printCafe}
        order={printOrder}
        onClose={() => setPrintOpen(false)}
        onSwitchMode={setPrintMode}
      />
    </main>
  );
}
