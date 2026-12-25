"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import StudentDashboardShell, {
  type NotificationOrderItem,
} from "@/components/student/StudentDashboardShell";
import { useCart } from "@/components/student/CartProvider";
import {
  ACTIVE_ORDER_STATUSES,
  type StudentCafeSummary,
  type StudentOrderPayment,
  formatCountdown,
  formatDhakaDateTime,
  formatStudentOrderStatus,
  getPaymentSummary,
  getStudentDisplayToken,
} from "@/components/student/StudentOrderStatus";

const supabase = createClient();

type DashboardOrder = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  order_type?: string | null;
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

const TIMELINE_STEPS = [
  { key: "confirmed", label: "Confirmed" },
  { key: "preparing", label: "Preparing" },
  { key: "ready", label: "Ready" },
  { key: "collected", label: "Collected" },
] as const;

function StepIcon({ stepKey, className }: { stepKey: string; className: string }) {
  switch (stepKey) {
    case "confirmed":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    case "preparing":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="currentColor">
          <path d="M12 3a4.2 4.2 0 0 0-3.7 2.2A3.7 3.7 0 0 0 3.5 8.8c0 1.8 1.2 3.2 2.8 3.6V17a1 1 0 0 0 1 1h9.4a1 1 0 0 0 1-1v-4.6c1.6-.4 2.8-1.8 2.8-3.6a3.7 3.7 0 0 0-4.8-3.6A4.2 4.2 0 0 0 12 3Zm-5.2 16.5a1 1 0 0 0 0 2h10.4a1 1 0 0 0 0-2H6.8Z" />
        </svg>
      );
    case "ready":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
      );
    default:
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
  }
}

