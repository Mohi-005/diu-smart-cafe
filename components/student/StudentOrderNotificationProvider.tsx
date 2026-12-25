"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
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
        let rows: ObservedOrderSnapshot[] = [];
        let queryError: { message?: string; code?: string } | null = null;

        if (displayTokenColSupportedRef.current) {
          const primaryRes = await supabase
            .from("orders")
            .select("id, token_code, display_token_code, status")
            .eq("student_id", studentId)
            .in("status", [...ORDER_NOTIFICATION_ACTIVE_STATUSES])
            .order("created_at", { ascending: false });

          if (!primaryRes.error) {
            rows = (primaryRes.data ?? []) as ObservedOrderSnapshot[];
          } else if (isMissingSchemaError(primaryRes.error)) {
            displayTokenColSupportedRef.current = false;
          } else {
            queryError = primaryRes.error;
          }
        }

        if (!displayTokenColSupportedRef.current && !queryError) {
          const fallbackRes = await supabase
            .from("orders")
            .select("id, token_code, status")
            .eq("student_id", studentId)
            .in("status", [...ORDER_NOTIFICATION_ACTIVE_STATUSES])
            .order("created_at", { ascending: false });

          queryError = fallbackRes.error;
          rows = (fallbackRes.data ?? []) as ObservedOrderSnapshot[];
        }

        if (cancelled || queryError) {
          return;
        }

        const incoming = rows;
        const isInitial = !baselineLoadedRef.current;

        const evaluation = evaluateOrderStatusTransitions(
          prevStatusesRef.current,
          notifiedKeysRef.current,
          incoming,
          isInitial
        );

        prevStatusesRef.current = evaluation.nextStatuses;
        notifiedKeysRef.current = evaluation.nextNotifiedKeys;
        baselineLoadedRef.current = true;

        if (evaluation.emitted.length > 0) {
          writePersistedNotifiedKeys(studentId, evaluation.nextNotifiedKeys);
          queueRef.current.push(...evaluation.emitted);
          showNextInQueue();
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

  if (!activeToast) {
    return null;
  }

  const isReady = activeToast.kind === "ready";

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-3 top-16 z-[110] mx-auto w-auto max-w-sm sm:inset-x-auto sm:right-5 sm:top-20 sm:mx-0 sm:w-full"
    >
      <div
        className={`flex items-start gap-3 rounded-2xl border-2 bg-[#FFF8ED] p-4 text-[#3A1F16] shadow-2xl shadow-[#3A1F16]/20 transition-all duration-200 ${
          isReady ? "border-[#B93622]" : "border-[#F4B41A]"
        }`}
      >
        <div
          aria-hidden="true"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-base font-black shadow-sm ${
            isReady
              ? "bg-[#B93622] text-[#F4B41A]"
              : "bg-[#F4B41A] text-[#3A1F16]"
          }`}
        >
          {isReady ? "✓" : "●"}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-black tracking-tight text-[#3A1F16]">
              {activeToast.title}
            </p>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                isReady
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
  );
}
