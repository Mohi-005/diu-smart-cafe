"use client";

import { useEffect, useRef } from "react";
import {
  type CafePrintInfo,
  type ShopkeeperQueueOrder,
  formatDhakaDate,
  formatDhakaDateTime,
  formatPaymentMethodLabel,
  getDisplayToken,
  isNextDayOrFuturePickup,
} from "@/lib/shopkeeper-types";
import {
  getOrderReceiptPaymentState,
  getSinglePaymentStatus,
} from "@/lib/payment-status";

export type PrintMode = "token" | "receipt";

type PrintOrderModalProps = {
  open: boolean;
  mode: PrintMode;
  cafe: CafePrintInfo;
  order: ShopkeeperQueueOrder | null;
  onClose: () => void;
  onSwitchMode: (mode: PrintMode) => void;
  /** When true (e.g. Counter POS creation), show ONLY the Token Slip (no Bill Receipt tab). */
  lockMode?: PrintMode;
};

/**
 * Reusable thermal-friendly (80mm) Token Slip & "Your Payment Slip" Bill Receipt modal.
 * Strictly read-only presentation: Print, Skip, and X/Close NEVER mutate payment or
 * collection status. Only marks FULLY PAID when backend totals confirm zero remaining due.
 */
export default function PrintOrderModal({
  open,
  mode,
  cafe,
  order,
  onClose,
  onSwitchMode,
  lockMode,
}: PrintOrderModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const effectiveMode = lockMode ?? mode;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && order) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, order]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };

    dialog.addEventListener("close", handleClose);
    return () => {
      dialog.removeEventListener("close", handleClose);
    };
  }, [onClose]);

  if (!order) {
    return (
      <dialog ref={dialogRef} className="m-auto hidden" aria-hidden="true" />
    );
  }

  const token = getDisplayToken(order);
  const orderDate = formatDhakaDateTime(order.created_at);
  const tokenDate = formatDhakaDate(order.token_issue_date ?? order.created_at);
  const showNextDayPreorder = isNextDayOrFuturePickup(
    order.token_issue_date,
    order.created_at,
    order.pickup_at
  );

  const customerName =
    order.student_name ||
    order.customer_name ||
    (order.order_source === "shopkeeper_counter" ? "Walk-in Customer" : null);

  const itemsSubtotal = order.items.reduce((sum, item) => sum + item.subtotal, 0);
  const subtotalBeforeDiscount = order.items.reduce(
    (sum, item) => sum + item.original_unit_price * item.quantity,
    0
  );
  const discountTotal = Math.max(subtotalBeforeDiscount - itemsSubtotal, 0);

  const totalAmount = Number(order.total_amount ?? 0);
  const advancePaid = Number(order.advance_paid ?? 0);
  const totalPaidInput =
    order.total_paid !== undefined
      ? Number(order.total_paid)
      : Math.max(totalAmount - Number(order.remaining_due ?? 0), 0);
  const receiptState = getOrderReceiptPaymentState({
    orderStatus: order.status,
    totalAmount,
    advancePaid,
    totalPaid: totalPaidInput,
    advancePaymentStatus: order.advance_payment_status ?? null,
    remainingPaymentStatus: order.remaining_payment_status ?? null,
    remainingPaymentMethod: order.remaining_payment_method ?? null,
    refundStatus: order.refund_status ?? null,
  });
  const totalPaid = receiptState.totalPaid;
  const remainingPaid = receiptState.remainingPaid;
  const remainingDue = receiptState.remainingDue;
  const remainingRowStatus = order.remaining_payment_status
    ? getSinglePaymentStatus(order.remaining_payment_status)
    : null;

  const paymentMethodsUsed = Array.from(
    new Set(
      [
        order.advance_payment_method
          ? formatPaymentMethodLabel(order.advance_payment_method)
          : null,
        order.remaining_payment_method
          ? formatPaymentMethodLabel(order.remaining_payment_method)
          : null,
      ].filter((v): v is string => Boolean(v))
    )
  ).join(" + ");

  const txIds = [
    order.advance_transaction_id
      ? { label: "Advance TrxID", value: order.advance_transaction_id }
      : null,
    order.remaining_transaction_id
      ? { label: "Remaining TrxID", value: order.remaining_transaction_id }
      : null,
  ].filter((v): v is { label: string; value: string } => Boolean(v));

  function handlePrint() {
    window.print();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="print-modal-title"
      className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-3xl border border-[#E7D4BA] bg-[#FFFBF6] p-0 text-[#3A1F16] shadow-2xl backdrop:bg-[#3A1F16]/50 backdrop:backdrop-blur-xs"
    >
      <div className="no-print flex items-center justify-between border-b border-[#EFE1CE] bg-[#FFF3DC] px-5 py-4">
        <h2
          id="print-modal-title"
          className="text-base font-black text-[#3A1F16]"
        >
          {effectiveMode === "token" ? "Token Slip Preview" : "Your Payment Slip"}
        </h2>

        <form method="dialog">
          <button
            type="submit"
            value="close"
            aria-label="Close slip"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E7D4BA] bg-white text-sm font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
          >
            ×
          </button>
        </form>
      </div>

      {!lockMode && (
        <div className="no-print flex gap-2 border-b border-[#EFE1CE] bg-[#FFF8ED] px-5 py-3">
          <button
            type="button"
            onClick={() => onSwitchMode("token")}
            className={`flex-1 rounded-xl px-3 py-2 text-xs font-extrabold transition ${
              effectiveMode === "token"
                ? "bg-[#3A1F16] text-white"
                : "border border-[#E7D4BA] bg-white text-[#3A1F16] hover:bg-[#FDEDD3]"
            }`}
          >
            Token Slip
          </button>
          <button
            type="button"
            onClick={() => onSwitchMode("receipt")}
            className={`flex-1 rounded-xl px-3 py-2 text-xs font-extrabold transition ${
              effectiveMode === "receipt"
                ? "bg-[#B93622] text-white"
                : "border border-[#E7D4BA] bg-white text-[#3A1F16] hover:bg-[#FDEDD3]"
            }`}
          >
            Your Payment Slip
          </button>
        </div>
      )}

      {/* Printable thermal area (80mm width on print media) */}
      <div className="max-h-[65vh] overflow-y-auto p-5">
        <div
          id="thermal-print-area"
          className="relative mx-auto w-full max-w-[300px] overflow-hidden rounded-xl border border-dashed border-[#6B4232]/40 bg-white p-4 font-mono text-xs text-black"
        >
          {/* Large diagonal translucent PAID watermark (strictly PAID receipts only) */}
          {effectiveMode === "receipt" && receiptState.showPaidWatermark && (
            <div
              aria-hidden="true"
              className="paid-receipt-watermark pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden select-none"
            >
              <span className="-rotate-24 whitespace-nowrap text-[68px] font-black uppercase leading-none tracking-[0.18em] text-[#C8282B]/[0.16]">
                PAID
              </span>
            </div>
          )}

          {/* Cafe header */}
          <div className="relative z-20 border-b border-dashed border-black pb-3 text-center">
            {cafe.logo_url && (
              <img
                src={cafe.logo_url}
                alt={`${cafe.name} logo`}
                className="mx-auto mb-2 h-10 w-10 object-contain"
              />
            )}
            <p className="text-sm font-black uppercase tracking-wide">
              {cafe.name}
            </p>
            {effectiveMode === "receipt" && cafe.phone_number && (
              <p className="mt-0.5 text-[10px]">Tel: {cafe.phone_number}</p>
            )}
            <p className="mt-1 text-[10px] font-bold uppercase tracking-widest">
              {effectiveMode === "token" ? "Token Slip" : "Your Payment Slip"}
            </p>
          </div>

          {/* Token & metadata */}
          <div className="relative z-20 border-b border-dashed border-black py-3 text-center">
            <p className="text-[10px] uppercase">Display Token</p>
            <p className="mt-1 text-2xl font-black tracking-wider">{token}</p>
            <p className="mt-1 text-[10px]">
              {effectiveMode === "token" ? `Order Date: ${tokenDate}` : orderDate}
            </p>
            {customerName && (
              <p className="mt-0.5 text-[10px]">Customer: {customerName}</p>
            )}

            {(showNextDayPreorder || (effectiveMode === "token" && order.pickup_at)) &&
              order.pickup_at && (
                <div className="mt-2 border border-black px-2 py-1 text-[10px]">
                  <p className="font-black uppercase">PRE-ORDER</p>
                  <p>Pickup: {formatDhakaDateTime(order.pickup_at)}</p>
                </div>
              )}
          </div>

          {/* Items */}
          <div className="relative z-20 border-b border-dashed border-black py-3">
            {order.items.length === 0 ? (
              <p className="text-[10px]">Item details unavailable</p>
            ) : effectiveMode === "token" ? (
              <div className="space-y-1.5">
                <div className="flex justify-between font-bold">
                  <span>Item</span>
                  <span>Qty</span>
                </div>
                {order.items.map((item, idx) => (
                  <div
                    key={`${item.menu_item_id}-${idx}`}
                    className="flex justify-between gap-2"
                  >
                    <span className="truncate">{item.name}</span>
                    <span className="font-bold">x{item.quantity}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                {order.items.map((item, idx) => (
                  <div key={`${item.menu_item_id}-${idx}`}>
                    <div className="flex justify-between gap-2 font-bold">
                      <span className="truncate">{item.name}</span>
                      <span>৳{item.subtotal.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-[10px]">
                      <span>
                        {item.quantity} × ৳{item.original_unit_price.toFixed(2)}
                        {item.discount_percentage > 0
                          ? ` (-${item.discount_percentage}%)`
                          : ""}
                      </span>
                      {item.discount_percentage > 0 && (
                        <span>৳{item.unit_price.toFixed(2)} ea</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Payment slip breakdown */}
          {effectiveMode === "receipt" && (
            <div className="relative z-20 space-y-1 pt-3 text-[11px]">
              {order.items.length > 0 && (
                <>
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>৳{subtotalBeforeDiscount.toFixed(2)}</span>
                  </div>
                  {discountTotal > 0.009 && (
                    <div className="flex justify-between">
                      <span>Discount</span>
                      <span>-৳{discountTotal.toFixed(2)}</span>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-between border-t border-dashed border-black pt-1 text-xs font-black">
                <span>Order Total</span>
                <span>৳{totalAmount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Advance Paid</span>
                <span>৳{advancePaid.toFixed(2)}</span>
              </div>
              {remainingPaid > 0.009 && (
                <div className="flex justify-between">
                  <span>Remaining Paid</span>
                  <span>৳{remainingPaid.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold">
                <span>Total Paid</span>
                <span>৳{totalPaid.toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold">
                <span>Remaining Due</span>
                <span>৳{remainingDue.toFixed(2)}</span>
              </div>
              {remainingRowStatus === "UNPAID" &&
                order.remaining_payment_status === "submitted" && (
                  <div className="flex justify-between text-[10px] font-bold">
                    <span>
                      Remaining (
                      {formatPaymentMethodLabel(order.remaining_payment_method)})
                    </span>
                    <span className="uppercase text-[#9F1D20]">UNPAID</span>
                  </div>
                )}
              <div className="flex justify-between pt-1 text-[10px]">
                <span>Payment Method</span>
                <span>{paymentMethodsUsed || "N/A"}</span>
              </div>
              {txIds.map((tx) => (
                <div
                  key={tx.label}
                  className="flex justify-between gap-2 text-[9px]"
                >
                  <span>{tx.label}</span>
                  <span className="break-all text-right font-bold">{tx.value}</span>
                </div>
              ))}
              <div className="space-y-1 pt-2 text-center">
                <span
                  className={`inline-block border px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                    receiptState.status === "PAID"
                      ? "border-[#9F1D20] text-[#9F1D20]"
                      : receiptState.status === "PARTIALLY PAID"
                        ? "border-[#B45309] text-[#92400E]"
                        : "border-black text-black"
                  }`}
                >
                  {receiptState.label}
                </span>
                {receiptState.status === "PARTIALLY PAID" &&
                  receiptState.remainingDue > 0.01 && (
                    <p className="text-[10px] font-bold text-[#9F1D20]">
                      BALANCE DUE: ৳{receiptState.remainingDue.toFixed(2)}
                    </p>
                  )}
                {receiptState.note &&
                  receiptState.status !== "PAID" && (
                    <p className="text-[9px] font-semibold leading-snug text-[#3A1F16]">
                      {receiptState.note}
                    </p>
                  )}
              </div>
            </div>
          )}

          <p className="relative z-20 mt-3 text-center text-[9px]">
            Thank you · DIU Smart Cafe
          </p>
        </div>

        <p className="no-print mt-3 text-center text-[11px] text-[#6B4232]">
          Prints 80mm thermal slip only. Closing or printing does not mark the
          order collected.
        </p>
      </div>

      <div className="no-print flex gap-2 border-t border-[#EFE1CE] bg-[#FFFBF6] px-5 py-4">
        <button
          type="button"
          onClick={handlePrint}
          autoFocus
          className="flex-1 rounded-xl bg-[#B93622] px-4 py-2.5 text-sm font-extrabold text-white transition hover:bg-[#9F1D20]"
        >
          Print
        </button>

        <form method="dialog">
          <button
            type="submit"
            value="skip"
            className="rounded-xl border border-[#E7D4BA] bg-white px-5 py-2.5 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
          >
            Skip
          </button>
        </form>
      </div>
    </dialog>
  );
}
