import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { isMissingSchemaError } from "@/lib/categories";
import {
  type CafePrintInfo,
  type OrderLineItem,
  type ShopkeeperQueueOrder,
  deriveOrderLifecycleStage,
} from "@/lib/shopkeeper-types";

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error("Supabase server environment variables are missing.");
  }
  return createServiceClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

type RawHistoryOrder = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
  token_issue_date?: string | null;
  cafe_id: string;
  student_id: string | null;
  status: string;
  order_source?: string | null;
  order_type?: string | null;
  pickup_mode?: string | null;
  pickup_at?: string | null;
  scheduled_start_at?: string | null;
  estimated_ready_at?: string | null;
  estimated_prep_minutes?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  student_phone?: string | null;
  total_amount: number | string;
  created_at: string;
  cancellation_deadline_at: string | null;
  cancellation_reason?: string | null;
  fully_paid_at?: string | null;
  bill_slip_ready_at?: string | null;
};

type RawPayment = {
  id: string;
  order_id: string;
  payment_stage: string;
  amount: number | string;
  status: string;
  payment_method: string | null;
  transaction_id: string | null;
  submitted_at?: string | null;
  verified_at?: string | null;
  refund_status?: string | null;
  created_at: string;
};

type RawOrderItem = {
  order_id: string;
  menu_item_id: string;
  quantity: number | string;
  unit_price: number | string;
  original_unit_price?: number | string | null;
  discount_percentage?: number | string | null;
  subtotal: number | string;
  menu_items?: { name?: string | null } | { name?: string | null }[] | null;
};

