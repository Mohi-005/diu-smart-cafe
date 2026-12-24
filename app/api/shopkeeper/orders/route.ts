import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { isMissingSchemaError } from "@/lib/categories";
import type {
  CafePrintInfo,
  OrderLineItem,
  PendingVerificationPayment,
  ShopkeeperQueueOrder,
} from "@/lib/shopkeeper-types";

type OrderAction =
  | "prepare"
  | "ready"
  | "remaining"
  | "collect"
  | "verify"
  | "reject";

type OrderActionBody = {
  action?: OrderAction;
  orderId?: string;
  paymentId?: string;
  reason?: string;
  paymentMethod?: string;
  transactionId?: string;
};

type AuthResult = {
  user: { id: string } | null;
  role: string | null;
  supabase: Awaited<ReturnType<typeof createServerClient>>;
  error?: string;
  status: number;
};

type RawOrderRow = {
  id: string;
  token_code: string;
  display_token_code?: string | null;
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
};

type RawPaymentRow = {
  id: string;
  order_id: string;
  payment_stage: string;
  amount: number | string;
  cashout_fee_amount?: number | string | null;
  charged_amount?: number | string | null;
  status: string;
  payment_method: string | null;
  transaction_id: string | null;
  submitted_at?: string | null;
  created_at: string;
};

type RawOrderItemRow = {
  order_id: string;
  menu_item_id: string;
  quantity: number | string;
  unit_price: number | string;
  original_unit_price?: number | string | null;
  discount_percentage?: number | string | null;
  subtotal: number | string;
  menu_items?: { name?: string | null } | { name?: string | null }[] | null;
};

async function getCurrentShopkeeper(): Promise<AuthResult> {
  const supabase = await createServerClient();

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      user: null,
      role: null,
      supabase,
      error: "Unauthorized.",
      status: 401,
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return {
      user: null,
      role: null,
      supabase,
      error: profileError.message,
      status: 500,
    };
  }

  const role = profile?.role ?? null;

  if (role !== "shopkeeper" && role !== "admin") {
    return {
      user: null,
      role,
      supabase,
      error: "You are not authorized to manage shop orders.",
      status: 403,
    };
  }

  return {
    user: { id: user.id },
    role,
    supabase,
    status: 200,
  };
}

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error("Supabase server environment variables are missing.");
  }

  return createServiceClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

