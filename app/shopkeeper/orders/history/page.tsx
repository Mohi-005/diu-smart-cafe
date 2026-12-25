"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type CafePrintInfo,
  type ShopkeeperQueueOrder,
  formatDhakaDateTime,
  formatPaymentMethodLabel,
  getDisplayToken,
} from "@/lib/shopkeeper-types";
import PrintOrderModal, {
  type PrintMode,
} from "@/components/shopkeeper/PrintOrderModal";

function formatStatus(status: string) {
  switch (status) {
    case "collected":
      return "Collected";
    case "cancelled":
      return "Cancelled";
    default:
      return status.replaceAll("_", " ");
  }
}

export default function ShopkeeperOrderHistoryPage() {
  const [cafe, setCafe] = useState<CafePrintInfo>({
    id: "",
    name: "DIU Smart Cafe",
    logo_url: null,
    phone_number: null,
  });
  const [orders, setOrders] = useState<ShopkeeperQueueOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");

  const [printOrder, setPrintOrder] = useState<ShopkeeperQueueOrder | null>(null);
  const [printMode, setPrintMode] = useState<PrintMode>("token");
  const [printOpen, setPrintOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/shopkeeper/orders/history", {
        method: "GET",
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.error || "Unable to load order history.");
        setOrders([]);
        return;
      }
      if (json?.cafe) {
        setCafe(json.cafe as CafePrintInfo);
      }
      setOrders(
        Array.isArray(json?.orders) ? (json.orders as ShopkeeperQueueOrder[]) : []
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load order history."
      );
      setOrders([]);
    }
  }, []);

  useEffect(() => {
    async function initialLoad() {
      setLoading(true);
      await loadHistory();
      setLoading(false);
    }
    void initialLoad();
  }, [loadHistory]);

  const filteredOrders = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return orders;

    return orders.filter((order) =>
      [
        getDisplayToken(order),
        order.student_name,
        order.customer_name,
        order.student_phone,
        order.customer_phone,
        order.advance_transaction_id,
        order.remaining_transaction_id,
        order.order_id,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(query))
    );
  }, [orders, search]);

  return (
    <main className="min-h-screen bg-[#FFF8ED] px-4 py-8 text-[#3A1F16] sm:px-5 sm:py-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8 flex flex-col justify-between gap-5 md:flex-row md:items-end">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#B93622]">
              SHOPKEEPER &middot; {cafe.name}
            </p>
            <h1 className="mt-2 text-3xl font-black tracking-tight text-[#3A1F16]">
              Order History
            </h1>
            <p className="mt-2 text-sm text-[#6B4232]">
              Collected and cancelled orders for your cafe with full Token Slip
              and Payment Receipt printing.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadHistory()}
              className="rounded-xl border border-[#E7D4BA] bg-white px-4 py-2.5 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
            >
              Refresh
            </button>
            <Link
              href="/shopkeeper/orders"
              className="rounded-xl bg-[#B93622] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#9F1D20]"
            >
              Active Orders
            </Link>
            <Link
              href="/shopkeeper"
              className="rounded-xl bg-[#3A1F16] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#6B4232]"
            >
              Dashboard
            </Link>
          </div>
        </div>

        <section className="mb-6 rounded-2xl border border-[#F0DEC5] bg-white p-5 shadow-sm">
          <label
            htmlFor="shopkeeper-history-search"
            className="mb-2 block text-sm font-bold text-[#3A1F16]"
          >
            Search History
          </label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              id="shopkeeper-history-search"
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Display token, student name, phone, or TrxID"
              className="flex-1 rounded-xl border border-[#E7D4BA] bg-[#FFFBF6] px-4 py-3 text-sm outline-none focus:border-[#B93622]"
            />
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
          <p className="mt-3 text-xs font-semibold text-[#6B4232]">
            Showing {filteredOrders.length} of {orders.length} history orders
          </p>
        </section>

        {error && (
          <div className="mb-6 rounded-2xl border border-[#C8282B]/30 bg-red-50 p-4 text-sm font-semibold text-[#9F1D20]">
            {error}
          </div>
        )}

        {loading ? (
          <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center text-sm font-bold text-[#6B4232] shadow-sm">
            Loading order history...
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="rounded-3xl border border-[#F0DEC5] bg-white p-10 text-center shadow-sm">
            <h2 className="text-xl font-black text-[#3A1F16]">
              No history orders found
            </h2>
            <p className="mt-2 text-sm text-[#6B4232]">
              Matching collected or cancelled orders will appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {filteredOrders.map((order) => {
              const displayToken = getDisplayToken(order);
              const customerDisplay =
                order.student_name ||
                order.customer_name ||
                (order.order_source === "shopkeeper_counter"
                  ? "Walk-in Customer"
                  : "—");
              const phoneDisplay =
                order.student_phone || order.customer_phone || "—";
              const totalPaid =
                order.total_paid !== undefined
                  ? Number(order.total_paid)
                  : Number(order.advance_paid ?? 0);

              return (
                <article
                  key={order.order_id}
                  className="rounded-3xl border border-[#F0DEC5] bg-white p-6 shadow-sm"
                >
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="grid flex-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6B4232]">
                          Display Token
                        </p>
                        <p className="mt-1 text-2xl font-black text-[#3A1F16]">
                          {displayToken}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6B4232]">
                          Status
                        </p>
                        <p
                          className={`mt-1 text-sm font-black ${
                            order.status === "collected"
                              ? "text-emerald-700"
                              : "text-[#9F1D20]"
                          }`}
                        >
                          {formatStatus(order.status)}
                        </p>
                        {order.cancellation_reason && (
                          <p className="mt-0.5 text-xs text-[#9F1D20]">
                            Reason: {order.cancellation_reason}
                          </p>
                        )}
                      </div>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6B4232]">
                          Customer
                        </p>
                        <p className="mt-1 text-sm font-bold text-[#3A1F16]">
                          {customerDisplay}
                        </p>
                        <p className="text-xs text-[#6B4232]">{phoneDisplay}</p>
                      </div>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6B4232]">
                          Total / Paid
                        </p>
                        <p className="mt-1 text-sm font-black text-[#3A1F16]">
                          ৳{Number(order.total_amount).toFixed(2)}
                        </p>
                        <p className="text-xs font-semibold text-emerald-700">
                          Paid: ৳{totalPaid.toFixed(2)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6B4232]">
                          Date &amp; Method
                        </p>
                        <p className="mt-1 text-xs font-semibold text-[#3A1F16]">
                          {formatDhakaDateTime(order.created_at)}
                        </p>
                        <p className="text-xs text-[#6B4232]">
                          {formatPaymentMethodLabel(order.advance_payment_method)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 lg:shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setPrintOrder(order);
                          setPrintMode("token");
                          setPrintOpen(true);
                        }}
                        className="rounded-xl border border-[#E7D4BA] bg-[#FFF8ED] px-3.5 py-2 text-xs font-extrabold text-[#3A1F16] transition hover:bg-[#FDEDD3]"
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
                        className="rounded-xl bg-[#B93622] px-3.5 py-2 text-xs font-extrabold text-white transition hover:bg-[#9F1D20]"
                      >
                        Payment Receipt
                      </button>
                    </div>
                  </div>

                  {order.items.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-[#EFE1CE] pt-4">
                      {order.items.map((item, idx) => (
                        <span
                          key={`${item.menu_item_id}-${idx}`}
                          className="rounded-full border border-[#E7D4BA] bg-[#FFF8ED] px-3 py-1 text-xs font-bold text-[#3A1F16]"
                        >
                          {item.name} &times; {item.quantity}
                        </span>
                      ))}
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
        onClose={() => setPrintOpen(false)}
        onSwitchMode={(mode) => setPrintMode(mode)}
      />
    </main>
  );
}