export async function GET() {
  try {
    const supabase = await createServerClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return NextResponse.json(
        { error: "Unauthorized." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    if (profileError) {
      return NextResponse.json(
        { error: profileError.message },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const role = profile?.role ?? null;
    if (role !== "shopkeeper" && role !== "admin") {
      return NextResponse.json(
        { error: "You are not authorized to view shopkeeper order history." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const serviceSupabase = getServiceClient();

    let cafeQuery = serviceSupabase
      .from("cafes")
      .select("id, name, logo_url, phone_number, shopkeeper_id, owner_id")
      .eq("is_active", true);

    if (role !== "admin") {
      cafeQuery = cafeQuery.or(`shopkeeper_id.eq.${user.id},owner_id.eq.${user.id}`);
    }

    const { data: cafeRows, error: cafeError } = await cafeQuery;
    if (cafeError) {
      throw new Error(cafeError.message);
    }

    if (!cafeRows || cafeRows.length === 0) {
      return NextResponse.json(
        { cafe: null, orders: [] },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const cafeIds = cafeRows.map((c) => c.id);
    const primaryCafe: CafePrintInfo = {
      id: cafeRows[0].id,
      name: cafeRows[0].name,
      logo_url: cafeRows[0].logo_url ?? null,
      phone_number: cafeRows[0].phone_number ?? null,
    };

    let orderRows: RawHistoryOrder[] = [];
    const extRes = await serviceSupabase
      .from("orders")
      .select(
        `
        id,
        token_code,
        display_token_code,
        token_prefix_snapshot,
        token_sequence,
        token_issue_date,
        cafe_id,
        student_id,
        status,
        order_source,
        order_type,
        pickup_mode,
        pickup_at,
        scheduled_start_at,
        estimated_ready_at,
        estimated_prep_minutes,
        customer_name,
        customer_phone,
        student_phone,
        total_amount,
        created_at,
        cancellation_deadline_at,
        cancellation_reason,
        fully_paid_at,
        bill_slip_ready_at
        `
      )
      .in("cafe_id", cafeIds)
      .in("status", ["collected", "cancelled"])
      .order("created_at", { ascending: false })
      .limit(200);

    if (extRes.error && isMissingSchemaError(extRes.error)) {
      const fbRes = await serviceSupabase
        .from("orders")
        .select(
          `
          id,
          token_code,
          display_token_code,
          token_prefix_snapshot,
          token_sequence,
          token_issue_date,
          cafe_id,
          student_id,
          status,
          order_source,
          order_type,
          pickup_mode,
          pickup_at,
          customer_name,
          customer_phone,
          student_phone,
          total_amount,
          created_at,
          cancellation_deadline_at
          `
        )
        .in("cafe_id", cafeIds)
        .in("status", ["collected", "cancelled"])
        .order("created_at", { ascending: false })
        .limit(200);
      if (fbRes.error) {
        throw new Error(fbRes.error.message);
      }
      orderRows = (fbRes.data ?? []) as RawHistoryOrder[];
    } else if (extRes.error) {
      throw new Error(extRes.error.message);
    } else {
      orderRows = (extRes.data ?? []) as RawHistoryOrder[];
    }

    if (orderRows.length === 0) {
      return NextResponse.json(
        { cafe: primaryCafe, orders: [] },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const orderIds = orderRows.map((o) => o.id);
    const studentIds = [
      ...new Set(orderRows.map((o) => o.student_id).filter((id): id is string => Boolean(id))),
    ];

    const [profilesRes, paymentsRes, itemsRes] = await Promise.all([
      studentIds.length > 0
        ? serviceSupabase
            .from("profiles")
            .select("id, full_name, phone_number")
            .in("id", studentIds)
        : Promise.resolve({ data: [], error: null }),
      serviceSupabase
        .from("payments")
        .select(
          "id, order_id, payment_stage, amount, status, payment_method, transaction_id, submitted_at, verified_at, refund_status, created_at"
        )
        .in("order_id", orderIds)
        .order("created_at", { ascending: false }),
      serviceSupabase
        .from("order_items")
        .select(
          `
          order_id,
          menu_item_id,
          quantity,
          unit_price,
          original_unit_price,
          discount_percentage,
          subtotal,
          menu_items ( name )
          `
        )
        .in("order_id", orderIds),
    ]);

    if (profilesRes.error) throw new Error(profilesRes.error.message);
    if (paymentsRes.error) throw new Error(paymentsRes.error.message);
    if (itemsRes.error) throw new Error(itemsRes.error.message);

    const profileMap = new Map<string, { full_name: string | null; phone_number: string | null }>();
    for (const p of profilesRes.data ?? []) {
      profileMap.set(p.id, { full_name: p.full_name ?? null, phone_number: p.phone_number ?? null });
    }

    const itemsByOrder = new Map<string, OrderLineItem[]>();
    for (const raw of (itemsRes.data ?? []) as RawOrderItem[]) {
      const mi = Array.isArray(raw.menu_items) ? raw.menu_items[0] : raw.menu_items;
      const list = itemsByOrder.get(raw.order_id) ?? [];
      list.push({
        menu_item_id: raw.menu_item_id,
        name: mi?.name ?? "Menu Item",
        quantity: Number(raw.quantity ?? 1),
        original_unit_price: Number(raw.original_unit_price ?? raw.unit_price ?? 0),
        discount_percentage: Number(raw.discount_percentage ?? 0),
        unit_price: Number(raw.unit_price ?? 0),
        subtotal: Number(raw.subtotal ?? 0),
      });
      itemsByOrder.set(raw.order_id, list);
    }

    const paymentsByOrder = new Map<string, RawPayment[]>();
    for (const pay of (paymentsRes.data ?? []) as RawPayment[]) {
      const list = paymentsByOrder.get(pay.order_id) ?? [];
      list.push(pay);
      paymentsByOrder.set(pay.order_id, list);
    }

    const orders: ShopkeeperQueueOrder[] = orderRows.map((order) => {
      const orderPayments = paymentsByOrder.get(order.id) ?? [];
      const adv = orderPayments.filter((p) => p.payment_stage === "advance");
      const rem = orderPayments.filter((p) => p.payment_stage === "remaining");
      const latestAdv = adv[0] ?? null;
      const latestRem = rem[0] ?? null;
      const advancePaid = adv
        .filter((p) => p.status === "paid")
        .reduce((sum, p) => sum + Number(p.amount ?? 0), 0);
      const remainingPaid = rem
        .filter((p) => p.status === "paid")
        .reduce((sum, p) => sum + Number(p.amount ?? 0), 0);
      const totalAmount = Number(order.total_amount ?? 0);
      const totalPaid = Math.round((advancePaid + remainingPaid) * 100) / 100;
      const remainingDue = Math.max(Math.round((totalAmount - totalPaid) * 100) / 100, 0);
      const student = order.student_id ? profileMap.get(order.student_id) : null;

      return {
        order_id: order.id,
        token_code: order.token_code,
        display_token_code: order.display_token_code ?? null,
        token_prefix_snapshot: order.token_prefix_snapshot ?? null,
        token_sequence: order.token_sequence ?? null,
        token_issue_date: order.token_issue_date ?? null,
        cafe_id: order.cafe_id,
        status: order.status,
        lifecycle_stage: deriveOrderLifecycleStage({
          status: order.status,
          total_amount: totalAmount,
          total_paid: totalPaid,
          advance_paid: advancePaid,
          remaining_due: remainingDue,
          advance_payment_status: latestAdv?.status ?? null,
          remaining_payment_status: latestRem?.status ?? null,
          refund_status: latestAdv?.refund_status ?? null,
        }),
        order_source: order.order_source ?? "student_online",
        order_type: order.order_type ?? null,
        pickup_mode: order.pickup_mode ?? "flexible",
        pickup_at: order.pickup_at ?? null,
        scheduled_start_at: order.scheduled_start_at ?? null,
        estimated_ready_at: order.estimated_ready_at ?? null,
        estimated_prep_minutes:
          order.estimated_prep_minutes != null ? Number(order.estimated_prep_minutes) : null,
        total_amount: totalAmount,
        advance_paid: advancePaid,
        total_paid: totalPaid,
        remaining_due: remainingDue,
        created_at: order.created_at,
        cancellation_deadline_at: order.cancellation_deadline_at ?? null,
        cancellation_reason: order.cancellation_reason ?? null,
        fully_paid_at: order.fully_paid_at ?? null,
        bill_slip_ready_at: order.bill_slip_ready_at ?? null,
        advance_payment_id: latestAdv?.id ?? null,
        advance_payment_status: latestAdv?.status ?? null,
        advance_payment_method: latestAdv?.payment_method ?? null,
        advance_transaction_id: latestAdv?.transaction_id ?? null,
        advance_amount_submitted: latestAdv ? Number(latestAdv.amount ?? 0) : null,
        advance_submitted_at: latestAdv?.submitted_at ?? null,
        advance_verified_at: latestAdv?.verified_at ?? null,
        remaining_payment_id: latestRem?.id ?? null,
        remaining_transaction_id: latestRem?.transaction_id ?? null,
        remaining_payment_method: latestRem?.payment_method ?? null,
        remaining_payment_status: latestRem?.status ?? null,
        remaining_amount_submitted: latestRem ? Number(latestRem.amount ?? 0) : null,
        remaining_submitted_at: latestRem?.submitted_at ?? null,
        remaining_verified_at: latestRem?.verified_at ?? null,
        refund_status: latestAdv?.refund_status ?? null,
        student_id: order.student_id ?? null,
        student_name: student?.full_name ?? null,
        student_phone: order.student_phone ?? student?.phone_number ?? null,
        customer_name: order.customer_name ?? null,
        customer_phone: order.customer_phone ?? null,
        items: itemsByOrder.get(order.id) ?? [],
      };
    });

    return NextResponse.json(
      { cafe: primaryCafe, orders },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Shopkeeper history GET error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unable to load order history." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
