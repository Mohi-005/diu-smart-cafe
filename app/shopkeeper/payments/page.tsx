"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  type PendingVerificationPayment,
  formatDhakaDateTime,
  formatPaymentMethodLabel,
  getDisplayToken,
} from "@/lib/shopkeeper-types";

type RefundPayment = {
  payment_id: string;
  order_id: string;
  cafe_id: string;
  token_code: string;
  amount: number;
  payment_method: string;
  transaction_id: string | null;
};

const supabase = createClient();

export default function ShopkeeperPaymentsPage() {
  const [verifications, setVerifications] = useState<
    PendingVerificationPayment[]
  >([]);
  const [loadingVerifications, setLoadingVerifications] = useState(true);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<Record<string, string>>({});

  const [refunds, setRefunds] = useState<RefundPayment[]>([]);
  const [loading, setLoading] = useState(true);
  const [processingId, setProcessingId] = useState<string | null>(null);

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [refundSecret, setRefundSecret] = useState<Record<string, string>>({});
  const [refundMethod, setRefundMethod] = useState<Record<string, string>>({});
  const [refundTransactionId, setRefundTransactionId] = useState<
    Record<string, string>
  >({});

  async function loadVerifications() {
    setLoadingVerifications(true);
    try {
      const res = await fetch("/api/shopkeeper/orders", {
        method: "GET",
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.error || "Unable to load pending payment verifications.");
        setVerifications([]);
      } else {
        setVerifications(
          Array.isArray(json?.pendingVerifications)
            ? (json.pendingVerifications as PendingVerificationPayment[])
            : []
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load pending payment verifications."
      );
      setVerifications([]);
    } finally {
      setLoadingVerifications(false);
    }
  }

  async function loadRefunds() {
    setLoading(true);

    const { data, error: refundError } = await supabase.rpc(
      "get_pending_refund_payments_v2"
    );

    if (refundError) {
      setError(refundError.message);
      setRefunds([]);
    } else {
      setRefunds(Array.isArray(data) ? (data as RefundPayment[]) : []);
    }

    setLoading(false);
  }

  async function refreshAll() {
    setError("");
    await Promise.all([loadVerifications(), loadRefunds()]);
  }

  async function approveVerification(payment: PendingVerificationPayment) {
    const token = getDisplayToken(payment);
    const confirmed = window.confirm(
      `Approve payment of ৳${payment.amount.toFixed(2)} (${formatPaymentMethodLabel(payment.payment_method)}) for Token ${token}?`
    );
    if (!confirmed) return;

    setVerifyingId(payment.payment_id);
    setError("");
    setMessage("");

    try {
      const res = await fetch("/api/shopkeeper/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify",
          paymentId: payment.payment_id,
        }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok) {
        setError(json?.error || "Unable to approve payment.");
      } else {
        const slotAdjusted = json?.result?.slot_adjusted === true;
        const newReady = json?.result?.estimated_ready_at as string | undefined;
        setMessage(
          slotAdjusted && newReady
            ? `Token ${token} approved & confirmed. Note: original fixed pickup slot was full, so estimated ready time was adjusted to ${formatDhakaDateTime(newReady)} to protect earlier confirmed bookings.`
            : `Token ${token} payment approved and order is now confirmed.`
        );
        await refreshAll();
      }
    } finally {
      setVerifyingId(null);
    }
  }

  async function rejectVerification(payment: PendingVerificationPayment) {
    const token = getDisplayToken(payment);
    const reason = rejectReason[payment.payment_id]?.trim() || "";

    if (!reason) {
      setError(`Please enter a rejection reason for Token ${token}.`);
      return;
    }

    const confirmed = window.confirm(
      `Reject submitted payment for Token ${token}? Reason: "${reason}"`
    );
    if (!confirmed) return;

    setVerifyingId(payment.payment_id);
    setError("");
    setMessage("");

    try {
      const res = await fetch("/api/shopkeeper/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reject",
          paymentId: payment.payment_id,
          reason,
        }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok) {
        setError(json?.error || "Unable to reject payment.");
      } else {
        setMessage(
          `Token ${token} payment rejected. Order stays payment_pending so the student can resubmit or cancel.`
        );
        setRejectReason((prev) => {
          const next = { ...prev };
          delete next[payment.payment_id];
          return next;
        });
        await refreshAll();
      }
    } finally {
      setVerifyingId(null);
    }
  }

  async function processRefund(refund: RefundPayment) {
    const originalTransactionId = refund.transaction_id?.trim() || "";
    const secret = refundSecret[refund.payment_id]?.trim().toUpperCase() || "";
    const method = refundMethod[refund.payment_id] || "";
    const newRefundTransactionId =
      refundTransactionId[refund.payment_id]?.trim() || "";

    if (!originalTransactionId) {
      setError("Original payment transaction ID পাওয়া যায়নি।");
      return;
    }

    if (!secret) {
      setError("Student-এর 6-character refund secret code দিন।");
      return;
    }

    if (!method) {
      setError("Refund method select করুন।");
      return;
    }

    if (method === "bkash" && !newRefundTransactionId) {
      setError("bKash refund হলে নতুন refund TrxID দিতে হবে।");
      return;
    }

    if (method === "cash" && newRefundTransactionId) {
      setError("Cash refund-এর ক্ষেত্রে নতুন refund TrxID দেওয়া যাবে না।");
      return;
    }

    const confirmed = window.confirm(
      `Token ${refund.token_code}-এর ৳${Number(refund.amount).toFixed(2)} refund process করবেন?`
    );

    if (!confirmed) {
      return;
    }

    setProcessingId(refund.payment_id);
    setError("");
    setMessage("");

    const { error: rpcError } = await supabase.rpc(
      "process_refund_advance_payment",
      {
        p_payment_id: refund.payment_id,
        p_original_transaction_id: originalTransactionId,
        p_refund_code: secret,
        p_refund_method: method,
        p_refund_transaction_id: newRefundTransactionId || null,
      }
    );

    if (rpcError) {
      setError(rpcError.message);
    } else {
      const { error: emailError } = await supabase.functions.invoke(
        "send-refund-email",
        { body: { payment_id: refund.payment_id } }
      );

      setMessage(
        emailError
          ? `Token ${refund.token_code}-এর refund recorded হয়েছে। Email notification পাঠানো যায়নি; আবার চেষ্টা করুন।`
          : `Token ${refund.token_code}-এর refund successfully recorded এবং student-কে email পাঠানো হয়েছে।`
      );

      setRefundSecret((prev) => {
        const next = { ...prev };
        delete next[refund.payment_id];
        return next;
      });
      setRefundMethod((prev) => {
        const next = { ...prev };
        delete next[refund.payment_id];
        return next;
      });
      setRefundTransactionId((prev) => {
        const next = { ...prev };
        delete next[refund.payment_id];
        return next;
      });

      await loadRefunds();
    }

    setProcessingId(null);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadVerifications();
      void loadRefunds();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <main className="min-h-screen bg-slate-50 px-5 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col justify-between gap-5 md:flex-row md:items-end">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wider text-emerald-600">
              SHOPKEEPER
            </p>

            <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-950">
              Payment Verification & Refunds
            </h1>

            <p className="mt-2 text-slate-600">
              Manually verify submitted bKash/Nagad/Cash advance payments before
              orders become confirmed, and process verified student refunds.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={refreshAll}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Refresh
            </button>

            <Link
              href="/shopkeeper/orders"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Order Queue
            </Link>

            <Link
              href="/shopkeeper"
              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700"
            >
              Dashboard
            </Link>
          </div>
        </div>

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

        {/* 1. Pending Payment Verification Queue */}
        <section className="mb-12">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-sm font-bold uppercase tracking-wider text-blue-700">
                Pending Payment Verification Queue
              </p>
              <h2 className="mt-1 text-2xl font-black text-slate-950">
                Submitted Payments ({verifications.length})
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Manual TrxIDs are NOT gateway-verified. Confirm receipt in your
                actual bKash/Nagad/cash register before approving.
              </p>
            </div>
          </div>

          {loadingVerifications ? (
            <div className="rounded-2xl bg-white p-8 text-center shadow-sm">
              Loading submitted payments...
            </div>
          ) : verifications.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
              <h3 className="text-lg font-bold text-slate-900">
                No pending payment verifications
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                All submitted payments for your cafe have been processed.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {verifications.map((payment) => {
                const busy = verifyingId === payment.payment_id;
                const token = getDisplayToken(payment);

                return (
                  <article
                    key={payment.payment_id}
                    className="rounded-2xl border border-blue-200 bg-white p-6 shadow-sm"
                  >
                    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
                      <div>
                        <p className="text-xs font-semibold text-slate-500">
                          Order Token
                        </p>
                        <p className="mt-1 text-2xl font-black text-slate-950">
                          {token}
                        </p>
                        <p className="mt-0.5 text-[11px] font-bold uppercase text-blue-700">
                          {payment.order_type === "instant"
                            ? "INSTANT (100%)"
                            : "PRE-ORDER (50%)"}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs font-semibold text-slate-500">
                          Amount
                        </p>
                        <p className="mt-1 text-xl font-black text-emerald-700">
                          ৳{payment.amount.toFixed(2)}
                        </p>
                        {payment.cashout_fee_amount > 0 && (
                          <p className="text-[11px] text-slate-500">
                            Charged: ৳{payment.charged_amount.toFixed(2)} (incl.
                            fee ৳{payment.cashout_fee_amount.toFixed(2)})
                          </p>
                        )}
                      </div>

                      <div>
                        <p className="text-xs font-semibold text-slate-500">
                          Method
                        </p>
                        <p className="mt-1 text-sm font-bold text-slate-900">
                          {formatPaymentMethodLabel(payment.payment_method)}
                        </p>
                        {payment.submitted_at && (
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDhakaDateTime(payment.submitted_at)}
                          </p>
                        )}
                      </div>

                      <div className="lg:col-span-2">
                        <p className="text-xs font-semibold text-slate-500">
                          Submitted TrxID
                        </p>
                        <p className="mt-1 break-all rounded-lg bg-slate-100 px-3 py-1.5 font-mono text-sm font-bold text-slate-950">
                          {payment.transaction_id || "— (Cash / no TrxID)"}
                        </p>
                      </div>
                    </div>

                    {/* Items */}
                    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Order Items & Customer
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {payment.items.map((item, idx) => (
                          <span
                            key={`${item.menu_item_id}-${idx}`}
                            className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-bold text-slate-800"
                          >
                            {item.name} × {item.quantity}
                          </span>
                        ))}
                      </div>
                      <p className="mt-2 text-xs text-slate-600">
                        Customer: {payment.customer_name || "Walk-in / N/A"}
                        {payment.customer_phone
                          ? ` · ${payment.customer_phone}`
                          : ""}
                        {payment.pickup_at
                          ? ` · Requested Pickup: ${formatDhakaDateTime(payment.pickup_at)}`
                          : ""}
                      </p>
                    </div>

                    {/* Actions */}
                    <div className="mt-5 flex flex-col gap-3 md:flex-row md:items-center">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => approveVerification(payment)}
                        className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {busy ? "Processing..." : "Approve Payment"}
                      </button>

                      <div className="flex flex-1 flex-col gap-2 sm:flex-row">
                        <input
                          type="text"
                          placeholder="Rejection reason (e.g. TrxID not received)"
                          value={rejectReason[payment.payment_id] || ""}
                          onChange={(e) =>
                            setRejectReason((prev) => ({
                              ...prev,
                              [payment.payment_id]: e.target.value,
                            }))
                          }
                          className="flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-red-400"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => rejectVerification(payment)}
                          className="rounded-xl border border-red-300 bg-red-50 px-5 py-2.5 text-sm font-bold text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. Existing Secure Refund Queue (preserved) */}
        <section>
          <div className="mb-5">
            <p className="text-sm font-bold uppercase tracking-wider text-orange-600">
              Secure Refund Queue
            </p>

            <h2 className="mt-2 text-2xl font-black text-slate-950">
              Open Refund Requests
            </h2>

            <p className="mt-2 text-sm leading-6 text-slate-500">
              Original TrxID এবং student-এর refund secret code verify না হলে
              refund process হবে না।
            </p>
          </div>

          {loading ? (
            <div className="rounded-2xl bg-white p-8 text-center shadow-sm">
              Loading refunds...
            </div>
          ) : refunds.length === 0 ? (
            <div className="rounded-2xl bg-white p-10 text-center shadow-sm">
              <h3 className="text-xl font-bold text-slate-900">
                No pending refunds
              </h3>

              <p className="mt-2 text-slate-500">
                এখন কোনো refund pending নেই।
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {refunds.map((refund) => {
                const method = refundMethod[refund.payment_id] || "";

                return (
                  <article
                    key={refund.payment_id}
                    className="rounded-2xl border border-orange-200 bg-white p-6 shadow-sm"
                  >
                    <div className="grid gap-5 md:grid-cols-2">
                      <div>
                        <p className="text-sm text-slate-500">Order Token</p>
                        <p className="mt-1 text-2xl font-black text-slate-950">
                          {refund.token_code}
                        </p>
                      </div>

                      <div>
                        <p className="text-sm text-slate-500">Refund Amount</p>
                        <p className="mt-1 text-2xl font-black text-orange-600">
                          ৳{Number(refund.amount).toFixed(2)}
                        </p>
                      </div>

                      <div>
                        <p className="text-sm text-slate-500">
                          Original Method
                        </p>
                        <p className="mt-1 font-bold uppercase text-slate-900">
                          {refund.payment_method}
                        </p>
                      </div>

                      <div>
                        <p className="text-sm text-slate-500">
                          Original TrxID
                        </p>
                        <p className="mt-1 break-all font-mono text-sm font-bold text-slate-900">
                          {refund.transaction_id || "Unavailable"}
                        </p>
                      </div>
                    </div>

                    <div className="mt-6 grid gap-4 border-t border-slate-100 pt-5 md:grid-cols-3">
                      <input
                        type="text"
                        placeholder="6-char refund secret"
                        value={refundSecret[refund.payment_id] || ""}
                        onChange={(e) =>
                          setRefundSecret((prev) => ({
                            ...prev,
                            [refund.payment_id]: e.target.value,
                          }))
                        }
                        className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm uppercase"
                      />

                      <select
                        value={method}
                        onChange={(e) =>
                          setRefundMethod((prev) => ({
                            ...prev,
                            [refund.payment_id]: e.target.value,
                          }))
                        }
                        className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm"
                      >
                        <option value="">Select refund method</option>
                        <option value="bkash">bKash</option>
                        <option value="cash">Cash</option>
                      </select>

                      <input
                        type="text"
                        placeholder="New refund TrxID (if bKash)"
                        disabled={method !== "bkash"}
                        value={refundTransactionId[refund.payment_id] || ""}
                        onChange={(e) =>
                          setRefundTransactionId((prev) => ({
                            ...prev,
                            [refund.payment_id]: e.target.value,
                          }))
                        }
                        className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm disabled:bg-slate-100"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={processingId === refund.payment_id}
                      onClick={() => processRefund(refund)}
                      className="mt-5 rounded-xl bg-orange-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-orange-700 disabled:opacity-60"
                    >
                      {processingId === refund.payment_id
                        ? "Processing refund..."
                        : "Process Verified Refund"}
                    </button>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
