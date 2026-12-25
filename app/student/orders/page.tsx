"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import StudentHeader from "@/components/student/StudentHeader";
import QuickReorderButton from "@/components/student/QuickReorderButton";
import {
  ACTIVE_ORDER_STATUSES,
  type StudentCafeSummary,
  type StudentOrderPayment,
  formatDhakaDate,
  formatDhakaDateTime,
  formatStudentOrderStatus,
  getPaymentSummary,
  getStudentDisplayToken,
  getStudentOrderStatusBadgeClass,
} from "@/components/student/StudentOrderStatus";

type OrderRow = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  pickup_at?: string | null;
  status: string;
  total_amount: number;
  created_at: string;
  cafe_id: string;
};

type StudentProfile = {
  role: string;
  full_name: string | null;
  username: string | null;
  is_frozen?: boolean | null;
};

type OrderFilter =
  | "all"
  | "active"
  | "collected"
  | "cancelled"
  | "refund_pending"
  | "refunded";

const PAGE_SIZE = 12;

export default function StudentOrdersPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [email, setEmail] = useState("");
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [userId, setUserId] = useState<string | null>(null);

  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [cafesById, setCafesById] = useState<Record<string, StudentCafeSummary>>({});
  const [paymentsByOrderId, setPaymentsByOrderId] = useState<
    Record<string, StudentOrderPayment[]>
  >({});

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<OrderFilter>("all");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const initialQuery = new URLSearchParams(window.location.search).get("q");
    if (initialQuery && initialQuery.trim()) {
      const timer = window.setTimeout(() => {
        setSearch(initialQuery.trim());
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, []);
  const [refundFilterSupport, setRefundFilterSupport] = useState({
    hasRefundPending: false,
    hasRefunded: false,
  });

  const phase34ColumnsSupportedRef = useRef(true);

  const hydrateRelatedData = useCallback(
    async (
      currentUserId: string,
      rows: OrderRow[],
      merge: boolean
    ) => {
      if (rows.length === 0) {
        if (!merge) {
          setCafesById({});
          setPaymentsByOrderId({});
        }
        return;
      }

      const uniqueCafeIds = Array.from(
        new Set(rows.map((r) => r.cafe_id).filter(Boolean))
      );
      const orderIds = rows.map((r) => r.id);

      const [cafesRes, paymentsRes] = await Promise.all([
        supabase
          .from("cafes")
          .select("id, name, logo_url")
          .in("id", uniqueCafeIds),
        supabase
          .from("payments")
          .select("id, order_id, payment_stage, amount, status, payment_method")
          .in("order_id", orderIds)
          .eq("student_id", currentUserId),
      ]);

      setCafesById((prev) => {
        const next = merge ? { ...prev } : {};
        for (const cafe of (cafesRes.data ?? []) as StudentCafeSummary[]) {
          next[cafe.id] = cafe;
        }
        return next;
      });

      setPaymentsByOrderId((prev) => {
        const next = merge ? { ...prev } : {};
        for (const row of rows) {
          next[row.id] = [];
        }
        for (const payment of (paymentsRes.data ?? []) as StudentOrderPayment[]) {
          if (!next[payment.order_id]) {
            next[payment.order_id] = [];
          }
          next[payment.order_id].push(payment);
        }
        return next;
      });
    },
    [supabase]
  );

  const detectRefundFilters = useCallback(
    async (currentUserId: string) => {
      const [pendingRes, refundedRes] = await Promise.all([
        supabase
          .from("payments")
          .select("id", { count: "exact", head: true })
          .eq("student_id", currentUserId)
          .eq("status", "refund_pending"),
        supabase
          .from("payments")
          .select("id", { count: "exact", head: true })
          .eq("student_id", currentUserId)
          .eq("status", "refunded"),
      ]);

      setRefundFilterSupport({
        hasRefundPending: (pendingRes.count ?? 0) > 0,
        hasRefunded: (refundedRes.count ?? 0) > 0,
      });
    },
    [supabase]
  );

  const fetchOrdersPage = useCallback(
    async (
      currentUserId: string,
      filter: OrderFilter,
      offset: number,
      append: boolean
    ) => {
      setError("");

      // Refund-status filters scope directly from the student's actual payment rows
      let refundOrderIds: string[] | null = null;
      if (filter === "refund_pending" || filter === "refunded") {
        const { data: refundRows, error: refundError } = await supabase
          .from("payments")
          .select("order_id")
          .eq("student_id", currentUserId)
          .eq("status", filter);

        if (refundError) {
          setError(refundError.message);
          return;
        }

        refundOrderIds = Array.from(
          new Set(
            ((refundRows ?? []) as Array<{ order_id: string }>).map(
              (row) => row.order_id
            )
          )
        );

        if (refundOrderIds.length === 0) {
          if (!append) {
            setOrders([]);
            setTotalCount(0);
            setCafesById({});
            setPaymentsByOrderId({});
          }
          return;
        }
      }

      const buildQuery = (withPhase34Columns: boolean) => {
        const columns = withPhase34Columns
          ? "id, token_code, display_token_code, pickup_at, status, total_amount, created_at, cafe_id"
          : "id, token_code, status, total_amount, created_at, cafe_id";

        let query = supabase
          .from("orders")
          .select(columns, { count: "exact" })
          .eq("student_id", currentUserId);

        if (filter === "active") {
          query = query.in("status", [...ACTIVE_ORDER_STATUSES]);
        } else if (filter === "collected") {
          query = query.eq("status", "collected");
        } else if (filter === "cancelled") {
          query = query.eq("status", "cancelled");
        } else if (refundOrderIds !== null) {
          query = query.in("id", refundOrderIds);
        }

        return query
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
      };

      let res = await buildQuery(phase34ColumnsSupportedRef.current);

      if (res.error && isMissingSchemaError(res.error) && phase34ColumnsSupportedRef.current) {
        phase34ColumnsSupportedRef.current = false;
        res = await buildQuery(false);
      }

      if (res.error) {
        setError(res.error.message);
        return;
      }

      const pageRows = (res.data ?? []) as unknown as OrderRow[];
      const exactTotal = typeof res.count === "number" ? res.count : pageRows.length;

      setTotalCount(exactTotal);
      setOrders((prev) => {
        if (!append) return pageRows;
        const seen = new Set(prev.map((row) => row.id));
        return [...prev, ...pageRows.filter((row) => !seen.has(row.id))];
      });

      await hydrateRelatedData(currentUserId, pageRows, append);
    },
    [supabase, hydrateRelatedData]
  );

  const initializePage = useCallback(async () => {
    setLoading(true);
    setError("");

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      router.replace("/login?redirect=/student/orders");
      return;
    }

    setEmail(user.email ?? "");
    setUserId(user.id);

    const { data: profileData, error: profileError } = await supabase
      .from("profiles")
      .select("role, full_name, username, is_frozen")
      .eq("id", user.id)
      .maybeSingle();

    if (profileError) {
      setError(profileError.message);
      setLoading(false);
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

    await Promise.all([
      detectRefundFilters(user.id),
      fetchOrdersPage(user.id, "all", 0, false),
    ]);

    setLoading(false);
  }, [router, supabase, detectRefundFilters, fetchOrdersPage]);

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      void initializePage();
    }, 0);
    return () => window.clearTimeout(startTimer);
  }, [initializePage]);

  async function handleFilterChange(nextFilter: OrderFilter) {
    if (!userId || nextFilter === statusFilter) return;
    setStatusFilter(nextFilter);
    setRefreshing(true);
    await fetchOrdersPage(userId, nextFilter, 0, false);
    setRefreshing(false);
  }

  async function handleRefresh() {
    if (!userId || refreshing) return;
    setRefreshing(true);
    await Promise.all([
      detectRefundFilters(userId),
      fetchOrdersPage(userId, statusFilter, 0, false),
    ]);
    setRefreshing(false);
  }

  async function handleLoadMore() {
    if (!userId || loadingMore) return;
    setLoadingMore(true);
    await fetchOrdersPage(userId, statusFilter, orders.length, true);
    setLoadingMore(false);
  }

  const normalizedSearch = search.trim().toLowerCase();

  const filteredOrders = useMemo(() => {
    if (!normalizedSearch) return orders;

    return orders.filter((order) => {
      const displayToken = getStudentDisplayToken(order).toLowerCase();
      const rawToken = order.token_code?.toLowerCase() ?? "";
      const id = order.id?.toLowerCase() ?? "";
      const cafeName = cafesById[order.cafe_id]?.name?.toLowerCase() ?? "";

      return (
        displayToken.includes(normalizedSearch) ||
        rawToken.includes(normalizedSearch) ||
        id.includes(normalizedSearch) ||
        cafeName.includes(normalizedSearch)
      );
    });
  }, [orders, normalizedSearch, cafesById]);

  const hasMore = orders.length < totalCount;

  const filterButtons: Array<{ key: OrderFilter; label: string }> = [
    { key: "all", label: "All Orders" },
    { key: "active", label: "Active" },
    { key: "collected", label: "Collected" },
    { key: "cancelled", label: "Cancelled" },
    ...(refundFilterSupport.hasRefundPending
      ? [{ key: "refund_pending" as const, label: "Refund Pending" }]
      : []),
    ...(refundFilterSupport.hasRefunded
      ? [{ key: "refunded" as const, label: "Refunded" }]
      : []),
  ];

  const isDatabaseTrulyEmpty =
    statusFilter === "all" && totalCount === 0 && orders.length === 0 && !error;

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader
        username={profile?.username}
        fullName={profile?.full_name}
        email={email}
        role="student"
      />

      {/* Page Header */}
      <section className="border-b border-brand-cream-deep bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-5 px-5 py-8 sm:flex-row sm:items-end sm:justify-between lg:px-8">
          <div>
            <span className="inline-flex rounded-full bg-brand-yellow/30 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
              Purchase &amp; Order History
            </span>

            <h1 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
              My Orders
            </h1>

            <p className="mt-2 max-w-2xl text-sm leading-6 text-brand-chocolate-soft sm:text-base">
              Browse all active, collected, and cancelled orders with payment
              and refund status.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing || loading}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-chocolate/20 bg-brand-cream px-4 py-2.5 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-cream-deep border-t-brand-red" />
              )}
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>

            <Link
              href="/student"
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand-red px-5 py-2.5 text-sm font-bold text-white transition hover:bg-brand-red-dark"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-6xl px-5 py-8 sm:py-10 lg:px-8">
        {error && (
          <div
            role="alert"
            className="mb-6 rounded-2xl border border-brand-red/30 bg-red-50 p-5 text-sm text-brand-red-dark"
          >
            <p className="font-extrabold">Unable to load your orders</p>
            <p className="mt-1 leading-6">{error}</p>
          </div>
        )}

        {loading ? (
          <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-brand-cream-deep border-t-brand-red" />
            <p className="mt-4 text-sm font-bold text-brand-chocolate-soft">
              Loading your order history...
            </p>
          </div>
        ) : isDatabaseTrulyEmpty ? (
          <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm sm:p-12">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-cream-deep text-xs font-black uppercase tracking-wider text-brand-red">
              Orders
            </div>
            <h2 className="mt-5 text-2xl font-black text-brand-chocolate">
              No orders yet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-brand-chocolate-soft">
              Your complete order history — including collected and cancelled
              orders — will appear here after you place your first order.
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
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-brand-chocolate/20 bg-brand-cream px-6 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
              >
                Explore Cafes
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Filters & Search */}
            <section className="rounded-3xl border border-brand-chocolate/10 bg-white p-5 shadow-sm sm:p-6">
              <div className="flex flex-wrap gap-2">
                {filterButtons.map((btn) => {
                  const active = statusFilter === btn.key;
                  return (
                    <button
                      key={btn.key}
                      type="button"
                      onClick={() => void handleFilterChange(btn.key)}
                      disabled={refreshing}
                      className={`min-h-10 rounded-full px-4 py-2 text-xs font-extrabold transition ${
                        active
                          ? "bg-brand-red text-white shadow-sm"
                          : "border border-brand-chocolate/15 bg-brand-cream text-brand-chocolate hover:border-brand-red hover:text-brand-red"
                      }`}
                    >
                      {btn.label}
                    </button>
                  );
                })}
              </div>

              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label
                    htmlFor="orderHistorySearch"
                    className="mb-2 block text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft"
                  >
                    Search loaded orders
                  </label>
                  <input
                    id="orderHistorySearch"
                    type="text"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search by token, order ID, or cafe name"
                    className="w-full rounded-xl border border-brand-chocolate/20 bg-brand-cream/40 px-4 py-3 text-sm text-brand-chocolate outline-none transition placeholder:text-brand-chocolate-soft/60 focus:border-brand-red focus:bg-white focus:ring-4 focus:ring-brand-yellow/25"
                  />
                </div>

                {search.trim() && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="min-h-11 rounded-xl border border-brand-chocolate/20 bg-white px-5 py-3 text-sm font-bold text-brand-chocolate transition hover:bg-brand-cream"
                  >
                    Clear Search
                  </button>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-brand-chocolate-soft">
                <p>
                  Showing{" "}
                  <span className="font-extrabold text-brand-chocolate">
                    {filteredOrders.length}
                  </span>{" "}
                  {normalizedSearch
                    ? `matching (${orders.length} of ${totalCount} loaded)`
                    : `of ${totalCount}`}{" "}
                  {totalCount === 1 ? "order" : "orders"}
                </p>

                {normalizedSearch && hasMore && (
                  <p className="font-semibold text-brand-red">
                    Load more orders below to search older records.
                  </p>
                )}
              </div>
            </section>

            {/* Order History List */}
            {orders.length === 0 ? (
              <div className="mt-6 rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm">
                <h2 className="text-xl font-black text-brand-chocolate">
                  No orders match this filter
                </h2>
                <p className="mt-2 text-sm text-brand-chocolate-soft">
                  Try switching back to All Orders or browse the menu to place a
                  new order.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleFilterChange("all")}
                    className="min-h-11 rounded-xl bg-brand-chocolate px-5 py-2.5 text-sm font-bold text-brand-cream transition hover:bg-brand-red"
                  >
                    Show All Orders
                  </button>
                  <Link
                    href="/menu"
                    className="inline-flex min-h-11 items-center rounded-xl border border-brand-chocolate/20 bg-brand-cream px-5 py-2.5 text-sm font-bold text-brand-chocolate hover:bg-brand-cream-deep"
                  >
                    Browse Menu
                  </Link>
                </div>
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="mt-6 rounded-3xl border border-brand-chocolate/10 bg-white p-10 text-center shadow-sm">
                <h2 className="text-xl font-black text-brand-chocolate">
                  No matching orders found
                </h2>
                <p className="mt-2 text-sm text-brand-chocolate-soft">
                  No loaded order matched &ldquo;{search.trim()}&rdquo;.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="min-h-11 rounded-xl bg-brand-red px-5 py-2.5 text-sm font-bold text-white transition hover:bg-brand-red-dark"
                  >
                    Clear Search
                  </button>
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => void handleLoadMore()}
                      disabled={loadingMore}
                      className="min-h-11 rounded-xl border border-brand-chocolate/20 bg-brand-cream px-5 py-2.5 text-sm font-bold text-brand-chocolate hover:bg-brand-cream-deep disabled:opacity-60"
                    >
                      {loadingMore ? "Loading..." : "Load More Orders"}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-6 space-y-4">
                {filteredOrders.map((order) => {
                  const cafe = cafesById[order.cafe_id];
                  const payments = paymentsByOrderId[order.id] ?? [];
                  const totalAmount = Number(order.total_amount || 0);
                  const { paymentBadge, refundBadge } = getPaymentSummary(
                    totalAmount,
                    payments
                  );
                  const displayToken = getStudentDisplayToken(order);
                  const orderDate = formatDhakaDateTime(order.created_at);
                  const showPickupDate =
                    Boolean(order.pickup_at) &&
                    formatDhakaDate(order.pickup_at) !==
                      formatDhakaDate(order.created_at);

                  return (
                    <article
                      key={order.id}
                      className="rounded-3xl border border-brand-chocolate/10 bg-white p-5 shadow-sm transition hover:border-brand-yellow hover:shadow-md sm:p-6"
                    >
                      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                        <div className="flex min-w-0 items-start gap-3.5">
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
                              <p className="text-xl font-black tracking-tight text-brand-chocolate">
                                {displayToken}
                              </p>

                              <span
                                className={`rounded-full border px-3 py-0.5 text-xs font-extrabold ${getStudentOrderStatusBadgeClass(
                                  order.status
                                )}`}
                              >
                                {formatStudentOrderStatus(order.status)}
                              </span>

                              {paymentBadge && (
                                <span
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${paymentBadge.className}`}
                                >
                                  {paymentBadge.label}
                                </span>
                              )}

                              {refundBadge && (
                                <span
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${refundBadge.className}`}
                                >
                                  {refundBadge.label}
                                </span>
                              )}
                            </div>

                            <p className="mt-1 text-sm font-bold text-brand-chocolate-soft">
                              {cafe?.name ?? "DIU Cafe"}
                            </p>

                            <p className="mt-1 text-xs text-brand-chocolate-soft/85">
                              Ordered: {orderDate}
                              {showPickupDate && order.pickup_at
                                ? ` · Pickup: ${formatDhakaDateTime(order.pickup_at)}`
                                : ""}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center lg:shrink-0">
                          <div className="rounded-2xl bg-brand-cream px-4 py-2.5 text-left sm:text-right">
                            <p className="text-[11px] font-semibold text-brand-chocolate-soft">
                              Total Amount
                            </p>
                            <p className="mt-0.5 text-lg font-black text-brand-chocolate">
                              ৳{totalAmount.toFixed(2)}
                            </p>
                          </div>

                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                            {order.status === "collected" && (
                              <QuickReorderButton
                                orderId={order.id}
                                cafeId={order.cafe_id}
                              />
                            )}

                            <Link
                              href={`/order/${encodeURIComponent(order.id)}`}
                              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-chocolate px-5 py-2.5 text-sm font-bold text-brand-cream transition hover:bg-brand-red"
                            >
                              View Details &amp; Receipt
                              <span aria-hidden="true">→</span>
                            </Link>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Pagination / Load More */}
            {hasMore && (
              <div className="mt-8 flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleLoadMore()}
                  disabled={loadingMore}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-chocolate/20 bg-white px-7 py-3 text-sm font-extrabold text-brand-chocolate shadow-sm transition hover:border-brand-red hover:text-brand-red disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loadingMore && (
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-cream-deep border-t-brand-red" />
                  )}
                  {loadingMore
                    ? "Loading older orders..."
                    : `Load More Orders (${totalCount - orders.length} remaining)`}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
