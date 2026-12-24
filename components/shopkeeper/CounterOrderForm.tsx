"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { calculateDiscountedPrice } from "@/lib/categories";
import {
  type CafePrintInfo,
  type OrderLineItem,
  type ShopkeeperQueueOrder,
  formatDhakaDateTime,
  getDisplayToken,
} from "@/lib/shopkeeper-types";
import PrintOrderModal, {
  type PrintMode,
} from "@/components/shopkeeper/PrintOrderModal";

type CounterMenuItem = {
  id: string;
  name: string;
  price: number;
  discount_percentage: number;
  image_url: string | null;
  is_available: boolean;
};

type SelectedLine = {
  item: CounterMenuItem;
  quantity: number;
};

type CounterRpcResult = {
  success?: boolean;
  code?: string;
  message?: string;
  next_available_slot_at?: string;
  order_id?: string;
  token_code?: string;
  display_token_code?: string;
  token_issue_date?: string;
  order_type?: string;
  pickup_mode?: string;
  pickup_at?: string | null;
  scheduled_start_at?: string | null;
  estimated_ready_at?: string | null;
  estimated_prep_minutes?: number | null;
  total_amount?: number;
  payment_method?: string;
  payment_status?: string;
  transaction_id?: string | null;
  status?: string;
};

type CounterOrderFormProps = {
  cafe: CafePrintInfo;
  menuItems: CounterMenuItem[];
};

