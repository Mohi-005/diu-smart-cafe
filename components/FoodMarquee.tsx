"use client";

import Link from "next/link";
import { useState } from "react";

type MarqueeItem = {
  id: string;
  name: string;
  cafeId: string;
};

type FoodMarqueeProps = {
  items: MarqueeItem[];
};

export default function FoodMarquee({ items }: FoodMarqueeProps) {
  const [paused, setPaused] = useState(false);

  if (items.length === 0) {
    return null;
  }

  // Repeat list once inside the same track so CSS translateX(-50%) loops seamlessly
  const repeated = [...items, ...items];

  return (
    <section
      aria-label="Live menu food items"
      className="border-y border-brand-cream-deep bg-brand-chocolate py-3.5 text-brand-cream"
    >
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
        <span className="hidden shrink-0 rounded-full bg-brand-yellow px-3 py-1 text-[11px] font-black uppercase tracking-wider text-brand-chocolate sm:inline-flex">
          On the menu
        </span>

        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div
            className="food-marquee-track items-center gap-6"
            data-paused={paused ? "true" : "false"}
          >
            {repeated.map((item, idx) => {
              const isDuplicate = idx >= items.length;
              return (
                <Link
                  key={`${item.id}-${idx}`}
                  href={`/menu?cafe=${encodeURIComponent(item.cafeId)}&item=${encodeURIComponent(item.id)}`}
                  tabIndex={isDuplicate ? -1 : undefined}
                  aria-hidden={isDuplicate ? true : undefined}
                  className="inline-flex shrink-0 items-center gap-3 whitespace-nowrap text-sm font-extrabold tracking-wide text-brand-cream transition hover:text-brand-yellow"
                >
                  <span>{item.name}</span>
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-brand-yellow"
                  />
                </Link>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setPaused((current) => !current)}
          className="shrink-0 rounded-lg border border-brand-cream/30 bg-brand-cream/10 px-3 py-1.5 text-xs font-bold text-brand-cream transition hover:border-brand-yellow hover:text-brand-yellow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-yellow"
        >
          {paused ? "Play" : "Pause"}
        </button>
      </div>
    </section>
  );
}