async function loadShopkeeperPayload(userId: string, role: string) {
  const serviceSupabase = getServiceClient();

  let phase34Ready = true;
  let phase35Ready = true;

  // 1. Find authorized cafe(s)
  let cafeQueryExtended = serviceSupabase
    .from("cafes")
    .select(
      "id, name, logo_url, phone_number, preparation_capacity, shopkeeper_id, owner_id"
    )
    .eq("is_active", true);

  if (role !== "admin") {
    cafeQueryExtended = cafeQueryExtended.or(
      `shopkeeper_id.eq.${userId},owner_id.eq.${userId}`
    );
  }

  let cafeRows: Array<{
    id: string;
    name: string;
    logo_url: string | null;
    phone_number: string | null;
    preparation_capacity?: number | null;
  }> = [];

  const extCafeRes = await cafeQueryExtended;
  if (extCafeRes.error && isMissingSchemaError(extCafeRes.error)) {
    phase34Ready = false;
    let fallbackCafeQuery = serviceSupabase
      .from("cafes")
      .select("id, name, logo_url, phone_number, shopkeeper_id, owner_id")
      .eq("is_active", true);
    if (role !== "admin") {
      fallbackCafeQuery = fallbackCafeQuery.or(
        `shopkeeper_id.eq.${userId},owner_id.eq.${userId}`
      );
    }
    const fbCafeRes = await fallbackCafeQuery;
    if (fbCafeRes.error) {
      throw new Error(fbCafeRes.error.message);
    }
    cafeRows = fbCafeRes.data ?? [];
  } else if (extCafeRes.error) {
    throw new Error(extCafeRes.error.message);
  } else {
    cafeRows = extCafeRes.data ?? [];
  }

  if (cafeRows.length === 0) {
    return {
      cafe: null as CafePrintInfo | null,
      orders: [] as ShopkeeperQueueOrder[],
      pendingVerifications: [] as PendingVerificationPayment[],
      schemaReady: { phase34: phase34Ready, phase35: phase35Ready },
    };
  }

  const cafeIds = cafeRows.map((c) => c.id);
  const primaryCafe: CafePrintInfo = {
    id: cafeRows[0].id,
    name: cafeRows[0].name,
    logo_url: cafeRows[0].logo_url ?? null,
    phone_number: cafeRows[0].phone_number ?? null,
    preparation_capacity: Number(cafeRows[0].preparation_capacity ?? 1),
  };

  // 2. Load active + payment_pending orders for owned cafes
  const statuses = ["payment_pending", "confirmed", "preparing", "ready"];

  let orderRows: RawOrderRow[] = [];
  const extOrdersRes = await serviceSupabase
    .from("orders")
    .select(
      `
      id,
      token_code,
      display_token_code,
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
      cancellation_deadline_at
      `
    )
    .in("cafe_id", cafeIds)
    .in("status", statuses)
    .order("created_at", { ascending: false });

  if (extOrdersRes.error && isMissingSchemaError(extOrdersRes.error)) {
    phase35Ready = false;
    const fbOrdersRes = await serviceSupabase
      .from("orders")
      .select(
        `
        id,
        token_code,
        cafe_id,
        student_id,
        status,
        student_phone,
        total_amount,
        created_at,
        cancellation_deadline_at
        `
      )
      .in("cafe_id", cafeIds)
      .in("status", statuses)
      .order("created_at", { ascending: false });

    if (fbOrdersRes.error) {
      throw new Error(fbOrdersRes.error.message);
    }
    orderRows = (fbOrdersRes.data ?? []) as RawOrderRow[];
  } else if (extOrdersRes.error) {
    throw new Error(extOrdersRes.error.message);
  } else {
    orderRows = (extOrdersRes.data ?? []) as RawOrderRow[];
  }

  if (orderRows.length === 0) {
    return {
      cafe: primaryCafe,
      orders: [] as ShopkeeperQueueOrder[],
      pendingVerifications: [] as PendingVerificationPayment[],
      schemaReady: { phase34: phase34Ready, phase35: phase35Ready },
    };
  }

  const orderIds = orderRows.map((o) => o.id);
  const studentIds = [
    ...new Set(orderRows.map((o) => o.student_id).filter((id): id is string => Boolean(id))),
  ];

  // 3. Load profiles (handles nullable student_id safely), payments, and order_items in parallel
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
        `
        id,
        order_id,
        payment_stage,
        amount,
        cashout_fee_amount,
        charged_amount,
        status,
        payment_method,
        transaction_id,
        submitted_at,
        created_at
        `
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
        menu_items (
          name
        )
        `
      )
      .in("order_id", orderIds),
  ]);

  if (profilesRes.error) {
    throw new Error(profilesRes.error.message);
  }
  if (paymentsRes.error) {
    throw new Error(paymentsRes.error.message);
  }
  if (itemsRes.error) {
    throw new Error(itemsRes.error.message);
  }

  const profileMap = new Map<
    string,
    { full_name: string | null; phone_number: string | null }
  >();
  for (const p of profilesRes.data ?? []) {
    profileMap.set(p.id, {
      full_name: p.full_name ?? null,
      phone_number: p.phone_number ?? null,
    });
  }

  const itemsByOrder = new Map<string, OrderLineItem[]>();
  for (const raw of (itemsRes.data ?? []) as RawOrderItemRow[]) {
    const mi = Array.isArray(raw.menu_items)
      ? raw.menu_items[0]
      : raw.menu_items;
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

  const paymentsByOrder = new Map<string, RawPaymentRow[]>();
  for (const pay of (paymentsRes.data ?? []) as RawPaymentRow[]) {
    const list = paymentsByOrder.get(pay.order_id) ?? [];
    list.push(pay);
    paymentsByOrder.set(pay.order_id, list);
  }

  const activeOrders: ShopkeeperQueueOrder[] = [];
  const pendingVerifications: PendingVerificationPayment[] = [];

  for (const order of orderRows) {
    const orderPayments = paymentsByOrder.get(order.id) ?? [];
    const advancePayments = orderPayments.filter((p) => p.payment_stage === "advance");
    const remainingPayments = orderPayments.filter((p) => p.payment_stage === "remaining");

    const latestAdvance = advancePayments[0] ?? null;
    const latestRemaining = remainingPayments[0] ?? null;
    const paidAdvance = advancePayments.find((p) => p.status === "paid");
    const paidRemaining = remainingPayments.find((p) => p.status === "paid");

    const totalAmount = Number(order.total_amount ?? 0);
    const advancePaid = Number(paidAdvance?.amount ?? 0);
    const remainingPaid = Number(paidRemaining?.amount ?? 0);
    const remainingDue = Math.max(totalAmount - advancePaid - remainingPaid, 0);

    const student = order.student_id ? profileMap.get(order.student_id) : null;
    const orderItems = itemsByOrder.get(order.id) ?? [];

    // Pending verification queue (strictly payment_pending orders with submitted advance payments)
    if (
      order.status === "payment_pending" &&
      latestAdvance &&
      latestAdvance.status === "submitted"
    ) {
      pendingVerifications.push({
        payment_id: latestAdvance.id,
        order_id: order.id,
        cafe_id: order.cafe_id,
        token_code: order.token_code,
        display_token_code: order.display_token_code ?? null,
        order_source: order.order_source ?? "student_online",
        order_type: order.order_type ?? null,
        amount: Number(latestAdvance.amount ?? 0),
        total_amount: totalAmount,
        cashout_fee_amount: Number(latestAdvance.cashout_fee_amount ?? 0),
        charged_amount: Number(latestAdvance.charged_amount ?? latestAdvance.amount ?? 0),
        payment_method: latestAdvance.payment_method ?? null,
        transaction_id: latestAdvance.transaction_id ?? null,
        submitted_at: latestAdvance.submitted_at ?? latestAdvance.created_at ?? null,
        pickup_at: order.pickup_at ?? null,
        customer_name: student?.full_name ?? order.customer_name ?? null,
        customer_phone:
          order.student_phone ??
          order.customer_phone ??
          student?.phone_number ??
          null,
        items: orderItems,
      });
      continue;
    }

    if (["confirmed", "preparing", "ready"].includes(order.status)) {
      activeOrders.push({
        order_id: order.id,
        token_code: order.token_code,
        display_token_code: order.display_token_code ?? null,
        token_issue_date: order.token_issue_date ?? null,
        cafe_id: order.cafe_id,
        status: order.status,
        order_source: order.order_source ?? "student_online",
        order_type: order.order_type ?? null,
        pickup_mode: order.pickup_mode ?? "flexible",
        pickup_at: order.pickup_at ?? null,
        scheduled_start_at: order.scheduled_start_at ?? null,
        estimated_ready_at: order.estimated_ready_at ?? null,
        estimated_prep_minutes:
          order.estimated_prep_minutes !== undefined &&
          order.estimated_prep_minutes !== null
            ? Number(order.estimated_prep_minutes)
            : null,
        total_amount: totalAmount,
        advance_paid: advancePaid,
        remaining_due: remainingDue,
        created_at: order.created_at,
        cancellation_deadline_at: order.cancellation_deadline_at ?? null,
        advance_payment_id: latestAdvance?.id ?? null,
        advance_payment_status: latestAdvance?.status ?? null,
        advance_payment_method: latestAdvance?.payment_method ?? null,
        advance_transaction_id: latestAdvance?.transaction_id ?? null,
        advance_amount_submitted: latestAdvance ? Number(latestAdvance.amount ?? 0) : null,
        remaining_transaction_id: latestRemaining?.transaction_id ?? null,
        remaining_payment_method: latestRemaining?.payment_method ?? null,
        remaining_payment_status: latestRemaining?.status ?? null,
        student_id: order.student_id ?? null,
        student_name: student?.full_name ?? null,
        student_phone: order.student_phone ?? student?.phone_number ?? null,
        customer_name: order.customer_name ?? null,
        customer_phone: order.customer_phone ?? null,
        items: orderItems,
      });
    }
  }

  return {
    cafe: primaryCafe,
    orders: activeOrders,
    pendingVerifications,
    schemaReady: { phase34: phase34Ready, phase35: phase35Ready },
  };
}

export async function GET() {
  try {
    const auth = await getCurrentShopkeeper();

    if (!auth.user || auth.error || !auth.role) {
      return NextResponse.json(
        { error: auth.error || "Unauthorized." },
        {
          status: auth.status,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    const payload = await loadShopkeeperPayload(auth.user.id, auth.role);

    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Shopkeeper orders GET error:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to load shopkeeper orders.",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await getCurrentShopkeeper();

    if (!auth.user || auth.error) {
      return NextResponse.json(
        { error: auth.error || "Unauthorized." },
        { status: auth.status }
      );
    }

    const body = (await request.json()) as OrderActionBody;

    if (!body.action) {
      return NextResponse.json(
        { error: "Order action is required." },
        { status: 400 }
      );
    }

    let rpcName: string;
    let rpcArgs: Record<string, unknown>;

    switch (body.action) {
      case "verify": {
        if (!body.paymentId) {
          return NextResponse.json(
            { error: "Payment ID is required." },
            { status: 400 }
          );
        }
        rpcName = "verify_advance_payment";
        rpcArgs = { p_payment_id: body.paymentId };
        break;
      }

      case "reject": {
        if (!body.paymentId) {
          return NextResponse.json(
            { error: "Payment ID is required." },
            { status: 400 }
          );
        }
        const reason = body.reason?.trim() || "";
        if (!reason) {
          return NextResponse.json(
            { error: "A rejection reason is required." },
            { status: 400 }
          );
        }
        rpcName = "reject_advance_payment";
        rpcArgs = {
          p_payment_id: body.paymentId,
          p_reason: reason,
        };
        break;
      }

      case "prepare":
        if (!body.orderId) {
          return NextResponse.json(
            { error: "Order ID is required." },
            { status: 400 }
          );
        }
        rpcName = "prepare_instant_order";
        rpcArgs = { p_order_id: body.orderId };
        break;

      case "ready":
        if (!body.orderId) {
          return NextResponse.json(
            { error: "Order ID is required." },
            { status: 400 }
          );
        }
        rpcName = "update_shopkeeper_order_status";
        rpcArgs = { p_order_id: body.orderId, p_new_status: "ready" };
        break;

      case "remaining": {
        if (!body.orderId) {
          return NextResponse.json(
            { error: "Order ID is required." },
            { status: 400 }
          );
        }
        const paymentMethod = body.paymentMethod?.trim();
        const transactionId = body.transactionId?.trim() || null;

        if (
          !paymentMethod ||
          !["cash", "bkash", "nagad"].includes(paymentMethod)
        ) {
          return NextResponse.json(
            { error: "Valid remaining payment method is required." },
            { status: 400 }
          );
        }

        if (
          (paymentMethod === "bkash" || paymentMethod === "nagad") &&
          !transactionId
        ) {
          return NextResponse.json(
            { error: "Transaction ID is required for bKash or Nagad." },
            { status: 400 }
          );
        }

        rpcName = "mark_remaining_payment_paid";
        rpcArgs = {
          p_order_id: body.orderId,
          p_payment_method: paymentMethod,
          p_transaction_id: transactionId,
        };
        break;
      }

      case "collect":
        if (!body.orderId) {
          return NextResponse.json(
            { error: "Order ID is required." },
            { status: 400 }
          );
        }
        rpcName = "collect_order";
        rpcArgs = { p_order_id: body.orderId };
        break;

      default:
        return NextResponse.json(
          { error: "Unsupported order action." },
          { status: 400 }
        );
    }

    const { data, error } = await auth.supabase.rpc(rpcName, rpcArgs);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json(
      { success: true, result: data ?? null },
      { status: 200 }
    );
  } catch (error) {
    console.error("Shopkeeper orders POST error:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to update order.",
      },
      { status: 500 }
    );
  }
}
