import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { isMissingSchemaError } from "@/lib/categories";
import { formatPublicDisplayToken } from "@/lib/display-token";

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Supabase server configuration is missing. Check NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
    );
  }
  return createServiceClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function authorizeAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: "You must be logged in.", status: 401 as const };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return { error: profileError.message, status: 500 as const };
  }

  if (profile?.role !== "admin") {
    return {
      error: "Only admins can view review comments.",
      status: 403 as const,
    };
  }

  return { user, status: 200 as const };
}

export async function GET(request: Request) {
  try {
    const auth = await authorizeAdmin();
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const url = new URL(request.url);
    const cafeId = url.searchParams.get("cafeId")?.trim() || null;
    const service = getServiceClient();

    if (cafeId) {
      const { data: comments, error } = await service
        .from("food_review_comments")
        .select(
          `
          id,
          food_rating_id,
          cafe_id,
          order_id,
          menu_item_id,
          student_id,
          comment,
          created_at,
          food_ratings ( rating ),
          menu_items ( name ),
          cafes ( name ),
          orders ( token_code, display_token_code ),
          profiles ( username, full_name )
        `
        )
        .eq("cafe_id", cafeId)
        .order("created_at", { ascending: false });

      if (error) {
        if (isMissingSchemaError(error)) {
          return NextResponse.json(
            { phase36Ready: false, comments: [] },
            { status: 200, headers: { "Cache-Control": "no-store" } }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      const rows = comments ?? [];
      const uniqueStudentIds = Array.from(
        new Set(rows.map((r) => String(r.student_id)).filter(Boolean))
      );

      const emailByStudentId = new Map<string, string>();
      await Promise.all(
        uniqueStudentIds.map(async (studentId) => {
          const { data } = await service.auth.admin.getUserById(studentId);
          if (data?.user?.email) {
            emailByStudentId.set(studentId, data.user.email);
          }
        })
      );

      const formatted = rows.map((row) => {
        const ratingObj = Array.isArray(row.food_ratings)
          ? row.food_ratings[0]
          : row.food_ratings;
        const itemObj = Array.isArray(row.menu_items)
          ? row.menu_items[0]
          : row.menu_items;
        const cafeObj = Array.isArray(row.cafes) ? row.cafes[0] : row.cafes;
        const orderObj = Array.isArray(row.orders)
          ? row.orders[0]
          : row.orders;
        const profileObj = Array.isArray(row.profiles)
          ? row.profiles[0]
          : row.profiles;

        const email = emailByStudentId.get(String(row.student_id)) ?? "";
        const nickname =
          profileObj?.username?.trim() ||
          profileObj?.full_name?.trim() ||
          email.split("@")[0] ||
          "Student";

        return {
          comment_id: row.id,
          food_rating_id: row.food_rating_id,
          cafe_id: row.cafe_id,
          cafe_name: cafeObj?.name ?? "Cafe",
          order_id: row.order_id,
          token_code: formatPublicDisplayToken({
            display_token_code: orderObj?.display_token_code,
            token_code: orderObj?.token_code,
          }),
          menu_item_id: row.menu_item_id,
          food_name: itemObj?.name ?? "Food item",
          rating: Number(ratingObj?.rating ?? 0),
          comment: row.comment,
          student_id: row.student_id,
          student_nickname: nickname,
          student_email: email,
          created_at: row.created_at,
        };
      });

      return NextResponse.json(
        { phase36Ready: true, comments: formatted },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    // List all cafes with private comment counts & public average rating summaries
    const [{ data: cafes, error: cafesErr }, { data: commentRows, error: commentsErr }, { data: ratingRows }] =
      await Promise.all([
        service
          .from("cafes")
          .select("id, name, logo_url, status")
          .order("name", { ascending: true }),
        service
          .from("food_review_comments")
          .select("cafe_id, created_at")
          .order("created_at", { ascending: false }),
        service.from("food_ratings").select("cafe_id, rating"),
      ]);

    if (cafesErr) {
      return NextResponse.json({ error: cafesErr.message }, { status: 500 });
    }

    if (commentsErr && isMissingSchemaError(commentsErr)) {
      return NextResponse.json(
        {
          phase36Ready: false,
          cafes: (cafes ?? []).map((c) => ({
            cafe_id: c.id,
            cafe_name: c.name,
            logo_url: c.logo_url,
            status: c.status,
            comment_count: 0,
            rating_count: 0,
            average_rating: null,
            latest_comment_at: null,
          })),
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (commentsErr) {
      return NextResponse.json({ error: commentsErr.message }, { status: 500 });
    }

    const commentCountByCafe = new Map<string, number>();
    const latestByCafe = new Map<string, string>();
    for (const row of commentRows ?? []) {
      const cid = String(row.cafe_id);
      commentCountByCafe.set(cid, (commentCountByCafe.get(cid) ?? 0) + 1);
      if (!latestByCafe.has(cid) && row.created_at) {
        latestByCafe.set(cid, String(row.created_at));
      }
    }

    const ratingAgg = new Map<string, { sum: number; count: number }>();
    for (const row of ratingRows ?? []) {
      const cid = String(row.cafe_id ?? "");
      const score = Number(row.rating);
      if (!cid || !Number.isFinite(score) || score < 1 || score > 5) continue;
      const cur = ratingAgg.get(cid) ?? { sum: 0, count: 0 };
      cur.sum += score;
      cur.count += 1;
      ratingAgg.set(cid, cur);
    }

    const summary = (cafes ?? [])
      .map((c) => {
        const agg = ratingAgg.get(c.id);
        return {
          cafe_id: c.id,
          cafe_name: c.name,
          logo_url: c.logo_url,
          status: c.status,
          comment_count: commentCountByCafe.get(c.id) ?? 0,
          rating_count: agg?.count ?? 0,
          average_rating:
            agg && agg.count > 0
              ? Number((agg.sum / agg.count).toFixed(1))
              : null,
          latest_comment_at: latestByCafe.get(c.id) ?? null,
        };
      })
      .sort((a, b) => {
        if (a.latest_comment_at && b.latest_comment_at) {
          return b.latest_comment_at.localeCompare(a.latest_comment_at);
        }
        if (a.latest_comment_at) return -1;
        if (b.latest_comment_at) return 1;
        return a.cafe_name.localeCompare(b.cafe_name);
      });

    return NextResponse.json(
      { phase36Ready: true, cafes: summary },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to load review comments.",
      },
      { status: 500 }
    );
  }
}
