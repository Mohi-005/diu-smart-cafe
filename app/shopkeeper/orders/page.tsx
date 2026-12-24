"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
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

const supabase = createClient();

function formatTime(seconds: number) {
  const safe = Math.max(seconds, 0);
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatPaymentStatus(status?: string | null) {
  if (!status) return "Not available";
  if (status === "paid") return "Paid";
  if (status === "submitted") return "Submitted (Pending Verification)";
  if (status === "refund_pending") return "Refund Pending";
  if (status === "refunded") return "Refunded";
  if (status === "unpaid") return "Unpaid";
  if (status === "failed") return "Failed / Rejected";
  return status;
}

export default function ShopkeeperOrdersPage() {
  const [cafe, setCafe] = useState<CafePrintInfo>({
    id: "",
    name: "DIU Smart Cafe",
    logo_url: null,
    phone_number: null,
  });
  const [orders, setOrders] = useState<ShopkeeperQueueOrder[]>([]);
  const [pendingVerificationCount, setPendingVerificationCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [voiceMuted, setVoiceMuted] = useState(false);

  const [paymentMethod, setPaymentMethod] = useState<Record<string, string>>({});
  const [transactionId, setTransactionId] = useState<Record<string, string>>({});
  const [workingId, setWorkingId] = useState<string | null>(null);

  const [printOrder, setPrintOrder] = useState<ShopkeeperQueueOrder | null>(null);
  const [printMode, setPrintMode] = useState<PrintMode>("token");
  const [printOpen, setPrintOpen] = useState(false);

  const initialLoadRef = useRef(true);

  const loadOrders = useCallback(async (showLoading = false) => {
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

      if (json?.cafe) {
        setCafe(json.cafe as CafePrintInfo);
      }

      const incoming = sortOrdersBySchedule(
        (Array.isArray(json?.orders) ? json.orders : []) as ShopkeeperQueueOrder[]
      );

      // Voice deduplication: never replay already-ready orders on initial page load/refresh
      const readyIds = incoming
        .filter((o) => o.status === "ready")
        .map((o) => o.order_id);

      if (initialLoadRef.current) {
        shopkeeperVoiceQueue.markSeenSilent(readyIds);
        initialLoadRef.current = false;
      }

      setOrders(incoming);
      setPendingVerificationCount(
        Array.isArray(json?.pendingVerifications)
          ? json.pendingVerifications.length
          : 0
      );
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
  }, []);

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

    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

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
        order.token_code?.toLowerCase().includes(query) ||
        order.order_id?.toLowerCase().includes(query) ||
        order.advance_transaction_id?.toLowerCase().includes(query) ||
        order.student_name?.toLowerCase().includes(query) ||
        order.customer_name?.toLowerCase().includes(query) ||
        order.student_phone?.toLowerCase().includes(query) ||
        order.customer_phone?.toLowerCase().includes(query) ||
        order.remaining_transaction_id?.toLowerCase().includes(query) ||
        order.items.some((i) => i.name.toLowerCase().includes(query))
      );
    });
  }, [orders, search]);

  function isInstantOrCounter(order: ShopkeeperQueueOrder) {
    const info = getOrderChannelInfo(order);
    return info.channel === "instant" || info.channel === "counter";
  }

  function cancellationSeconds(order: ShopkeeperQueueOrder) {
    if (isInstantOrCounter(order) || order.status === "cancelled") return 0;
    if (!order.cancellation_deadline_at) return 0;
    const deadline = new Date(order.cancellation_deadline_at).getTime();
    return Math.max(Math.ceil((deadline - now) / 1000), 0);
  }

  function canPrepare(order: ShopkeeperQueueOrder) {
    if (order.status !== "confirmed") return false;
    if (isInstantOrCounter(order)) return true;
    return Boolean(
      order.cancellation_deadline_at && cancellationSeconds(order) === 0
    );
  }

  async function startPreparing(order: ShopkeeperQueueOrder) {
    if (!canPrepare(order)) {
      setError("This order is not eligible to start preparing yet.");
      return;
    }

    const token = getDisplayToken(order);
    const confirmed = window.confirm(
      `Start preparing Token ${token}?`
    );
    if (!confirmed) return;

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    const { error: rpcError } = await supabase.rpc("prepare_instant_order", {
      p_order_id: order.order_id,
    });

    if (rpcError) {
      setError(rpcError.message);
    } else {
      setMessage(`Token ${token} is now preparing.`);
      await loadOrders(false);
    }

    setWorkingId(null);
  }

  async function markReady(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    const { error: rpcError } = await supabase.rpc(
      "update_shopkeeper_order_status",
      {
        p_order_id: order.order_id,
        p_new_status: "ready",
      }
    );

    if (rpcError) {
      setError(rpcError.message);
    } else {
      // Announce ONCE on Shopkeeper computer ONLY via queued SpeechSynthesis
      shopkeeperVoiceQueue.announceTokenReady(order.order_id, token);
      setMessage(`Token ${token} marked ready.`);
      await loadOrders(false);
    }

    setWorkingId(null);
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

  async function payRemaining(order: ShopkeeperQueueOrder) {
    const method = paymentMethod[order.order_id];
    const txId = transactionId[order.order_id]?.trim() || null;

    if (!method) {
      setError("Please select a remaining payment method.");
      return;
    }

    if ((method === "bkash" || method === "nagad") && !txId) {
      setError("Transaction ID is required for bKash or Nagad.");
      return;
    }

    const token = getDisplayToken(order);
    const confirmed = window.confirm(
      `Record ৳${Number(order.remaining_due).toFixed(2)} remaining payment for Token ${token}?`
    );
    if (!confirmed) return;

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    const { error: rpcError } = await supabase.rpc(
      "mark_remaining_payment_paid",
      {
        p_order_id: order.order_id,
        p_payment_method: method,
        p_transaction_id: txId,
      }
    );

    if (rpcError) {
      setError(rpcError.message);
    } else {
      setMessage(`Token ${token} remaining payment recorded.`);
      setPaymentMethod((prev) => ({ ...prev, [order.order_id]: "" }));
      setTransactionId((prev) => ({ ...prev, [order.order_id]: "" }));
      await loadOrders(false);
    }

    setWorkingId(null);
  }

  async function collectOrder(order: ShopkeeperQueueOrder) {
    const token = getDisplayToken(order);
    const confirmed = window.confirm(
      `Mark Token ${token} as collected?`
    );
    if (!confirmed) return;

    setWorkingId(order.order_id);
    setError("");
    setMessage("");

    const { error: rpcError } = await supabase.rpc("collect_order", {
      p_order_id: order.order_id,
    });

    if (rpcError) {
      setError(rpcError.message);
    } else {
      setMessage(`Token ${token} collected.`);
      await loadOrders(false);
    }

    setWorkingId(null);
  }

  const confirmedCount = orders.filter((o) => o.status === "confirmed").length;
  const preparingCount = orders.filter((o) => o.status === "preparing").length;
  const readyCount = orders.filter((o) => o.status === "ready").length;

  return (
    <main className="min-h-screen bg-slate-50 px-5 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wider text-emerald-600">
              SHOPKEEPER · {cafe.name}
            </p>
            <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-950">
              Order Queue & Scheduling
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              Fixed pickup commitments are prioritized first, followed by
              flexible orders in their assigned feasible slots.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              href="/shopkeeper/counter"
              className="rounded-xl bg-purple-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-purple-800"
            >
              + Take New Order
            </Link>

            <Link
              href="/shopkeeper/payments"
              className="rounded-xl border border-blue-300 bg-blue-50 px-4 py-2.5 text-sm font-bold text-blue-800 transition hover:bg-blue-100"
            >
              Verify Payments ({pendingVerificationCount})
            </Link>

            <button
              type="button"
              onClick={toggleVoiceMute}
              className={`rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
                voiceMuted
                  ? "border-red-300 bg-red-50 text-red-700"
                  : "border-emerald-300 bg-emerald-50 text-emerald-800"
              }`}
            >
              {voiceMuted ? "Voice Muted" : "Voice On"}
            </button>

            <button
              type="button"
              onClick={() => loadOrders(true)}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Refresh
            </button>

            <Link
              href="/shopkeeper/orders/history"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              History
            </Link>

            <Link
              href="/shopkeeper"
              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              Dashboard
            </Link>
          </div>
        </div>

        {/* Stats */}
        <section className="mb-6 grid gap-4 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-sm text-slate-500">Confirmed</p>
            <p className="mt-2 text-3xl font-black text-blue-600">
              {confirmedCount}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-sm text-slate-500">Preparing</p>
            <p className="mt-2 text-3xl font-black text-indigo-600">
              {preparingCount}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-sm text-slate-500">Ready</p>
            <p className="mt-2 text-3xl font-black text-emerald-600">
              {readyCount}
            </p>
          </div>
          <Link
            href="/shopkeeper/payments"
            className="rounded-2xl border border-blue-200 bg-blue-50 p-5 shadow-sm transition hover:border-blue-400"
          >
            <p className="text-sm font-semibold text-blue-700">
              Pending Verification
            </p>
            <p className="mt-2 text-3xl font-black text-blue-900">
              {pendingVerificationCount}
            </p>
          </Link>
        </section>

        {/* Search */}
        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 md:flex-row md:items-end">
            <div className="w-full">
              <label
                htmlFor="orderSearch"
                className="mb-2 block text-sm font-bold text-slate-700"
              >
                Search Order / Customer / Item
              </label>
              <input
                id="orderSearch"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Token, food name, customer name, phone or TrxID"
                className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-emerald-500"
              />
            </div>
            {search.trim() && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Clear
              </button>
            )}
          </div>
        </section>

        {message && (
          <div className="mb-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">
            {message}
          </div>
        )}

        {error && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="rounded-2xl bg-white p-8 text-center shadow-sm">
            Loading orders...
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="rounded-2xl bg-white p-10 text-center shadow-sm">
            <h2 className="text-xl font-bold">No active orders in queue</h2>
            <p className="mt-2 text-sm text-slate-500">
              Confirmed, preparing, and ready orders will appear here ordered by
              pickup commitment and feasible kitchen slot.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {filteredOrders.map((order) => {
              const token = getDisplayToken(order);
              const channelInfo = getOrderChannelInfo(order);
              const isFixed =
                order.pickup_mode === "fixed" && Boolean(order.pickup_at);
              const nextDayPreorder = isNextDayOrFuturePickup(
                order.token_issue_date,
                order.created_at,
                order.pickup_at
              );
              const instantLike = isInstantOrCounter(order);
              const remainingSeconds = cancellationSeconds(order);
              const preparationAllowed = canPrepare(order);
              const customerDisplay =
                order.student_name ||
                order.customer_name ||
                (order.order_source === "shopkeeper_counter"
                  ? "Walk-in Customer"
                  : "Not available");
              const phoneDisplay =
                order.student_phone || order.customer_phone || "Not available";

              return (
                <article
                  key={order.order_id}
                  className={`rounded-2xl border bg-white p-6 shadow-sm ${
                    isFixed ? "border-amber-300" : "border-slate-200"
                  }`}
                >
                  {/* Top Badges & Print Buttons */}
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-3 py-1 text-xs font-extrabold uppercase tracking-wider ${channelInfo.badgeClass}`}
                      >
                        {channelInfo.label}
                      </span>

                      {isFixed ? (
                        <span className="rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-extrabold text-red-700">
                          FIXED PICKUP PRIORITY
                        </span>
                      ) : (
                        <span className="rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">
                          Flexible Slot
                        </span>
                      )}

                      {nextDayPreorder && (
                        <span className="rounded-full border border-amber-300 bg-amber-100 px-3 py-1 text-xs font-extrabold text-amber-900">
                          Next-Day Pre-order
                        </span>
                      )}

                      {order.slot_adjusted && (
                        <span className="rounded-full border border-orange-300 bg-orange-50 px-3 py-1 text-xs font-bold text-orange-800">
                          Slot Adjusted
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
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Print Token Slip
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPrintOrder(order);
                          setPrintMode("receipt");
                          setPrintOpen(true);
                        }}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Print Receipt
                      </button>
                      {order.status === "ready" && (
                        <button
                          type="button"
                          onClick={() => handleReannounce(order)}
                          className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                        >
                          Re-announce
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Core Summary Grid */}
                  <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
                    <div>
                      <p className="text-xs text-slate-500">Token</p>
                      <p className="mt-1 text-2xl font-black tracking-wide">
                        {token}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Status</p>
                      <p className="mt-1 font-extrabold uppercase text-emerald-700">
                        {order.status}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Pickup Time</p>
                      <p className="mt-1 text-xs font-bold text-slate-900">
                        {order.pickup_at
                          ? formatDhakaDateTime(order.pickup_at)
                          : "Flexible (ASAP)"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Est. Ready</p>
                      <p className="mt-1 text-xs font-bold text-slate-900">
                        {order.estimated_ready_at
                          ? formatDhakaDateTime(order.estimated_ready_at)
                          : "—"}
                      </p>
                      {order.estimated_prep_minutes && (
                        <p className="text-[11px] text-slate-500">
                          Prep: {order.estimated_prep_minutes} min
                        </p>
                      )}
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Total / Paid</p>
                      <p className="mt-1 text-sm font-black">
                        ৳{Number(order.total_amount).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-semibold text-emerald-700">
                        Paid: ৳{Number(order.advance_paid).toFixed(2)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Remaining</p>
                      <p className="mt-1 text-sm font-black text-orange-600">
                        ৳{Number(order.remaining_due).toFixed(2)}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatPaymentStatus(order.advance_payment_status)}
                      </p>
                    </div>
                  </div>

                  {/* Items & Quantities */}
                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Items & Quantities
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {order.items.length === 0 ? (
                        <span className="text-xs text-slate-500">
                          No item details available.
                        </span>
                      ) : (
                        order.items.map((item, idx) => (
                          <span
                            key={`${item.menu_item_id}-${idx}`}
                            className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-bold text-slate-800"
                          >
                            {item.name} × {item.quantity}
                          </span>
                        ))
                      )}
                    </div>
                    <p className="mt-3 text-xs text-slate-600">
                      Customer: <strong>{customerDisplay}</strong> · Phone:{" "}
                      <strong>{phoneDisplay}</strong>
                      {order.advance_payment_method
                        ? ` · Method: ${formatPaymentMethodLabel(order.advance_payment_method)}`
                        : ""}
                      {order.advance_transaction_id
                        ? ` · TrxID: ${order.advance_transaction_id}`
                        : ""}
                    </p>
                  </div>

                  {/* Pre-order cancellation lock warning */}
                  {!instantLike &&
                    order.status === "confirmed" &&
                    remainingSeconds > 0 && (
                      <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                        <strong>5-minute cancellation window active:</strong>{" "}
                        {formatTime(remainingSeconds)} remaining before
                        preparation can start.
                      </div>
                    )}

                  {/* Actions */}
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    {order.status === "confirmed" && (
                      <button
                        type="button"
                        onClick={() => startPreparing(order)}
                        disabled={
                          workingId === order.order_id || !preparationAllowed
                        }
                        className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {!preparationAllowed && !instantLike
                          ? `Wait (${formatTime(remainingSeconds)})`
                          : "Start Preparing"}
                      </button>
                    )}

                    {order.status === "preparing" && (
                      <button
                        type="button"
                        onClick={() => markReady(order)}
                        disabled={workingId === order.order_id}
                        className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
                      >
                        Mark Ready & Announce
                      </button>
                    )}

                    {order.status === "ready" &&
                      Number(order.remaining_due) > 0 && (
                        <div className="flex w-full flex-col gap-3 rounded-2xl bg-slate-50 p-4 md:flex-row md:items-center">
                          <select
                            value={paymentMethod[order.order_id] || ""}
                            onChange={(e) =>
                              setPaymentMethod((prev) => ({
                                ...prev,
                                [order.order_id]: e.target.value,
                              }))
                            }
                            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm"
                          >
                            <option value="">Select payment method</option>
                            <option value="cash">Cash</option>
                            <option value="bkash">bKash</option>
                            <option value="nagad">Nagad</option>
                          </select>

                          <input
                            type="text"
                            placeholder="Transaction ID (bKash/Nagad)"
                            value={transactionId[order.order_id] || ""}
                            onChange={(e) =>
                              setTransactionId((prev) => ({
                                ...prev,
                                [order.order_id]: e.target.value,
                              }))
                            }
                            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm"
                          />

                          <button
                            type="button"
                            onClick={() => payRemaining(order)}
                            disabled={workingId === order.order_id}
                            className="rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-orange-700 disabled:opacity-60"
                          >
                            Mark Remaining Paid
                          </button>
                        </div>
                      )}

                    {order.status === "ready" &&
                      Number(order.remaining_due) === 0 && (
                        <button
                          type="button"
                          onClick={() => collectOrder(order)}
                          disabled={workingId === order.order_id}
                          className="rounded-xl bg-purple-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-purple-700 disabled:opacity-60"
                        >
                          Mark Collected
                        </button>
                      )}
                  </div>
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
        onClose={() => setPrintOpen(false)}
        onSwitchMode={(mode) => setPrintMode(mode)}
      />
    </main>
  );
}
