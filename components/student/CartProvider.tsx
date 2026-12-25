"use client";

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { buildCrossCafeWarningMessage } from "./student-order-notifications";

export type CartItem = {
  id: string;
  name: string;
  price: number;
  image_url: string | null;
  cafe_id: string;
  cafe_name: string;
  quantity: number;
};

type AddToCartResult = {
  success: boolean;
  code?: "CROSS_CAFE_CONFLICT";
  message?: string;
};

type CrossCafeToastState = {
  cafeName: string;
  message: string;
  seq: number;
};

type CartContextType = {
  items: CartItem[];
  itemCount: number;
  totalAmount: number;
  cafeId: string | null;
  cafeName: string | null;
  addToCart: (item: CartItem) => AddToCartResult;
  increaseQuantity: (id: string) => void;
  decreaseQuantity: (id: string) => void;
  removeFromCart: (id: string) => void;
  clearCart: () => void;
};

const CartContext = createContext<CartContextType | undefined>(
  undefined
);

const CART_STORAGE_KEY = "diu-smart-cafe-cart";
const MAX_QUANTITY = 20;
const CROSS_CAFE_TOAST_DURATION_MS = 3000;

export function CartProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [isHydrated, setIsHydrated] = useState(false);
  const [crossCafeToast, setCrossCafeToast] =
    useState<CrossCafeToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef(0);

  const dismissCrossCafeToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setCrossCafeToast(null);
  }, []);

  const showCrossCafeToast = useCallback((currentCafeName: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    const seq = ++toastSeqRef.current;
    setCrossCafeToast({
      cafeName: currentCafeName,
      message: buildCrossCafeWarningMessage(currentCafeName),
      seq,
    });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setCrossCafeToast((current) => (current?.seq === seq ? null : current));
    }, CROSS_CAFE_TOAST_DURATION_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const hydrateTimer = window.setTimeout(() => {
      try {
        const savedCart = localStorage.getItem(CART_STORAGE_KEY);

        if (savedCart) {
          const parsedCart = JSON.parse(savedCart);

          if (Array.isArray(parsedCart)) {
            const safeCart = parsedCart
              .filter(
                (item) =>
                  item &&
                  typeof item.id === "string" &&
                  typeof item.name === "string" &&
                  typeof item.price === "number" &&
                  typeof item.cafe_id === "string" &&
                  typeof item.cafe_name === "string"
              )
              .map((item) => ({
                ...item,
                price: Math.max(0, Number(item.price)),
                quantity: Math.min(
                  MAX_QUANTITY,
                  Math.max(1, Number(item.quantity) || 1)
                ),
              }));

            setItems(safeCart);
          }
        }
      } catch {
        localStorage.removeItem(CART_STORAGE_KEY);
      } finally {
        setIsHydrated(true);
      }
    }, 0);

    return () => {
      window.clearTimeout(hydrateTimer);
    };
  }, []);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    localStorage.setItem(
      CART_STORAGE_KEY,
      JSON.stringify(items)
    );
  }, [items, isHydrated]);

  function addToCart(item: CartItem): AddToCartResult {
    /*
     * One cart = one cafe.
     *
     * A customer can order from another cafe after
     * completing/clearing the current cart.
     */
    if (
      items.length > 0 &&
      items[0].cafe_id !== item.cafe_id
    ) {
      const warningMessage = buildCrossCafeWarningMessage(items[0].cafe_name);
      showCrossCafeToast(items[0].cafe_name);
      return {
        success: false,
        code: "CROSS_CAFE_CONFLICT",
        message: warningMessage,
      };
    }

    const requestedQuantity = Math.min(
      MAX_QUANTITY,
      Math.max(1, Number(item.quantity) || 1)
    );

    setItems((currentItems) => {
      const existingItem = currentItems.find(
        (cartItem) => cartItem.id === item.id
      );

      if (existingItem) {
        return currentItems.map((cartItem) =>
          cartItem.id === item.id
            ? {
                ...cartItem,
                quantity: Math.min(
                  MAX_QUANTITY,
                  cartItem.quantity + requestedQuantity
                ),
              }
            : cartItem
        );
      }

      return [
        ...currentItems,
        {
          ...item,
          quantity: requestedQuantity,
        },
      ];
    });

    return {
      success: true,
      message: `${requestedQuantity} item${
        requestedQuantity > 1 ? "s" : ""
      } added to cart.`,
    };
  }

  function increaseQuantity(id: string) {
    setItems((currentItems) =>
      currentItems.map((item) =>
        item.id === id
          ? {
              ...item,
              quantity: Math.min(
                MAX_QUANTITY,
                item.quantity + 1
              ),
            }
          : item
      )
    );
  }

  function decreaseQuantity(id: string) {
    setItems((currentItems) =>
      currentItems
        .map((item) =>
          item.id === id
            ? {
                ...item,
                quantity: item.quantity - 1,
              }
            : item
        )
        .filter((item) => item.quantity > 0)
    );
  }

  function removeFromCart(id: string) {
    setItems((currentItems) =>
      currentItems.filter((item) => item.id !== id)
    );
  }

  function clearCart() {
    setItems([]);
  }

  const itemCount = useMemo(
    () =>
      items.reduce(
        (total, item) => total + item.quantity,
        0
      ),
    [items]
  );

  const totalAmount = useMemo(
    () =>
      items.reduce(
        (total, item) =>
          total + item.price * item.quantity,
        0
      ),
    [items]
  );

  const cafeId = items[0]?.cafe_id ?? null;
  const cafeName = items[0]?.cafe_name ?? null;

  return (
    <CartContext.Provider
      value={{
        items,
        itemCount,
        totalAmount,
        cafeId,
        cafeName,
        addToCart,
        increaseQuantity,
        decreaseQuantity,
        removeFromCart,
        clearCart,
      }}
    >
      {children}

      {crossCafeToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-3 bottom-4 z-[105] mx-auto w-auto max-w-sm sm:inset-x-auto sm:bottom-5 sm:right-5 sm:mx-0 sm:w-full"
        >
          <div className="flex items-start gap-3 rounded-2xl border-2 border-[#F4B41A] bg-[#3A1F16] p-4 text-[#FFF8ED] shadow-2xl shadow-black/30 transition-all duration-200">
            <div
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F4B41A] text-base font-black text-[#3A1F16]"
            >
              !
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-sm font-black tracking-tight text-white">
                Complete your current order first
              </p>
              <p className="mt-1 text-xs leading-5 text-[#FFF8ED]/90">
                {crossCafeToast.message}
              </p>
            </div>

            <button
              type="button"
              onClick={dismissCrossCafeToast}
              aria-label="Dismiss cart warning"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/20 text-sm font-bold text-[#FFF8ED]/80 transition hover:bg-white/10 hover:text-white"
            >
              ×
            </button>
          </div>
        </div>
      )}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);

  if (!context) {
    throw new Error(
      "useCart must be used inside CartProvider."
    );
  }

  return context;
}