export default function CounterOrderForm({
  cafe,
  menuItems,
}: CounterOrderFormProps) {
  const supabase = createClient();

  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<SelectedLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "bkash" | "nagad">("cash");
  const [paymentStatus, setPaymentStatus] = useState<"paid" | "pending" | "submitted">("paid");
  const [transactionId, setTransactionId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [pickupAtLocal, setPickupAtLocal] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [nextSlotHint, setNextSlotHint] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<ShopkeeperQueueOrder | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [printMode, setPrintMode] = useState<PrintMode>("token");

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return menuItems;
    return menuItems.filter((item) => item.name.toLowerCase().includes(q));
  }, [menuItems, search]);

  const totalAmount = useMemo(() => {
    return selected.reduce((sum, line) => {
      const unit = calculateDiscountedPrice(
        line.item.price,
        line.item.discount_percentage
      );
      return sum + unit * line.quantity;
    }, 0);
  }, [selected]);

  function addItem(item: CounterMenuItem) {
    if (!item.is_available) return;
    setError("");
    setSelected((prev) => {
      const existing = prev.find((line) => line.item.id === item.id);
      if (existing) {
        return prev.map((line) =>
          line.item.id === item.id
            ? { ...line, quantity: Math.min(20, line.quantity + 1) }
            : line
        );
      }
      return [...prev, { item, quantity: 1 }];
    });
  }

  function updateQty(itemId: string, delta: number) {
    setSelected((prev) =>
      prev
        .map((line) =>
          line.item.id === itemId
            ? { ...line, quantity: Math.min(20, line.quantity + delta) }
            : line
        )
        .filter((line) => line.quantity > 0)
    );
  }

  function removeItem(itemId: string) {
    setSelected((prev) => prev.filter((line) => line.item.id !== itemId));
  }

  async function handleCreateCounterOrder() {
    setError("");
    setNextSlotHint(null);

    if (selected.length === 0) {
      setError("Please select at least one food item.");
      return;
    }

    const cleanTxId = transactionId.trim();
    if (
      (paymentMethod === "bkash" || paymentMethod === "nagad") &&
      cleanTxId.length < 4
    ) {
      setError(
        "A valid transaction ID (at least 4 characters) is required for bKash or Nagad counter payments."
      );
      return;
    }

    let pickupIso: string | null = null;
    if (pickupAtLocal.trim()) {
      const parsed = new Date(pickupAtLocal);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        setError("Requested pickup time must be a valid future date and time.");
        return;
      }
      pickupIso = parsed.toISOString();
    }

    setSubmitting(true);

    try {
      const rpcItems = selected.map((line) => ({
        id: line.item.id,
        quantity: line.quantity,
      }));

      const idempotencyKey = `counter-${cafe.id}-${crypto.randomUUID()}`;

      // Calls exact Phase 35 create_shopkeeper_counter_order signature
      const { data, error: rpcError } = await supabase.rpc(
        "create_shopkeeper_counter_order",
        {
          p_cafe_id: cafe.id,
          p_items: rpcItems,
          p_payment_method: paymentMethod,
          p_payment_status: paymentStatus,
          p_customer_name: customerName.trim() || null,
          p_customer_phone: customerPhone.trim() || null,
          p_pickup_at: pickupIso,
          p_idempotency_key: idempotencyKey,
          p_transaction_id:
            paymentMethod === "cash" ? null : cleanTxId,
        }
      );

      if (rpcError) {
        const msg = rpcError.message ?? "";
        if (
          msg.toLowerCase().includes("could not find the function") ||
          msg.toLowerCase().includes("does not exist")
        ) {
          setError(
            "Counter order RPC (create_shopkeeper_counter_order) is not active in the connected database yet. Apply Phase 34 and Phase 35 migrations first."
          );
        } else {
          setError(msg);
        }
        return;
      }

      const result = (data ?? {}) as CounterRpcResult;

      if (result.success === false && result.code === "SLOT_UNAVAILABLE") {
        setError(
          result.message ||
            "Requested pickup slot is unavailable because kitchen capacity is full."
        );
        if (result.next_available_slot_at) {
          setNextSlotHint(result.next_available_slot_at);
        }
        return;
      }

      if (!result.order_id) {
        setError("Order could not be created. Please try again.");
        return;
      }

      const orderItems: OrderLineItem[] = selected.map((line) => {
        const unitPrice = calculateDiscountedPrice(
          line.item.price,
          line.item.discount_percentage
        );
        return {
          menu_item_id: line.item.id,
          name: line.item.name,
          quantity: line.quantity,
          original_unit_price: line.item.price,
          discount_percentage: line.item.discount_percentage,
          unit_price: unitPrice,
          subtotal: Math.round(unitPrice * line.quantity * 100) / 100,
        };
      });

      const finalTotal = Number(result.total_amount ?? totalAmount);
      const isPaid = (result.payment_status ?? paymentStatus) === "paid";

      const printable: ShopkeeperQueueOrder = {
        order_id: result.order_id,
        token_code: result.token_code ?? result.display_token_code ?? "TOKEN",
        display_token_code: result.display_token_code ?? null,
        token_issue_date: result.token_issue_date ?? null,
        cafe_id: cafe.id,
        status: result.status ?? (isPaid ? "confirmed" : "payment_pending"),
        order_source: "shopkeeper_counter",
        order_type: result.order_type ?? (pickupIso ? "preorder" : "instant"),
        pickup_mode: result.pickup_mode ?? (pickupIso ? "fixed" : "flexible"),
        pickup_at: result.pickup_at ?? pickupIso,
        scheduled_start_at: result.scheduled_start_at ?? null,
        estimated_ready_at: result.estimated_ready_at ?? null,
        estimated_prep_minutes: result.estimated_prep_minutes ?? null,
        total_amount: finalTotal,
        advance_paid: isPaid ? finalTotal : 0,
        remaining_due: isPaid ? 0 : finalTotal,
        created_at: new Date().toISOString(),
        cancellation_deadline_at: null,
        advance_payment_id: null,
        advance_payment_status: result.payment_status ?? paymentStatus,
        advance_payment_method: result.payment_method ?? paymentMethod,
        advance_transaction_id: result.transaction_id ?? (cleanTxId || null),
        advance_amount_submitted: finalTotal,
        remaining_transaction_id: null,
        remaining_payment_method: null,
        remaining_payment_status: null,
        student_id: null,
        student_name: null,
        student_phone: null,
        customer_name: customerName.trim() || null,
        customer_phone: customerPhone.trim() || null,
        items: orderItems,
      };

      setCreatedOrder(printable);
      setSelected([]);
      setTransactionId("");
      setCustomerName("");
      setCustomerPhone("");
      setPickupAtLocal("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to create counter order."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-5 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="text-sm font-bold uppercase tracking-wider text-purple-700">
              Shopkeeper · Counter POS
            </p>
            <h1 className="mt-1 text-3xl font-black tracking-tight text-slate-950">
              Take New Order — {cafe.name}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Walk-in counter orders share the exact same daily cafe token
              sequence as online orders.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              href="/shopkeeper/orders"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Order Queue
            </Link>
            <Link
              href="/shopkeeper"
              className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
            >
              Dashboard
            </Link>
          </div>
        </div>

        {/* Newly created order token banner */}
        {createdOrder && (
          <div className="mb-8 rounded-3xl border-2 border-emerald-300 bg-emerald-50 p-6 shadow-sm">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <p className="text-xs font-extrabold uppercase tracking-wider text-emerald-700">
                  Counter order created
                </p>
                <p className="mt-1 text-4xl font-black tracking-wider text-emerald-900">
                  {getDisplayToken(createdOrder)}
                </p>
                <p className="mt-1 text-sm text-emerald-800">
                  Total: ৳{createdOrder.total_amount.toFixed(2)} · Payment:{" "}
                  {createdOrder.advance_payment_method?.toUpperCase()} (
                  {createdOrder.advance_payment_status})
                  {createdOrder.estimated_ready_at
                    ? ` · Est. Ready: ${formatDhakaDateTime(createdOrder.estimated_ready_at)}`
                    : ""}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPrintMode("token");
                    setPrintOpen(true);
                  }}
                  className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-800"
                >
                  Print Token Slip
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPrintMode("receipt");
                    setPrintOpen(true);
                  }}
                  className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800"
                >
                  Print Final Receipt
                </button>
                <button
                  type="button"
                  onClick={() => setCreatedOrder(null)}
                  className="rounded-xl border border-emerald-300 bg-white px-4 py-2.5 text-sm font-bold text-emerald-800 hover:bg-emerald-100"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            <p className="font-bold">{error}</p>
            {nextSlotHint && (
              <p className="mt-1">
                Next available feasible slot:{" "}
                <strong className="text-red-900">
                  {formatDhakaDateTime(nextSlotHint)}
                </strong>
              </p>
            )}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-[1.25fr_0.75fr]">
          {/* Menu picker */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <h2 className="text-xl font-black text-slate-950">Select Items</h2>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search menu items..."
                className="w-full rounded-xl border border-slate-300 px-4 py-2 text-sm outline-none focus:border-emerald-500 sm:w-64"
              />
            </div>

            {filteredItems.length === 0 ? (
              <p className="mt-8 text-center text-sm text-slate-500">
                No active menu items found.
              </p>
            ) : (
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {filteredItems.map((item) => {
                  const finalPrice = calculateDiscountedPrice(
                    item.price,
                    item.discount_percentage
                  );
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!item.is_available}
                      onClick={() => addItem(item)}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-left transition hover:border-emerald-400 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-bold text-slate-950">
                          {item.name}
                        </p>
                        <p className="mt-1 text-xs font-semibold text-slate-600">
                          ৳{finalPrice.toFixed(2)}
                          {item.discount_percentage > 0 && (
                            <span className="ml-1.5 text-slate-400 line-through">
                              ৳{item.price.toFixed(2)}
                            </span>
                          )}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-xs font-black text-emerald-700 shadow-sm">
                        {item.is_available ? "+ Add" : "Sold Out"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Order summary & payment */}
          <aside className="h-fit rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-black text-slate-950">Counter Ticket</h2>

            {selected.length === 0 ? (
              <p className="mt-4 rounded-xl bg-slate-50 p-4 text-center text-sm text-slate-500">
                Tap menu items on the left to build this counter order.
              </p>
            ) : (
              <div className="mt-4 divide-y divide-slate-100">
                {selected.map((line) => {
                  const unit = calculateDiscountedPrice(
                    line.item.price,
                    line.item.discount_percentage
                  );
                  return (
                    <div
                      key={line.item.id}
                      className="flex items-center justify-between gap-2 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-slate-950">
                          {line.item.name}
                        </p>
                        <p className="text-xs text-slate-500">
                          ৳{unit.toFixed(2)} each
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateQty(line.item.id, -1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 font-bold"
                        >
                          −
                        </button>
                        <span className="w-6 text-center text-sm font-bold">
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQty(line.item.id, 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 font-bold"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() => removeItem(line.item.id)}
                          aria-label={`Remove ${line.item.name}`}
                          className="ml-1 text-xs font-bold text-red-600"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="mt-4 space-y-3 border-t border-slate-200 pt-4">
              <div className="flex justify-between text-base font-black">
                <span>Total</span>
                <span>৳{totalAmount.toFixed(2)}</span>
              </div>

              <div>
                <label
                  htmlFor="counterPaymentMethod"
                  className="mb-1 block text-xs font-bold uppercase text-slate-600"
                >
                  Payment Method
                </label>
                <select
                  id="counterPaymentMethod"
                  value={paymentMethod}
                  onChange={(e) => {
                    const next = e.target.value as "cash" | "bkash" | "nagad";
                    setPaymentMethod(next);
                    if (next === "cash") setTransactionId("");
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm"
                >
                  <option value="cash">Cash</option>
                  <option value="bkash">bKash</option>
                  <option value="nagad">Nagad</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="counterPaymentStatus"
                  className="mb-1 block text-xs font-bold uppercase text-slate-600"
                >
                  Payment Status
                </label>
                <select
                  id="counterPaymentStatus"
                  value={paymentStatus}
                  onChange={(e) =>
                    setPaymentStatus(
                      e.target.value as "paid" | "pending" | "submitted"
                    )
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm"
                >
                  <option value="paid">Paid (received at counter)</option>
                  <option value="submitted">Submitted (needs verification)</option>
                  <option value="pending">Pending</option>
                </select>
              </div>

              {(paymentMethod === "bkash" || paymentMethod === "nagad") && (
                <div>
                  <label
                    htmlFor="counterTrxId"
                    className="mb-1 block text-xs font-bold uppercase text-slate-600"
                  >
                    {paymentMethod === "bkash" ? "bKash" : "Nagad"} Transaction ID *
                  </label>
                  <input
                    id="counterTrxId"
                    type="text"
                    value={transactionId}
                    onChange={(e) => setTransactionId(e.target.value)}
                    placeholder="Enter TrxID (min 4 chars)"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="counterName"
                    className="mb-1 block text-xs font-bold text-slate-600"
                  >
                    Customer Name
                  </label>
                  <input
                    id="counterName"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Walk-in (optional)"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="counterPhone"
                    className="mb-1 block text-xs font-bold text-slate-600"
                  >
                    Phone
                  </label>
                  <input
                    id="counterPhone"
                    type="text"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="counterPickupAt"
                  className="mb-1 block text-xs font-bold text-slate-600"
                >
                  Fixed Pickup Time (optional for Pre-order)
                </label>
                <input
                  id="counterPickupAt"
                  type="datetime-local"
                  value={pickupAtLocal}
                  onChange={(e) => setPickupAtLocal(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <button
                type="button"
                onClick={handleCreateCounterOrder}
                disabled={submitting || selected.length === 0}
                className="w-full rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Creating Counter Order..." : "Create Counter Order"}
              </button>
            </div>
          </aside>
        </div>
      </div>

      <PrintOrderModal
        open={printOpen}
        mode={printMode}
        cafe={cafe}
        order={createdOrder}
        onClose={() => setPrintOpen(false)}
        onSwitchMode={(mode) => setPrintMode(mode)}
      />
    </main>
  );
}
