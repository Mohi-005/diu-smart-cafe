"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import StudentDashboardShell, {
  type NotificationOrderItem,
} from "@/components/student/StudentDashboardShell";
import {
  ACTIVE_ORDER_STATUSES,
  OrderProgressStepper,
  type StudentCafeSummary,
  type StudentOrderPayment,
  formatCountdown,
  formatDhakaDateTime,
  formatStudentOrderStatus,
  getOrderTypeLabel,
  getPaymentSummary,
  getStudentDisplayToken,
  getStudentOrderStatusBadgeClass,
} from "@/components/student/StudentOrderStatus";

const supabase = createClient();

type ActiveOrderRecord = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  order_type?: string | null;
  pickup_mode?: string | null;
  pickup_at?: string | null;
  estimated_ready_at?: string | null;
  scheduled_start_at?: string | null;
  status: string;
  total_amount: number;
  created_at: string;
  cancellation_deadline_at: string | null;
  cafe_id: string;
};

type StudentProfile = {
  role: string;
  full_name: string | null;
  username: string | null;
  is_frozen?: boolean | null;
};

export default function StudentActiveOrdersPage() {
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");

  const [orders, setOrders] = useState<ActiveOrderRecord[]>([]);
  const [cafesById, setCafesById] = useState<
    Record<string, StudentCafeSummary>
  >({});
  const [paymentsByOrderId, setPaymentsByOrderId] = useState<
    Record<string, StudentOrderPayment[]>
  >({});

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(
    null
  );

  const loadActiveOrders = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace("/login?next=%2Fstudent%2Factive-orders");
        return;
      }

      setEmail(user.email ?? "");

      const { data: profileData, error: profileError } = await supabase
        .from("profiles")
        .select("role, full_name, username, is_frozen")
        .eq("id", user.id)
        .maybeSingle();

      if (profileError) {
        console.error(profileError);
        router.replace("/login?next=%2Fstudent%2Factive-orders");
        return;
      }

      if (profileData?.role === "shopkeeper") {
        router.replace("/shopkeeper");
        return;
      }

      if (profileData?.role === "admin") {
        router.replace("/admin");
        return;
      }

      if (profileData?.role !== "student" || profileData.is_frozen === true) {
        router.replace("/login");
        return;
      }

      setProfile(profileData as StudentProfile);

      // Fetch ALL active orders for the logged-in Student (no 2-order preview limit)
      const primaryRes = await supabase
        .from("orders")
        .select(
          "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, order_type, pickup_mode, pickup_at, estimated_ready_at, scheduled_start_at, status, total_amount, created_at, cancellation_deadline_at, cafe_id"
        )
        .eq("student_id", user.id)
        .in("status", [...ACTIVE_ORDER_STATUSES])
        .order("created_at", { ascending: false });

      let fetchedOrders: ActiveOrderRecord[] = [];
      let fetchError = primaryRes.error;

      if (!fetchError) {
        fetchedOrders = (primaryRes.data ?? []) as ActiveOrderRecord[];
      } else if (isMissingSchemaError(fetchError)) {
        // Fallback for older schemas missing Phase 34/35 scheduling columns
        const fallbackRes = await supabase
          .from("orders")
          .select(
            "id, token_code, status, total_amount, created_at, cancellation_deadline_at, cafe_id"
          )
          .eq("student_id", user.id)
          .in("status", [...ACTIVE_ORDER_STATUSES])
          .order("created_at", { ascending: false });

        fetchError = fallbackRes.error;
        fetchedOrders = (fallbackRes.data ?? []) as ActiveOrderRecord[];
      }

      if (fetchError) {
        console.error(fetchError);
        setError("Unable to load your active orders right now.");
        return;
      }

      setOrders(fetchedOrders);

      if (fetchedOrders.length === 0) {
        setCafesById({});
        setPaymentsByOrderId({});
        return;
      }

      const uniqueCafeIds = Array.from(
        new Set(fetchedOrders.map((order) => order.cafe_id).filter(Boolean))
      );
      const orderIds = fetchedOrders.map((order) => order.id);

      const [cafesRes, paymentsRes] = await Promise.all([
        supabase
          .from("cafes")
          .select("id, name, logo_url")
          .in("id", uniqueCafeIds),
        supabase
          .from("payments")
          .select(
            "id, order_id, payment_stage, amount, status, payment_method"
          )
          .in("order_id", orderIds)
          .eq("student_id", user.id),
      ]);

      const nextCafes: Record<string, StudentCafeSummary> = {};
      for (const cafe of (cafesRes.data ?? []) as StudentCafeSummary[]) {
        nextCafes[cafe.id] = cafe;
      }
      setCafesById(nextCafes);

      const nextPayments: Record<string, StudentOrderPayment[]> = {};
      for (const payment of (paymentsRes.data ?? []) as StudentOrderPayment[]) {
        if (!nextPayments[payment.order_id]) {
          nextPayments[payment.order_id] = [];
        }
        nextPayments[payment.order_id].push(payment);
      }
      setPaymentsByOrderId(nextPayments);
    } catch (err) {
      console.error(err);
      setError("Something went wrong while loading your active orders.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      void loadActiveOrders();
    }, 0);
    return () => window.clearTimeout(startTimer);
  }, [loadActiveOrders]);

  const hasAnyDeadline = orders.some((order) =>
    Boolean(order.cancellation_deadline_at)
  );

  useEffect(() => {
    if (!hasAnyDeadline) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyDeadline]);

  function getCancelSeconds(order: ActiveOrderRecord): number {
    if (!order.cancellation_deadline_at) return 0;
    const deadlineMs = new Date(order.cancellation_deadline_at).getTime();
    if (Number.isNaN(deadlineMs)) return 0;
    return Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
  }

  async function handleCancelOrder(order: ActiveOrderRecord) {
    if (cancellingOrderId) return;
    if (getCancelSeconds(order) <= 0) return;

    const displayToken = getStudentDisplayToken(order);
    const confirmed = window.confirm(
      `Are you sure you want to cancel order ${displayToken}?`
    );
    if (!confirmed) return;

    setCancellingOrderId(order.id);
    setError("");
    setActionMessage("");

    try {
      const { data, error: rpcError } = await supabase.rpc(
        "cancel_student_order",
        { p_order_id: order.id }
      );

      if (rpcError) {
        setError(rpcError.message);
        return;
      }

      const payload =
        typeof data === "object" && data !== null
          ? (data as { success?: boolean; message?: string })
          : null;

      if (payload?.success === false) {
        setError(payload.message || "Unable to cancel this order.");
      } else {
        setActionMessage(`Order ${displayToken} has been cancelled.`);
      }

      await loadActiveOrders();
    } finally {
      setCancellingOrderId(null);
    }
  }

  const displayName =
    profile?.full_name?.trim() ||
    profile?.username?.trim() ||
    email.split("@")[0] ||
    "Student";

  const activeNotifications: NotificationOrderItem[] = orders
    .filter((o) => o.status === "preparing" || o.status === "ready")
    .map((o) => ({
      id: o.id,
      token: getStudentDisplayToken(o),
      cafeName: cafesById[o.cafe_id]?.name ?? "DIU Cafe",
      status: o.status,
    }));

  return (
    <StudentDashboardShell
      displayName={displayName}
      email={email}
      activeNotifications={activeNotifications}
    >
      <div className="space-y-6">
        {/* Top Page Header */}
        <section className="flex flex-col gap-4 rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div>
            <Link
              href="/student"
              className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#9F1D20] transition hover:text-[#C8282B]"
            >
              <span aria-hidden="true">←</span>
              <span>Back to Dashboard</span>
            </Link>
            <h1 className="mt-2 flex flex-wrap items-center gap-2.5 text-2xl font-black tracking-tight text-[#3A1F16] sm:text-3xl">
              <span>Active Orders</span>
              {!loading && orders.length > 0 && (
                <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-[#C8282B] px-2 text-xs font-black text-white">
                  {orders.length}
                </span>
              )}
            </h1>
            <p className="mt-1 text-sm text-[#6B4232]">
              Track every ongoing order in real time from payment verification to
              pickup.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <Link
              href="/student"
              className="inline-flex min-h-10 items-center justify-center rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-4 py-2 text-xs font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
            >
              ← Dashboard
            </Link>
            <button
              type="button"
              onClick={() => void loadActiveOrders()}
              disabled={loading}
              className="inline-flex min-h-10 items-center justify-center rounded-xl bg-[#C8282B] px-4 py-2 text-xs font-extrabold text-white transition hover:bg-[#9F1D20] disabled:opacity-60"
            >
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </section>

        {error && (
          <div
            role="alert"
            className="rounded-2xl border border-[#C8282B]/30 bg-red-50 px-5 py-3.5 text-sm font-semibold text-[#9F1D20]"
          >
            {error}
          </div>
        )}

        {actionMessage && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-3.5 text-sm font-semibold text-emerald-800"
          >
            {actionMessage}
          </div>
        )}

        {loading ? (
          <div className="flex min-h-[40vh] items-center justify-center rounded-3xl border border-[#F0DEC5] bg-white">
            <div className="text-center">
              <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#FDEDD3] border-t-[#C8282B]" />
              <p className="mt-4 text-sm font-bold text-[#6B4232]">
                Loading all active orders...
              </p>
            </div>
          </div>
        ) : orders.length === 0 ? (
          <section className="rounded-3xl border border-[#F0DEC5] bg-white px-6 py-12 text-center shadow-sm">
            <span
              aria-hidden="true"
              className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FDEDD3] text-2xl text-[#C8282B]"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-7 w-7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 7h12l1 13H5L6 7Z" />
                <path d="M9 7a3 3 0 0 1 6 0" />
              </svg>
            </span>
            <h2 className="mt-4 text-xl font-black text-[#3A1F16]">
              No active orders right now
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-[#6B4232]">
              Whenever you place an Instant Buy or Pre-order, you can follow its
              preparation progress and pickup readiness right here.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                href="/menu"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#C8282B] px-6 py-2.5 text-sm font-extrabold text-white transition hover:bg-[#9F1D20]"
              >
                <span>Explore Menu</span>
                <span aria-hidden="true">→</span>
              </Link>
              <Link
                href="/student/orders"
                className="inline-flex min-h-11 items-center rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-5 py-2.5 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
              >
                View Order History
              </Link>
            </div>
          </section>
        ) : (
          <div className="space-y-5">
            {orders.map((order) => {
              const cafe = cafesById[order.cafe_id];
              const payments = paymentsByOrderId[order.id] ?? [];
              const totalAmount = Number(order.total_amount || 0);
              const {
                advancePaid,
                remainingPaid,
                remainingDue,
                advanceRequired,
                paymentBadge,
                refundBadge,
              } = getPaymentSummary(totalAmount, payments);

              const displayToken = getStudentDisplayToken(order);
              const orderTypeLabel = getOrderTypeLabel(
                order.order_type,
                totalAmount,
                advancePaid,
                advanceRequired
              );
              const paymentMethods = Array.from(
                new Set(
                  payments
                    .map((p) => p.payment_method)
                    .filter((m): m is string => Boolean(m))
                )
              );

              const cancelSeconds = getCancelSeconds(order);
              const isInstantOrder =
                order.order_type === "instant" ||
                (totalAmount > 0 && advancePaid >= totalAmount - 0.01);
              const cancellationAllowed =
                !isInstantOrder &&
                order.status !== "cancelled" &&
                order.status !== "collected" &&
                cancelSeconds > 0;
              const isCancellingThis = cancellingOrderId === order.id;

              return (
                <article
                  key={order.id}
                  className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-6"
                >
                  {/* Card Header: Token + Cafe Logo/Name + Badges */}
                  <div className="flex flex-col gap-4 border-b border-[#F2E2CC] pb-5 lg:flex-row lg:items-start lg:justify-between">
                    <div className="flex items-start gap-4">
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED]">
                        {cafe?.logo_url ? (
                          <img
                            src={cafe.logo_url}
                            alt={`${cafe.name} logo`}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-lg font-black text-[#C8282B]">
                            {(cafe?.name ?? "C").charAt(0).toUpperCase()}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-2xl font-black tracking-tight text-[#3A1F16] sm:text-[28px]">
                            Token #{displayToken}
                          </h2>
                          {orderTypeLabel && (
                            <span
                              className={`rounded-full px-3 py-0.5 text-xs font-extrabold ${
                                orderTypeLabel === "Instant Buy"
                                  ? "bg-[#3A1F16] text-white"
                                  : "border border-[#F4B41A] bg-[#FFF3DC] text-[#3A1F16]"
                              }`}
                            >
                              {orderTypeLabel}
                            </span>
                          )}
                        </div>

                        <p className="mt-1 text-sm font-bold text-[#6B4232]">
                          {cafe?.name ?? "DIU Cafe"}
                        </p>
                        <p className="mt-0.5 text-xs text-[#6B4232]/85">
                          Placed: {formatDhakaDateTime(order.created_at)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-3.5 py-1 text-xs font-extrabold ${getStudentOrderStatusBadgeClass(
                          order.status
                        )}`}
                      >
                        {formatStudentOrderStatus(order.status)}
                      </span>
                      {paymentBadge && (
                        <span
                          className={`rounded-full border px-3 py-1 text-xs font-bold ${paymentBadge.className}`}
                        >
                          {paymentBadge.label}
                        </span>
                      )}
                      {refundBadge && (
                        <span
                          className={`rounded-full border px-3 py-1 text-xs font-bold ${refundBadge.className}`}
                        >
                          {refundBadge.label}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Schedule & Payment Details Grid */}
                  <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] px-4 py-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#6B4232]">
                        Order Total
                      </p>
                      <p className="mt-1 text-lg font-black text-[#3A1F16]">
                        ৳{totalAmount.toFixed(2)}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] px-4 py-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#6B4232]">
                        Payment Summary
                      </p>
                      <p className="mt-1 text-xs font-bold text-[#3A1F16]">
                        Paid: ৳{(advancePaid + remainingPaid).toFixed(2)}
                      </p>
                      <p className="text-xs text-[#6B4232]">
                        Due: ৳{remainingDue.toFixed(2)}
                        {paymentMethods.length > 0
                          ? ` · ${paymentMethods.map((m) => m.toUpperCase()).join(", ")}`
                          : ""}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] px-4 py-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#6B4232]">
                        Pickup Schedule
                      </p>
                      <p className="mt-1 text-xs font-bold text-[#3A1F16]">
                        {order.pickup_at
                          ? formatDhakaDateTime(order.pickup_at)
                          : order.pickup_mode === "flexible"
                            ? "Flexible pickup"
                            : isInstantOrder
                              ? "Immediate pickup"
                              : "As soon as ready"}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] px-4 py-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#6B4232]">
                        Estimated Ready
                      </p>
                      <p className="mt-1 text-xs font-bold text-[#3A1F16]">
                        {order.estimated_ready_at
                          ? formatDhakaDateTime(order.estimated_ready_at)
                          : order.status === "ready"
                            ? "Ready now!"
                            : "To be confirmed"}
                      </p>
                    </div>
                  </div>

                  {/* Full Four-Step Progress Timeline */}
                  <div className="mt-5 rounded-2xl border border-[#F2E2CC] bg-[#FFFBF6] px-4 py-4 sm:px-6">
                    <OrderProgressStepper status={order.status} />
                  </div>

                  {/* Cancellation Window (existing rules preserved) + Track Order */}
                  <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      {cancellationAllowed ? (
                        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#C8282B]/25 bg-red-50 px-4 py-2.5">
                          <p className="text-xs font-bold text-[#9F1D20]">
                            Cancellation window:{" "}
                            <span className="font-mono font-black">
                              {formatCountdown(cancelSeconds)}
                            </span>{" "}
                            remaining
                          </p>
                          <button
                            type="button"
                            onClick={() => void handleCancelOrder(order)}
                            disabled={cancellingOrderId !== null}
                            className="inline-flex min-h-8 items-center rounded-lg bg-[#C8282B] px-3 py-1 text-xs font-extrabold text-white transition hover:bg-[#9F1D20] disabled:opacity-60"
                          >
                            {isCancellingThis
                              ? "Cancelling..."
                              : "Cancel Order"}
                          </button>
                        </div>
                      ) : (
                        <p className="text-xs text-[#6B4232]">
                          Order ID:{" "}
                          <span className="font-mono text-[11px] font-semibold text-[#3A1F16]">
                            {order.id}
                          </span>
                        </p>
                      )}
                    </div>

                    <Link
                      href={`/order/${encodeURIComponent(order.id)}`}
                      className="inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#C8282B] px-6 py-2.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#9F1D20]"
                    >
                      <span>Track Order</span>
                      <span aria-hidden="true">→</span>
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </StudentDashboardShell>
  );
}
