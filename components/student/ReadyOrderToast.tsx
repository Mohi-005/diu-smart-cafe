"use client";

import { useEffect, useRef, useState } from "react";

type ReadyOrderToastProps = {
  orderId: string;
  tokenCode: string;
  currentStatus: string;
  onRefreshStatus: () => void;
};

/**
 * Student open-tab notification ONLY.
 * - Never plays voice (SpeechSynthesis is strictly Shopkeeper-only).
 * - Only runs while this website tab is open & visible.
 * - Does not claim background notifications when the site is closed.
 */
export default function ReadyOrderToast({
  orderId,
  tokenCode,
  currentStatus,
  onRefreshStatus,
}: ReadyOrderToastProps) {
  const [visible, setVisible] = useState(false);
  const previousStatusRef = useRef<string>(currentStatus);
  const dismissedRef = useRef(false);

  useEffect(() => {
    const prev = previousStatusRef.current;
    previousStatusRef.current = currentStatus;

    if (prev !== "ready" && currentStatus === "ready" && !dismissedRef.current) {
      // Trigger temporary toast asynchronously inside effect callback boundary
      const showTimer = window.setTimeout(() => {
        setVisible(true);
      }, 0);
      const hideTimer = window.setTimeout(() => {
        setVisible(false);
      }, 12_000);
      return () => {
        window.clearTimeout(showTimer);
        window.clearTimeout(hideTimer);
      };
    }
  }, [currentStatus]);

  // Gently poll persistent status while the tab is open and order is active
  useEffect(() => {
    if (["collected", "cancelled"].includes(currentStatus)) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        onRefreshStatus();
      }
    }, 15_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [orderId, currentStatus, onRefreshStatus]);

  if (!visible) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 w-[calc(100%-2.5rem)] max-w-sm rounded-2xl border-2 border-emerald-400 bg-white p-4 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-extrabold uppercase tracking-wider text-emerald-700">
            Order Ready
          </p>
          <p className="mt-1 text-lg font-black text-slate-950">
            Your food is ready!
          </p>
          <p className="mt-1 text-xs text-slate-600">
            Token <strong>{tokenCode}</strong> is ready for pickup at the
            counter.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            dismissedRef.current = true;
            setVisible(false);
          }}
          aria-label="Dismiss notification"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-xs font-bold text-slate-500 hover:bg-slate-100"
        >
          ×
        </button>
      </div>
    </div>
  );
}
