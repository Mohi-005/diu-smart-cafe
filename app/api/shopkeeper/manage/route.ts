import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import {
  DEFAULT_GLOBAL_FOOD_CATEGORIES,
  isMissingSchemaError,
} from "@/lib/categories";

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Supabase server environment variables are missing.");
  }
  return createServiceClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function authorizeCafeAccess(cafeId?: string | null) {
  const supabase = await createServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: "Unauthorized.", status: 401 as const };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  const role = profile?.role ?? null;
  if (role !== "shopkeeper" && role !== "admin") {
    return {
      error: "Only shopkeepers or admins can manage cafe settings.",
      status: 403 as const,
    };
  }

  const service = getServiceClient();

  if (!cafeId) {
    return { error: "Cafe ID is required.", status: 400 as const };
  }

  const { data: cafe, error: cafeError } = await service
    .from("cafes")
    .select("id, shopkeeper_id, owner_id")
    .eq("id", cafeId)
    .maybeSingle();

  if (cafeError || !cafe) {
    return { error: "Cafe not found.", status: 404 as const };
  }

  const ownsCafe =
    role === "admin" ||
    cafe.shopkeeper_id === user.id ||
    cafe.owner_id === user.id;

  if (!ownsCafe) {
    return {
      error: "You are not allowed to manage another cafe.",
      status: 403 as const,
    };
  }

  return { user, role, cafeId: cafe.id, service, status: 200 as const };
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const cafeId = url.searchParams.get("cafeId");
    const auth = await authorizeCafeAccess(cafeId);

    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { service } = auth;
    let phase34Ready = true;

    const [{ data: globalCatData, error: globalCatErr }, cafeCapRes, itemMetaRes] =
      await Promise.all([
        service
          .from("global_food_categories")
          .select("id, slug, name, default_image_path, display_order, is_active")
          .eq("is_active", true)
          .order("display_order", { ascending: true }),
        service
          .from("cafes")
          .select("preparation_capacity")
          .eq("id", auth.cafeId)
          .maybeSingle(),
        service
          .from("menu_items")
          .select("id, global_food_category_id, preparation_minutes")
          .eq("cafe_id", auth.cafeId)
          .eq("is_active", true),
      ]);

    if (
      isMissingSchemaError(globalCatErr) ||
      isMissingSchemaError(cafeCapRes.error) ||
      isMissingSchemaError(itemMetaRes.error)
    ) {
      phase34Ready = false;
    }

    const globalCategories =
      !globalCatErr && Array.isArray(globalCatData) && globalCatData.length > 0
        ? globalCatData
        : DEFAULT_GLOBAL_FOOD_CATEGORIES;

    const itemMetaMap: Record<
      string,
      { global_food_category_id: string | null; preparation_minutes: number }
    > = {};

    if (!itemMetaRes.error && Array.isArray(itemMetaRes.data)) {
      for (const row of itemMetaRes.data) {
        itemMetaMap[row.id] = {
          global_food_category_id: row.global_food_category_id ?? null,
          preparation_minutes: Number(row.preparation_minutes ?? 5),
        };
      }
    }

    return NextResponse.json(
      {
        phase34Ready,
        preparationCapacity: !cafeCapRes.error
          ? Number(cafeCapRes.data?.preparation_capacity ?? 1)
          : 1,
        globalCategories,
        itemMeta: itemMetaMap,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to load settings.",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      cafeId?: string;
      name?: string;
    };

    const auth = await authorizeCafeAccess(body.cafeId);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const name = body.name?.trim() ?? "";
    if (!name || name.length < 2 || name.length > 60) {
      return NextResponse.json(
        { error: "Category name must be between 2 and 60 characters." },
        { status: 400 }
      );
    }

    const { data, error } = await auth.service
      .from("menu_categories")
      .insert({
        cafe_id: auth.cafeId,
        name,
      })
      .select("id, name")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, category: data }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to create category.",
      },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as {
      type?: "category" | "menu_item" | "capacity";
      cafeId?: string;
      categoryId?: string;
      name?: string;
      menuItemId?: string;
      globalFoodCategoryId?: string | null;
      preparationMinutes?: number;
      preparationCapacity?: number;
    };

    const auth = await authorizeCafeAccess(body.cafeId);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    if (body.type === "category") {
      const name = body.name?.trim() ?? "";
      if (!body.categoryId || !name || name.length < 2 || name.length > 60) {
        return NextResponse.json(
          { error: "Valid category ID and name (2-60 chars) are required." },
          { status: 400 }
        );
      }

      const { data, error } = await auth.service
        .from("menu_categories")
        .update({ name })
        .eq("id", body.categoryId)
        .eq("cafe_id", auth.cafeId)
        .select("id, name")
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ success: true, category: data });
    }

    if (body.type === "menu_item") {
      if (!body.menuItemId) {
        return NextResponse.json(
          { error: "Menu item ID is required." },
          { status: 400 }
        );
      }

      const updates: Record<string, unknown> = {};

      if (body.preparationMinutes !== undefined) {
        const mins = Number(body.preparationMinutes);
        if (!Number.isInteger(mins) || mins < 1 || mins > 180) {
          return NextResponse.json(
            { error: "Preparation minutes must be a whole number from 1 to 180." },
            { status: 400 }
          );
        }
        updates.preparation_minutes = mins;
      }

      if (body.globalFoodCategoryId !== undefined) {
        updates.global_food_category_id = body.globalFoodCategoryId || null;
      }

      if (Object.keys(updates).length === 0) {
        return NextResponse.json(
          { error: "No valid fields to update." },
          { status: 400 }
        );
      }

      const { error } = await auth.service
        .from("menu_items")
        .update(updates)
        .eq("id", body.menuItemId)
        .eq("cafe_id", auth.cafeId);

      if (error) {
        if (isMissingSchemaError(error)) {
          return NextResponse.json(
            {
              error:
                "Global category and preparation_minutes require applying Phase 34 migration first.",
            },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ success: true });
    }

    if (body.type === "capacity") {
      const capacity = Number(body.preparationCapacity);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) {
        return NextResponse.json(
          { error: "Preparation capacity must be a whole number from 1 to 100." },
          { status: 400 }
        );
      }

      const { error } = await auth.service
        .from("cafes")
        .update({ preparation_capacity: capacity })
        .eq("id", auth.cafeId);

      if (error) {
        if (isMissingSchemaError(error)) {
          return NextResponse.json(
            {
              error:
                "Kitchen preparation_capacity requires applying Phase 34 migration first.",
            },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ success: true, preparationCapacity: capacity });
    }

    return NextResponse.json(
      { error: "Invalid update type." },
      { status: 400 }
    );
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to save changes.",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    const cafeId = url.searchParams.get("cafeId");
    const categoryId = url.searchParams.get("categoryId");

    const auth = await authorizeCafeAccess(cafeId);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    if (!categoryId) {
      return NextResponse.json(
        { error: "Category ID is required." },
        { status: 400 }
      );
    }

    // Confirm category belongs to this cafe and has no active items using it
    const { data: cat } = await auth.service
      .from("menu_categories")
      .select("id")
      .eq("id", categoryId)
      .eq("cafe_id", auth.cafeId)
      .maybeSingle();

    if (!cat) {
      return NextResponse.json(
        { error: "Category not found for your cafe." },
        { status: 404 }
      );
    }

    const { count } = await auth.service
      .from("menu_items")
      .select("id", { count: "exact", head: true })
      .eq("cafe_id", auth.cafeId)
      .eq("category_id", categoryId)
      .eq("is_active", true);

    if ((count ?? 0) > 0) {
      return NextResponse.json(
        {
          error:
            "This category is still assigned to active food items. Reassign those items before deleting it.",
        },
        { status: 409 }
      );
    }

    const { error } = await auth.service
      .from("menu_categories")
      .delete()
      .eq("id", categoryId)
      .eq("cafe_id", auth.cafeId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to delete category.",
      },
      { status: 500 }
    );
  }
}
