"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { isMissingSchemaError } from "@/lib/categories";
import {
  type RefundReviewClaim,
  formatDhakaDateTime,
  formatPaymentMethodLabel,
  getDisplayToken,
} from "@/lib/shopkeeper-types";

type RefundPayment = {
  payment_id: string;
  order_id: string;
  cafe_id: string;
  token_code: string;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  amount: number;
  payment_method: string;
  transaction_id: string | null;
};

type OrderTokenMeta = {
  id: string;
  token_code: string | null;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
};

const supabase = createClient();

export default function ShopkeeperRefundManagementPage() {
  const [claims, setClaims] = useState<RefundReviewClaim[]>([]);
  const [loadingClaims, setLoadingClaims] = useState(true);
  const [claimNote, setClaimNote] = useState<Record<string, string>>({});
  const [resolvingId, setResolvingId] = useState<string | null>(null);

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

  const loadClaims = useCallback(async () => {
    setLoadingClaims(true);
    try {
      const res = await fetch("/api/shopkeeper/refund-claims", {
        method: "GET",
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.error || "Unable to load cancelled payment claims.");
        setClaims([]);
      } else {
        const list = Array.isArray(json?.claims)
          ? (json.claims as RefundReviewClaim[])
          : [];
        setClaims(list.filter((c) => c.claim_type === "unverified_claim"));
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load cancelled payment claims."
      );
      setClaims([]);
    } finally {
      setLoadingClaims(false);
    }
  }, []);

  const loadRefunds = useCallback(async () => {
    setLoading(true);
    const { data, error: refundError } = await supabase.rpc(
      "get_pending_refund_payments_v2"
    );

    if (refundError) {
      setError(refundError.message);
      setRefunds([]);
      setLoading(false);
      return;
    }

    const rows = Array.isArray(data) ? (data as RefundPayment[]) : [];
    const orderIds = Array.from(
      new Set(rows.map((r) => r.order_id).filter(Boolean))
    );

    const tokenMap = new Map<string, OrderTokenMeta>();
    if (orderIds.length > 0) {
      const primaryTokenRes = await supabase
        .from("orders")
        .select(
          "id, token_code, display_token_code, token_prefix_snapshot, token_sequence"
        )
        .in("id", orderIds);

      let tokenRows: OrderTokenMeta[] = [];
      if (!primaryTokenRes.error && Array.isArray(primaryTokenRes.data)) {
        tokenRows = primaryTokenRes.data as OrderTokenMeta[];
      } else if (primaryTokenRes.error && isMissingSchemaError(primaryTokenRes.error)) {
        const fallbackTokenRes = await supabase
          .from("orders")
          .select("id, token_code")
          .in("id", orderIds);
        if (!fallbackTokenRes.error && Array.isArray(fallbackTokenRes.data)) {
          tokenRows = fallbackTokenRes.data as OrderTokenMeta[];
        }
      }

      for (const row of tokenRows) {
        tokenMap.set(row.id, row);
      }
    }

    setRefunds(
      rows.map((row) => {
        const meta = tokenMap.get(row.order_id);
        return {
          ...row,
          display_token_code:
            row.display_token_code ?? meta?.display_token_code ?? null,
          token_prefix_snapshot:
            row.token_prefix_snapshot ?? meta?.token_prefix_snapshot ?? null,
          token_sequence: row.token_sequence ?? meta?.token_sequence ?? null,
          token_code: meta?.token_code ?? row.token_code,
        };
      })
    );
    setLoading(false);
  }, []);

  async function refreshAll() {
    setError("");
    await Promise.all([loadClaims(), loadRefunds()]);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadClaims();
      void loadRefunds();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadClaims, loadRefunds]);

  async function resolveClaim(claim: RefundReviewClaim, moneyReceived: boolean) {
    const token = getDisplayToken(claim);
    const confirmMsg = moneyReceived
      ? `Confirm that ৳${Number(claim.amount).toFixed(2)} (TrxID: ${claim.transaction_id || "N/A"}) ACTUALLY arrived in your phone/account for Token ${token}? This will move it into the Refund Pending queue.`
      : `Confirm that NO payment arrived for Token ${token}? This will close the claim with NO refund.`;

    if (!window.confirm(confirmMsg)) return;

    setResolvingId(claim.payment_id);
    setError("");
    setMessage("");

    try {
      const res = await fetch("/api/shopkeeper/refund-claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentId: claim.payment_id,
          moneyReceived,
          note: claimNote[claim.payment_id]?.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok) {
        setError(json?.error || "Unable to resolve payment claim.");
      } else {
        setMessage(
          moneyReceived
            ? `Token ${token} payment claim moved to Refund Pending. Process the refund securely below.`
            : `Token ${token} claim closed as No Payment Received.`
        );
        setClaimNote((prev) => {
          const next = { ...prev };
          delete next[claim.payment_id];
          return next;
        });
        await refreshAll();
      }
    } finally {
      setResolvingId(null);
    }
  }

  async function processRefund(refund: RefundPayment) {
    const displayToken = getDisplayToken(refund);
    const originalTransactionId = refund.transaction_id?.trim() || "";
    const secret = refundSecret[refund.payment_id]?.trim().toUpperCase() || "";
    const method = refundMethod[refund.payment_id] || "";
    const newRefundTransactionId =
      refundTransactionId[refund.payment_id]?.trim() || "";

    if (!originalTransactionId) {
      setError("Original payment transaction ID is unavailable.");
      return;
    }
    if (!secret) {
      setError("Please enter the student's 6-character refund secret code.");
      return;
    }
    if (!method) {
      setError("Please select a refund method.");
      return;
    }
    if (method === "bkash" && !newRefundTransactionId) {
      setError("A new bKash refund Transaction ID is required.");
      return;
    }
    if (method === "cash" && newRefundTransactionId) {
      setError("Cash refunds must not include a refund Transaction ID.");
      return;
    }

    if (
      !window.confirm(
        `Process verified refund of ৳${Number(refund.amount).toFixed(2)} for Token ${displayToken}?`
      )
    ) {
      return;
    }

    setProcessingId(refund.payment_id);
    setError("");
    setMessage("");

    try {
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
            ? `Token ${displayToken} refund recorded. Email notification could not be sent; please retry if needed.`
            : `Token ${displayToken} refund recorded and student notified by email.`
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

        await refreshAll();
      }
    } finally {
      setProcessingId(null);
    }
  }

  return (
    <main className="min-h-screen bg-[#FFF8ED] px-5 py-10 text-[#3A1F16]">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col justify-between gap-5 md:flex-row md:items-end">
          <div>
            <p className="text-sm font-extrabold uppercase tracking-wider text-[#B93622]">
              SHOPKEEPER
            </p>
            <h1 className="mt-2 text-3xl font-black tracking-tight text-[#3A1F16]">
              Refund Management
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-[#6B4232]">
              Review unverified payment claims from student-cancelled orders and
              process confirmed advance refunds securely. Pending Pre-orders are
              handled directly inside the normal Order Queue.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
            >
              Refresh
            </button>

            <Link
              href="/shopkeeper/orders"
              className="rounded-xl bg-[#3A1F16] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#6B4232]"
            >
              Order Queue
            </Link>

            <Link
              href="/shopkeeper"
              className="rounded-xl bg-[#B93622] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#9F1D20]"
            >
              Dashboard
            </Link>
          </div>
        </div>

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

        {/* 1. Payment Claims Under Review (Unverified Cancelled Pre-orders) */}
        <section className="mb-12">
          <div className="mb-5">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#9F1D20]">
              Payment Claim Under Review
            </p>
            <h2 className="mt-1 text-2xl font-black text-[#3A1F16]">
              Unverified Cancelled Claims ({claims.length})
            </h2>
            <p className="mt-1 text-sm text-[#6B4232]">
              These students cancelled within 5 minutes before payment was
              confirmed. Check your bKash/Nagad SMS first — an unverified TrxID
              is NOT proof of received money.
            </p>
          </div>

          {loadingClaims ? (
            <div className="rounded-3xl border border-[#F0DEC5] bg-white p-8 text-center text-sm text-[#6B4232] shadow-sm">
              Loading cancelled payment claims...
            </div>
          ) : claims.length === 0 ? (
            <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm">
              <h3 className="text-lg font-black text-[#3A1F16]">
                No unverified payment claims
              </h3>
              <p className="mt-1 text-sm text-[#6B4232]">
                All cancelled pre-order payment claims have been reviewed.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {claims.map((claim) => {
                const busy = resolvingId === claim.payment_id;
                const displayToken = getDisplayToken(claim);

                return (
                  <article
                    key={claim.payment_id}
                    className="rounded-3xl border-2 border-[#F4B41A]/70 bg-white p-6 shadow-sm"
                  >
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-full border border-[#F4B41A] bg-[#FFF3DC] px-3 py-1 text-xs font-black uppercase text-[#3A1F16]">
                        Payment Claim Under Review
                      </span>
                      <span className="text-xs font-semibold text-[#6B4232]">
                        Cancelled: {formatDhakaDateTime(claim.cancelled_at)}
                      </span>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <p className="text-xs font-bold text-[#6B4232]">
                          Display Token
                        </p>
                        <p className="mt-1 text-2xl font-black text-[#3A1F16]">
                          {displayToken}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-bold text-[#6B4232]">
                          Claimed Amount
                        </p>
                        <p className="mt-1 text-xl font-black text-[#B93622]">
                          ৳{Number(claim.amount).toFixed(2)}
                        </p>
                        <p className="text-xs text-[#6B4232]">
                          {formatPaymentMethodLabel(claim.payment_method)}
                        </p>
                      </div>
                      <div className="lg:col-span-2">
                        <p className="text-xs font-bold text-[#6B4232]">
                          Submitted Transaction ID (Unverified)
                        </p>
                        <p className="mt-1 break-all rounded-xl border border-[#EFE1CE] bg-[#FFF8ED] px-3 py-2 font-mono text-sm font-black text-[#3A1F16]">
                          {claim.transaction_id || "—"}
                        </p>
                      </div>
                    </div>

                    {claim.refund_note && (
                      <p className="mt-3 text-xs text-[#6B4232]">
                        {claim.refund_note}
                      </p>
                    )}

                    <div className="mt-5 flex flex-col gap-3 lg:flex-row lg:items-center">
                      <input
                        type="text"
                        placeholder="Optional review note (e.g. checked bKash SMS)"
                        value={claimNote[claim.payment_id] || ""}
                        onChange={(e) =>
                          setClaimNote((prev) => ({
                            ...prev,
                            [claim.payment_id]: e.target.value,
                          }))
                        }
                        className="flex-1 rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] px-4 py-2.5 text-sm outline-none focus:border-[#B93622]"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void resolveClaim(claim, true)}
                          className="rounded-xl bg-[#B93622] px-4 py-2.5 text-xs font-extrabold text-white transition hover:bg-[#9F1D20] disabled:opacity-50"
                        >
                          {busy ? "Updating..." : "Money Received → Queue Refund"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void resolveClaim(claim, false)}
                          className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-xs font-extrabold text-[#3A1F16] transition hover:bg-[#FDEDD3] disabled:opacity-50"
                        >
                          No Payment Received
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. Confirmed Advance Refunds (Secure Secret-Code Refund Queue) */}
        <section>
          <div className="mb-5">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#B93622]">
              Secure Refund Queue
            </p>
            <h2 className="mt-1 text-2xl font-black text-[#3A1F16]">
              Refund Pending ({refunds.length})
            </h2>
            <p className="mt-1 text-sm text-[#6B4232]">
              Original TrxID and the student&apos;s 6-character refund secret
              code are required before processing any refund.
            </p>
          </div>

          {loading ? (
            <div className="rounded-3xl border border-[#F0DEC5] bg-white p-8 text-center text-sm text-[#6B4232] shadow-sm">
              Loading refunds...
            </div>
          ) : refunds.length === 0 ? (
            <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm">
              <h3 className="text-xl font-black text-[#3A1F16]">
                No pending refunds
              </h3>
              <p className="mt-2 text-sm text-[#6B4232]">
                There are no confirmed advance refunds waiting right now.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {refunds.map((refund) => {
                const method = refundMethod[refund.payment_id] || "";
                const displayToken = getDisplayToken(refund);

                return (
                  <article
                    key={refund.payment_id}
                    className="rounded-3xl border border-[#F0DEC5] bg-white p-6 shadow-sm"
                  >
                    <div className="mb-4 flex items-center justify-between gap-2">
                      <span className="rounded-full border border-[#B93622]/30 bg-red-50 px-3 py-1 text-xs font-black uppercase text-[#9F1D20]">
                        Refund Pending
                      </span>
                    </div>

                    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <p className="text-xs font-bold text-[#6B4232]">
                          Display Token
                        </p>
                        <p className="mt-1 text-2xl font-black text-[#3A1F16]">
                          {displayToken}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs font-bold text-[#6B4232]">
                          Refund Amount
                        </p>
                        <p className="mt-1 text-2xl font-black text-[#B93622]">
                          ৳{Number(refund.amount).toFixed(2)}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs font-bold text-[#6B4232]">
                          Original Method
                        </p>
                        <p className="mt-1 font-bold uppercase text-[#3A1F16]">
                          {formatPaymentMethodLabel(refund.payment_method)}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs font-bold text-[#6B4232]">
                          Original TrxID
                        </p>
                        <p className="mt-1 break-all font-mono text-sm font-black text-[#3A1F16]">
                          {refund.transaction_id || "Unavailable"}
                        </p>
                      </div>
                    </div>

                    <div className="mt-6 grid gap-4 border-t border-[#EFE1CE] pt-5 md:grid-cols-3">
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
                        className="rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] px-4 py-2.5 text-sm uppercase outline-none focus:border-[#B93622]"
                      />

                      <select
                        value={method}
                        onChange={(e) =>
                          setRefundMethod((prev) => ({
                            ...prev,
                            [refund.payment_id]: e.target.value,
                          }))
                        }
                        className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm outline-none focus:border-[#B93622]"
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
                        className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm outline-none disabled:bg-[#FFF8ED] disabled:opacity-60"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={processingId === refund.payment_id}
                      onClick={() => void processRefund(refund)}
                      className="mt-5 rounded-xl bg-[#B93622] px-6 py-3 text-sm font-black text-white transition hover:bg-[#9F1D20] disabled:opacity-60"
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