function ReferenceActiveTimeline({ status }: { status: string }) {
  if (status === "payment_pending") {
    return (
      <div className="flex w-full items-center justify-center rounded-2xl border border-[#F4B41A]/70 bg-[#FFF8ED] px-4 py-3 text-center">
        <p className="text-xs font-extrabold text-[#3A1F16]">
          Waiting for payment verification before preparation begins
        </p>
      </div>
    );
  }

  const activeIndex = TIMELINE_STEPS.findIndex((step) => step.key === status);

  return (
    <ol aria-label="Order progress timeline" className="grid w-full grid-cols-4 gap-1">
      {TIMELINE_STEPS.map((step, index) => {
        const isCompleted = activeIndex > index || status === "collected";
        const isCurrent = activeIndex === index && status !== "collected";
        const isFilled = isCompleted || isCurrent;

        return (
          <li key={step.key} className="flex flex-col items-center text-center">
            <div className="relative flex w-full items-center justify-center">
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute left-0 right-1/2 top-1/2 h-[3px] -translate-y-1/2 ${
                    activeIndex >= index ? "bg-[#C8282B]" : "bg-[#E5DDD4]"
                  }`}
                />
              )}
              {index < TIMELINE_STEPS.length - 1 && (
                <span
                  aria-hidden="true"
                  className={`absolute left-1/2 right-0 top-1/2 h-[3px] -translate-y-1/2 ${
                    activeIndex > index ? "bg-[#C8282B]" : "bg-[#E5DDD4]"
                  }`}
                />
              )}

              <span
                className={`relative z-10 flex h-9 w-9 items-center justify-center rounded-full transition sm:h-10 sm:w-10 ${
                  isCompleted
                    ? "bg-[#C8282B] text-white"
                    : isCurrent
                      ? "bg-[#C8282B] text-white ring-4 ring-[#C8282B]/15"
                      : "bg-[#ECE7E1] text-[#9A8E86]"
                }`}
              >
                <StepIcon
                  stepKey={isCompleted ? "confirmed" : step.key}
                  className="h-4 w-4 sm:h-[18px] sm:w-[18px]"
                />
              </span>
            </div>

            <span
              className={`mt-2 text-[11px] font-bold leading-tight sm:text-xs ${
                isFilled ? "text-[#3A1F16]" : "text-[#9A8E86]"
              }`}
            >
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function getActiveStatusBadge(status: string) {
  if (status === "preparing") {
    return {
      label: "Preparing",
      dotClass: "bg-emerald-500",
      badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
    };
  }
  if (status === "ready") {
    return {
      label: "Ready for Pickup",
      dotClass: "bg-emerald-600",
      badgeClass: "bg-emerald-100 text-emerald-900 border-emerald-300",
    };
  }
  if (status === "confirmed") {
    return {
      label: "Confirmed",
      dotClass: "bg-[#C8282B]",
      badgeClass: "bg-[#FDEDD3] text-[#9F1D20] border-[#F4B41A]/60",
    };
  }
  return {
    label: formatStudentOrderStatus(status),
    dotClass: "bg-[#F4B41A]",
    badgeClass: "bg-[#FFF8ED] text-[#6B4232] border-[#F4B41A]/70",
  };
}

export default function StudentPage() {
  const router = useRouter();
  const { itemCount: cartItemCount } = useCart();

  const [email, setEmail] = useState("");
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState<
    "idle" | "success" | "error"
  >("idle");
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");

  const refreshingRef = useRef(false);
  const refreshStatusTimerRef = useRef<number | null>(null);

  const [activeOrders, setActiveOrders] = useState<DashboardOrder[]>([]);
  const [totalActiveCount, setTotalActiveCount] = useState(0);
  const [recentHistoryOrders, setRecentHistoryOrders] = useState<
    DashboardOrder[]
  >([]);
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
  const [historySearch, setHistorySearch] = useState("");

  const loadDashboard = useCallback(
    async (options?: { silent?: boolean }): Promise<boolean> => {
      const silent = options?.silent === true;
      if (silent) {
        if (refreshingRef.current) return false;
        refreshingRef.current = true;
        setIsRefreshing(true);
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
          return false;
        }

        const { data: profileData, error: profileError } = await supabase
          .from("profiles")
          .select("role, full_name, username, is_frozen")
          .eq("id", user.id)
          .maybeSingle();

        if (profileError) {
          console.error(profileError);
          if (silent) {
            setError("Unable to refresh your dashboard right now. Please try again.");
            return false;
          }
          router.replace("/login");
          return false;
        }

        if (profileData?.role === "shopkeeper") {
          router.replace("/shopkeeper");
          return false;
        }

        if (profileData?.role === "admin") {
          router.replace("/admin");
          return false;
        }

        if (profileData?.role !== "student" || profileData.is_frozen === true) {
          router.replace("/login");
          return false;
        }

        // Fetch ALL active orders count + STRICTLY 2 latest active orders for preview
        // + STRICTLY 2 most recent non-active historical orders
        const [activePrimaryRes, historyPrimaryRes] = await Promise.all([
          supabase
            .from("orders")
            .select(
              "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, order_type, status, total_amount, created_at, cancellation_deadline_at, cafe_id",
              { count: "exact" }
            )
            .eq("student_id", user.id)
            .in("status", [...ACTIVE_ORDER_STATUSES])
            .order("created_at", { ascending: false })
            .limit(2),
          supabase
            .from("orders")
            .select(
              "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, order_type, status, total_amount, created_at, cancellation_deadline_at, cafe_id"
            )
            .eq("student_id", user.id)
            .in("status", ["collected", "cancelled"])
            .order("created_at", { ascending: false })
            .limit(2),
        ]);

        let fetchedActive: DashboardOrder[] = [];
        let fetchedActiveCount = 0;
        let activeError = activePrimaryRes.error;
        if (!activeError) {
          fetchedActive = (activePrimaryRes.data ?? []) as DashboardOrder[];
          fetchedActiveCount = activePrimaryRes.count ?? fetchedActive.length;
        } else if (isMissingSchemaError(activeError)) {
          const fb = await supabase
            .from("orders")
            .select(
              "id, token_code, status, total_amount, created_at, cancellation_deadline_at, cafe_id",
              { count: "exact" }
            )
            .eq("student_id", user.id)
            .in("status", [...ACTIVE_ORDER_STATUSES])
            .order("created_at", { ascending: false })
            .limit(2);
          activeError = fb.error;
          fetchedActive = (fb.data ?? []) as DashboardOrder[];
          fetchedActiveCount = fb.count ?? fetchedActive.length;
        }

        let fetchedHistory: DashboardOrder[] = [];
        let historyError = historyPrimaryRes.error;
        if (!historyError) {
          fetchedHistory = (historyPrimaryRes.data ?? []) as DashboardOrder[];
        } else if (isMissingSchemaError(historyError)) {
          const fb = await supabase
            .from("orders")
            .select(
              "id, token_code, status, total_amount, created_at, cancellation_deadline_at, cafe_id"
            )
            .eq("student_id", user.id)
            .in("status", ["collected", "cancelled"])
            .order("created_at", { ascending: false })
            .limit(2);
          historyError = fb.error;
          fetchedHistory = (fb.data ?? []) as DashboardOrder[];
        }

        if (activeError || historyError) {
          console.error(activeError ?? historyError);
          setError(
            silent
              ? "Unable to refresh your dashboard right now. Showing last loaded data."
              : "Unable to load your dashboard orders right now."
          );
          return false;
        }

        const allDisplayed = [...fetchedActive, ...fetchedHistory];
        let nextCafes: Record<string, StudentCafeSummary> = {};
        let nextPayments: Record<string, StudentOrderPayment[]> = {};

        if (allDisplayed.length > 0) {
          const uniqueCafeIds = Array.from(
            new Set(allDisplayed.map((order) => order.cafe_id).filter(Boolean))
          );
          const activeIds = fetchedActive.map((order) => order.id);

          const [cafesRes, paymentsRes] = await Promise.all([
            supabase
              .from("cafes")
              .select("id, name, logo_url")
              .in("id", uniqueCafeIds),
            activeIds.length > 0
              ? supabase
                  .from("payments")
                  .select(
                    "id, order_id, payment_stage, amount, status, payment_method"
                  )
                  .in("order_id", activeIds)
                  .eq("student_id", user.id)
              : Promise.resolve({ data: [], error: null }),
          ]);

          if (cafesRes.error || ("error" in paymentsRes && paymentsRes.error)) {
            console.error(cafesRes.error ?? paymentsRes.error);
            if (silent) {
              setError(
                "Unable to refresh your dashboard right now. Showing last loaded data."
              );
              return false;
            }
          }

          nextCafes = {};
          for (const cafe of (cafesRes.data ?? []) as StudentCafeSummary[]) {
            nextCafes[cafe.id] = cafe;
          }

          nextPayments = {};
          for (const payment of (paymentsRes.data ?? []) as StudentOrderPayment[]) {
            if (!nextPayments[payment.order_id]) {
              nextPayments[payment.order_id] = [];
            }
            nextPayments[payment.order_id].push(payment);
          }
        }

        // Commit updated state atomically only after fetch succeeds
        setEmail(user.email ?? "");
        setProfile(profileData as StudentProfile);
        setActiveOrders(fetchedActive);
        setTotalActiveCount(fetchedActiveCount);
        setRecentHistoryOrders(fetchedHistory);
        setCafesById(nextCafes);
        setPaymentsByOrderId(nextPayments);
        return true;
      } catch (err) {
        console.error(err);
        setError(
          silent
            ? "Unable to refresh your dashboard right now. Showing last loaded data."
            : "Something went wrong while loading your dashboard."
        );
        return false;
      } finally {
        if (silent) {
          refreshingRef.current = false;
          setIsRefreshing(false);
        } else {
          setLoading(false);
        }
      }
    },
    [router]
  );

  const handleManualRefresh = useCallback(async () => {
    if (refreshingRef.current || loading) return;

    if (refreshStatusTimerRef.current !== null) {
      window.clearTimeout(refreshStatusTimerRef.current);
      refreshStatusTimerRef.current = null;
    }
    setRefreshStatus("idle");

    const ok = await loadDashboard({ silent: true });
    setRefreshStatus(ok ? "success" : "error");
    refreshStatusTimerRef.current = window.setTimeout(() => {
      setRefreshStatus("idle");
      refreshStatusTimerRef.current = null;
    }, ok ? 2200 : 3500);
  }, [loadDashboard, loading]);

  useEffect(() => {
    return () => {
      if (refreshStatusTimerRef.current !== null) {
        window.clearTimeout(refreshStatusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      void loadDashboard();
    }, 0);
    return () => window.clearTimeout(startTimer);
  }, [loadDashboard]);

  const hasAnyDeadline = activeOrders.some((order) =>
    Boolean(order.cancellation_deadline_at)
  );

  useEffect(() => {
    if (!hasAnyDeadline) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyDeadline]);

  function getCancelSeconds(order: DashboardOrder): number {
    if (!order.cancellation_deadline_at) return 0;
    const deadlineMs = new Date(order.cancellation_deadline_at).getTime();
    if (Number.isNaN(deadlineMs)) return 0;
    return Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
  }

  async function handleCancelOrder(order: DashboardOrder) {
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

      await loadDashboard();
    } finally {
      setCancellingOrderId(null);
    }
  }

  function handleHistorySearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = historySearch.trim();
    if (!query) {
      router.push("/student/orders");
      return;
    }
    router.push(`/student/orders?q=${encodeURIComponent(query)}`);
  }

  const displayName =
    profile?.full_name?.trim() ||
    profile?.username?.trim() ||
    email.split("@")[0] ||
    "Student";

  const activeNotifications: NotificationOrderItem[] = activeOrders
    .filter((o) => o.status === "preparing" || o.status === "ready")
    .map((o) => ({
      id: o.id,
      token: getStudentDisplayToken(o),
      cafeName: cafesById[o.cafe_id]?.name ?? "DIU Cafe",
      status: o.status,
    }));

  const normalizedPreviewSearch = historySearch.trim().toLowerCase();
  const visibleHistoryRows = normalizedPreviewSearch
    ? recentHistoryOrders.filter((order) => {
        const token = getStudentDisplayToken(order).toLowerCase();
        const rawToken = order.token_code.toLowerCase();
        const id = order.id.toLowerCase();
        return (
          token.includes(normalizedPreviewSearch) ||
          rawToken.includes(normalizedPreviewSearch) ||
          id.includes(normalizedPreviewSearch)
        );
      })
    : recentHistoryOrders;

  return (
    <StudentDashboardShell
      displayName={displayName}
      email={email}
      activeNotifications={activeNotifications}
      onRefresh={handleManualRefresh}
      isRefreshing={isRefreshing}
      refreshStatus={refreshStatus}
    >
      {loading ? (
        <div className="flex min-h-[60vh] items-center justify-center">
          <div className="text-center">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#FDEDD3] border-t-[#C8282B]" />
            <p className="mt-4 text-sm font-bold text-[#6B4232]">
              Loading your dashboard...
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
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

          {/* 1. Cream / Peach Welcome Hero Banner */}
          <section className="relative overflow-hidden rounded-3xl border border-[#F3D9B5] bg-gradient-to-r from-[#FFF3DC] via-[#FDEDD3] to-[#FCE2B8] px-6 py-6 shadow-sm sm:px-8 sm:py-7 lg:px-10">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-10 -top-12 h-56 w-56 rounded-full bg-[#FFF7E8]/55"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-[-38px] right-40 h-40 w-40 rounded-full bg-[#FFF3DC]/50"
            />
            <div className="relative z-10 grid items-center gap-6 md:grid-cols-[1.12fr_0.88fr]">
              <div className="relative z-10 min-w-0">
                <h1 className="text-2xl font-black leading-tight tracking-tight text-[#3A1F16] sm:text-3xl lg:text-[34px]">
                  Hello, {displayName}!{" "}
                  <span aria-hidden="true" className="inline-block">
                    👋
                  </span>
                </h1>

                <p className="mt-2 text-xl font-black leading-tight tracking-tight text-[#C8282B] sm:text-2xl lg:text-[26px]">
                  What are you craving today?
                </p>

                <p className="mt-2.5 max-w-md text-sm leading-6 text-[#6B4232] sm:text-[15px]">
                  Find your favourite cafe and order without waiting in line.
                </p>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Link
                    href="/cafes"
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#9F1D20] px-6 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#C8282B]"
                  >
                    <span>Explore Cafes</span>
                    <span aria-hidden="true">→</span>
                  </Link>

                  <Link
                    href="/menu"
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#3A1F16]/20 bg-white/85 px-4 py-2 text-xs font-extrabold text-[#3A1F16] shadow-sm transition hover:border-[#C8282B] hover:bg-white hover:text-[#9F1D20]"
                  >
                    <span>Explore Menu</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </div>

              <div className="flex justify-center md:justify-end">
                <div className="relative h-[210px] w-full max-w-[390px] overflow-hidden rounded-2xl border-2 border-white/80 bg-[#F3D9B5] shadow-md shadow-[#3A1F16]/12 sm:h-[228px] lg:h-[238px]">
                  <img
                    src="/images/student/hero-burger-drink.webp"
                    alt="Freshly grilled sesame cheeseburger with melted cheese, golden fries, and an iced cold drink on a cafe table"
                    className="h-full w-full object-cover object-[50%_52%]"
                  />
                </div>
              </div>
            </div>
          </section>

          {/* 2. Quick Actions — Directly beneath Hero (Exactly 4 Equal Horizontal Cream/Yellow Cards) */}
          <section>
            <h2 className="mb-3.5 flex items-center gap-2 text-lg font-black tracking-tight text-[#3A1F16] sm:text-xl">
              <span aria-hidden="true">⚡</span>
              <span>Quick Actions</span>
            </h2>

            <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
              {[
                {
                  href: "/menu",
                  title: "Find Food",
                  subtitle: "Browse Menu",
                  iconBg: "bg-[#FDE2B8] text-[#9F1D20]",
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 11a8 8 0 0 1 16 0H4Z" />
                      <path d="M3 14h18" />
                      <path d="M5 17h14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" />
                    </svg>
                  ),
                },
                {
                  href: "/cart",
                  title: "My Cart",
                  subtitle: "Continue Ordering",
                  badge: cartItemCount > 0 ? cartItemCount : undefined,
                  iconBg: "bg-[#FDE68A]/70 text-[#3A1F16]",
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="9" cy="20" r="1.4" />
                      <circle cx="18" cy="20" r="1.4" />
                      <path d="M3 4h2l2.4 11a2 2 0 0 0 2 1.6h8.6a2 2 0 0 0 2-1.6L21.5 7H6.2" />
                    </svg>
                  ),
                },
                {
                  href: "/student/orders",
                  title: "Order History",
                  subtitle: "View Past Orders",
                  iconBg: "bg-[#FDEDD3] text-[#6B4232]",
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 8l-9-5-9 5 9 5 9-5Z" />
                      <path d="M3 8v8l9 5 9-5V8" />
                      <path d="M12 13v8" />
                    </svg>
                  ),
                },
                {
                  href: "/student/favorites",
                  title: "Favourites",
                  subtitle: "Your Saved Cafes",
                  iconBg: "bg-pink-100 text-[#E85D8F]",
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" stroke="currentColor" strokeWidth="1.5">
                      <path d="M12 20.4s-7.4-4.5-9.5-8.9C.7 8.2 2.5 4.8 6 4.2c2-.4 4 .5 5.2 2.1.3.4.6.8.8 1.2.2-.4.5-.8.8-1.2 1.2-1.6 3.2-2.5 5.2-2.1 3.5.6 5.3 4 3.5 7.3-2.1 4.4-9.5 8.9-9.5 8.9Z" />
                    </svg>
                  ),
                },
              ].map((card) => (
                <Link
                  key={card.href}
                  href={card.href}
                  className="group flex min-h-[78px] items-center gap-3.5 rounded-2xl border border-[#F0DEC5] bg-[#FFF4E0] px-4 py-3.5 shadow-sm transition hover:-translate-y-0.5 hover:border-[#F4B41A] hover:bg-[#FDEDD3]"
                >
                  <span
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${card.iconBg}`}
                  >
                    {card.icon}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-sm font-black text-[#3A1F16]">
                        {card.title}
                      </p>
                      {"badge" in card && typeof card.badge === "number" && (
                        <span className="rounded-full bg-[#C8282B] px-1.5 py-0.5 text-[10px] font-black leading-none text-white">
                          {card.badge}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-[#6B4232]">
                      {card.subtitle}
                    </p>
                  </div>

                  <span
                    aria-hidden="true"
                    className="shrink-0 text-base font-black text-[#6B4232] transition group-hover:translate-x-0.5 group-hover:text-[#C8282B]"
                  >
                    →
                  </span>
                </Link>
              ))}
            </div>
          </section>

          {/* 3. Current Active Orders Preview (Max 2 latest active orders) */}
          <section className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FDEDD3] text-[#C8282B]"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M6 7h12l1 13H5L6 7Z" />
                    <path d="M9 7a3 3 0 0 1 6 0" />
                  </svg>
                </span>
                <h2 className="text-lg font-black tracking-tight text-[#3A1F16] sm:text-xl">
                  Current Active Orders
                  {totalActiveCount > 0 && (
                    <span className="ml-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#C8282B] px-1.5 align-middle text-[11px] font-black text-white">
                      {totalActiveCount}
                    </span>
                  )}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {totalActiveCount === 1 && activeOrders.length === 1 && (() => {
                  const badge = getActiveStatusBadge(activeOrders[0].status);
                  return (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-extrabold ${badge.badgeClass}`}
                    >
                      <span className={`h-2 w-2 rounded-full ${badge.dotClass}`} />
                      {badge.label}
                    </span>
                  );
                })()}

                <Link
                  href="/student/active-orders"
                  className={`inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-1.5 text-xs font-extrabold transition ${
                    totalActiveCount > 2
                      ? "bg-[#C8282B] text-white hover:bg-[#9F1D20]"
                      : "border border-[#E7D4BA] bg-[#FFF8ED] text-[#3A1F16] hover:border-[#C8282B] hover:bg-[#FDEDD3] hover:text-[#9F1D20]"
                  }`}
                >
                  <span>
                    {totalActiveCount > 2
                      ? `View All Active Orders (${totalActiveCount})`
                      : "View All Active Orders"}
                  </span>
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            </div>

            {activeOrders.length === 0 ? (
              <div className="mt-5 flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] p-5 sm:flex-row sm:items-center">
                <div>
                  <p className="font-black text-[#3A1F16]">
                    No active orders right now
                  </p>
                  <p className="mt-1 text-xs text-[#6B4232]">
                    Place an order and track its live preparation right here.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5">
                  <Link
                    href="/menu"
                    className="inline-flex min-h-10 items-center rounded-xl bg-[#C8282B] px-4 py-2 text-xs font-extrabold text-white hover:bg-[#9F1D20]"
                  >
                    Browse Menu
                  </Link>
                  <Link
                    href="/cafes"
                    className="inline-flex min-h-10 items-center rounded-xl border border-[#E7D4BA] bg-white px-4 py-2 text-xs font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
                  >
                    Explore Cafes
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                {totalActiveCount > 2 && (
                  <p className="text-xs font-semibold text-[#6B4232]">
                    Showing your latest 2 of {totalActiveCount} active orders.{" "}
                    <Link
                      href="/student/active-orders"
                      className="font-extrabold text-[#C8282B] underline underline-offset-2 hover:text-[#9F1D20]"
                    >
                      View all active orders →
                    </Link>
                  </p>
                )}

                {activeOrders.slice(0, 2).map((order) => {
                  const cafe = cafesById[order.cafe_id];
                  const payments = paymentsByOrderId[order.id] ?? [];
                  const totalAmount = Number(order.total_amount || 0);
                  const { advancePaid } = getPaymentSummary(
                    totalAmount,
                    payments
                  );
                  const displayToken = getStudentDisplayToken(order);
                  const badge = getActiveStatusBadge(order.status);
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
                      className="rounded-2xl border border-[#F2E2CC] bg-[#FFFBF4] p-4 sm:p-5"
                    >
                      {totalActiveCount > 1 && (
                        <div className="mb-3 flex justify-end">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-xs font-extrabold ${badge.badgeClass}`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${badge.dotClass}`}
                            />
                            {badge.label}
                          </span>
                        </div>
                      )}

                      <div className="grid items-center gap-5 lg:grid-cols-[235px_1fr_auto]">
                        {/* Left: Token + single compact line "Cafe Name • Order Total: ৳XXX" */}
                        <div className="min-w-0">
                          <p className="text-[34px] font-black leading-none tracking-tight text-[#3A1F16]">
                            {displayToken}
                          </p>
                          <p className="mt-2 truncate text-xs font-semibold text-[#6B4232]">
                            {cafe?.name ?? "DIU Cafe"} &bull; Order Total:{" "}
                            <span className="font-black text-[#3A1F16]">
                              ৳{totalAmount.toFixed(0)}
                            </span>
                          </p>
                        </div>

                        {/* Center: Horizontal Progress Timeline */}
                        <div className="min-w-0">
                          <ReferenceActiveTimeline status={order.status} />
                        </div>

                        {/* Right: Red Track Order button */}
                        <div className="flex lg:justify-end">
                          <Link
                            href={`/order/${encodeURIComponent(order.id)}`}
                            className="inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#C8282B] px-5 py-2.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#9F1D20] lg:w-auto"
                          >
                            <span>Track Order</span>
                            <span aria-hidden="true">→</span>
                          </Link>
                        </div>
                      </div>

                      {/* Preserved compact 5-minute cancellation action */}
                      {cancellationAllowed && (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C8282B]/25 bg-red-50 px-4 py-2.5">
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
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* 4. My Orders / History Preview (Strictly 2 most recent non-active orders) */}
          <section className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="flex items-center gap-2.5">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-5 w-5 text-[#3A1F16]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" />
                  <path d="M3.5 3.8v4.7h4.7" />
                  <path d="M12 7.5V12l3.2 2" />
                </svg>
                <h2 className="text-lg font-black tracking-tight text-[#3A1F16] sm:text-xl">
                  My Orders / History
                </h2>
              </div>

              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <form
                  onSubmit={handleHistorySearchSubmit}
                  className="relative flex-1 sm:w-64 sm:flex-none"
                >
                  <label htmlFor="dashboard-history-search" className="sr-only">
                    Search by Token or Order ID
                  </label>
                  <button
                    type="submit"
                    aria-label="Search order history"
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[#6B4232] hover:text-[#C8282B]"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      className="h-4 w-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                    >
                      <circle cx="11" cy="11" r="7" />
                      <path d="M20 20l-3.5-3.5" />
                    </svg>
                  </button>
                  <input
                    id="dashboard-history-search"
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search by Token or Order ID..."
                    className="min-h-10 w-full rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] py-2 pl-9 pr-3.5 text-xs font-medium text-[#3A1F16] outline-none transition placeholder:text-[#6B4232]/65 focus:border-[#C8282B] focus:bg-white focus:ring-2 focus:ring-[#F4B41A]/30"
                  />
                </form>

                <Link
                  href="/student/orders"
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#C8282B] px-4 py-2 text-xs font-extrabold text-white transition hover:bg-[#9F1D20]"
                >
                  <span>View All Orders</span>
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            </div>

            {recentHistoryOrders.length === 0 ? (
              <div className="mt-5 rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] px-5 py-7 text-center">
                <p className="text-sm font-black text-[#3A1F16]">
                  No past orders yet
                </p>
                <p className="mt-1 text-xs text-[#6B4232]">
                  Your two most recent completed or cancelled orders will appear
                  here.
                </p>
              </div>
            ) : visibleHistoryRows.length === 0 ? (
              <div className="mt-5 rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] px-5 py-6 text-center">
                <p className="text-sm font-bold text-[#3A1F16]">
                  No match in the 2 most recent orders.
                </p>
                <Link
                  href={`/student/orders?q=${encodeURIComponent(historySearch.trim())}`}
                  className="mt-2 inline-flex text-xs font-extrabold text-[#C8282B] underline underline-offset-2 hover:text-[#9F1D20]"
                >
                  Search full Order History for &ldquo;{historySearch.trim()}&rdquo; →
                </Link>
              </div>
            ) : (
              <div className="mt-4 divide-y divide-[#F2E2CC]">
                {visibleHistoryRows.map((order) => {
                  const cafe = cafesById[order.cafe_id];
                  const displayToken = getStudentDisplayToken(order);
                  const isCancelled = order.status === "cancelled";

                  return (
                    <div
                      key={order.id}
                      className="flex flex-col gap-3 py-4 first:pt-2 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
                    >
                      {/* Left: Circular cafe logo, Order #[TOKEN], Cafe Name • Date • Time */}
                      <div className="flex min-w-0 items-center gap-3.5">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#F2E2CC] bg-[#FFF8ED]">
                          {cafe?.logo_url ? (
                            <img
                              src={cafe.logo_url}
                              alt={`${cafe.name} logo`}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="text-sm font-black text-[#C8282B]">
                              {(cafe?.name ?? "C").charAt(0).toUpperCase()}
                            </span>
                          )}
                        </div>

                        <div className="min-w-0">
                          <p className="text-[15px] font-black tracking-tight text-[#3A1F16]">
                            Order #{displayToken}
                          </p>
                          <p className="mt-0.5 truncate text-xs font-medium text-[#6B4232]">
                            {cafe?.name ?? "DIU Cafe"} &bull;{" "}
                            {formatDhakaDateTime(order.created_at)}
                          </p>
                        </div>
                      </div>

                      {/* Right: Status badge, total, divider, View Details → */}
                      <div className="flex flex-wrap items-center gap-3 sm:shrink-0">
                        <span
                          className={`rounded-full px-3.5 py-1 text-xs font-extrabold ${
                            isCancelled
                              ? "border border-red-200 bg-red-50 text-[#9F1D20]"
                              : "border border-emerald-200 bg-emerald-50 text-emerald-700"
                          }`}
                        >
                          {isCancelled ? "Cancelled" : "Completed"}
                        </span>

                        <span className="min-w-[68px] text-right text-[15px] font-black text-[#3A1F16]">
                          ৳{Number(order.total_amount || 0).toFixed(0)}
                        </span>

                        <span aria-hidden="true" className="hidden h-7 w-px bg-[#EFE1CE] sm:inline-block" />

                        <Link
                          href={`/order/${encodeURIComponent(order.id)}`}
                          className="inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E7D4BA] bg-white px-4 py-1.5 text-xs font-bold text-[#3A1F16] transition hover:border-[#C8282B] hover:bg-[#FFF8ED] hover:text-[#C8282B]"
                        >
                          <span>View Details</span>
                          <span aria-hidden="true">→</span>
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </StudentDashboardShell>
  );
}
