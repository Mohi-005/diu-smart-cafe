"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import { formatPublicDisplayToken } from "@/lib/display-token";
import RemainingPaymentModal, {
  type ReadyOrderForPayment,
} from "./RemainingPaymentModal";
import {
  ORDER_NOTIFICATION_ACTIVE_STATUSES,
  ORDER_NOTIFICATION_DURATION_MS,
  ORDER_NOTIFICATION_GAP_MS,
  ORDER_NOTIFICATION_POLL_MS,
  ORDER_NOTIFICATION_STORAGE_PREFIX,
  type ObservedOrderSnapshot,
  type OrderNotificationItem,
  evaluateOrderStatusTransitions,
} from "./student-order-notifications";

type ExtendedOrderRow = ObservedOrderSnapshot & {
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  cafe_id?: string | null;
  total_amount?: number | string | null;
  cancellation_reason?: string | null;
};

type PaymentLookupRow = {
  order_id: string;
  payment_stage: string;
  amount: number | string;
  status: string;
  payment_method: string | null;
  transaction_id?: string | null;
  rejection_reason?: string | null;
};

type CafeLookupRow = {
  id: string;
  name: string;
  bkash_number: string | null;
};

function readPersistedNotifiedKeys(userId: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.sessionStorage.getItem(
      `${ORDER_NOTIFICATION_STORAGE_PREFIX}${userId}`
    );
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function writePersistedNotifiedKeys(userId: string, keys: Set<string>) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      `${ORDER_NOTIFICATION_STORAGE_PREFIX}${userId}`,
      JSON.stringify(Array.from(keys).slice(-200))
    );
  } catch {
    // Ignore storage quota/restriction errors.
  }
}

function clearPersistedNotifiedKeys(userId: string) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(
      `${ORDER_NOTIFICATION_STORAGE_PREFIX}${userId}`
    );
  } catch {
    // Ignore restricted storage errors.
  }
}

/**
 * Global Student Order Status Notification Provider.
 *
 * Transport: Verified visibility-aware polling (Supabase Realtime publication
 * for `public.orders` is not enabled in the repository migrations, so polling
 * avoids unverified channel assumptions).
 *
 * Scope & Safety:
 * - Strictly active only for authenticated users with `profiles.role === "student"`
 *   and `is_frozen !== true`.
 * - Observes only orders owned by `student_id = activeUserId`.
 * - Silent on Student devices (never invokes SpeechSynthesis or VoiceAnnouncer).
 * - Cleans up all timers, queues, and listeners on logout/unmount.
 */
