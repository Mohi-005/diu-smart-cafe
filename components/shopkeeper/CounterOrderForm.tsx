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
import PrintOrderModal from "@/components/shopkeeper/PrintOrderModal";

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
  const [transactionId, setTransactionId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [pickupAtLocal, setPickupAtLocal] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [nextSlotHint, setNextSlotHint] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<ShopkeeperQueueOrder | null>(null);
  const [tokenSlipOpen, setTokenSlipOpen] = useState(false);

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
    if (submitting) return;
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
      const effectivePaymentStatus = paymentMethod === "cash" ? "paid" : "paid";

      const { data, error: rpcError } = await supabase.rpc(
        "create_shopkeeper_counter_order",
        {
          p_cafe_id: cafe.id,
          p_items: rpcItems,
          p_payment_method: paymentMethod,
          p_payment_status: effectivePaymentStatus,
          p_customer_name: customerName.trim() || null,
          p_customer_phone: customerPhone.trim() || null,
          p_pickup_at: pickupIso,
          p_idempotency_key: idempotencyKey,
          p_transaction_id: paymentMethod === "cash" ? null : cleanTxId,
        }
      );

      if (rpcError) {
        setError(rpcError.message);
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
      const isPaid = (result.payment_status ?? "paid") === "paid";

      const tokenSlipOrder: ShopkeeperQueueOrder = {
        order_id: result.order_id,
        token_code: result.token_code ?? "",
        display_token_code: result.display_token_code ?? null,
        token_issue_date: result.token_issue_date ?? null,
        cafe_id: cafe.id,
        status: result.status ?? "confirmed",
        order_source: "shopkeeper_counter",
        order_type: result.order_type ?? (pickupIso ? "preorder" : "instant"),
        pickup_mode: result.pickup_mode ?? (pickupIso ? "fixed" : "flexible"),
        pickup_at: result.pickup_at ?? pickupIso,
        scheduled_start_at: result.scheduled_start_at ?? null,
        estimated_ready_at: result.estimated_ready_at ?? null,
        estimated_prep_minutes: result.estimated_prep_minutes ?? null,
        total_amount: finalTotal,
        advance_paid: isPaid ? finalTotal : 0,
        total_paid: isPaid ? finalTotal : 0,
        remaining_due: isPaid ? 0 : finalTotal,
        created_at: new Date().toISOString(),
        cancellation_deadline_at: null,
        advance_payment_id: null,
        advance_payment_status: result.payment_status ?? "paid",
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

      // Show ONLY the Token Slip Preview modal immediately after Counter POS creation.
      setCreatedOrder(tokenSlipOrder);
      setTokenSlipOpen(true);
      setSelected([]);
      setTransactionId("");
      setCustomerName("");
      setCustomerPhone("");
      setPickupAtLocal("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to create counter order."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#FFF8ED] px-4 py-8 text-[#3A1F16] sm:px-5 sm:py-10">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#B93622]">
              Shopkeeper &middot; Counter POS
            </p>
            <h1 className="mt-1 text-3xl font-black tracking-tight text-[#3A1F16]">
              Take New Order &mdash; {cafe.name}
            </h1>
            <p className="mt-1 text-sm text-[#6B4232]">
              Cash orders are recorded as paid &amp; confirmed immediately and
              open a Token Slip only.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              href="/shopkeeper/orders"
              className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
            >
              Order Queue
            </Link>
            <Link
              href="/shopkeeper"
              className="rounded-xl bg-[#3A1F16] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#6B4232]"
            >
              Dashboard
            </Link>
          </div>
        </div>

        {/* Last created token banner (no Final Bill Receipt at creation time) */}
        {createdOrder && (
          <div className="mb-6 flex flex-col justify-between gap-4 rounded-3xl border-2 border-[#F4B41A] bg-[#FFF3DC] p-5 shadow-sm sm:flex-row sm:items-center">
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-[#B93622]">
                Counter Order Created &middot; Added to Queue
              </p>
              <p className="mt-1 text-3xl font-black tracking-wider text-[#3A1F16]">
                {getDisplayToken(createdOrder)}
              </p>
              <p className="mt-0.5 text-xs font-semibold text-[#6B4232]">
                Total: ৳{createdOrder.total_amount.toFixed(2)} &middot;{" "}
                {createdOrder.advance_payment_method?.toUpperCase()} (Paid)
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setTokenSlipOpen(true)}
                className="rounded-xl bg-[#B93622] px-4 py-2.5 text-sm font-extrabold text-white hover:bg-[#9F1D20]"
              >
                Open Token Slip
              </button>
              <Link
                href="/shopkeeper/orders"
                className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
              >
                View in Queue
              </Link>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-6 rounded-2xl border border-[#C8282B]/30 bg-red-50 p-4 text-sm text-[#9F1D20]">
            <p className="font-bold">{error}</p>
            {nextSlotHint && (
              <p className="mt-1">
                Next available slot:{" "}
                <strong>{formatDhakaDateTime(nextSlotHint)}</strong>
              </p>
            )}
          </div>
        )}

        {/* DESKTOP: Selected Items Panel on the LEFT, Menu Picker on the RIGHT */}
        <div className="grid gap-6 lg:grid-cols-[0.95fr_1.05fr]">
          {/* LEFT: Selected Items & Order Ticket */}
          <aside className="h-fit rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-black text-[#3A1F16]">
                Selected Items
              </h2>
              <span className="rounded-full bg-[#FFF3DC] px-3 py-1 text-xs font-black text-[#B93622]">
                {selected.reduce((sum, l) => sum + l.quantity, 0)} pcs
              </span>
            </div>

            {selected.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-dashed border-[#E7D4BA] bg-[#FFF8ED] p-6 text-center text-sm text-[#6B4232]">
                Select food items to preview them here with large photos.
              </p>
            ) : (
              <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                {selected.map((line) => {
                  const unit = calculateDiscountedPrice(
                    line.item.price,
                    line.item.discount_percentage
                  );
                  return (
                    <div
                      key={line.item.id}
                      className="overflow-hidden rounded-2xl border border-[#EFE1CE] bg-[#FFFBF6] shadow-xs"
                    >
                      <div className="relative h-36 w-full bg-[#FFF3DC]">
                        {line.item.image_url ? (
                          <img
                            src={line.item.image_url}
                            alt={line.item.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-xs font-bold text-[#6B4232]">
                            No photo
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => removeItem(line.item.id)}
                          aria-label={`Remove ${line.item.name}`}
                          className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-[#3A1F16]/85 text-xs font-black text-white hover:bg-[#B93622]"
                        >
                          ×
                        </button>
                      </div>

                      <div className="p-3">
                        <p className="truncate text-sm font-black text-[#3A1F16]">
                          {line.item.name}
                        </p>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#B93622]">
                            ৳{(unit * line.quantity).toFixed(2)}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => updateQty(line.item.id, -1)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#E7D4BA] bg-white font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
                            >
                              −
                            </button>
                            <span className="w-5 text-center text-xs font-black">
                              {line.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateQty(line.item.id, 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#E7D4BA] bg-white font-bold text-[#3A1F16] hover:bg-[#FDEDD3]"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="mt-5 space-y-3 border-t border-[#EFE1CE] pt-4">
              <div className="flex justify-between text-lg font-black text-[#3A1F16]">
                <span>Total</span>
                <span className="text-[#B93622]">৳{totalAmount.toFixed(2)}</span>
              </div>

              <div>
                <label
                  htmlFor="counterPaymentMethod"
                  className="mb-1 block text-xs font-bold uppercase text-[#6B4232]"
                >
                  Payment Method (Collected at Counter)
                </label>
                <select
                  id="counterPaymentMethod"
                  value={paymentMethod}
                  onChange={(e) => {
                    const next = e.target.value as "cash" | "bkash" | "nagad";
                    setPaymentMethod(next);
                    if (next === "cash") setTransactionId("");
                  }}
                  className="w-full rounded-xl border border-[#E7D4BA] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#B93622]"
                >
                  <option value="cash">Cash (Paid Immediately)</option>
                  <option value="bkash">bKash (Paid at Counter)</option>
                  <option value="nagad">Nagad (Paid at Counter)</option>
                </select>
              </div>

              {(paymentMethod === "bkash" || paymentMethod === "nagad") && (
                <div>
                  <label
                    htmlFor="counterTrxId"
                    className="mb-1 block text-xs font-bold uppercase text-[#6B4232]"
                  >
                    {paymentMethod === "bkash" ? "bKash" : "Nagad"} Transaction ID *
                  </label>
                  <input
                    id="counterTrxId"
                    type="text"
                    value={transactionId}
                    onChange={(e) => setTransactionId(e.target.value)}
                    placeholder="Enter TrxID (min 4 chars)"
                    className="w-full rounded-xl border border-[#E7D4BA] px-3 py-2.5 text-sm outline-none focus:border-[#B93622]"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="counterName"
                    className="mb-1 block text-xs font-bold text-[#6B4232]"
                  >
                    Customer Name
                  </label>
                  <input
                    id="counterName"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Walk-in (optional)"
                    className="w-full rounded-xl border border-[#E7D4BA] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="counterPhone"
                    className="mb-1 block text-xs font-bold text-[#6B4232]"
                  >
                    Phone
                  </label>
                  <input
                    id="counterPhone"
                    type="text"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-xl border border-[#E7D4BA] px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="counterPickupAt"
                  className="mb-1 block text-xs font-bold text-[#6B4232]"
                >
                  Fixed Pickup Time (optional)
                </label>
                <input
                  id="counterPickupAt"
                  type="datetime-local"
                  value={pickupAtLocal}
                  onChange={(e) => setPickupAtLocal(e.target.value)}
                  className="w-full rounded-xl border border-[#E7D4BA] px-3 py-2 text-xs"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleCreateCounterOrder()}
                disabled={submitting || selected.length === 0}
                className="w-full rounded-2xl bg-[#B93622] px-4 py-3.5 text-sm font-black text-white shadow-sm transition hover:bg-[#9F1D20] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Creating Counter Order..." : "CREATE COUNTER ORDER"}
              </button>
            </div>
          </aside>

          {/* RIGHT: Menu Picker */}
          <section className="rounded-3xl border border-[#F0DEC5] bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <h2 className="text-xl font-black text-[#3A1F16]">Add Food Items</h2>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search menu items..."
                className="w-full rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] px-4 py-2 text-sm outline-none focus:border-[#B93622] sm:w-64"
              />
            </div>

            {filteredItems.length === 0 ? (
              <p className="mt-8 text-center text-sm text-[#6B4232]">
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
                      className="flex items-center gap-3 rounded-2xl border border-[#EFE1CE] bg-[#FFF8ED] p-3 text-left transition hover:border-[#F4B41A] hover:bg-[#FDEDD3] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-white">
                        {item.image_url ? (
                          <img
                            src={item.image_url}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-[#6B4232]">
                            No img
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-black text-[#3A1F16]">
                          {item.name}
                        </p>
                        <p className="mt-0.5 text-xs font-bold text-[#B93622]">
                          ৳{finalPrice.toFixed(2)}
                          {item.discount_percentage > 0 && (
                            <span className="ml-1.5 text-[#6B4232]/60 line-through">
                              ৳{item.price.toFixed(2)}
                            </span>
                          )}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-black text-[#3A1F16] shadow-xs">
                        {item.is_available ? "+ Add" : "Out"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Token Slip ONLY on Counter POS creation (never Final Bill Receipt) */}
      <PrintOrderModal
        open={tokenSlipOpen}
        mode="token"
        lockMode="token"
        cafe={cafe}
        order={createdOrder}
        onClose={() => setTokenSlipOpen(false)}
        onSwitchMode={() => {}}
      />
    </main>
  );
}
