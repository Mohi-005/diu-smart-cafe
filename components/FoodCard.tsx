import Link from "next/link";
import {
  calculateDiscountedPrice,
  clampDiscountPercentage,
} from "@/lib/categories";
import FavoriteFoodButton from "@/components/student/FavoriteFoodButton";

type FoodCardProps = {
  id: string;
  name: string;
  category: string;
  price: number;
  cafe: string;
  cafeId: string;
  available: boolean;
  imageUrl: string | null;
  discountPercentage: number;
  averageRating?: number | null;
  ratingCount?: number;
};

export default function FoodCard({
  id,
  name,
  category,
  price,
  cafe,
  cafeId,
  available,
  imageUrl,
  discountPercentage,
  averageRating = null,
  ratingCount = 0,
}: FoodCardProps) {
  const discount = clampDiscountPercentage(discountPercentage);
  const finalPrice = calculateDiscountedPrice(price, discount);

  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-3xl border border-brand-chocolate/10 bg-white shadow-sm transition duration-200 hover:-translate-y-1 hover:border-brand-yellow hover:shadow-xl hover:shadow-brand-chocolate/10">
      {/* Actual shopkeeper-uploaded product image ONLY; neutral placeholder when missing */}
      <div className="relative aspect-[4/3] overflow-hidden bg-brand-cream">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={name}
            loading="lazy"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center bg-gradient-to-br from-brand-cream to-brand-cream-deep px-4 text-center">
            <span className="rounded-xl border border-brand-chocolate/15 bg-white/80 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-brand-chocolate-soft">
              No image uploaded
            </span>
          </div>
        )}

        <div className="absolute right-3 top-3 z-10">
          <FavoriteFoodButton menuItemId={id} foodName={name} />
        </div>

        <span
          className={`absolute bottom-3 left-3 rounded-full px-2.5 py-1 text-[11px] font-extrabold shadow-sm ${
            available
              ? "bg-brand-yellow text-brand-chocolate"
              : "bg-brand-chocolate text-brand-cream"
          }`}
        >
          {available ? "Available" : "Sold Out"}
        </span>

        {discount > 0 && (
          <span className="absolute left-3 top-3 rounded-full bg-brand-red px-2.5 py-1 text-[11px] font-extrabold text-white shadow-sm">
            {discount}% OFF
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col p-5">
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-brand-red">
          {category}
        </p>

        <div className="mt-1 flex items-center justify-between gap-2">
          <h3 className="min-w-0 flex-1 line-clamp-1 text-lg font-black tracking-tight text-brand-chocolate">
            {name}
          </h3>

          {averageRating !== null && ratingCount > 0 ? (
            <p className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-extrabold text-brand-chocolate">
              <span aria-hidden="true" className="text-brand-yellow">
                ★
              </span>
              <span>{averageRating.toFixed(1)}/5</span>
              <span className="font-semibold text-brand-chocolate-soft">
                ({ratingCount})
              </span>
            </p>
          ) : (
            <p className="shrink-0 whitespace-nowrap text-[11px] font-medium text-brand-chocolate-soft/80">
              No ratings
            </p>
          )}
        </div>

        <Link
          href={`/cafes/${encodeURIComponent(cafeId)}`}
          className="mt-1 text-sm font-semibold text-brand-chocolate-soft transition hover:text-brand-red"
        >
          {cafe}
        </Link>

        <div className="mt-auto flex items-end justify-between gap-3 pt-5">
          <div>
            {discount > 0 && (
              <p className="text-xs font-semibold text-brand-chocolate-soft/70 line-through">
                ৳{price.toFixed(2)}
              </p>
            )}
            <p className="text-xl font-black text-brand-chocolate">
              ৳{finalPrice.toFixed(2)}
            </p>
          </div>

          {available ? (
            <Link
              href={`/menu?cafe=${encodeURIComponent(cafeId)}&item=${encodeURIComponent(id)}`}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-red px-4 py-2.5 text-xs font-extrabold text-white transition hover:bg-brand-red-dark"
            >
              Pre-Order
              <span aria-hidden="true">→</span>
            </Link>
          ) : (
            <span className="inline-flex cursor-not-allowed items-center justify-center rounded-xl bg-brand-cream-deep px-4 py-2.5 text-xs font-bold text-brand-chocolate-soft">
              Unavailable
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
