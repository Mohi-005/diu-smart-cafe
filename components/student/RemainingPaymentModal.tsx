"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { formatPublicDisplayToken } from "@/lib/display-token";

export type ReadyOrderForPayment = {
  id: string;
  token_code?: string | null;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  total_amount: number;
  advance_paid: number;
  remaining_due: number;
  cafe_id: string;
  cafe_name: string;
  cafe_bkash_number: string | null;
  remaining_payment_status?: string | null;
  remaining_payment_method?: string | null;
  remaining_transaction_id?: string | null;
  remaining_rejection_reason?: string | null;
};

type RemainingPaymentModalProps = {
  orders: ReadyOrderForPayment[];
  onCloseOrder: (orderId: string) => void;
  onPaymentSubmitted: (orderId: string, method: "cash" | "bkash") => void;
};

const BKASH_CASHOUT_FEE_PERCENTAGE = 1.85;

function calcFee(amount: number): number {
  return Math.round(amount * (BKASH_CASHOUT_FEE_PERCENTAGE / 100) * 100) / 100;
}

function calcTotal(amount: number): number {
  return Math.round((amount + calcFee(amount)) * 100) / 100;
}

/**
 * Global Student Ready Remaining-Payment Popup.
 *
 * Rules:
 * - Supports multiple simultaneously Ready orders via selector tabs (no overwriting).
 * - Uses public Display Token exclusively via formatPublicDisplayToken.
 * - CASH: calls submit_student_remaining_payment(orderId, 'cash', null) → submitted (UNPAID)
 *   state awaiting physical handover and Shopkeeper MARK COLLECTED confirmation.
 * - bKash: displays cafe bKash number + 1.85% fee summary + TrxID input → submitted state
 *   awaiting shopkeeper confirmation. Never marks submitted TrxID as paid.
 */
