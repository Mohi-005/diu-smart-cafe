import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import CounterOrderForm from "@/components/shopkeeper/CounterOrderForm";

export default async function ShopkeeperCounterOrderPage() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profile?.role !== "shopkeeper" && profile?.role !== "admin") {
    redirect("/student");
  }

  const cafeQuery = supabase
    .from("cafes")
    .select("id, name, logo_url, phone_number, status, is_active")
    .eq("is_active", true);

  const { data: cafe } =
    profile?.role === "admin"
      ? await cafeQuery.order("name", { ascending: true }).limit(1).maybeSingle()
      : await cafeQuery.eq("shopkeeper_id", user.id).maybeSingle();

  if (!cafe) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-5">
        <div className="w-full max-w-xl rounded-3xl border border-amber-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-2xl font-black text-slate-950">
            No Active Shop Found
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            An active cafe must be assigned to your account before taking
            counter orders.
          </p>
        </div>
      </main>
    );
  }

  const { data: menuData } = await supabase
    .from("menu_items")
    .select(
      "id, name, price, discount_percentage, image_url, is_available, is_active"
    )
    .eq("cafe_id", cafe.id)
    .eq("is_active", true)
    .order("name", { ascending: true });

  const items = (menuData ?? []).map((item) => ({
    id: item.id,
    name: item.name,
    price: Number(item.price),
    discount_percentage: Number(item.discount_percentage ?? 0),
    image_url: item.image_url ?? null,
    is_available: Boolean(item.is_available),
  }));

  return (
    <CounterOrderForm
      cafe={{
        id: cafe.id,
        name: cafe.name,
        logo_url: cafe.logo_url ?? null,
        phone_number: cafe.phone_number ?? null,
      }}
      menuItems={items}
    />
  );
}
