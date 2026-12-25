"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import {
  type CafePrintInfo,
  type OrderLineItem,
  type ShopkeeperQueueOrder,
} from "@/lib/shopkeeper-types";
import PrintOrderModal, {
  type PrintMode,
} from "@/components/shopkeeper/PrintOrderModal";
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
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  token_issue_date?: string | null;
  order_type?: string | null;
  pickup_mode?: string | null;
  pickup_at?: string | null;
  scheduled_start_at?: string | null;
  estimated_ready_at?: string | null;
  estimated_prep_minutes?: number | null;
  status: string;
  total_amount: number;
  created_at: string;
  cafe_id: string;
  cancellation_deadline_at?: string | null;
  cancellation_reason?: string | null;
  remaining_payment_requested_at?: string | null;
  fully_paid_at?: string | null;
  bill_slip_ready_at?: string | null;
};

type ExtendedCafeSummary = StudentCafeSummary & {
  phone_number?: string | null;
};

type ExtendedPayment = StudentOrderPayment & {
  transaction_id?: string | null;
  refund_status?: string | null;
  submitted_at?: string | null;
  verified_at?: string | null;
};

type RawOrderItemRow = {
  order_id: string;
  menu_item_id: string;
  quantity: number;
  unit_price: number;
  original_unit_price?: number | null;
  discount_percentage?: number | null;
  menu_items?: { name?: string | null } | Array<{ name?: string | null }> | null;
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
  const [cafesById, setCafesById] = useState<Record<string, ExtendedCafeSummary>>({});
  const [paymentsByOrderId, setPaymentsByOrderId] = useState<
    Record<string, ExtendedPayment[]>
  >({});
  const [itemsByOrderId, setItemsByOrderId] = useState<
    Record<string, OrderLineItem[]>
  >({});

  const [printOpen, setPrintOpen] = useState(false);
  const [printMode, setPrintMode] = useState<PrintMode>("token");
  const [printOrder, setPrintOrder] = useState<ShopkeeperQueueOrder | null>(null);
  const [printCafe, setPrintCafe] = useState<CafePrintInfo>({
    id: "",
    name: "DIU Smart Cafe",
    logo_url: null,
    phone_number: null,
  });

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

  const phase38ColumnsSupportedRef = useRef(true);
  const phase34ColumnsSupportedRef = useRef(true);
  const paymentExtSupportedRef = useRef(true);
  const itemsExtSupportedRef = useRef(true);

  const hydrateRelatedData = useCallback(
    async (currentUserId: string, rows: OrderRow[], merge: boolean) => {
      if (rows.length === 0) {
        if (!merge) {
          setCafesById({});
          setPaymentsByOrderId({});
          setItemsByOrderId({});
        }
        return;
      }

      const uniqueCafeIds = Array.from(
        new Set(rows.map((r) => r.cafe_id).filter(Boolean))
      );
      const orderIds = rows.map((r) => r.id);

      const [cafesRes, paymentsRes, itemsRes] = await Promise.all([
        supabase
          .from("cafes")
          .select("id, name, logo_url, phone_number")
          .in("id", uniqueCafeIds),
        paymentExtSupportedRef.current
          ? supabase
              .from("payments")
              .select(
                "id, order_id, payment_stage, amount, status, payment_method, transaction_id, refund_status, submitted_at, verified_at"
              )
              .in("order_id", orderIds)
              .eq("student_id", currentUserId)
          : supabase
              .from("payments")
              .select(
                "id, order_id, payment_stage, amount, status, payment_method"
              )
              .in("order_id", orderIds)
              .eq("student_id", currentUserId),
        itemsExtSupportedRef.current
          ? supabase
              .from("order_items")
              .select(
                "order_id, menu_item_id, quantity, unit_price, original_unit_price, discount_percentage, menu_items(name)"
              )
              .in("order_id", orderIds)
          : supabase
              .from("order_items")
              .select(
                "order_id, menu_item_id, quantity, unit_price, menu_items(name)"
              )
              .in("order_id", orderIds),
      ]);

      let paymentRows: ExtendedPayment[] = [];
      if (!paymentsRes.error) {
        paymentRows = (paymentsRes.data ?? []) as ExtendedPayment[];
      } else if (
        isMissingSchemaError(paymentsRes.error) &&
        paymentExtSupportedRef.current
      ) {
        paymentExtSupportedRef.current = false;
        const fbPay = await supabase
          .from("payments")
          .select(
            "id, order_id, payment_stage, amount, status, payment_method"
          )
          .in("order_id", orderIds)
          .eq("student_id", currentUserId);
        paymentRows = (fbPay.data ?? []) as ExtendedPayment[];
      }

      let rawItemRows: RawOrderItemRow[] = [];
      if (!itemsRes.error) {
        rawItemRows = (itemsRes.data ?? []) as unknown as RawOrderItemRow[];
      } else if (
        isMissingSchemaError(itemsRes.error) &&
        itemsExtSupportedRef.current
      ) {
        itemsExtSupportedRef.current = false;
        const fbItems = await supabase
          .from("order_items")
          .select(
            "order_id, menu_item_id, quantity, unit_price, menu_items(name)"
          )
          .in("order_id", orderIds);
        rawItemRows = (fbItems.data ?? []) as unknown as RawOrderItemRow[];
      }

      setCafesById((prev) => {
        const next = merge ? { ...prev } : {};
        for (const cafe of (cafesRes.data ?? []) as ExtendedCafeSummary[]) {
          next[cafe.id] = cafe;
        }
        return next;
      });

      setPaymentsByOrderId((prev) => {
        const next = merge ? { ...prev } : {};
        for (const row of rows) {
          next[row.id] = [];
        }
        for (const payment of paymentRows) {
          if (!next[payment.order_id]) {
            next[payment.order_id] = [];
          }
          next[payment.order_id].push(payment);
        }
        return next;
      });

      setItemsByOrderId((prev) => {
        const next = merge ? { ...prev } : {};
        for (const row of rows) {
          next[row.id] = [];
        }
        for (const item of rawItemRows) {
          if (!next[item.order_id]) {
            next[item.order_id] = [];
          }
          const menuObj = Array.isArray(item.menu_items)
            ? item.menu_items[0]
            : item.menu_items;
          const unitPrice = Number(item.unit_price ?? 0);
          const originalPrice = Number(item.original_unit_price ?? unitPrice);
          const qty = Number(item.quantity ?? 0);
          next[item.order_id].push({
            menu_item_id: item.menu_item_id,
            name: menuObj?.name ?? "Food Item",
            quantity: qty,
            original_unit_price: originalPrice,
            discount_percentage: Number(item.discount_percentage ?? 0),
            unit_price: unitPrice,
            subtotal: Math.round(unitPrice * qty * 100) / 100,
          });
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
            setItemsByOrderId({});
          }
          return;
        }
      }

      const buildQuery = (mode: "phase38" | "phase34" | "minimal") => {
        const columns =
          mode === "phase38"
            ? "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, token_issue_date, order_type, pickup_mode, pickup_at, scheduled_start_at, estimated_ready_at, estimated_prep_minutes, status, total_amount, created_at, cafe_id, cancellation_deadline_at, cancellation_reason, remaining_payment_requested_at, fully_paid_at, bill_slip_ready_at"
            : mode === "phase34"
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

      const initialMode = phase38ColumnsSupportedRef.current
        ? "phase38"
        : phase34ColumnsSupportedRef.current
          ? "phase34"
          : "minimal";
      let res = await buildQuery(initialMode);

      if (res.error && isMissingSchemaError(res.error) && phase38ColumnsSupportedRef.current) {
        phase38ColumnsSupportedRef.current = false;
        res = await buildQuery("phase34");
      }

      if (res.error && isMissingSchemaError(res.error) && phase34ColumnsSupportedRef.current) {
        phase34ColumnsSupportedRef.current = false;
        res = await buildQuery("minimal");
      }

      if (res.error) {
        setError(res.error.message);
        return;
      }

      const pageRows = (res.data ?? []) as unknown as OrderRow[];
      const exactTotal =
        typeof res.count === "number" ? res.count : pageRows.length;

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

  function openPrintModal(order: OrderRow, mode: PrintMode) {
    const cafe = cafesById[order.cafe_id];
    const payments = paymentsByOrderId[order.id] ?? [];
    const advance = payments.find((p) => p.payment_stage === "advance");
    const remaining = payments.find((p) => p.payment_stage === "remaining");
    const totalAmount = Number(order.total_amount ?? 0);
    const { advancePaid, remainingPaid, remainingDue } = getPaymentSummary(
      totalAmount,
      payments
    );
    const displayToken = getStudentDisplayToken(order);

    setPrintCafe({
      id: cafe?.id ?? order.cafe_id,
      name: cafe?.name ?? "DIU Smart Cafe",
      logo_url: cafe?.logo_url ?? null,
      phone_number: cafe?.phone_number ?? null,
    });

    setPrintOrder({
      order_id: order.id,
      token_code: order.token_code,
      display_token_code: displayToken,
      token_issue_date: order.token_issue_date ?? null,
      cafe_id: order.cafe_id,
      status: order.status,
      order_source: "student_online",
      order_type: order.order_type ?? "preorder",
      pickup_mode: order.pickup_mode ?? "flexible",
      pickup_at: order.pickup_at ?? null,
      scheduled_start_at: order.scheduled_start_at ?? null,
      estimated_ready_at: order.estimated_ready_at ?? null,
      estimated_prep_minutes: order.estimated_prep_minutes ?? null,
      total_amount: totalAmount,
      advance_paid: advancePaid,
      total_paid: advancePaid + remainingPaid,
      remaining_due: remainingDue,
      created_at: order.created_at,
      cancellation_deadline_at: order.cancellation_deadline_at ?? null,
      cancellation_reason: order.cancellation_reason ?? null,
      remaining_payment_requested_at:
        order.remaining_payment_requested_at ?? null,
      fully_paid_at: order.fully_paid_at ?? null,
      bill_slip_ready_at: order.bill_slip_ready_at ?? null,
      advance_payment_id: advance?.id ?? null,
      advance_payment_status: advance?.status ?? null,
      advance_payment_method: advance?.payment_method ?? null,
      advance_transaction_id: advance?.transaction_id ?? null,
      advance_amount_submitted: advance ? Number(advance.amount ?? 0) : null,
      advance_submitted_at: advance?.submitted_at ?? null,
      advance_verified_at: advance?.verified_at ?? null,
      remaining_payment_id: remaining?.id ?? null,
      remaining_transaction_id: remaining?.transaction_id ?? null,
      remaining_payment_method: remaining?.payment_method ?? null,
      remaining_payment_status: remaining?.status ?? null,
      remaining_amount_submitted: remaining
        ? Number(remaining.amount ?? 0)
        : null,
      remaining_submitted_at: remaining?.submitted_at ?? null,
      remaining_verified_at: remaining?.verified_at ?? null,
      refund_status: advance?.refund_status ?? null,
      student_id: userId,
      student_name: profile?.full_name ?? profile?.username ?? null,
      student_phone: null,
      customer_name: null,
      customer_phone: null,
      items: itemsByOrderId[order.id] ?? [],
    });

    setPrintMode(mode);
    setPrintOpen(true);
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
    <main className="min-h-screen bg-[#FFF8ED] text-[#3A1F16]">
      <StudentHeader
        username={profile?.username}
        fullName={profile?.full_name}
        email={email}
        role="student"
      />

      {/* Page Header */}
      <section className="border-b border-[#F2E2CC] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-5 px-5 py-8 sm:flex-row sm:items-end sm:justify-between lg:px-8">
          <div>
            <span className="inline-flex rounded-full bg-[#F4B41A]/30 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-[#3A1F16]">
              Purchase &amp; Order History
            </span>

            <h1 className="mt-3 text-3xl font-black tracking-tight text-[#3A1F16] sm:text-4xl">
              My Orders
            </h1>

            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#6B4232] sm:text-base">
              Browse all active, collected, and cancelled orders with payment
              status and printable Token Slips &amp; Payment Receipts.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing || loading}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-4 py-2.5 text-sm font-bold text-[#3A1F16] transition hover:border-[#3A1F16] hover:bg-[#FDEDD3] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#FDEDD3] border-t-[#B93622]" />
              )}
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>

            <Link
              href="/student"
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#B93622] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#9F1D20]"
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
            className="mb-6 rounded-2xl border border-[#B93622]/30 bg-red-50 p-5 text-sm text-[#9F1D20]"
          >
            <p className="font-extrabold">Unable to load your orders</p>
            <p className="mt-1 leading-6">{error}</p>
          </div>
        )}

        {loading ? (
          <div className="rounded-3xl border border-[#F0DEC5] bg-white p-12 text-center shadow-sm">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#FDEDD3] border-t-[#B93622]" />
            <p className="mt-4 text-sm font-bold text-[#6B4232]">
              Loading your order history...
            </p>
          </div>
        ) : isDatabaseTrulyEmpty ? (
          <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm sm:p-12">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#FDEDD3] text-xs font-black uppercase tracking-wider text-[#B93622]">
              Orders
            </div>
            <h2 className="mt-5 text-2xl font-black text-[#3A1F16]">
              No orders yet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#6B4232]">
              Your complete order history — including collected and cancelled
              orders — will appear here after you place your first order.
            </p>
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
              <Link
                href="/menu"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#B93622] px-6 py-3 text-sm font-extrabold text-white transition hover:bg-[#9F1D20]"
              >
                Browse Menu
                <span aria-hidden="true">→</span>
              </Link>
              <Link
                href="/cafes"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-6 py-3 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
              >
                Explore Cafes
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Filters & Search */}
            <section className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-6">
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
                          ? "bg-[#B93622] text-white shadow-sm"
                          : "border border-[#E7D4BA] bg-[#FFF8ED] text-[#3A1F16] hover:border-[#B93622] hover:text-[#B93622]"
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
                    className="mb-2 block text-xs font-extrabold uppercase tracking-wider text-[#6B4232]"
                  >
                    Search loaded orders
                  </label>
                  <input
                    id="orderHistorySearch"
                    type="text"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search by token, order ID, or cafe name"
                    className="w-full rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] px-4 py-3 text-sm text-[#3A1F16] outline-none transition placeholder:text-[#6B4232]/60 focus:border-[#B93622] focus:bg-white focus:ring-4 focus:ring-[#F4B41A]/25"
                  />
                </div>

                {search.trim() && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="min-h-11 rounded-xl border border-[#E7D4BA] bg-white px-5 py-3 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FFF8ED]"
                  >
                    Clear Search
                  </button>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B4232]">
                <p>
                  Showing{" "}
                  <span className="font-extrabold text-[#3A1F16]">
                    {filteredOrders.length}
                  </span>{" "}
                  {normalizedSearch
                    ? `matching (${orders.length} of ${totalCount} loaded)`
                    : `of ${totalCount}`}{" "}
                  {totalCount === 1 ? "order" : "orders"}
                </p>

                {normalizedSearch && hasMore && (
                  <p className="font-semibold text-[#B93622]">
                    Load more orders below to search older records.
                  </p>
                )}
              </div>
            </section>

            {/* Order History List */}
            {orders.length === 0 ? (
              <div className="mt-6 rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm">
                <h2 className="text-xl font-black text-[#3A1F16]">
                  No orders match this filter
                </h2>
                <p className="mt-2 text-sm text-[#6B4232]">
                  Try switching back to All Orders or browse the menu to place a
                  new order.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleFilterChange("all")}
                    className="min-h-11 rounded-xl bg-[#3A1F16] px-5 py-2.5 text-sm font-bold text-[#FFF8ED] transition hover:bg-[#B93622]"
                  >
                    Show All Orders
                  </button>
                  <Link
                    href="/menu"
                    className="inline-flex min-h-11 items-center rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-5 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
                  >
                    Browse Menu
                  </Link>
                </div>
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="mt-6 rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm">
                <h2 className="text-xl font-black text-[#3A1F16]">
                  No matching orders found
                </h2>
                <p className="mt-2 text-sm text-[#6B4232]">
                  No loaded order matched &ldquo;{search.trim()}&rdquo;.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="min-h-11 rounded-xl bg-[#B93622] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#9F1D20]"
                  >
                    Clear Search
                  </button>
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => void handleLoadMore()}
                      disabled={loadingMore}
                      className="min-h-11 rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-5 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3] disabled:opacity-60"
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
                      className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm transition hover:border-[#F4B41A] hover:shadow-md sm:p-6"
                    >
                      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                        <div className="flex min-w-0 items-start gap-3.5">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED]">
                            {cafe?.logo_url ? (
                              <img
                                src={cafe.logo_url}
                                alt={`${cafe.name} logo`}
                                className="h-full w-full object-contain p-1.5"
                              />
                            ) : (
                              <span className="text-[10px] font-black uppercase text-[#6B4232]">
                                Cafe
                              </span>
                            )}
                          </div>

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-xl font-black tracking-tight text-[#3A1F16]">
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

                            <p className="mt-1 text-sm font-bold text-[#6B4232]">
                              {cafe?.name ?? "DIU Cafe"}
                            </p>

                            <p className="mt-1 text-xs text-[#6B4232]/85">
                              Ordered: {orderDate}
                              {showPickupDate && order.pickup_at
                                ? ` · Pickup: ${formatDhakaDateTime(order.pickup_at)}`
                                : ""}
                            </p>

                            {order.status === "cancelled" &&
                              order.cancellation_reason && (
                                <p className="mt-1.5 text-xs font-bold text-[#9F1D20]">
                                  Reason: {order.cancellation_reason}
                                </p>
                              )}
                          </div>
                        </div>

                        <div className="flex flex-col gap-3 sm:items-end lg:shrink-0">
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="rounded-2xl bg-[#FFF8ED] px-4 py-2 text-left sm:text-right">
                              <p className="text-[11px] font-semibold text-[#6B4232]">
                                Total Amount
                              </p>
                              <p className="mt-0.5 text-lg font-black text-[#3A1F16]">
                                ৳{totalAmount.toFixed(2)}
                              </p>
                            </div>

                            {order.status === "collected" && (
                              <QuickReorderButton
                                orderId={order.id}
                                cafeId={order.cafe_id}
                              />
                            )}

                            <Link
                              href={`/order/${encodeURIComponent(order.id)}`}
                              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#3A1F16] px-5 py-2.5 text-sm font-bold text-[#FFF8ED] transition hover:bg-[#B93622]"
                            >
                              View Details
                              <span aria-hidden="true">→</span>
                            </Link>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => openPrintModal(order, "token")}
                              className="inline-flex min-h-9 items-center justify-center rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-3.5 py-1.5 text-xs font-extrabold text-[#3A1F16] transition hover:border-[#B93622] hover:text-[#B93622]"
                            >
                              Token Slip
                            </button>
                            <button
                              type="button"
                              onClick={() => openPrintModal(order, "receipt")}
                              className="inline-flex min-h-9 items-center justify-center rounded-xl border border-[#B93622]/25 bg-[#FFF3DC] px-3.5 py-1.5 text-xs font-extrabold text-[#B93622] transition hover:bg-[#B93622] hover:text-white"
                            >
                              Payment Receipt
                            </button>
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
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#E7D4BA] bg-white px-7 py-3 text-sm font-extrabold text-[#3A1F16] shadow-sm transition hover:border-[#B93622] hover:text-[#B93622] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loadingMore && (
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#FDEDD3] border-t-[#B93622]" />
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