export default function StudentOrderNotificationProvider() {
  const supabase = useMemo(() => createClient(), []);

  const [activeStudentId, setActiveStudentId] = useState<string | null>(null);
  const [activeToast, setActiveToast] = useState<OrderNotificationItem | null>(
    null
  );
  const [readyPaymentOrders, setReadyPaymentOrders] = useState<
    ReadyOrderForPayment[]
  >([]);
  const dismissedReadyIdsRef = useRef<Set<string>>(new Set());
  const readyStateFingerprintRef = useRef<Map<string, string>>(new Map());
  const extendedColsSupportedRef = useRef(true);

  const queueRef = useRef<OrderNotificationItem[]>([]);
  const showingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const gapTimerRef = useRef<number | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const baselineLoadedRef = useRef(false);
  const prevStatusesRef = useRef<Map<string, string>>(new Map());
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const displayTokenColSupportedRef = useRef(true);
  const lastStudentIdRef = useRef<string | null>(null);

  const clearToastTimers = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (gapTimerRef.current !== null) {
      window.clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
  }, []);

  const resetAllState = useCallback(
    (clearStorageForPrevious = false) => {
      if (clearStorageForPrevious && lastStudentIdRef.current) {
        clearPersistedNotifiedKeys(lastStudentIdRef.current);
      }
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      clearToastTimers();
      queueRef.current = [];
      showingRef.current = false;
      inFlightRef.current = false;
      baselineLoadedRef.current = false;
      prevStatusesRef.current = new Map();
      notifiedKeysRef.current = new Set();
      dismissedReadyIdsRef.current = new Set();
      readyStateFingerprintRef.current = new Map();
      setReadyPaymentOrders([]);
      setActiveToast(null);
    },
    [clearToastTimers]
  );

  const showNextRef = useRef<(() => void) | null>(null);

  const showNextInQueue = useCallback(() => {
    if (showingRef.current) return;
    const nextItem = queueRef.current.shift();
    if (!nextItem) return;

    showingRef.current = true;
    setActiveToast(nextItem);

    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setActiveToast(null);
      gapTimerRef.current = window.setTimeout(() => {
        gapTimerRef.current = null;
        showingRef.current = false;
        showNextRef.current?.();
      }, ORDER_NOTIFICATION_GAP_MS);
    }, ORDER_NOTIFICATION_DURATION_MS);
  }, []);

  useEffect(() => {
    showNextRef.current = showNextInQueue;
  }, [showNextInQueue]);

  const handleDismiss = useCallback(() => {
    clearToastTimers();
    setActiveToast(null);
    gapTimerRef.current = window.setTimeout(() => {
      gapTimerRef.current = null;
      showingRef.current = false;
      showNextInQueue();
    }, ORDER_NOTIFICATION_GAP_MS);
  }, [clearToastTimers, showNextInQueue]);

  // Verify auth identity and strictly gate on profiles.role === "student"
  useEffect(() => {
    let mounted = true;
    let checkGeneration = 0;

    async function verifyStudentIdentity() {
      const generation = ++checkGeneration;
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!mounted || generation !== checkGeneration) return;

      if (!user) {
        resetAllState(true);
        lastStudentIdRef.current = null;
        setActiveStudentId(null);
        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("role, is_frozen")
        .eq("id", user.id)
        .maybeSingle();

      if (!mounted || generation !== checkGeneration) return;

      if (profile?.role === "student" && profile.is_frozen !== true) {
        if (lastStudentIdRef.current !== user.id) {
          resetAllState(false);
          lastStudentIdRef.current = user.id;
          notifiedKeysRef.current = readPersistedNotifiedKeys(user.id);
        }
        setActiveStudentId(user.id);
      } else {
        resetAllState(true);
        lastStudentIdRef.current = null;
        setActiveStudentId(null);
      }
    }

    void verifyStudentIdentity();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        resetAllState(true);
        lastStudentIdRef.current = null;
        setActiveStudentId(null);
        return;
      }
      if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        void verifyStudentIdentity();
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
      resetAllState(false);
    };
  }, [supabase, resetAllState]);

  const handleCloseReadyOrder = useCallback((orderId: string) => {
    dismissedReadyIdsRef.current.add(orderId);
    setReadyPaymentOrders((prev) => prev.filter((o) => o.id !== orderId));
  }, []);

  const handleReadyPaymentSubmitted = useCallback(
    (orderId: string, method: "cash" | "bkash") => {
      if (method === "cash") {
        // Keep visible inside modal until user clicks Done/Close so they see paid state.
        setReadyPaymentOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? { ...o, remaining_payment_status: "paid", remaining_payment_method: "cash" }
              : o
          )
        );
      } else {
        setReadyPaymentOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? {
                  ...o,
                  remaining_payment_status: "submitted",
                  remaining_payment_method: "bkash",
                }
              : o
          )
        );
      }
    },
    []
  );

  // Poll only active orders owned by the verified authenticated student
  useEffect(() => {
    if (!activeStudentId) {
      return;
    }

    const studentId = activeStudentId;
    let cancelled = false;

    async function pollActiveOrders() {
      if (cancelled || inFlightRef.current) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }

      inFlightRef.current = true;

      try {
        let rows: ExtendedOrderRow[] = [];
        let queryError: { message?: string; code?: string } | null = null;

        if (extendedColsSupportedRef.current) {
          const extRes = await supabase
            .from("orders")
            .select(
              "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, status, cafe_id, total_amount"
            )
            .eq("student_id", studentId)
            .in("status", [...ORDER_NOTIFICATION_ACTIVE_STATUSES])
            .order("created_at", { ascending: false });

          if (!extRes.error) {
            rows = (extRes.data ?? []) as ExtendedOrderRow[];
          } else if (isMissingSchemaError(extRes.error)) {
            extendedColsSupportedRef.current = false;
          } else {
            queryError = extRes.error;
          }
        }

        if (!extendedColsSupportedRef.current && !queryError) {
          if (displayTokenColSupportedRef.current) {
            const primaryRes = await supabase
              .from("orders")
              .select("id, token_code, display_token_code, status, cafe_id, total_amount")
              .eq("student_id", studentId)
              .in("status", [...ORDER_NOTIFICATION_ACTIVE_STATUSES])
              .order("created_at", { ascending: false });

            if (!primaryRes.error) {
              rows = (primaryRes.data ?? []) as ExtendedOrderRow[];
            } else if (isMissingSchemaError(primaryRes.error)) {
              displayTokenColSupportedRef.current = false;
            } else {
              queryError = primaryRes.error;
            }
          }

          if (!displayTokenColSupportedRef.current && !queryError) {
            const fallbackRes = await supabase
              .from("orders")
              .select("id, token_code, status, cafe_id, total_amount")
              .eq("student_id", studentId)
              .in("status", [...ORDER_NOTIFICATION_ACTIVE_STATUSES])
              .order("created_at", { ascending: false });

            queryError = fallbackRes.error;
            rows = (fallbackRes.data ?? []) as ExtendedOrderRow[];
          }
        }

        if (cancelled || queryError) {
          return;
        }

        const isInitial = !baselineLoadedRef.current;
        const previousStatuses = prevStatusesRef.current;

        // Detect orders that left the active set and became cancelled
        const disappearedIds: string[] = [];
        if (!isInitial) {
          const currentIdSet = new Set(rows.map((r) => r.id));
          for (const prevId of previousStatuses.keys()) {
            if (!currentIdSet.has(prevId)) {
              disappearedIds.push(prevId);
            }
          }
        }

        const evaluation = evaluateOrderStatusTransitions(
          previousStatuses,
          notifiedKeysRef.current,
          rows,
          isInitial
        );

        const nextNotifiedKeys = new Set(evaluation.nextNotifiedKeys);
        const emittedItems = [...evaluation.emitted];

        if (disappearedIds.length > 0) {
          let cancelledRows: ExtendedOrderRow[] = [];
          const cancelRes = await supabase
            .from("orders")
            .select(
              "id, token_code, display_token_code, token_prefix_snapshot, token_sequence, status, cancellation_reason"
            )
            .in("id", disappearedIds)
            .eq("student_id", studentId)
            .eq("status", "cancelled");

          if (!cancelRes.error) {
            cancelledRows = (cancelRes.data ?? []) as ExtendedOrderRow[];
          } else if (isMissingSchemaError(cancelRes.error)) {
            const fbCancel = await supabase
              .from("orders")
              .select("id, token_code, status")
              .in("id", disappearedIds)
              .eq("student_id", studentId)
              .eq("status", "cancelled");
            cancelledRows = (fbCancel.data ?? []) as ExtendedOrderRow[];
          }

          for (const cRow of cancelledRows) {
            const cKey = `${cRow.id}:cancelled`;
            if (nextNotifiedKeys.has(cKey)) continue;
            nextNotifiedKeys.add(cKey);
            const tokenCode = formatPublicDisplayToken(cRow);
            const reason = cRow.cancellation_reason?.trim();
            emittedItems.push({
              key: cKey,
              orderId: cRow.id,
              tokenCode,
              kind: "preparing",
              title: "Order cancelled",
              message: reason
                ? `Your order has been cancelled. Reason: ${reason}`
                : "Your order has been cancelled.",
            });
          }
        }

        prevStatusesRef.current = evaluation.nextStatuses;
        notifiedKeysRef.current = nextNotifiedKeys;
        baselineLoadedRef.current = true;

        if (emittedItems.length > 0) {
          writePersistedNotifiedKeys(studentId, nextNotifiedKeys);
          queueRef.current.push(...emittedItems);
          showNextInQueue();
        }

        // Check Ready orders for remaining payment due (popup works across all routes)
        const readyOrders = rows.filter((r) => r.status === "ready");
        if (readyOrders.length === 0) {
          setReadyPaymentOrders([]);
        } else {
          const readyIds = readyOrders.map((r) => r.id);
          const readyCafeIds = Array.from(
            new Set(readyOrders.map((r) => r.cafe_id).filter((id): id is string => Boolean(id)))
          );

          const [payRes, cafeRes] = await Promise.all([
            supabase
              .from("payments")
              .select(
                "order_id, payment_stage, amount, status, payment_method, transaction_id, rejection_reason"
              )
              .in("order_id", readyIds)
              .eq("student_id", studentId),
            readyCafeIds.length > 0
              ? supabase
                  .from("cafes")
                  .select("id, name, bkash_number")
                  .in("id", readyCafeIds)
              : Promise.resolve({ data: [], error: null }),
          ]);

          let paymentRows: PaymentLookupRow[] = [];
          if (!payRes.error) {
            paymentRows = (payRes.data ?? []) as PaymentLookupRow[];
          } else if (isMissingSchemaError(payRes.error)) {
            const fbPay = await supabase
              .from("payments")
              .select("order_id, payment_stage, amount, status, payment_method, transaction_id")
              .in("order_id", readyIds)
              .eq("student_id", studentId);
            paymentRows = (fbPay.data ?? []) as PaymentLookupRow[];
          }

          const cafesMap = new Map<string, CafeLookupRow>();
          for (const c of (cafeRes.data ?? []) as CafeLookupRow[]) {
            cafesMap.set(c.id, c);
          }

          const paymentsByOrder = new Map<string, PaymentLookupRow[]>();
          for (const p of paymentRows) {
            const list = paymentsByOrder.get(p.order_id) ?? [];
            list.push(p);
            paymentsByOrder.set(p.order_id, list);
          }

          const eligiblePopupOrders: ReadyOrderForPayment[] = [];
          for (const rOrder of readyOrders) {
            const oPayments = paymentsByOrder.get(rOrder.id) ?? [];
            const totalAmount = Number(rOrder.total_amount ?? 0);
            const advancePaid = oPayments
              .filter((p) => p.payment_stage === "advance" && p.status === "paid")
              .reduce((sum, p) => sum + Number(p.amount ?? 0), 0);
            const remainingPaid = oPayments
              .filter((p) => p.payment_stage === "remaining" && p.status === "paid")
              .reduce((sum, p) => sum + Number(p.amount ?? 0), 0);
            const remainingDue = Math.max(totalAmount - advancePaid - remainingPaid, 0);

            if (remainingDue <= 0.01) {
              continue;
            }

            const remainingRow = oPayments.find((p) => p.payment_stage === "remaining");
            const remainingStatus = remainingRow?.status ?? "unpaid";

            // Re-open dismissed popup if a submitted remaining payment was rejected
            const fp = `${remainingStatus}:${remainingRow?.rejection_reason ?? ""}`;
            const prevFp = readyStateFingerprintRef.current.get(rOrder.id);
            if (remainingStatus === "failed" && prevFp && prevFp !== fp) {
              dismissedReadyIdsRef.current.delete(rOrder.id);
            }
            readyStateFingerprintRef.current.set(rOrder.id, fp);

            if (dismissedReadyIdsRef.current.has(rOrder.id)) {
              continue;
            }

            const cafe = rOrder.cafe_id ? cafesMap.get(rOrder.cafe_id) : undefined;
            eligiblePopupOrders.push({
              id: rOrder.id,
              token_code: rOrder.token_code,
              display_token_code: rOrder.display_token_code,
              token_prefix_snapshot: rOrder.token_prefix_snapshot,
              token_sequence: rOrder.token_sequence,
              total_amount: totalAmount,
              advance_paid: advancePaid,
              remaining_due: remainingDue,
              cafe_id: rOrder.cafe_id ?? "",
              cafe_name: cafe?.name ?? "DIU Cafe",
              cafe_bkash_number: cafe?.bkash_number ?? null,
              remaining_payment_status: remainingStatus,
              remaining_payment_method: remainingRow?.payment_method ?? null,
              remaining_transaction_id: remainingRow?.transaction_id ?? null,
              remaining_rejection_reason: remainingRow?.rejection_reason ?? null,
            });
          }

          if (!cancelled) {
            setReadyPaymentOrders(eligiblePopupOrders);
          }
        }
      } finally {
        inFlightRef.current = false;
      }
    }

    // Immediate silent baseline load
    void pollActiveOrders();

    pollTimerRef.current = window.setInterval(() => {
      void pollActiveOrders();
    }, ORDER_NOTIFICATION_POLL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void pollActiveOrders();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [activeStudentId, supabase, showNextInQueue]);

  const isReady = activeToast?.kind === "ready";
  const isCancelledToast = activeToast?.title === "Order cancelled";

  return (
    <>
      {activeToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-3 top-16 z-[110] mx-auto w-auto max-w-sm sm:inset-x-auto sm:right-5 sm:top-20 sm:mx-0 sm:w-full"
        >
          <div
            className={`flex items-start gap-3 rounded-2xl border-2 bg-[#FFF8ED] p-4 text-[#3A1F16] shadow-2xl shadow-[#3A1F16]/20 transition-all duration-200 ${
              isCancelledToast
                ? "border-[#9F1D20]"
                : isReady
                  ? "border-[#B93622]"
                  : "border-[#F4B41A]"
            }`}
          >
            <div
              aria-hidden="true"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-base font-black shadow-sm ${
                isCancelledToast
                  ? "bg-[#9F1D20] text-white"
                  : isReady
                    ? "bg-[#B93622] text-[#F4B41A]"
                    : "bg-[#F4B41A] text-[#3A1F16]"
              }`}
            >
              {isCancelledToast ? "!" : isReady ? "✓" : "●"}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-black tracking-tight text-[#3A1F16]">
                  {activeToast.title}
                </p>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                    isCancelledToast
                      ? "bg-red-100 text-[#9F1D20]"
                      : isReady
                        ? "bg-[#B93622] text-[#FFF8ED]"
                        : "bg-[#FDEDD3] text-[#9F1D20]"
                  }`}
                >
                  {activeToast.tokenCode}
                </span>
              </div>

              <p className="mt-1 text-xs leading-5 text-[#6B4232]">
                {activeToast.message}
              </p>

              <Link
                href={`/order/${encodeURIComponent(activeToast.orderId)}`}
                onClick={handleDismiss}
                className="mt-2 inline-flex text-[11px] font-extrabold text-[#C8282B] transition hover:text-[#9F1D20]"
              >
                View order →
              </Link>
            </div>

            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss notification"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#3A1F16]/15 bg-white text-sm font-bold text-[#6B4232] transition hover:bg-[#FDEDD3] hover:text-[#3A1F16]"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {readyPaymentOrders.length > 0 && (
        <RemainingPaymentModal
          orders={readyPaymentOrders}
          onCloseOrder={handleCloseReadyOrder}
          onPaymentSubmitted={handleReadyPaymentSubmitted}
        />
      )}
    </>
  );
}
