const steps = [
  {
    number: "01",
    title: "Browse cafes & food",
    description:
      "Explore DIU cafes, global categories and live menus anytime — no login needed to browse or fill your cart.",
  },
  {
    number: "02",
    title: "Pre-order at checkout",
    description:
      "Sign in or register only when you are ready to checkout. Your cart stays saved and brings you right back.",
  },
  {
    number: "03",
    title: "Pick up hot & skip the line",
    description:
      "Get your order token, arrive when your break starts, and collect your meal with zero counter wait.",
  },
];

export default function HowItWorks() {
  return (
    <section
      id="how-it-works"
      className="scroll-mt-20 border-t border-brand-cream-deep bg-white"
    >
      <div className="mx-auto max-w-7xl px-5 py-16 sm:py-20 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex rounded-full bg-brand-yellow/25 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
            How it works
          </span>

          <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
            Three quick steps to a hot meal
          </h2>

          <p className="mt-3 text-sm leading-6 text-brand-chocolate-soft sm:text-base">
            Order ahead between classes and pick up when your food is ready.
          </p>
        </div>

        <div className="relative mt-12 grid gap-6 md:grid-cols-3 md:gap-8">
          <div
            aria-hidden="true"
            className="absolute left-[16.67%] right-[16.67%] top-7 hidden h-0.5 bg-brand-cream-deep md:block"
          />

          {steps.map((step) => (
            <div
              key={step.number}
              className="group relative rounded-3xl border border-brand-chocolate/10 bg-brand-cream p-6 transition duration-200 hover:-translate-y-1 hover:border-brand-yellow hover:bg-white hover:shadow-lg sm:p-7"
            >
              <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-red text-base font-black text-brand-yellow shadow-sm transition group-hover:bg-brand-chocolate">
                {step.number}
              </div>

              <h3 className="mt-6 text-lg font-black tracking-tight text-brand-chocolate">
                {step.title}
              </h3>

              <p className="mt-2 text-sm leading-6 text-brand-chocolate-soft">
                {step.description}
              </p>
            </div>
          ))}
        </div>

        <div className="mx-auto mt-10 max-w-3xl rounded-2xl border border-brand-yellow/50 bg-brand-cream-deep/70 px-5 py-4 text-center">
          <p className="text-sm font-bold leading-6 text-brand-chocolate">
            Guests can freely browse cafes, categories and add items to cart —
            login is only required when you check out.
          </p>
        </div>
      </div>
    </section>
  );
}
