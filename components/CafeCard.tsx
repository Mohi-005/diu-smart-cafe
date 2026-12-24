import Link from "next/link";

type CafeCardProps = {
  id: string;
  name: string;
  description: string | null;
  location: string | null;
  logoUrl: string | null;
  status?: string | null;
  isActive?: boolean;
  averageRating?: number | null;
  ratingCount?: number;
};

function getStatusBadge(status?: string | null, isActive?: boolean) {
  if (isActive === false || status === "hidden" || status === "paused") {
    return {
      label: status === "paused" ? "Paused" : "Closed",
      className: "bg-red-50 text-brand-red border border-brand-red/20",
    };
  }

  return {
    label: "Open",
    className: "bg-brand-yellow/25 text-brand-chocolate border border-brand-yellow/50",
  };
}

export default function CafeCard({
  id,
  name,
  description,
  location,
  logoUrl,
  status = "active",
  isActive = true,
  averageRating = null,
  ratingCount = 0,
}: CafeCardProps) {
  const badge = getStatusBadge(status, isActive);

  return (
    <article className="group flex h-full flex-col rounded-3xl border border-brand-chocolate/10 bg-white p-6 shadow-sm transition duration-200 hover:-translate-y-1 hover:border-brand-yellow hover:shadow-xl hover:shadow-brand-chocolate/10">
      <div className="flex items-start justify-between gap-4">
        <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-brand-cream-deep bg-brand-cream text-brand-chocolate-soft">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={`${name} logo`}
              loading="lazy"
              className="h-full w-full object-contain p-2"
            />
          ) : (
            <span className="text-xs font-extrabold uppercase tracking-wider">
              Cafe
            </span>
          )}
        </div>

        <span
          className={`rounded-full px-3 py-1 text-xs font-extrabold ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>

      <div className="mt-5 flex-1">
        <h3 className="text-xl font-black tracking-tight text-brand-chocolate">
          <Link
            href={`/cafes/${encodeURIComponent(id)}`}
            className="transition hover:text-brand-red"
          >
            {name}
          </Link>
        </h3>

        <div className="mt-2">
          {averageRating !== null && ratingCount > 0 ? (
            <p className="inline-flex items-center gap-1.5 text-sm font-extrabold text-brand-chocolate">
              <span aria-hidden="true" className="text-brand-yellow">
                ★
              </span>
              <span>{averageRating.toFixed(1)}</span>
              <span className="text-xs font-semibold text-brand-chocolate-soft">
                ({ratingCount} {ratingCount === 1 ? "rating" : "ratings"})
              </span>
            </p>
          ) : (
            <p className="text-xs font-semibold text-brand-chocolate-soft">
              No ratings yet
            </p>
          )}
        </div>

        <p className="mt-3 line-clamp-2 text-sm leading-6 text-brand-chocolate-soft">
          {description || "Browse this cafe's available food menu and pre-order."}
        </p>

        {location && (
          <p className="mt-3 text-xs font-bold text-brand-chocolate-soft">
            Location: <span className="font-semibold">{location}</span>
          </p>
        )}
      </div>

      <div className="mt-6 flex items-center gap-2.5">
        <Link
          href={`/cafes/${encodeURIComponent(id)}`}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-brand-chocolate px-4 py-3 text-sm font-bold text-brand-cream transition hover:bg-brand-red"
        >
          View Cafe
          <span aria-hidden="true">→</span>
        </Link>

        <Link
          href={`/menu?cafe=${encodeURIComponent(id)}`}
          className="inline-flex items-center justify-center rounded-xl border border-brand-chocolate/20 bg-brand-cream px-4 py-3 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
        >
          Menu
        </Link>
      </div>
    </article>
  );
}
