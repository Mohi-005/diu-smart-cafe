"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CafePrintInfo,
  type ShopkeeperQueueOrder,
  formatDhakaDateTime,
  formatPaymentMethodLabel,
  getDisplayToken,
  getOrderChannelInfo,
  isNextDayOrFuturePickup,
  sortOrdersBySchedule,
} from "@/lib/shopkeeper-types";
import PrintOrderModal, {
  type PrintMode,
} from "@/components/shopkeeper/PrintOrderModal";
import { shopkeeperVoiceQueue } from "@/components/shopkeeper/VoiceAnnouncer";

const BILL_SLIP_ACK_KEY_PREFIX = "diu-smart-cafe-bill-slip-ack:";

function readAckBillSlipIds(cafeId: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(
      `${BILL_SLIP_ACK_KEY_PREFIX}${cafeId || "default"}`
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

function writeAckBillSlipIds(cafeId: string, ids: Set<string>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `${BILL_SLIP_ACK_KEY_PREFIX}${cafeId || "default"}`,
      JSON.stringify(Array.from(ids).slice(-500))
    );
  } catch {
    // Ignore storage errors
  }
}

function formatTime(seconds: number) {
  const safe = Math.max(seconds, 0);
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function isOrderEligibleForAutoBillSlip(order: ShopkeeperQueueOrder): boolean {
  const totalPaid =
    order.total_paid !== undefined
      ? Number(order.total_paid)
      : Number(order.advance_paid ?? 0);
  return (
    order.status === "ready" &&
    Boolean(order.bill_slip_ready_at) &&
    Number(order.total_amount) > 0 &&
    Number(order.remaining_due) <= 0.01 &&
    totalPaid >= Number(order.total_amount) - 0.01
  );
}

export default function ShopkeeperOrdersPage() {
  const [cafe, setCafe] = useState<CafePrintInfo>({
    id: "",
    name: "DIU Smart Cafe",
    logo_url: null,
    phone_number: null,
  });
  const [orders, setOrders] = useState<ShopkeeperQueueOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [voiceMuted, setVoiceMuted] = useState(false);

  const [cancelReason, setCancelReason] = useState<Record<string, string>>({});
  const [rejectRemainingReason, setRejectRemainingReason] = useState<
    Record<string, string>
  >({});
  const [workingId, setWorkingId] = useState<string | null>(null);

  const [printOrder, setPrintOrder] = useState<ShopkeeperQueueOrder | null>(null);
  const [printMode, setPrintMode] = useState<PrintMode>("token");
  const [printOpen, setPrintOpen] = useState(false);

  const initialLoadRef = useRef(true);
  const activeCountdownIdsRef = useRef<Set<string>>(new Set());
  const ackBillSlipIdsRef = useRef<Set<string>>(new Set());
  const ackLoadedForCafeRef = useRef<string | null>(null);
  const billSlipQueueRef = useRef<ShopkeeperQueueOrder[]>([]);
  const printOpenRef = useRef(false);
  const activeAutoBillOrderIdRef = useRef<string | null>(null);
  const cafeIdRef = useRef<string>("");

  useEffect(() => {
    printOpenRef.current = printOpen;
  }, [printOpen]);

  useEffect(() => {
    cafeIdRef.current = cafe.id;
  }, [cafe.id]);

  const openNextQueuedBillSlip = useCallback(() => {
    if (printOpenRef.current) return;
    while (billSlipQueueRef.current.length > 0) {
      const next = billSlipQueueRef.current.shift();
      if (!next) continue;
      if (ackBillSlipIdsRef.current.has(next.order_id)) continue;
      activeAutoBillOrderIdRef.current = next.order_id;
      setPrintOrder(next);
      setPrintMode("receipt");
      setPrintOpen(true);
      return;
    }
  }, []);

  const syncAutoBillSlipQueue = useCallback(
    (incoming: ShopkeeperQueueOrder[], resolvedCafeId: string) => {
      if (ackLoadedForCafeRef.current !== resolvedCafeId) {
        ackBillSlipIdsRef.current = readAckBillSlipIds(resolvedCafeId);
        ackLoadedForCafeRef.current = resolvedCafeId;
      }

      const eligible = incoming.filter(
        (o) =>
          isOrderEligibleForAutoBillSlip(o) &&
          !ackBillSlipIdsRef.current.has(o.order_id)
      );

      const eligibleIds = new Set(eligible.map((o) => o.order_id));

      // Keep queue fresh with latest data for every unacknowledged eligible order
      billSlipQueueRef.current = billSlipQueueRef.current
        .filter((q) => eligibleIds.has(q.order_id))
        .map((q) => eligible.find((o) => o.order_id === q.order_id) ?? q);

      const queuedIds = new Set(billSlipQueueRef.current.map((q) => q.order_id));
      for (const order of eligible) {
        if (
          order.order_id !== activeAutoBillOrderIdRef.current &&
          !queuedIds.has(order.order_id)
        ) {
          billSlipQueueRef.current.push(order);
          queuedIds.add(order.order_id);
        }
      }

      openNextQueuedBillSlip();
    },
    [openNextQueuedBillSlip]
  );

  const handleClosePrintModal = useCallback(() => {
    const autoOrderId = activeAutoBillOrderIdRef.current;
    if (autoOrderId) {
      ackBillSlipIdsRef.current.add(autoOrderId);
      writeAckBillSlipIds(cafeIdRef.current, ackBillSlipIdsRef.current);
      activeAutoBillOrderIdRef.current = null;
    }
    printOpenRef.current = false;
    setPrintOpen(false);
    window.setTimeout(() => {
      openNextQueuedBillSlip();
    }, 80);
  }, [openNextQueuedBillSlip]);

  const loadOrders = useCallback(
    async (showLoading = false) => {
      if (showLoading) {
        setLoading(true);
      }

      try {
        const response = await fetch("/api/shopkeeper/orders", {
          method: "GET",
          cache: "no-store",
        });
        const json = await response.json().catch(() => null);

        if (!response.ok) {
          setError(json?.error || "Unable to load shopkeeper orders.");
          return;
        }

        const resolvedCafeId = (json?.cafe as CafePrintInfo | undefined)?.id ?? cafeIdRef.current;
        if (json?.cafe) {
          setCafe(json.cafe as CafePrintInfo);
        }

        const incoming = sortOrdersBySchedule(
          (Array.isArray(json?.orders) ? json.orders : []) as ShopkeeperQueueOrder[]
        );

        const isInitial = initialLoadRef.current;

        // Voice deduplication: never replay already-ready orders on initial load/refresh.
        if (isInitial) {
          const readyIds = incoming
            .filter((o) => o.status === "ready")
            .map((o) => o.order_id);
          shopkeeperVoiceQueue.markSeenSilent(readyIds);
          initialLoadRef.current = false;
        }

        if (typeof json?.server_now === "string") {
          const parsedServerNow = new Date(json.server_now).getTime();
          if (!Number.isNaN(parsedServerNow)) {
            setServerOffsetMs(parsedServerNow - Date.now());
          }
        }

        setOrders(incoming);
        syncAutoBillSlipQueue(incoming, resolvedCafeId);
        setError("");
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Unable to load orders."
        );
      } finally {
        if (showLoading) {
          setLoading(false);
        }
      }
    },
    [syncAutoBillSlipQueue]
  );

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      void loadOrders(true);
    }, 0);

    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadOrders(false);
      }
    }, 5000);

    const visibilityHandler = () => {
      if (document.visibilityState === "visible") {
        void loadOrders(false);
      }
    };

    document.addEventListener("visibilitychange", visibilityHandler);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);

    return () => {
      window.clearTimeout(startTimer);
      window.clearInterval(refreshTimer);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibilityHandler);
    };
  }, [loadOrders]);

  const filteredOrders = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return orders;

    return orders.filter((order) => {
      const displayToken = getDisplayToken(order).toLowerCase();
      return (
        displayToken.includes(query) ||
        order.order_id?.toLowerCase().includes(query) ||
        order.advance_transaction_id?.toLowerCase().includes(query) ||
        order.remaining_transaction_id?.toLowerCase().includes(query) ||
        order.student_name?.toLowerCase().includes(query) ||
        order.customer_name?.toLowerCase().includes(query) ||
        order.student_phone?.toLowerCase().includes(query) ||
        order.customer_phone?.toLowerCase().includes(query) ||
        order.items.some((i) => i.name.toLowerCase().includes(query))
      );
    });
  }, [orders, search]);

  const cancellationSeconds = useCallback(
    (order: ShopkeeperQueueOrder) => {
      if (order.status !== "payment_pending" && order.status !== "confirmed") {
        return 0;
      }
      if (
        order.order_source === "shopkeeper_counter" ||
        order.order_type === "instant"
      ) {
        return 0;
      }
      if (!order.cancellation_deadline_at) return 0;
      const deadline = new Date(order.cancellation_deadline_at).getTime();
      if (Number.isNaN(deadline)) return 0;
      const effectiveNow = now + serverOffsetMs;
      return Math.max(Math.ceil((deadline - effectiveNow) / 1000), 0);
    },
    [now, serverOffsetMs]
  );

  // Silently refresh server state once when an active cancellation countdown reaches 0.
  useEffect(() => {
    const nextActive = new Set<string>();
    let anyExpired = false;

    for (const order of orders) {
      const secs = cancellationSeconds(order);
      if (secs > 0) {
        nextActive.add(order.order_id);
      } else if (activeCountdownIdsRef.current.has(order.order_id)) {
        anyExpired = true;
      }
    }

    activeCountdownIdsRef.current = nextActive;

    if (anyExpired) {
      const refreshTimer = window.setTimeout(() => {
        void loadOrders(false);
      }, 0);
      return () => window.clearTimeout(refreshTimer);
    }
  }, [orders, cancellationSeconds, loadOrders]);

  async function postOrderAction(body: Record<string, unknown>) {
    const response = await fetch("/api/shopkeeper/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(json?.error || "Unable to update order.");
    }
    return json;
  }

  async function handleStartPreparing(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    const isPendingAdvance = order.status === "payment_pending";
    const confirmText = isPendingAdvance
      ? `Confirm that ৳${Number(order.advance_amount_submitted ?? order.total_amount).toFixed(2)} (${formatPaymentMethodLabel(order.advance_payment_method)}, TrxID: ${order.advance_transaction_id || "N/A"}) arrived in your phone and START PREPARING Token ${token}?`
      : `Start preparing Token ${token}?`;

    if (!window.confirm(confirmText)) return;

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    try {
      await postOrderAction({ action: "prepare", orderId: order.order_id });
      setMessage(
        isPendingAdvance
          ? `Token ${token} advance confirmed PAID and order is now PREPARING.`
          : `Token ${token} is now PREPARING.`
      );
      await loadOrders(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start preparing.");
      await loadOrders(false);
    } finally {
      setWorkingId(null);
    }
  }

  async function handleCancelPending(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    const reason =
      cancelReason[order.order_id]?.trim() || "Wrong Transaction ID";

    if (
      !window.confirm(
        `Cancel pending Pre-order Token ${token}? Reason: "${reason}". The submitted TrxID will NOT be marked paid.`
      )
    ) {
      return;
    }

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    try {
      await postOrderAction({
        action: "cancel_pending",
        orderId: order.order_id,
        reason,
      });
      setMessage(
        `Token ${token} cancelled. Reason: "${reason}". Student has been notified.`
      );
      setCancelReason((prev) => {
        const next = { ...prev };
        delete next[order.order_id];
        return next;
      });
      await loadOrders(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to cancel order.");
    } finally {
      setWorkingId(null);
    }
  }

  async function handleMarkReady(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    try {
      await postOrderAction({ action: "ready", orderId: order.order_id });
      // Calls UNMODIFIED VoiceAnnouncer.ts with the PUBLIC Display Token ONLY.
      shopkeeperVoiceQueue.announceTokenReady(order.order_id, token);
      setMessage(`Token ${token} marked READY and announced.`);
      await loadOrders(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to mark order ready.");
    } finally {
      setWorkingId(null);
    }
  }

  async function handleConfirmRemaining(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    if (
      !window.confirm(
        `Confirm that remaining ৳${Number(order.remaining_due).toFixed(2)} (${formatPaymentMethodLabel(order.remaining_payment_method)}, TrxID: ${order.remaining_transaction_id || "N/A"}) arrived in your phone for Token ${token}?`
      )
    ) {
      return;
    }

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    try {
      await postOrderAction({
        action: "confirm_remaining",
        orderId: order.order_id,
      });
      setMessage(
        `Token ${token} remaining payment confirmed PAID. Order is now FULLY PAID.`
      );
      await loadOrders(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to confirm remaining payment."
      );
    } finally {
      setWorkingId(null);
    }
  }

  async function handleRejectRemaining(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    const reason =
      rejectRemainingReason[order.order_id]?.trim() || "Wrong Transaction ID";

    if (
      !window.confirm(
        `Reject remaining payment submission for Token ${token}? Reason: "${reason}". The balance due will remain ৳${Number(order.remaining_due).toFixed(2)}.`
      )
    ) {
      return;
    }

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    try {
      await postOrderAction({
        action: "reject_remaining",
        orderId: order.order_id,
        reason,
      });
      setMessage(
        `Token ${token} remaining payment rejected (${reason}). Remaining due unchanged.`
      );
      setRejectRemainingReason((prev) => {
        const next = { ...prev };
        delete next[order.order_id];
        return next;
      });
      await loadOrders(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to reject remaining payment."
      );
    } finally {
      setWorkingId(null);
    }
  }

  async function handleCollectOrder(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    const pendingCash =
      order.status === "ready" &&
      order.remaining_payment_status === "submitted" &&
      order.remaining_payment_method === "cash" &&
      Number(order.remaining_due ?? 0) > 0.01;
    const confirmMsg = pendingCash
      ? `Confirm that you have received the remaining cash (৳${Number(order.remaining_due).toFixed(2)}) and handed over Token ${token}.`
      : `Mark Token ${token} as COLLECTED?`;
    if (!window.confirm(confirmMsg)) return;

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    try {
      await postOrderAction({ action: "collect", orderId: order.order_id });
      setMessage(
        pendingCash
          ? `Token ${token} remaining cash confirmed PAID and order marked COLLECTED.`
          : `Token ${token} marked as COLLECTED.`
      );
      await loadOrders(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to collect order.");
      await loadOrders(false);
    } finally {
      setWorkingId(null);
    }
  }

  function handleReannounce(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    const announced = shopkeeperVoiceQueue.announceTokenReady(
      order.order_id,
      token,
      { force: true }
    );
    if (announced) {
      setMessage(`Queued voice re-announcement for Token ${token}.`);
    } else if (voiceMuted) {
      setError("Voice announcements are muted. Unmute to re-announce.");
    } else {
      setError("Browser SpeechSynthesis is unavailable on this device.");
    }
  }

  function toggleVoiceMute() {
    setVoiceMuted((prev) => {
      const next = !prev;
      shopkeeperVoiceQueue.setMuted(next);
      return next;
    });
  }

  const awaitingAdvanceCount = orders.filter(
    (o) => o.status === "payment_pending"
  ).length;
  const confirmedCount = orders.filter((o) => o.status === "confirmed").length;
  const preparingCount = orders.filter((o) => o.status === "preparing").length;
  const readyCount = orders.filter((o) => o.status === "ready").length;

  return (
    <main className="min-h-screen bg-[#FFF8ED] px-4 py-8 text-[#3A1F16] sm:px-5 sm:py-10">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#B93622]">
              SHOPKEEPER &middot; {cafe.name}
            </p>
            <h1 className="mt-2 text-3xl font-black tracking-tight text-[#3A1F16]">
              Order Queue &amp; Scheduling
            </h1>
            <p className="mt-2 text-sm text-[#6B4232]">
              Check submitted TrxIDs on your phone, tap Start Preparing to
              confirm advance payments, and confirm remaining bKash receipts
              directly on Ready orders.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              href="/shopkeeper/counter"
              className="rounded-xl bg-[#B93622] px-4 py-2.5 text-sm font-extrabold text-white transition hover:bg-[#9F1D20]"
            >
              + Take New Order
            </Link>

            <button
              type="button"
              onClick={toggleVoiceMute}
              className={`rounded-xl border px-4 py-2.5 text-sm font-bold transition ${
                voiceMuted
                  ? "border-red-300 bg-red-50 text-[#9F1D20]"
                  : "border-[#F4B41A] bg-[#FFF3DC] text-[#3A1F16]"
              }`}
            >
              {voiceMuted ? "Voice Muted" : "Voice On"}
            </button>

            <button
              type="button"
              onClick={() => void loadOrders(true)}
              className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
            >
              Refresh
            </button>

            <Link
              href="/shopkeeper/orders/history"
              className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
            >
              History
            </Link>

            <Link
              href="/shopkeeper/payments"
              className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
            >
              Refunds
            </Link>

            <Link
              href="/shopkeeper"
              className="rounded-xl bg-[#3A1F16] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#6B4232]"
            >
              Dashboard
            </Link>
          </div>
        </div>

        {/* Queue Counts */}
        <section className="mb-6 grid gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-[#F4B41A]/70 bg-[#FFF3DC] p-5 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wider text-[#6B4232]">
              Awaiting Advance
            </p>
            <p className="mt-2 text-3xl font-black text-[#B93622]">
              {awaitingAdvanceCount}
            </p>
          </div>
          <div className="rounded-2xl border border-[#F0DEC5] bg-white p-5 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wider text-[#6B4232]">
              Confirmed
            </p>
            <p className="mt-2 text-3xl font-black text-[#3A1F16]">
              {confirmedCount}
            </p>
          </div>
          <div className="rounded-2xl border border-[#F0DEC5] bg-white p-5 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wider text-[#6B4232]">
              Preparing
            </p>
            <p className="mt-2 text-3xl font-black text-[#9F1D20]">
              {preparingCount}
            </p>
          </div>
          <div className="rounded-2xl border border-[#F0DEC5] bg-white p-5 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wider text-[#6B4232]">
              Ready
            </p>
            <p className="mt-2 text-3xl font-black text-emerald-700">
              {readyCount}
            </p>
          </div>
        </section>

        {/* Search */}
        <section className="mb-6 rounded-2xl border border-[#F0DEC5] bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 md:flex-row md:items-end">
            <div className="w-full">
              <label
                htmlFor="orderSearch"
                className="mb-2 block text-sm font-bold text-[#3A1F16]"
              >
                Search Order / Customer / Item / TrxID
              </label>
              <input
                id="orderSearch"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Display token, food name, student name, phone, or TrxID"
                className="w-full rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] px-4 py-3 text-sm outline-none focus:border-[#B93622]"
              />
            </div>
            {search.trim() && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-3 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
              >
                Clear
              </button>
            )}
          </div>
        </section>

        {message && (
          <div className="mb-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
            {message}
          </div>
        )}

        {error && (
          <div className="mb-6 rounded-2xl border border-[#C8282B]/30 bg-red-50 p-4 text-sm font-semibold text-[#9F1D20]">
            {error}
          </div>
        )}

        {loading ? (
          <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center text-sm font-bold text-[#6B4232] shadow-sm">
            Loading orders...
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm">
            <h2 className="text-xl font-black text-[#3A1F16]">
              No active orders in queue
            </h2>
            <p className="mt-2 text-sm text-[#6B4232]">
              Pending Pre-orders, confirmed, preparing, and ready orders will
              appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {filteredOrders.map((order) => {
              const token = getDisplayToken(order);
              const channelInfo = getOrderChannelInfo(order);
              const isPendingAdvance = order.status === "payment_pending";
              const isRemainingCashPending =
                order.status === "ready" &&
                order.remaining_payment_status === "submitted" &&
                order.remaining_payment_method === "cash";
              const isRemainingSubmitted =
                order.status === "ready" &&
                order.remaining_payment_status === "submitted" &&
                order.remaining_payment_method !== "cash";
              const isFixed =
                order.pickup_mode === "fixed" && Boolean(order.pickup_at);
              const nextDayPreorder = isNextDayOrFuturePickup(
                order.token_issue_date,
                order.created_at,
                order.pickup_at
              );
              const totalPaid =
                order.total_paid !== undefined
                  ? Number(order.total_paid)
                  : Number(order.advance_paid ?? 0);
              const remainingDue = Math.max(Number(order.remaining_due ?? 0), 0);
              const isFullyPaid =
                Number(order.total_amount) > 0 && remainingDue <= 0.01;
              const cancelSecs = cancellationSeconds(order);
              const isCancelWindowActive = cancelSecs > 0;
              const busy = workingId === order.order_id;
              const customerDisplay =
                order.student_name ||
                order.customer_name ||
                (order.order_source === "shopkeeper_counter"
                  ? "Walk-in Customer"
                  : "Student");
              const phoneDisplay =
                order.student_phone || order.customer_phone || "—";

              return (
                <article
                  key={order.order_id}
                  className={`rounded-3xl border-2 bg-white p-5 shadow-sm sm:p-6 ${
                    isPendingAdvance
                      ? "border-[#F4B41A]"
                      : isRemainingSubmitted
                        ? "border-[#B93622]"
                        : isFixed
                          ? "border-[#F4B41A]/70"
                          : "border-[#F0DEC5]"
                  }`}
                >
                  {/* Top Badges & Slip Buttons */}
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-3 py-1 text-xs font-extrabold uppercase tracking-wider ${channelInfo.badgeClass}`}
                      >
                        {channelInfo.label}
                      </span>

                      {isPendingAdvance && (
                        <span className="rounded-full border border-[#F4B41A] bg-[#FFF3DC] px-3 py-1 text-xs font-black uppercase text-[#9F1D20]">
                          Advance Submitted · Check Phone
                        </span>
                      )}

                      {isRemainingCashPending && (
                        <span className="rounded-full border border-amber-400 bg-amber-50 px-3 py-1 text-xs font-black uppercase text-amber-900">
                          Remaining Cash · Collect at Counter (UNPAID)
                        </span>
                      )}

                      {isRemainingSubmitted && (
                        <span className="rounded-full border border-[#B93622] bg-red-50 px-3 py-1 text-xs font-black uppercase text-[#9F1D20]">
                          Remaining bKash Submitted · Check Phone
                        </span>
                      )}

                      {isFullyPaid && !isPendingAdvance && (
                        <span className="rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-black uppercase text-emerald-800">
                          Fully Paid
                        </span>
                      )}

                      {isFixed && (
                        <span className="rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-extrabold text-[#9F1D20]">
                          Fixed Pickup
                        </span>
                      )}

                      {nextDayPreorder && (
                        <span className="rounded-full border border-amber-300 bg-amber-100 px-3 py-1 text-xs font-extrabold text-amber-900">
                          Next-Day Pre-order
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPrintOrder(order);
                          setPrintMode("token");
                          setPrintOpen(true);
                        }}
                        className="rounded-xl border border-[#E7D4BA] bg-white px-3 py-1.5 text-xs font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
                      >
                        Token Slip
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPrintOrder(order);
                          setPrintMode("receipt");
                          setPrintOpen(true);
                        }}
                        className="rounded-xl border border-[#E7D4BA] bg-white px-3 py-1.5 text-xs font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
                      >
                        Payment Slip
                      </button>
                      {order.status === "ready" && (
                        <button
                          type="button"
                          onClick={() => handleReannounce(order)}
                          className="rounded-xl border border-[#F4B41A] bg-[#FFF3DC] px-3 py-1.5 text-xs font-extrabold text-[#3A1F16] hover:bg-[#FDEDD3]"
                        >
                          Re-announce
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Summary Grid */}
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
                    <div>
                      <p className="text-xs font-bold text-[#6B4232]">
                        Display Token
                      </p>
                      <p className="mt-1 text-2xl font-black tracking-wide text-[#3A1F16]">
                        {token}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-[#6B4232]">Status</p>
                      <p className="mt-1 text-sm font-black uppercase text-[#B93622]">
                        {order.status.replaceAll("_", " ")}
                      </p>
                      <p className="text-xs font-semibold text-[#6B4232]">
                        {customerDisplay}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-[#6B4232]">Pickup</p>
                      <p className="mt-1 text-xs font-bold text-[#3A1F16]">
                        {order.pickup_at
                          ? formatDhakaDateTime(order.pickup_at)
                          : "Flexible (ASAP)"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-[#6B4232]">
                        Est. Ready
                      </p>
                      <p className="mt-1 text-xs font-bold text-[#3A1F16]">
                        {order.estimated_ready_at
                          ? formatDhakaDateTime(order.estimated_ready_at)
                          : "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-[#6B4232]">
                        Total / Paid
                      </p>
                      <p className="mt-1 text-sm font-black text-[#3A1F16]">
                        ৳{Number(order.total_amount).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-bold text-emerald-700">
                        Paid: ৳{totalPaid.toFixed(2)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-[#6B4232]">
                        Remaining Due
                      </p>
                      <p className="mt-1 text-sm font-black text-[#B93622]">
                        ৳{remainingDue.toFixed(2)}
                      </p>
                    </div>
                  </div>

                  {/* Items */}
                  <div className="mt-4 rounded-2xl border border-[#EFE1CE] bg-[#FFF8ED] p-4">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#6B4232]">
                      Items &amp; Quantities
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {order.items.map((item, idx) => (
                        <span
                          key={`${item.menu_item_id}-${idx}`}
                          className="rounded-full border border-[#E7D4BA] bg-white px-3 py-1 text-xs font-bold text-[#3A1F16]"
                        >
                          {item.name} &times; {item.quantity}
                        </span>
                      ))}
                    </div>
                    <p className="mt-2.5 text-xs text-[#6B4232]">
                      Phone: <strong className="text-[#3A1F16]">{phoneDisplay}</strong>
                      {order.advance_payment_method && (
                        <>
                          {" "}
                          &middot; Advance:{" "}
                          <strong className="text-[#3A1F16]">
                            {formatPaymentMethodLabel(order.advance_payment_method)}
                          </strong>{" "}
                          ({order.advance_payment_status})
                        </>
                      )}
                    </p>
                  </div>

                  {/* 5A. Pre-order with submitted advance TrxID */}
                  {isPendingAdvance && (
                    <div className="mt-4 rounded-2xl border-2 border-[#F4B41A] bg-[#FFF3DC] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-black uppercase tracking-wider text-[#9F1D20]">
                            Submitted Advance Payment — Verify on Your Phone
                          </p>
                          <p className="mt-1 text-sm font-bold text-[#3A1F16]">
                            Amount: ৳
                            {Number(order.advance_amount_submitted ?? 0).toFixed(2)}{" "}
                            &middot; Method:{" "}
                            {formatPaymentMethodLabel(order.advance_payment_method)}
                          </p>
                          <p className="mt-1 break-all font-mono text-base font-black text-[#3A1F16]">
                            TrxID: {order.advance_transaction_id || "—"}
                          </p>
                          {order.advance_submitted_at && (
                            <p className="mt-1 text-xs text-[#6B4232]">
                              Submitted: {formatDhakaDateTime(order.advance_submitted_at)}
                            </p>
                          )}
                        </div>

                        {isCancelWindowActive && (
                          <span className="rounded-full border border-[#B93622]/30 bg-white px-3 py-1 text-xs font-black text-[#9F1D20]">
                            Student cancel window: {formatTime(cancelSecs)}
                          </span>
                        )}
                      </div>

                      <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center">
                        {!isCancelWindowActive && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleStartPreparing(order)}
                            className="min-h-12 rounded-xl bg-[#B93622] px-6 py-3 text-sm font-black text-white shadow-sm transition hover:bg-[#9F1D20] disabled:opacity-50"
                          >
                            {busy ? "Processing..." : "START PREPARING"}
                          </button>
                        )}

                        <div className="flex flex-1 flex-col gap-2 sm:flex-row">
                          <input
                            type="text"
                            placeholder="Cancel reason (default: Wrong Transaction ID)"
                            value={cancelReason[order.order_id] ?? ""}
                            onChange={(e) =>
                              setCancelReason((prev) => ({
                                ...prev,
                                [order.order_id]: e.target.value,
                              }))
                            }
                            className="flex-1 rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm outline-none focus:border-[#B93622]"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCancelPending(order)}
                            className="min-h-12 rounded-xl border-2 border-[#9F1D20] bg-white px-5 py-2.5 text-sm font-black text-[#9F1D20] transition hover:bg-red-50 disabled:opacity-50"
                          >
                            CANCEL ORDER
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 5B. Ready Order with Remaining CASH Pending Collection */}
                  {isRemainingCashPending && (
                    <div className="mt-4 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-black uppercase tracking-wider text-amber-900">
                          Remaining Cash Awaiting Collection
                        </p>
                        <span className="rounded-full border border-[#9F1D20]/30 bg-red-50 px-2.5 py-0.5 text-[10px] font-black uppercase text-[#9F1D20]">
                          UNPAID
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-bold text-[#3A1F16]">
                        Student: {customerDisplay} &middot; Token:{" "}
                        <strong>{token}</strong> &middot; Cash Due: ৳
                        {remainingDue.toFixed(2)}
                      </p>
                      <p className="mt-1 text-xs text-amber-900">
                        Collect ৳{remainingDue.toFixed(2)} in cash first, then
                        click MARK COLLECTED to settle the payment and hand over
                        this order.
                      </p>
                    </div>
                  )}

                  {/* 5C. Ready Order with Remaining bKash Payment Submitted */}
                  {isRemainingSubmitted && (
                    <div className="mt-4 rounded-2xl border-2 border-[#B93622] bg-red-50 p-4">
                      <p className="text-xs font-black uppercase tracking-wider text-[#9F1D20]">
                        Remaining Payment Awaiting Confirmation — Check Your Phone
                      </p>
                      <p className="mt-1 text-sm font-bold text-[#3A1F16]">
                        Student: {customerDisplay} &middot; Token:{" "}
                        <strong>{token}</strong> &middot; Remaining: ৳
                        {remainingDue.toFixed(2)} (
                        {formatPaymentMethodLabel(order.remaining_payment_method)})
                      </p>
                      <p className="mt-1 break-all font-mono text-base font-black text-[#3A1F16]">
                        TrxID: {order.remaining_transaction_id || "—"}
                      </p>
                      {order.remaining_submitted_at && (
                        <p className="mt-1 text-xs text-[#6B4232]">
                          Submitted: {formatDhakaDateTime(order.remaining_submitted_at)}
                        </p>
                      )}

                      <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleConfirmRemaining(order)}
                          className="min-h-12 rounded-xl bg-[#B93622] px-6 py-3 text-sm font-black text-white shadow-sm transition hover:bg-[#9F1D20] disabled:opacity-50"
                        >
                          {busy ? "Confirming..." : "CONFIRM PAYMENT RECEIVED"}
                        </button>

                        <div className="flex flex-1 flex-col gap-2 sm:flex-row">
                          <input
                            type="text"
                            placeholder="Rejection reason (default: Wrong Transaction ID)"
                            value={rejectRemainingReason[order.order_id] ?? ""}
                            onChange={(e) =>
                              setRejectRemainingReason((prev) => ({
                                ...prev,
                                [order.order_id]: e.target.value,
                              }))
                            }
                            className="flex-1 rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm outline-none focus:border-[#B93622]"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRejectRemaining(order)}
                            className="min-h-12 rounded-xl border border-[#9F1D20] bg-white px-5 py-2.5 text-sm font-extrabold text-[#9F1D20] transition hover:bg-red-100 disabled:opacity-50"
                          >
                            REJECT PAYMENT
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Normal Lifecycle Actions */}
                  {!isPendingAdvance && (
                    <div className="mt-5 flex flex-wrap items-center gap-3">
                      {order.status === "confirmed" && !isCancelWindowActive && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleStartPreparing(order)}
                          className="min-h-11 rounded-xl bg-[#B93622] px-6 py-2.5 text-sm font-black text-white transition hover:bg-[#9F1D20] disabled:opacity-50"
                        >
                          {busy ? "Starting..." : "Start Preparing"}
                        </button>
                      )}
                      {order.status === "confirmed" && isCancelWindowActive && (
                        <span className="rounded-full border border-[#B93622]/30 bg-[#FFF3DC] px-3 py-1.5 text-xs font-black text-[#9F1D20]">
                          Student cancel window: {formatTime(cancelSecs)}
                        </span>
                      )}

                      {order.status === "preparing" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleMarkReady(order)}
                          className="min-h-11 rounded-xl bg-[#3A1F16] px-6 py-2.5 text-sm font-black text-white transition hover:bg-[#6B4232] disabled:opacity-50"
                        >
                          {busy ? "Updating..." : "Mark Ready & Announce"}
                        </button>
                      )}

                      {order.status === "ready" &&
                        !isRemainingSubmitted &&
                        !isRemainingCashPending &&
                        remainingDue > 0.01 && (
                          <p className="rounded-xl border border-[#F4B41A] bg-[#FFF3DC] px-4 py-2.5 text-xs font-extrabold text-[#3A1F16]">
                            Waiting for student remaining payment of ৳
                            {remainingDue.toFixed(2)} (Cash or bKash).
                          </p>
                        )}

                      {order.status === "ready" &&
                        (isFullyPaid || isRemainingCashPending) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCollectOrder(order)}
                            className="min-h-11 rounded-xl bg-[#B93622] px-6 py-2.5 text-sm font-black text-white transition hover:bg-[#9F1D20] disabled:opacity-50"
                          >
                            {busy ? "Collecting..." : "MARK COLLECTED"}
                          </button>
                        )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      <PrintOrderModal
        open={printOpen}
        mode={printMode}
        cafe={cafe}
        order={printOrder}
        onClose={handleClosePrintModal}
        onSwitchMode={(mode) => setPrintMode(mode)}
      />
    </main>
  );
}
