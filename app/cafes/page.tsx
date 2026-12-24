import { createClient } from "@/lib/supabase/server";
import { loadCafeRatingSummaries } from "@/lib/ratings";
import StudentHeader from "@/components/student/StudentHeader";
import CafeCard from "@/components/CafeCard";
import Footer from "@/components/Footer";

type CafeRow = {
  id: string;
  name: string;
  description: string | null;
  location: string | null;
  logo_url: string | null;
  status: string | null;
  is_active: boolean;
};

export default async function CafesPage() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let username: string | null = null;
  let fullName: string | null = null;
  let role: "student" | "shopkeeper" | "admin" | null = null;

  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("username, full_name, role")
      .eq("id", user.id)
      .maybeSingle();

    username = profile?.username ?? null;
    fullName = profile?.full_name ?? null;
    role = (profile?.role as "student" | "shopkeeper" | "admin" | null) ?? null;
  }

  const { data: cafesData, error } = await supabase
    .from("cafes")
    .select("id, name, description, location, logo_url, status, is_active")
    .eq("is_active", true)
    .order("name");

  const cafes = (cafesData ?? []) as CafeRow[];
  const ratingMap = await loadCafeRatingSummaries(
    supabase,
    cafes.map((cafe) => cafe.id)
  );

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <StudentHeader
        username={username}
        fullName={fullName}
        email={user?.email}
        role={role}
      />

      <section className="border-b border-brand-cream-deep bg-white">
        <div className="mx-auto max-w-7xl px-5 py-12 lg:px-8">
          <span className="inline-flex rounded-full bg-brand-yellow/25 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
            DIU Cafes
          </span>

          <h1 className="mt-3 text-4xl font-black tracking-tight text-brand-chocolate sm:text-5xl">
            Where do you want to order from?
          </h1>

          <p className="mt-4 max-w-2xl text-base leading-7 text-brand-chocolate-soft">
            Select a campus cafe to see its address, contact number, real
            ratings, shop-specific categories and live food menu.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-5 py-12 lg:px-8">
        {error ? (
          <div className="rounded-2xl border border-brand-red/30 bg-red-50 p-6 text-sm text-brand-red">
            <p className="font-bold">Unable to load cafes.</p>
            <p className="mt-2">{error.message}</p>
          </div>
        ) : cafes.length === 0 ? (
          <div className="rounded-3xl border border-brand-chocolate/10 bg-white p-12 text-center shadow-sm">
            <p className="text-xl font-black text-brand-chocolate">
              No Active Cafe Available
            </p>
            <p className="mt-2 text-sm text-brand-chocolate-soft">
              Please check again later.
            </p>
          </div>
        ) : (
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {cafes.map((cafe) => {
              const rating = ratingMap.get(cafe.id);
              return (
                <CafeCard
                  key={cafe.id}
                  id={cafe.id}
                  name={cafe.name}
                  description={cafe.description}
                  location={cafe.location}
                  logoUrl={cafe.logo_url}
                  status={cafe.status}
                  isActive={cafe.is_active}
                  averageRating={rating?.average_rating ?? null}
                  ratingCount={rating?.rating_count ?? 0}
                />
              );
            })}
          </div>
        )}
      </div>

      <Footer />
    </main>
  );
}
