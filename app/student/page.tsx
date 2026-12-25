"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import StudentHeader from "@/components/student/StudentHeader";
import { useCart } from "@/components/student/CartProvider";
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

type ActiveOrder = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  order_type?: string | null;
  pickup_mode?: string | null;
  pickup_at?: string | null;
  estimated_ready_at?: string | null;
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

export default function StudentPage() {
  const router = useRouter();
  const { itemCount: cartItemCount, cafeName: cartCafeName } = useCart();

  const [email, setEmail] = useState("");
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");

  const [activeOrders, setActiveOrders] = useState<ActiveOrder[]>([]);
  const [totalOrdersCount, setTotalOrdersCount] = useState<number>(0);
  const [cafesById, setCafesById] = useState<Record<string, StudentCafeSummary>>({});
  const [paymentsByOrderId, setPaymentsByOrderId] = useState<
    Record<string, StudentOrderPayment[]>
  >({});

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);

  const loadDashboard = useCallback(
    async (isManualRefresh = false) => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError("");

      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          router.replace("/login");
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
          router.replace("/login");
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

        // Fetch ALL active orders + exact total order count (without loading full history!)
        const activeQueryWithPhase35 = supabase
          .from("orders")
          .select(
            "id, token_code, display_token_code, order_type, pickup_mode, pickup_at, estimated_ready_at, status, total_amount, created_at, cancellation_deadline_at, cafe_id"
          )
          .eq("student_id", user.id)
          .in("status", [...ACTIVE_ORDER_STATUSES])
          .order("created_at", { ascending: false });

        const countQuery = supabase
          .from("orders")
          .select("id", { count: "exact", head: true })
          .eq("student_id", user.id);

        const [primaryOrdersRes, countRes] = await Promise.all([
          activeQueryWithPhase35,
          countQuery,
        ]);

        let activeOrderRows: ActiveOrder[] = [];
        let activeOrdersError = primaryOrdersRes.error;

        if (!activeOrdersError) {
          activeOrderRows = (primaryOrdersRes.data ?? []) as ActiveOrder[];
        } else if (isMissingSchemaError(activeOrdersError)) {
          // Graceful fallback if Phase 34/35 optional columns are unavailable
          const fallbackRes = await supabase
            .from("orders")
            .select(
              "id, token_code, status, total_amount, created_at, cancellation_deadline_at, cafe_id"
            )
            .eq("student_id", user.id)
            .in("status", [...ACTIVE_ORDER_STATUSES])
            .order("created_at", { ascending: false });

          activeOrdersError = fallbackRes.error;
          activeOrderRows = (fallbackRes.data ?? []) as ActiveOrder[];
        }

        if (activeOrdersError) {
          console.error(activeOrdersError);
          setError("Unable to load your active orders right now.");
          return;
        }

        const fetchedOrders = activeOrderRows;
        setActiveOrders(fetchedOrders);

        if (!countRes.error && typeof countRes.count === "number") {
          setTotalOrdersCount(countRes.count);
        }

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
            .select("id, order_id, payment_stage, amount, status, payment_method")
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
        setError("Something went wrong while loading your dashboard.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [router]
  );

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      void loadDashboard(false);
    }, 0);
    return () => window.clearTimeout(startTimer);
  }, [loadDashboard]);

  // Single 1-second timer only while at least one active order has a live deadline
  const hasAnyDeadline = activeOrders.some((order) =>
    Boolean(order.cancellation_deadline_at)
  );

  useEffect(() => {
    if (!hasAnyDeadline) {
      return;
    }

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => window.clearInterval(timer);
  }, [hasAnyDeadline]);

  function getCancelSeconds(order: ActiveOrder): number {
    if (!order.cancellation_deadline_at) {
      return 0;
    }
    const deadlineMs = new Date(order.cancellation_deadline_at).getTime();
    if (Number.isNaN(deadlineMs)) {
      return 0;
    }
    return Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
  }

  async function handleCancelOrder(order: ActiveOrder) {
    if (cancellingOrderId) {
      return;
    }

    const secondsLeft = getCancelSeconds(order);
    if (secondsLeft <= 0) {
      return;
    }

    const displayToken = getStudentDisplayToken(order);
    const confirmed = window.confirm(
      `Are you sure you want to cancel order ${displayToken}?`
    );

    if (!confirmed) {
      return;
    }

    setCancellingOrderId(order.id);
    setError("");
    setActionMessage("");

    try {
      const { data, error: rpcError } = await supabase.rpc(
        "cancel_student_order",
        {
          p_order_id: order.id,
        }
      );

      if (rpcError) {
        setError(rpcError.message);
        return;
      }

      if (!data) {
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

      await loadDashboard(true);
    } finally {
      setCancellingOrderId(null);
    }
  }

  const displayName =
    profile?.full_name?.trim() ||
    profile?.username?.trim() ||
    email ||
    "Student";

  const showEmailSubtext =
    Boolean(email) &&
    (Boolean(profile?.full_name?.trim()) || Boolean(profile?.username?.trim()));

  if (loading) {
    return (
      <main className="min-h-screen bg-brand-cream text-brand-chocolate">
        <StudentHeader email={email || null} role="student" />
        <div className="flex min-h-[60vh] items-center justify-center px-5">
          <div className="text-center">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-brand-cream-deep border-t-brand-red" />
            <p className="mt-4 text-sm font-bold text-brand-chocolate-soft">
              Loading your dashboard...
            </p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader
        username={profile?.username}
        fullName={profile?.full_name}
        email={email}
        role="student"
      />

      {/* Warm V3 Welcome Banner */}
      <section className="border-b border-brand-red-dark/20 bg-[#B93622] text-[#FFF8ED]">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-5 py-8 sm:py-10 lg:flex-row lg:items-end lg:justify-between lg:px-8">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-[#FFF8ED]">
              <span className="h-2 w-2 rounded-full bg-brand-yellow" />
              Student Dashboard
            </span>

            <h1 className="mt-3 break-words text-3xl font-black tracking-tight text-white sm:text-4xl">
              Welcome back, {displayName}
            </h1>

            {showEmailSubtext && (
              <p className="mt-1.5 truncate text-sm text-[#FFF8ED]/80">
                {email}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void loadDashboard(true)}
              disabled={refreshing}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/30 bg-white/10 px-4 py-2.5 text-sm font-bold text-white transition hover:border-brand-yellow hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
              )}
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>

            <Link
              href="/menu"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-yellow px-5 py-2.5 text-sm font-black text-brand-chocolate shadow-sm transition hover:bg-[#ffe07a]"
            >
              Order Food
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-7xl space-y-8 px-5 py-8 sm:py-10 lg:px-8">
        {error && (
          <div
            role="alert"
            className="rounded-2xl border border-brand-red/30 bg-red-50 px-5 py-4 text-sm font-semibold text-brand-red-dark"
          >
            {error}
          </div>
        )}

        {actionMessage && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm font-semibold text-emerald-800"
          >
            {actionMessage}
          </div>
        )}

        {/* Active Orders Section — shows ALL active orders */}
        <section aria-labelledby="active-orders-heading">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
                Live Tracking
              </p>
              <h2
                id="active-orders-heading"
                className="mt-1 text-2xl font-black tracking-tight text-brand-chocolate"
              >
                Active Orders{" "}
                {activeOrders.length > 0 && (
                  <span className="ml-1 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-brand-red px-2 align-middle text-xs font-black text-white">
                    {activeOrders.length}
                  </span>
                )}
              </h2>
            </div>

            {activeOrders.length > 0 && (
              <p className="text-xs font-semibold text-brand-chocolate-soft">
                Tap any order to view digital token, payment &amp; receipt details.
              </p>
            )}
          </div>

          {activeOrders.length === 0 ? (
            <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-8 text-center shadow-sm sm:p-10">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-cream-deep text-xs font-black uppercase tracking-wider text-brand-red">
                Ready
              </div>
              <h3 className="mt-4 text-xl font-black text-brand-chocolate">
                No active orders right now.
              </h3>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-brand-chocolate-soft">
                When you place an order, your live token, pickup time, and
                kitchen progress will appear right here.
              </p>
              <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
                <Link
                  href="/menu"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-red px-6 py-3 text-sm font-extrabold text-white transition hover:bg-brand-red-dark"
                >
                  Browse Menu
                  <span aria-hidden="true">→</span>
                </Link>
                <Link
                  href="/cafes"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-chocolate/20 bg-brand-cream px-6 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
                >
                  Explore Cafes
                </Link>
              </div>
            </div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-2">
              {activeOrders.map((order) => {
                const cafe = cafesById[order.cafe_id];
                const payments = paymentsByOrderId[order.id] ?? [];
                const totalAmount = Number(order.total_amount || 0);
                const { advancePaid, remainingDue, advanceRequired } =
                  getPaymentSummary(totalAmount, payments);
                const orderTypeLabel = getOrderTypeLabel(
                  order.order_type,
                  totalAmount,
                  advancePaid,
                  advanceRequired
                );
                const displayToken = getStudentDisplayToken(order);
                const cancelSeconds = getCancelSeconds(order);

                // Preserve existing cancellation eligibility rule exactly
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
                    className="flex flex-col rounded-3xl border border-brand-chocolate/10 bg-white p-5 shadow-sm transition hover:border-brand-yellow hover:shadow-md sm:p-6"
                  >
                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-brand-cream-deep bg-brand-cream">
                          {cafe?.logo_url ? (
                            <img
                              src={cafe.logo_url}
                              alt={`${cafe.name} logo`}
                              className="h-full w-full object-contain p-1.5"
                            />
                          ) : (
                            <span className="text-[10px] font-black uppercase text-brand-chocolate-soft">
                              Cafe
                            </span>
                          )}
                        </div>

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-2xl font-black tracking-tight text-brand-chocolate">
                              {displayToken}
                            </h3>
                            {orderTypeLabel && (
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                                  orderTypeLabel === "Instant Buy"
                                    ? "bg-brand-red/10 text-brand-red"
                                    : "bg-brand-cream-deep text-brand-chocolate"
                                }`}
                              >
                                {orderTypeLabel}
                              </span>
                            )}
                          </div>
                          <Link
                            href={`/cafes/${encodeURIComponent(order.cafe_id)}`}
                            className="truncate text-sm font-semibold text-brand-chocolate-soft transition hover:text-brand-red"
                          >
                            {cafe?.name ?? "DIU Cafe"}
                          </Link>
                        </div>
                      </div>

                      <span
                        className={`rounded-full border px-3 py-1 text-xs font-extrabold ${getStudentOrderStatusBadgeClass(
                          order.status
                        )}`}
                      >
                        {formatStudentOrderStatus(order.status)}
                      </span>
                    </div>

                    {/* Visual Progress Indicator */}
                    <div className="mt-5">
                      <OrderProgressStepper status={order.status} />
                    </div>

                    {/* Amounts */}
                    <div className="mt-5 grid grid-cols-3 gap-2.5">
                      <div className="rounded-2xl bg-brand-cream px-3 py-3">
                        <p className="text-[11px] font-semibold text-brand-chocolate-soft">
                          Total
                        </p>
                        <p className="mt-0.5 text-sm font-black text-brand-chocolate sm:text-base">
                          ৳{totalAmount.toFixed(2)}
                        </p>
                      </div>

                      <div className="rounded-2xl bg-emerald-50 px-3 py-3">
                        <p className="text-[11px] font-semibold text-emerald-700">
                          Advance Paid
                        </p>
                        <p className="mt-0.5 text-sm font-black text-emerald-800 sm:text-base">
                          ৳{advancePaid.toFixed(2)}
                        </p>
                      </div>

                      <div className="rounded-2xl bg-brand-cream-deep px-3 py-3">
                        <p className="text-[11px] font-semibold text-brand-chocolate-soft">
                          Remaining
                        </p>
                        <p className="mt-0.5 text-sm font-black text-brand-red sm:text-base">
                          ৳{remainingDue.toFixed(2)}
                        </p>
                      </div>
                    </div>

                    {/* Pickup & Estimated Ready (shown only when available) */}
                    {(order.pickup_at ||
                      order.estimated_ready_at ||
                      order.pickup_mode === "flexible") && (
                      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 rounded-2xl border border-brand-cream-deep bg-brand-cream/60 px-4 py-3 text-xs">
                        {order.pickup_at ? (
                          <p className="text-brand-chocolate-soft">
                            <span className="font-bold text-brand-chocolate">
                              Pickup:
                            </span>{" "}
                            {formatDhakaDateTime(order.pickup_at)}
                          </p>
                        ) : order.pickup_mode === "flexible" &&
                          orderTypeLabel !== "Instant Buy" ? (
                          <p className="text-brand-chocolate-soft">
                            <span className="font-bold text-brand-chocolate">
                              Pickup:
                            </span>{" "}
                            Flexible slot
                          </p>
                        ) : null}

                        {order.estimated_ready_at && (
                          <p className="text-brand-chocolate-soft">
                            <span className="font-bold text-brand-chocolate">
                              Est. Ready:
                            </span>{" "}
                            {formatDhakaDateTime(order.estimated_ready_at)}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Preserved 5-minute Cancellation Window */}
                    {cancellationAllowed && (
                      <div className="mt-4 rounded-2xl border border-brand-red/30 bg-red-50 p-4">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red-dark">
                              Cancellation Window Open
                            </p>
                            <p className="mt-0.5 text-xs text-brand-red-dark/90">
                              Cancel before the timer ends if you changed your mind.
                            </p>
                          </div>
                          <span className="shrink-0 rounded-xl bg-white px-3 py-1.5 font-mono text-lg font-black text-brand-red shadow-sm">
                            {formatCountdown(cancelSeconds)}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleCancelOrder(order)}
                          disabled={cancellingOrderId !== null}
                          className="mt-3 flex min-h-10 w-full items-center justify-center rounded-xl bg-brand-red px-4 py-2 text-xs font-extrabold text-white transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                        >
                          {isCancellingThis ? "Cancelling..." : "Cancel Order"}
                        </button>
                      </div>
                    )}

                    {order.status === "confirmed" &&
                      !isInstantOrder &&
                      cancelSeconds <= 0 &&
                      order.cancellation_deadline_at && (
                        <p className="mt-4 rounded-xl border border-brand-cream-deep bg-brand-cream px-3.5 py-2.5 text-xs font-bold text-brand-chocolate-soft">
                          Cancellation window ended. Your order is locked for preparation.
                        </p>
                      )}

                    {/* Actions */}
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-5">
                      <p className="text-[11px] font-medium text-brand-chocolate-soft">
                        Ordered {formatDhakaDateTime(order.created_at)}
                      </p>

                      <Link
                        href={`/order/${encodeURIComponent(order.id)}`}
                        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-chocolate px-5 py-2.5 text-sm font-bold text-brand-cream transition hover:bg-brand-red"
                      >
                        Track Order
                        <span aria-hidden="true">→</span>
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Quick Actions Grid (includes prominent Order History card instead of inline history) */}
        <section aria-labelledby="quick-actions-heading">
          <div className="mb-4">
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand-red">
              Shortcuts
            </p>
            <h2
              id="quick-actions-heading"
              className="mt-1 text-2xl font-black tracking-tight text-brand-chocolate"
            >
              Quick Actions
            </h2>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Link
              href="/menu"
              className="group flex flex-col rounded-3xl border border-brand-chocolate/10 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-brand-red hover:shadow-md"
            >
              <span className="inline-flex w-fit rounded-xl bg-brand-red/10 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-brand-red">
                Menu
              </span>
              <h3 className="mt-4 text-lg font-black text-brand-chocolate group-hover:text-brand-red">
                Browse Menu
              </h3>
              <p className="mt-1.5 flex-1 text-xs leading-5 text-brand-chocolate-soft">
                Explore dishes across all active DIU cafes.
              </p>
              <span className="mt-4 text-xs font-extrabold text-brand-red">
                Open menu →
              </span>
            </Link>

            <Link
              href="/cafes"
              className="group flex flex-col rounded-3xl border border-brand-chocolate/10 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-brand-red hover:shadow-md"
            >
              <span className="inline-flex w-fit rounded-xl bg-brand-yellow/25 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-brand-chocolate">
                Campus
              </span>
              <h3 className="mt-4 text-lg font-black text-brand-chocolate group-hover:text-brand-red">
                Explore Cafes
              </h3>
              <p className="mt-1.5 flex-1 text-xs leading-5 text-brand-chocolate-soft">
                Check open cafes, contact numbers, ratings and sections.
              </p>
              <span className="mt-4 text-xs font-extrabold text-brand-red">
                View cafes →
              </span>
            </Link>

            <Link
              href="/cart"
              className="group flex flex-col rounded-3xl border border-brand-chocolate/10 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-brand-red hover:shadow-md"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex w-fit rounded-xl bg-brand-cream-deep px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-brand-chocolate">
                  Cart
                </span>
                {cartItemCount > 0 && (
                  <span className="rounded-full bg-brand-yellow px-2.5 py-0.5 text-[11px] font-black text-brand-chocolate">
                    {cartItemCount} {cartItemCount === 1 ? "item" : "items"}
                  </span>
                )}
              </div>
              <h3 className="mt-4 text-lg font-black text-brand-chocolate group-hover:text-brand-red">
                My Cart
              </h3>
              <p className="mt-1.5 flex-1 text-xs leading-5 text-brand-chocolate-soft">
                {cartItemCount > 0
                  ? `${cartItemCount} ${cartItemCount === 1 ? "item" : "items"} saved${
                      cartCafeName ? ` from ${cartCafeName}` : ""
                    }.`
                  : "Review selected dishes and continue to checkout."}
              </p>
              <span className="mt-4 text-xs font-extrabold text-brand-red">
                Open cart →
              </span>
            </Link>

            <Link
              href="/student/orders"
              className="group flex flex-col rounded-3xl border-2 border-brand-yellow bg-brand-cream-deep/65 p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-brand-red hover:shadow-md"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex w-fit rounded-xl bg-brand-chocolate px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-brand-yellow">
                  History
                </span>
                <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-black text-brand-chocolate">
                  {totalOrdersCount} {totalOrdersCount === 1 ? "order" : "orders"}
                </span>
              </div>
              <h3 className="mt-4 text-lg font-black text-brand-chocolate group-hover:text-brand-red">
                Order History
              </h3>
              <p className="mt-1.5 flex-1 text-xs leading-5 text-brand-chocolate-soft">
                View all past, collected, and cancelled orders with receipts and
                payment details.
              </p>
              <span className="mt-4 text-xs font-extrabold text-brand-red">
                Open history →
              </span>
            </Link>
          </div>
        </section>
      </div>
    </main>
  );
}
