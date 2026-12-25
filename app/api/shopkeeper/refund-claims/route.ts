import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { isMissingSchemaError } from "@/lib/categories";
import { formatPublicDisplayToken } from "@/lib/display-token";

type ResolveBody = {
  paymentId?: string;
  moneyReceived?: boolean;
  note?: string;
};

type OrderTokenMeta = {
  id: string;
  token_code: string | null;
  display_token_code?: string | null;
  token_prefix_snapshot?: string | null;
  token_sequence?: number | null;
};

async function requireShopkeeperOrAdmin() {
  const supabase = await createServerClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return { supabase, error: "Unauthorized.", status: 401 };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return { supabase, error: profileError.message, status: 500 };
  }

  if (profile?.role !== "shopkeeper" && profile?.role !== "admin") {
    return {
      supabase,
      error: "You are not authorized to access refund review claims.",
      status: 403,
    };
  }

  return { supabase, error: null, status: 200 };
}

export async function GET() {
  try {
    const auth = await requireShopkeeperOrAdmin();
    if (auth.error) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { data, error } = await auth.supabase.rpc("get_refund_review_claims");
    if (error) {
      return NextResponse.json(
        { error: error.message },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const rawClaims = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    const orderIds = Array.from(
      new Set(
        rawClaims
          .map((c) => (typeof c.order_id === "string" ? c.order_id : ""))
          .filter(Boolean)
      )
    );

    const tokenMap = new Map<string, OrderTokenMeta>();
    if (orderIds.length > 0) {
      const primaryTokenRes = await auth.supabase
        .from("orders")
        .select("id, token_code, display_token_code, token_prefix_snapshot, token_sequence")
        .in("id", orderIds);

      let tokenRows: OrderTokenMeta[] = [];
      if (!primaryTokenRes.error && Array.isArray(primaryTokenRes.data)) {
        tokenRows = primaryTokenRes.data as OrderTokenMeta[];
      } else if (primaryTokenRes.error && isMissingSchemaError(primaryTokenRes.error)) {
        const fallbackTokenRes = await auth.supabase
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

    const enrichedClaims = rawClaims.map((claim) => {
      const orderId = typeof claim.order_id === "string" ? claim.order_id : "";
      const meta = tokenMap.get(orderId);
      const safeDisplayToken = formatPublicDisplayToken({
        display_token_code:
          (typeof claim.display_token_code === "string" ? claim.display_token_code : null) ??
          meta?.display_token_code ??
          null,
        token_prefix_snapshot:
          (typeof claim.token_prefix_snapshot === "string" ? claim.token_prefix_snapshot : null) ??
          meta?.token_prefix_snapshot ??
          null,
        token_sequence:
          (typeof claim.token_sequence === "number" ? claim.token_sequence : null) ??
          meta?.token_sequence ??
          null,
        token_code:
          meta?.token_code ??
          (typeof claim.token_code === "string" ? claim.token_code : null),
      });

      return {
        ...claim,
        display_token_code: safeDisplayToken,
        token_prefix_snapshot: meta?.token_prefix_snapshot ?? null,
        token_sequence: meta?.token_sequence ?? null,
      };
    });

    return NextResponse.json(
      { claims: enrichedClaims },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Refund review claims GET error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unable to load refund review claims." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireShopkeeperOrAdmin();
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = (await request.json()) as ResolveBody;
    if (!body.paymentId || typeof body.moneyReceived !== "boolean") {
      return NextResponse.json(
        { error: "paymentId and boolean moneyReceived are required." },
        { status: 400 }
      );
    }

    const { data, error } = await auth.supabase.rpc(
      "resolve_unverified_payment_claim",
      {
        p_payment_id: body.paymentId,
        p_money_received: body.moneyReceived,
        p_note: body.note?.trim() || null,
      }
    );

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, result: data ?? null }, { status: 200 });
  } catch (err) {
    console.error("Refund review claims POST error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unable to resolve payment claim." },
      { status: 500 }
    );
  }
}