export default function RemainingPaymentModal({
  orders,
  onCloseOrder,
  onPaymentSubmitted,
}: RemainingPaymentModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const [selectedOrderId, setSelectedOrderId] = useState<string>(
    orders[0]?.id ?? ""
  );
  const [method, setMethod] = useState<"cash" | "bkash">("cash");
  const [transactionId, setTransactionId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [localSubmittedMap, setLocalSubmittedMap] = useState<
    Record<string, { method: "cash" | "bkash"; status: "paid" | "submitted"; trxId?: string; amount: number }>
  >({});

  const activeOrder = useMemo(() => {
    if (orders.length === 0) return null;
    return orders.find((o) => o.id === selectedOrderId) ?? orders[0];
  }, [orders, selectedOrderId]);

  if (!activeOrder) {
    return null;
  }

  const displayToken = formatPublicDisplayToken(activeOrder);
  const safeTotal = Number(activeOrder.total_amount || 0);
  const safeAdvancePaid = Number(activeOrder.advance_paid || 0);
  const safeRemainingDue = Math.max(Number(activeOrder.remaining_due || 0), 0);
  const bkashFee = calcFee(safeRemainingDue);
  const bkashTotalPayable = calcTotal(safeRemainingDue);

  const localState = localSubmittedMap[activeOrder.id];
  const effectiveStatus: string =
    localState?.status ?? activeOrder.remaining_payment_status ?? "unpaid";
  const isSubmitted = effectiveStatus === "submitted";
  const isPaid = effectiveStatus === "paid";
  const isRejected = effectiveStatus === "failed";
  const effectiveMethod =
    localState?.method ?? activeOrder.remaining_payment_method ?? "cash";
  const isCashSubmitted = isSubmitted && effectiveMethod === "cash";

  async function handleSubmit() {
    if (!activeOrder || submitting) return;
    setError("");

    const cleanTxId = transactionId.trim();

    if (method === "bkash") {
      if (!activeOrder.cafe_bkash_number?.trim()) {
        setError(
          "This cafe has not set a bKash number yet. Please pay with Cash at the counter."
        );
        return;
      }
      if (!cleanTxId) {
        setError("Please enter your bKash Transaction ID (TrxID).");
        return;
      }
    }

    setSubmitting(true);

    try {
      const { error: rpcError } = await supabase.rpc(
        "submit_student_remaining_payment",
        {
          p_order_id: activeOrder.id,
          p_payment_method: method,
          p_transaction_id: method === "bkash" ? cleanTxId : null,
        }
      );

      if (rpcError) {
        setError(rpcError.message);
        return;
      }

      setLocalSubmittedMap((prev) => ({
        ...prev,
        [activeOrder.id]: {
          method,
          status: "submitted",
          trxId: method === "bkash" ? cleanTxId : undefined,
          amount: safeRemainingDue,
        },
      }));
      setTransactionId("");
      onPaymentSubmitted(activeOrder.id, method);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to submit remaining payment right now."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-[#3A1F16]/60 px-4 py-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="remaining-payment-modal-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border-2 border-[#F4B41A]/75 bg-[#FFFBF6] text-[#3A1F16] shadow-2xl shadow-[#3A1F16]/30">
        {/* Header */}
        <div className="border-b border-[#F2E2CC] bg-gradient-to-r from-[#FFF3DC] to-[#FDEDD3] px-5 py-4 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-black uppercase tracking-wider text-[#B93622]">
                Remaining Payment Required
              </p>
              <h2
                id="remaining-payment-modal-title"
                className="mt-1 text-xl font-black tracking-tight text-[#3A1F16] sm:text-2xl"
              >
                Your Order Is Ready!
              </h2>
              <p className="mt-0.5 text-xs font-semibold text-[#6B4232]">
                {activeOrder.cafe_name} &middot; Token{" "}
                <span className="font-black text-[#B93622]">
                  {displayToken}
                </span>
              </p>
            </div>

            <button
              type="button"
              onClick={() => onCloseOrder(activeOrder.id)}
              aria-label="Close remaining payment popup"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#3A1F16]/15 bg-white text-lg font-bold text-[#6B4232] transition hover:bg-[#FDEDD3] hover:text-[#3A1F16]"
            >
              ×
            </button>
          </div>

          {orders.length > 1 && (
            <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
              {orders.map((item) => {
                const isSelected = item.id === activeOrder.id;
                const itemToken = formatPublicDisplayToken(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedOrderId(item.id);
                      setError("");
                      setTransactionId("");
                    }}
                    className={`shrink-0 rounded-xl border px-3 py-1.5 text-xs font-extrabold transition ${
                      isSelected
                        ? "border-[#B93622] bg-[#B93622] text-white shadow-sm"
                        : "border-[#E7D4BA] bg-white text-[#3A1F16] hover:border-[#B93622]"
                    }`}
                  >
                    {itemToken} · {item.cafe_name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-5 py-5 sm:px-6">
          {/* Amount Summary */}
          <div className="rounded-2xl border border-[#F2E2CC] bg-[#FFF8ED] p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#6B4232]">
              <span>Order Total</span>
              <span className="font-bold text-[#3A1F16]">
                ৳{safeTotal.toFixed(2)}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-xs font-semibold text-[#6B4232]">
              <span>Advance Paid</span>
              <span className="font-bold text-emerald-700">
                ৳{safeAdvancePaid.toFixed(2)}
              </span>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-[#EED9BA] pt-3">
              <span className="text-sm font-black text-[#3A1F16]">
                Remaining Due
              </span>
              <span className="text-2xl font-black text-[#B93622]">
                ৳{safeRemainingDue.toFixed(2)}
              </span>
            </div>
          </div>

          {isPaid ? (
            <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <p className="font-black">Remaining Payment Paid ✓</p>
              <p className="mt-1 text-xs leading-5 text-emerald-800">
                Your remaining{" "}
                {(localState?.method ?? activeOrder.remaining_payment_method ?? "cash").toUpperCase()}{" "}
                payment of ৳{safeRemainingDue.toFixed(2)} is confirmed. Please
                collect your food at the counter. The shopkeeper will mark your
                order collected when handed over.
              </p>
            </div>
          ) : isSubmitted ? (
            <div className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-black">
                  {isCashSubmitted
                    ? "Cash Selected — Awaiting Confirmation"
                    : "Payment submitted. Waiting for shopkeeper confirmation."}
                </p>
                <span className="rounded-full border border-[#9F1D20]/30 bg-red-50 px-2.5 py-0.5 text-[10px] font-black uppercase text-[#9F1D20]">
                  UNPAID
                </span>
              </div>
              <p className="mt-1 text-xs leading-5 text-amber-800">
                Amount: <strong>৳{safeRemainingDue.toFixed(2)}</strong>
                {isCashSubmitted ? (
                  <> &middot; Method: <strong>Cash</strong></>
                ) : (localState?.trxId ?? activeOrder.remaining_transaction_id) ? (
                  <>
                    {" "}
                    &middot; TrxID:{" "}
                    <span className="font-mono font-bold">
                      {localState?.trxId ?? activeOrder.remaining_transaction_id}
                    </span>
                  </>
                ) : null}
              </p>
              <p className="mt-2 text-xs text-amber-800">
                {isCashSubmitted
                  ? "Cash payment is awaiting confirmation at collection. Your receipt will show PAID only after the shopkeeper receives the cash and clicks Mark Collected."
                  : "Your order will be handed over once the shopkeeper confirms your payment."}
              </p>
            </div>
          ) : (
            <>
              {isRejected && (
                <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-3.5 text-xs leading-5 text-[#9F1D20]">
                  <p className="font-black">Previous payment was rejected</p>
                  <p className="mt-0.5">
                    {activeOrder.remaining_rejection_reason ||
                      "Please check your payment details and submit again or pay with Cash."}
                  </p>
                </div>
              )}

              {/* Payment Method Choice */}
              <div className="mt-4">
                <p className="mb-2 text-xs font-black uppercase tracking-wider text-[#6B4232]">
                  Choose Payment Method
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setMethod("cash");
                      setError("");
                    }}
                    disabled={submitting}
                    className={`rounded-2xl border-2 px-4 py-3 text-sm font-black transition ${
                      method === "cash"
                        ? "border-emerald-600 bg-emerald-50 text-emerald-800 shadow-sm"
                        : "border-[#E7D4BA] bg-white text-[#3A1F16] hover:border-[#3A1F16]/40"
                    }`}
                  >
                    CASH
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMethod("bkash");
                      setError("");
                    }}
                    disabled={submitting}
                    className={`rounded-2xl border-2 px-4 py-3 text-sm font-black transition ${
                      method === "bkash"
                        ? "border-pink-600 bg-pink-50 text-pink-800 shadow-sm"
                        : "border-[#E7D4BA] bg-white text-[#3A1F16] hover:border-pink-400"
                    }`}
                  >
                    bKash
                  </button>
                </div>
              </div>

              {method === "cash" ? (
                <div className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs leading-5 text-amber-900">
                  <p className="text-sm font-black text-amber-900">
                    Cash Payment (৳{safeRemainingDue.toFixed(2)}) — UNPAID Until Collection
                  </p>
                  <p className="mt-1">
                    Hand the remaining cash to the shopkeeper at the counter.
                  </p>
                  <p className="mt-1.5 text-[11px] text-amber-800">
                    No bKash cash-out fee applies. Submitting keeps your receipt
                    UNPAID until the shopkeeper receives the cash and clicks
                    Mark Collected.
                  </p>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  <div className="rounded-2xl border border-pink-200 bg-pink-50 p-4 text-xs">
                    <div className="flex justify-between text-[#6B4232]">
                      <span>Remaining Amount</span>
                      <span className="font-bold text-[#3A1F16]">
                        ৳{safeRemainingDue.toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-1 flex justify-between text-[#6B4232]">
                      <span>
                        Cash-out Fee ({BKASH_CASHOUT_FEE_PERCENTAGE.toFixed(2)}%)
                      </span>
                      <span className="font-bold text-pink-700">
                        ৳{bkashFee.toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-2 flex justify-between border-t border-pink-200 pt-2 text-sm font-black text-pink-800">
                      <span>Total Payable</span>
                      <span>৳{bkashTotalPayable.toFixed(2)}</span>
                    </div>
                    <div className="mt-3 rounded-xl bg-white px-3 py-2 text-center">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#6B4232]">
                        Send Money To ({activeOrder.cafe_name})
                      </p>
                      <p className="mt-0.5 text-lg font-black text-[#3A1F16]">
                        {activeOrder.cafe_bkash_number || "bKash unavailable"}
                      </p>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="modal-remaining-trxid"
                      className="mb-1.5 block text-xs font-extrabold text-[#3A1F16]"
                    >
                      bKash Transaction ID (TrxID)
                    </label>
                    <input
                      id="modal-remaining-trxid"
                      type="text"
                      value={transactionId}
                      onChange={(e) => setTransactionId(e.target.value)}
                      placeholder="Enter bKash TrxID"
                      disabled={submitting}
                      className="w-full rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-semibold text-[#3A1F16] outline-none transition focus:border-pink-500 focus:ring-2 focus:ring-pink-100"
                    />
                  </div>
                </div>
              )}

              {error && (
                <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-[#9F1D20]">
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={
                  submitting ||
                  (method === "bkash" && !activeOrder.cafe_bkash_number?.trim())
                }
                className="mt-5 w-full rounded-xl bg-[#B93622] px-5 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#9F1D20] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting
                  ? "Submitting..."
                  : method === "cash"
                    ? `Select Cash — Pay at Collection (৳${safeRemainingDue.toFixed(2)})`
                    : `Submit bKash Payment (৳${bkashTotalPayable.toFixed(2)})`}
              </button>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2E2CC] bg-[#FFF8ED] px-5 py-3.5 sm:px-6">
          <Link
            href={`/order/${encodeURIComponent(activeOrder.id)}`}
            onClick={() => onCloseOrder(activeOrder.id)}
            className="text-xs font-extrabold text-[#B93622] underline underline-offset-2 hover:text-[#9F1D20]"
          >
            Open Order Details →
          </Link>

          <button
            type="button"
            onClick={() => onCloseOrder(activeOrder.id)}
            className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2 text-xs font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
          >
            {isPaid || isSubmitted ? "Done" : "Pay Later"}
          </button>
        </div>
      </div>
    </div>
  );
}
