"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

type GuestLoginToastProps = {
  open: boolean;
  onClose: () => void;
  redirectTo?: string;
  durationMs?: number;
};

export default function GuestLoginToast({
  open,
  onClose,
  redirectTo = "/checkout",
  durationMs = 2000,
}: GuestLoginToastProps) {
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);

  useEffect(() => {
    if (!open) return;

    const startTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        if (!pausedRef.current) {
          onClose();
        }
      }, durationMs);
    };

    startTimer();

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, onClose, durationMs]);

  if (!open) {
    return null;
  }

  const encodedRedirect = encodeURIComponent(redirectTo);

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => {
        pausedRef.current = true;
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
        timerRef.current = window.setTimeout(() => {
          onClose();
        }, durationMs);
      }}
      className="fixed bottom-5 right-5 z-[90] w-[calc(100%-2.5rem)] max-w-xs rounded-2xl border border-brand-yellow/70 bg-brand-chocolate p-4 text-brand-cream shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-bold leading-5 text-white">
          You need to login first to purchase.
        </p>

        <button
          type="button"
          onClick={onClose}
          aria-label="Dismiss login notice"
          className="shrink-0 rounded-md px-1.5 text-sm font-bold text-brand-cream/70 transition hover:text-white"
        >
          ×
        </button>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <Link
          href={`/login?redirect=${encodedRedirect}`}
          className="inline-flex flex-1 items-center justify-center rounded-lg bg-brand-red px-3 py-1.5 text-xs font-extrabold text-white transition hover:bg-brand-red-dark"
        >
          Login
        </Link>

        <Link
          href={`/signup?redirect=${encodedRedirect}`}
          className="inline-flex flex-1 items-center justify-center rounded-lg border border-brand-cream/30 bg-white/10 px-3 py-1.5 text-xs font-extrabold text-brand-cream transition hover:border-brand-yellow hover:text-brand-yellow"
        >
          Register
        </Link>
      </div>
    </div>
  );
}
