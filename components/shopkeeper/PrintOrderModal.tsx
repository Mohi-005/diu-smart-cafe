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

export type PrintMode = "token" | "receipt";

type PrintOrderModalProps = {
  open: boolean;
  mode: PrintMode;
  cafe: CafePrintInfo;
  order: ShopkeeperQueueOrder | null;
  onClose: () => void;
  onSwitchMode: (mode: PrintMode) => void;
};

export default function PrintOrderModal({
  open,
  mode,
  cafe,
  order,
  onClose,
  onSwitchMode,
}: PrintOrderModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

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
    if (!dialog) {
      return;
    }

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
  const orderDate = formatDhakaDate(order.token_issue_date ?? order.created_at);
  const showNextDayPreorder = isNextDayOrFuturePickup(
    order.token_issue_date,
    order.created_at,
    order.pickup_at
  );

  const subtotalBeforeDiscount = order.items.reduce(
    (sum, item) => sum + item.original_unit_price * item.quantity,
    0
  );
  const discountTotal = Math.max(
    subtotalBeforeDiscount -
      order.items.reduce((sum, item) => sum + item.subtotal, 0),
    0
  );
  const paidAmount = Math.max(
    order.total_amount - order.remaining_due,
    0
  );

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

  function handlePrint() {
    window.print();
  }

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="print-modal-title"
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-3xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl"
    >
      <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-4">
        <h1
          id="print-modal-title"
          className="text-base font-black text-slate-950"
        >
          {mode === "token" ? "Token Slip Preview" : "Final Receipt Preview"}
        </h1>

        <form method="dialog">
          <button
            type="submit"
            value="close"
            aria-label="Close print preview"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-sm font-bold text-slate-600 hover:bg-slate-100"
          >
            ×
          </button>
        </form>
      </div>

      <div className="no-print flex gap-2 border-b border-slate-100 bg-slate-50 px-5 py-3">
        <button
          type="button"
          onClick={() => onSwitchMode("token")}
          className={`flex-1 rounded-xl px-3 py-2 text-xs font-bold transition ${
            mode === "token"
              ? "bg-slate-900 text-white"
              : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
          }`}
        >
          Token Slip
        </button>
        <button
          type="button"
          onClick={() => onSwitchMode("receipt")}
          className={`flex-1 rounded-xl px-3 py-2 text-xs font-bold transition ${
            mode === "receipt"
              ? "bg-slate-900 text-white"
              : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
          }`}
        >
          Final Receipt
        </button>
      </div>

      {/* Printable thermal area (80mm width on print media) */}
      <div className="p-5">
        <div
          id="thermal-print-area"
          className="mx-auto w-full max-w-[300px] rounded-xl border border-dashed border-slate-300 bg-white p-4 font-mono text-xs text-black"
        >
          {/* Cafe header */}
          <div className="border-b border-dashed border-black pb-3 text-center">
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
            {mode === "receipt" && cafe.phone_number && (
              <p className="mt-0.5 text-[10px]">Tel: {cafe.phone_number}</p>
            )}
            <p className="mt-1 text-[10px] uppercase tracking-widest">
              {mode === "token" ? "Token Slip" : "Final Receipt"}
            </p>
          </div>

          {/* Token & date */}
          <div className="border-b border-dashed border-black py-3 text-center">
            <p className="text-[10px] uppercase">Token</p>
            <p className="mt-1 text-2xl font-black tracking-wider">{token}</p>
            <p className="mt-1 text-[10px]">Order Date: {orderDate}</p>

            {/* Show PRE-ORDER & pickup date/time ONLY when pickup date differs from token issue date */}
            {showNextDayPreorder && order.pickup_at && (
              <div className="mt-2 border border-black px-2 py-1 text-[10px]">
                <p className="font-black uppercase">PRE-ORDER</p>
                <p>Pickup: {formatDhakaDateTime(order.pickup_at)}</p>
              </div>
            )}
          </div>

          {/* Items */}
          <div className="border-b border-dashed border-black py-3">
            {order.items.length === 0 ? (
              <p className="text-[10px]">Items unavailable</p>
            ) : mode === "token" ? (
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

          {/* Receipt totals */}
          {mode === "receipt" && (
            <div className="space-y-1 pt-3 text-[11px]">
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
              <div className="flex justify-between border-t border-dashed border-black pt-1 text-xs font-black">
                <span>Total</span>
                <span>৳{order.total_amount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Paid</span>
                <span>৳{paidAmount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold">
                <span>Remaining Due</span>
                <span>৳{order.remaining_due.toFixed(2)}</span>
              </div>
              <div className="flex justify-between pt-1 text-[10px]">
                <span>Payment Method</span>
                <span>{paymentMethodsUsed || "N/A"}</span>
              </div>
            </div>
          )}

          <p className="mt-3 text-center text-[9px]">
            Thank you · DIU Smart Cafe
          </p>
        </div>

        <p className="no-print mt-3 text-center text-[11px] text-slate-500">
          Opens your browser print dialog. Select a thermal printer (80mm) or
          PDF printer as needed.
        </p>
      </div>

      <div className="no-print flex gap-2 border-t border-slate-200 px-5 py-4">
        <button
          type="button"
          onClick={handlePrint}
          autoFocus
          className="flex-1 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-700"
        >
          Print {mode === "token" ? "Token Slip" : "Receipt"}
        </button>

        <form method="dialog">
          <button
            type="submit"
            value="cancel"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        </form>
      </div>
    </dialog>
  );
}
