"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { useCart } from "@/components/student/CartProvider";
import { createClient } from "@/lib/supabase/client";

export default function CartPage() {
  const router = useRouter();
  const loginDialogRef = useRef<HTMLDialogElement | null>(null);

  const [checkingAccess, setCheckingAccess] =
    useState(true);

  const [checkingCheckout, setCheckingCheckout] =
    useState(false);

  // Light-dismiss fallback for browsers without native <dialog closedby="any">
  useEffect(() => {
    const dialog = loginDialogRef.current;
    if (!dialog) {
      return;
    }

    const handleClose = () => {
      // Reset returnValue so stale values never leak across Esc / cancel dismissals
      dialog.returnValue = "";
    };

    dialog.addEventListener("close", handleClose);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => {
        dialog.removeEventListener("close", handleClose);
      };
    }

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    let pressedOutside = false;

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", handlePointerDown);
    dialog.addEventListener("pointerup", handlePointerUp);

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("pointerdown", handlePointerDown);
      dialog.removeEventListener("pointerup", handlePointerUp);
    };
  }, [checkingAccess]);

  useEffect(() => {
    let mounted = true;

    async function checkAccess() {
      const supabase = createClient();

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        if (mounted) {
          setCheckingAccess(false);
        }

        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("role, is_frozen")
        .eq("id", user.id)
        .maybeSingle();

      if (!mounted) {
        return;
      }

      if (profile?.role === "shopkeeper") {
        router.replace("/shopkeeper");
        return;
      }

      if (profile?.role === "admin") {
        router.replace("/admin");
        return;
      }

      if (profile?.role !== "student" || profile.is_frozen === true) {
        router.replace("/login");
        return;
      }

      setCheckingAccess(false);
    }

    checkAccess();

    return () => {
      mounted = false;
    };
  }, [router]);

  const {
    items,
    itemCount,
    totalAmount,
    cafeName,
    increaseQuantity,
    decreaseQuantity,
    removeFromCart,
    clearCart,
  } = useCart();

  async function handleContinueToCheckout() {
    if (checkingCheckout) {
      return;
    }

    setCheckingCheckout(true);

    try {
      const supabase = createClient();

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        loginDialogRef.current?.showModal();
        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("role, is_frozen")
        .eq("id", user.id)
        .maybeSingle();

      if (profile?.role === "shopkeeper") {
        router.push("/shopkeeper");
        return;
      }

      if (profile?.role === "admin") {
        router.push("/admin");
        return;
      }

      if (profile?.role !== "student" || profile.is_frozen === true) {
        loginDialogRef.current?.showModal();
        return;
      }

      router.push("/checkout");
    } finally {
      setCheckingCheckout(false);
    }
  }

  if (checkingAccess) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-brand-cream">
        <p className="text-sm font-bold text-brand-chocolate-soft">
          Checking your account...
        </p>
      </main>
    );
  }

  if (items.length === 0) {
    return (
      <main className="min-h-screen bg-brand-cream text-brand-chocolate">
        <header className="border-b border-brand-cream-deep bg-white">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 lg:px-8">
            <Link href="/" className="shrink-0">
              <p className="text-xl font-black text-brand-chocolate">
                DIU{" "}
                <span className="text-brand-red">
                  Smart Cafe
                </span>
              </p>

              <p className="text-xs text-brand-chocolate-soft">
                Your Cart
              </p>
            </Link>

            <Link
              href="/menu"
              className="rounded-xl bg-brand-red px-4 py-2.5 text-sm font-bold text-white transition hover:bg-brand-red-dark"
            >
              Browse Menu
            </Link>
          </div>
        </header>

        <div className="mx-auto flex min-h-[70vh] max-w-2xl items-center justify-center px-5 py-12">
          <div className="w-full rounded-3xl border border-brand-chocolate/10 bg-white p-8 text-center shadow-sm sm:p-10">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-2xl bg-brand-cream text-xs font-extrabold uppercase tracking-wider text-brand-chocolate-soft">
              Cart
            </div>

            <p className="mt-6 text-xs font-extrabold uppercase tracking-wider text-brand-red">
              Your cart
            </p>

            <h1 className="mt-2 text-2xl font-black tracking-tight text-brand-chocolate sm:text-3xl">
              Your cart is empty
            </h1>

            <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-brand-chocolate-soft">
              Browse DIU cafes and menus as a guest, and add your favorite items
              to your cart. Login is only required at checkout.
            </p>

            <Link
              href="/menu"
              className="mt-7 inline-flex items-center gap-2 rounded-xl bg-brand-red px-6 py-3 text-sm font-bold text-white transition hover:bg-brand-red-dark"
            >
              Browse Menu
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-brand-cream text-brand-chocolate">
      <header className="border-b border-brand-cream-deep bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 lg:px-8">
          <Link href="/" className="shrink-0">
            <p className="text-xl font-black text-brand-chocolate">
              DIU{" "}
              <span className="text-brand-red">
                Smart Cafe
              </span>
            </p>

            <p className="text-xs text-brand-chocolate-soft">
              Your Cart
            </p>
          </Link>

          <Link
            href="/menu"
            className="rounded-xl border border-brand-chocolate/20 bg-brand-cream px-4 py-2.5 text-sm font-bold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
          >
            Continue Shopping
          </Link>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-5 py-10 lg:px-8 lg:py-12">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <span className="inline-flex rounded-full bg-brand-yellow/30 px-3.5 py-1 text-xs font-extrabold uppercase tracking-wider text-brand-chocolate">
              Pre-order cart
            </span>

            <h1 className="mt-3 text-3xl font-black tracking-tight text-brand-chocolate sm:text-4xl">
              Review your order
            </h1>

            <p className="mt-3 text-sm font-semibold text-brand-chocolate-soft sm:text-base">
              {cafeName || "Selected cafe"}
            </p>
          </div>

          <button
            type="button"
            onClick={clearCart}
            className="w-fit rounded-xl border border-brand-red/30 bg-white px-4 py-2.5 text-sm font-bold text-brand-red transition hover:bg-red-50"
          >
            Clear Cart
          </button>
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_360px]">
          <section className="overflow-hidden rounded-3xl border border-brand-chocolate/10 bg-white shadow-sm">
            <div className="border-b border-brand-cream-deep px-6 py-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="font-black text-brand-chocolate">
                    {itemCount} item
                    {itemCount !== 1 ? "s" : ""}
                  </h2>

                  <p className="mt-1 text-xs text-brand-chocolate-soft">
                    All items are from one selected cafe.
                  </p>
                </div>

                <span className="rounded-full bg-brand-cream px-3 py-1.5 text-xs font-bold text-brand-chocolate">
                  {cafeName || "Cafe selected"}
                </span>
              </div>
            </div>

            <div className="divide-y divide-brand-cream-deep">
              {items.map((item) => (
                <article
                  key={item.id}
                  className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center"
                >
                  <div className="h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-brand-cream">
                    {item.image_url ? (
                      <img
                        src={item.image_url}
                        alt={item.name}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center px-2 text-center text-[10px] font-bold uppercase tracking-wider text-brand-chocolate-soft">
                        No image
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <h3 className="font-black text-brand-chocolate">
                      {item.name}
                    </h3>

                    <p className="mt-1 text-sm text-brand-chocolate-soft">
                      ৳{item.price.toFixed(2)} each
                    </p>

                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        aria-label={`Decrease quantity of ${item.name}`}
                        onClick={() =>
                          decreaseQuantity(item.id)
                        }
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-brand-chocolate/20 text-lg font-bold text-brand-chocolate transition hover:bg-brand-cream"
                      >
                        −
                      </button>

                      <span className="flex min-w-8 justify-center text-center text-sm font-bold text-brand-chocolate">
                        {item.quantity}
                      </span>

                      <button
                        type="button"
                        aria-label={`Increase quantity of ${item.name}`}
                        onClick={() =>
                          increaseQuantity(item.id)
                        }
                        disabled={item.quantity >= 20}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-brand-chocolate/20 text-lg font-bold text-brand-chocolate transition hover:bg-brand-cream disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        +
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          removeFromCart(item.id)
                        }
                        className="ml-1 rounded-lg px-2 py-2 text-xs font-bold text-brand-red transition hover:bg-red-50 hover:text-brand-red-dark sm:ml-3"
                      >
                        Remove
                      </button>
                    </div>

                    {item.quantity >= 20 && (
                      <p className="mt-2 text-xs font-semibold text-brand-red">
                        Maximum quantity is 20.
                      </p>
                    )}
                  </div>

                  <div className="shrink-0 text-left sm:text-right">
                    <p className="text-xs font-semibold text-brand-chocolate-soft">
                      Subtotal
                    </p>

                    <p className="mt-1 text-lg font-black text-brand-chocolate">
                      ৳
                      {(item.price * item.quantity).toFixed(
                        2
                      )}
                    </p>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <aside className="h-fit rounded-3xl border border-brand-chocolate/10 bg-white p-6 shadow-sm lg:sticky lg:top-24">
            <h2 className="text-xl font-black text-brand-chocolate">
              Order Summary
            </h2>

            <div className="mt-6 space-y-4 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-brand-chocolate-soft">
                  Items
                </span>

                <span className="font-bold text-brand-chocolate">
                  {itemCount}
                </span>
              </div>

              <div className="flex justify-between gap-4">
                <span className="text-brand-chocolate-soft">
                  Food subtotal
                </span>

                <span className="font-bold text-brand-chocolate">
                  ৳{totalAmount.toFixed(2)}
                </span>
              </div>

              <div className="rounded-2xl border border-brand-yellow/50 bg-brand-cream-deep/70 p-4">
                <div className="flex justify-between gap-4">
                  <span className="text-sm font-bold text-brand-chocolate">
                    Advance payment
                  </span>

                  <span className="text-sm font-black text-brand-red">
                    ৳{(totalAmount * 0.5).toFixed(2)}
                  </span>
                </div>

                <p className="mt-1 text-xs leading-5 text-brand-chocolate-soft">
                  50% advance payment is required during checkout.
                </p>
              </div>

              <div className="border-t border-brand-cream-deep pt-4">
                <div className="flex justify-between gap-4">
                  <span className="font-bold text-brand-chocolate">
                    Total
                  </span>

                  <span className="text-xl font-black text-brand-chocolate">
                    ৳{totalAmount.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleContinueToCheckout}
              disabled={checkingCheckout}
              className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-red px-5 py-3.5 text-center text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark disabled:cursor-not-allowed disabled:opacity-60"
            >
              {checkingCheckout ? "Checking account..." : "Continue to Checkout"}
              {!checkingCheckout && (
                <span aria-hidden="true">→</span>
              )}
            </button>

            <div className="mt-4 rounded-2xl border border-brand-cream-deep bg-brand-cream p-4">
              <p className="text-xs font-bold text-brand-chocolate">
                Next step
              </p>

              <p className="mt-1 text-xs leading-5 text-brand-chocolate-soft">
                Guests keep their cart saved automatically. Sign in or register
                at checkout to confirm your order.
              </p>
            </div>
          </aside>
        </div>
      </div>

      {/* Native modal dialog shown to guests only when proceeding to checkout */}
      <dialog
        ref={loginDialogRef}
        closedby="any"
        aria-labelledby="checkout-login-title"
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-3xl border border-brand-chocolate/15 bg-white p-0 text-brand-chocolate shadow-2xl"
      >
        <div className="p-7 sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <span className="inline-flex rounded-full bg-brand-yellow/30 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-brand-chocolate">
              Checkout requires login
            </span>

            <form method="dialog">
              <button
                type="submit"
                value="close"
                aria-label="Close login prompt"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-brand-chocolate/15 text-sm font-bold text-brand-chocolate-soft transition hover:bg-brand-cream hover:text-brand-chocolate"
              >
                ×
              </button>
            </form>
          </div>

          <h1
            id="checkout-login-title"
            className="mt-4 text-2xl font-black tracking-tight text-brand-chocolate"
          >
            You need to login first
          </h1>

          <p className="mt-2 text-sm leading-6 text-brand-chocolate-soft">
            Your cart ({itemCount} item{itemCount !== 1 ? "s" : ""} from{" "}
            {cafeName || "your selected cafe"}) is safely saved. Login or
            register to continue straight to checkout.
          </p>

          <div className="mt-6 flex flex-col gap-3">
            <Link
              href="/login?redirect=/checkout"
              autoFocus
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand-red px-5 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-brand-red-dark"
            >
              Login to Checkout
              <span aria-hidden="true">→</span>
            </Link>

            <Link
              href="/signup?redirect=/checkout"
              className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-brand-chocolate/20 bg-brand-cream px-5 py-3 text-sm font-extrabold text-brand-chocolate transition hover:border-brand-chocolate hover:bg-brand-cream-deep"
            >
              Register New Account
            </Link>

            <form method="dialog" className="mt-1">
              <button
                type="submit"
                value="cancel"
                className="w-full rounded-xl px-4 py-2 text-xs font-bold text-brand-chocolate-soft transition hover:bg-brand-cream hover:text-brand-chocolate"
              >
                Keep browsing my cart
              </button>
            </form>
          </div>
        </div>
      </dialog>
    </main>
  );
}