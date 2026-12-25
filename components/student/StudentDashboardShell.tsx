"use client";

import Link from "next/link";
import { ReactNode, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useCart } from "@/components/student/CartProvider";

export type NotificationOrderItem = {
  id: string;
  token: string;
  cafeName: string;
  status: string;
};

type StudentDashboardShellProps = {
  displayName: string;
  email: string;
  activeNotifications?: NotificationOrderItem[];
  onRefresh?: () => void | Promise<void>;
  isRefreshing?: boolean;
  refreshStatus?: "idle" | "success" | "error";
  children: ReactNode;
};

function ChefHatIcon({ className }: { className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={className}
      fill="currentColor"
    >
      <path d="M12 3a4.2 4.2 0 0 0-3.7 2.2A3.7 3.7 0 0 0 3.5 8.8c0 1.8 1.2 3.2 2.8 3.6V17a1 1 0 0 0 1 1h9.4a1 1 0 0 0 1-1v-4.6c1.6-.4 2.8-1.8 2.8-3.6a3.7 3.7 0 0 0-4.8-3.6A4.2 4.2 0 0 0 12 3Zm-5.2 16.5a1 1 0 0 0 0 2h10.4a1 1 0 0 0 0-2H6.8Z" />
    </svg>
  );
}

function SidebarNavIcon({
  name,
  active,
}: {
  name: "dashboard" | "explore" | "cart" | "orders" | "favorites" | "account";
  active: boolean;
}) {
  const color = active ? "#FFFFFF" : "#3A1F16";

  switch (name) {
    case "dashboard":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[19px] w-[19px] shrink-0" fill={color}>
          <path d="M12 3.2 3 10.6v1.2h1.6V20a1 1 0 0 0 1 1h4.6v-5.6h3.6V21h4.6a1 1 0 0 0 1-1v-8.2H21v-1.2L12 3.2Z" />
        </svg>
      );
    case "explore":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[19px] w-[19px] shrink-0" fill="none" stroke={color} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 3v6a2.5 2.5 0 0 0 5 0V3M7.5 3v18" />
          <path d="M16 3c2 0 3 2.3 3 5.2 0 2.3-.9 3.8-2.2 4.1V21" />
          <path d="M16 3v18" />
        </svg>
      );
    case "cart":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[19px] w-[19px] shrink-0" fill={color}>
          <path d="M3 4a1 1 0 0 1 1-1h1.7a1 1 0 0 1 .98.8L7.1 6h13.2a1 1 0 0 1 .97 1.24l-1.6 6.4a2 2 0 0 1-1.94 1.51H9.1a2 2 0 0 1-1.96-1.6L5.1 5H4a1 1 0 0 1-1-1Zm6 14.5a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6Zm8.5 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6Z" />
        </svg>
      );
    case "orders":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[19px] w-[19px] shrink-0" fill="none" stroke={color} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" />
          <path d="M3.5 3.8v4.7h4.7" />
          <path d="M12 7.5V12l3.2 2" />
        </svg>
      );
    case "favorites":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[19px] w-[19px] shrink-0" fill={color}>
          <path d="M12 20.6s-7.5-4.6-9.6-9C.7 8.1 2.5 4.6 6 4c2-.3 4 .5 5.2 2.1.3.4.6.8.8 1.2.2-.4.5-.8.8-1.2C14 4.5 16 3.7 18 4c3.5.6 5.3 4.1 3.6 7.6-2.1 4.4-9.6 9-9.6 9Z" />
        </svg>
      );
    case "account":
      return (
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[19px] w-[19px] shrink-0" fill={color}>
          <path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.5 0-8 2.4-8 5.4V21h16v-1.6c0-3-3.5-5.4-8-5.4Z" />
        </svg>
      );
  }
}

export default function StudentDashboardShell({
  displayName,
  email,
  activeNotifications = [],
  onRefresh,
  isRefreshing = false,
  refreshStatus = "idle",
  children,
}: StudentDashboardShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { itemCount } = useCart();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);

  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const bellMenuRef = useRef<HTMLDivElement | null>(null);

  const safeDisplayName =
    displayName.trim() || email.split("@")[0] || "Student";
  const initial = safeDisplayName.charAt(0).toUpperCase() || "S";
  const unreadCount = activeNotifications.length;

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      const target = event.target as Node;
      if (profileMenuRef.current && !profileMenuRef.current.contains(target)) {
        setProfileMenuOpen(false);
      }
      if (bellMenuRef.current && !bellMenuRef.current.contains(target)) {
        setBellOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  async function handleLogout() {
    setDrawerOpen(false);
    setProfileMenuOpen(false);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  const navItems: Array<{
    href: string;
    label: string;
    icon: "dashboard" | "explore" | "cart" | "orders" | "favorites" | "account";
    badge?: number;
  }> = [
    { href: "/student", label: "Dashboard", icon: "dashboard" },
    { href: "/menu", label: "Explore Food", icon: "explore" },
    {
      href: "/cart",
      label: "My Cart",
      icon: "cart",
      badge: itemCount > 0 ? itemCount : undefined,
    },
    { href: "/student/orders", label: "Order History", icon: "orders" },
    { href: "/student/favorites", label: "Favourites", icon: "favorites" },
    { href: "/student/account", label: "My Account", icon: "account" },
  ];

  function isActive(href: string) {
    if (href === "/student") return pathname === "/student";
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  function renderSidebarContent(isMobile: boolean) {
    return (
      <div className="flex h-full flex-col bg-[#FFFBF6]">
        {/* Top Chef Hat Logo + Stacked Wordmark */}
        <div className="flex shrink-0 items-center justify-between px-6 pb-5 pt-6">
          <Link
            href="/"
            onClick={() => isMobile && setDrawerOpen(false)}
            className="flex items-center gap-3.5"
          >
            <span
              aria-hidden="true"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#C8282B] text-white shadow-sm shadow-[#C8282B]/25"
            >
              <ChefHatIcon className="h-7 w-7" />
            </span>
            <div className="leading-none">
              <p className="text-[22px] font-black tracking-tight text-[#3A1F16]">
                DIU
              </p>
              <p className="mt-0.5 text-[15px] font-extrabold tracking-tight text-[#3A1F16]">
                Smart Caf&eacute;
              </p>
            </div>
          </Link>

          {isMobile && (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close sidebar"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E7D4BA] text-[#3A1F16] hover:bg-[#FDEDD3]"
            >
              ×
            </button>
          )}
        </div>

        {/* Navigation Links */}
        <nav aria-label="Student sidebar navigation" className="flex-1 overflow-y-auto px-4 pt-2">
          <ul className="space-y-1.5">
            {navItems.map((item) => {
              const active = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => isMobile && setDrawerOpen(false)}
                    className={`flex min-h-[46px] items-center justify-between rounded-xl px-4 py-2.5 text-[15px] font-bold transition ${
                      active
                        ? "bg-[#C8282B] text-white shadow-sm shadow-[#C8282B]/25"
                        : "text-[#3A1F16] hover:bg-[#FDEDD3]/70"
                    }`}
                  >
                    <span className="flex items-center gap-3.5">
                      <SidebarNavIcon name={item.icon} active={active} />
                      <span>{item.label}</span>
                    </span>

                    {typeof item.badge === "number" && (
                      <span
                        className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-xs font-black ${
                          active
                            ? "bg-white text-[#C8282B]"
                            : "bg-[#C8282B] text-white"
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>

          <div className="my-5 border-t border-[#EFE1CE]" />

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex min-h-[44px] w-full items-center gap-3.5 rounded-xl px-4 py-2.5 text-[15px] font-bold text-[#3A1F16] transition hover:bg-red-50 hover:text-[#9F1D20]"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-[19px] w-[19px] shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            <span>Logout</span>
          </button>
        </nav>

        {/* Decorative Bottom Footer */}
        <div className="relative shrink-0 overflow-hidden px-5 pb-3 pt-4">
          <div className="-rotate-3 pl-2">
            <p className="text-[19px] font-black leading-[1.08] tracking-tight text-[#3A1F16]">
              Good Food
            </p>
            <p className="flex items-center gap-1.5 text-[19px] font-black leading-[1.08] tracking-tight text-[#9F1D20]">
              <span>Good Mood</span>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-5 w-5 text-[#E85D8F]"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 20.4s-7.4-4.5-9.5-8.9C.7 8.2 2.5 4.8 6 4.2c2-.4 4 .5 5.2 2.1.3.4.6.8.8 1.2.2-.4.5-.8.8-1.2 1.2-1.6 3.2-2.5 5.2-2.1 3.5.6 5.3 4 3.5 7.3-2.1 4.4-9.5 8.9-9.5 8.9Z" />
              </svg>
            </p>
          </div>

          <img
            src="/images/student/sidebar-good-food-art.svg"
            alt=""
            className="mt-1 w-full select-none object-contain"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFF8ED] text-[#3A1F16]">
      {/* Desktop Fixed Left Sidebar (287px) */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-40 lg:block lg:w-[287px] lg:border-r lg:border-[#F0E1CE]">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer Overlay */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            type="button"
            aria-label="Close navigation overlay"
            onClick={() => setDrawerOpen(false)}
            className="fixed inset-0 bg-[#3A1F16]/45 backdrop-blur-[1px]"
          />
          <aside className="relative z-10 h-full w-[280px] max-w-[85vw] shadow-2xl">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Right Column: Top Header + Main Content */}
      <div className="flex min-h-screen flex-col lg:pl-[287px]">
        {/* Top Header (69px height) */}
        <header className="sticky top-0 z-30 flex h-[69px] shrink-0 items-center justify-between gap-1.5 border-b border-[#F2E5D4] bg-[#FFFBF6]/95 px-2.5 backdrop-blur sm:gap-2 sm:px-6 lg:pl-[30px] lg:pr-8">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E7D4BA] bg-white text-[#3A1F16] transition hover:bg-[#FDEDD3] sm:h-10 sm:w-10 lg:hidden"
            >
              <svg
                aria-hidden="true"
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.3"
                strokeLinecap="round"
              >
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>

            <Link
              href="/"
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[14px] font-black tracking-tight text-[#3A1F16] sm:gap-2 sm:text-base lg:hidden"
            >
              <span
                aria-hidden="true"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#C8282B] text-white"
              >
                <ChefHatIcon className="h-4 w-4" />
              </span>
              <span className="whitespace-nowrap">
                DIU <span className="text-[#C8282B]">Smart Caf&eacute;</span>
              </span>
            </Link>
          </div>

          {/* Right side: [ Refresh Button ] [ Notification Bell ] [ Student Avatar ] */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-2.5">
            {onRefresh && (
              <div className="relative flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isRefreshing) return;
                    void onRefresh();
                  }}
                  disabled={isRefreshing}
                  aria-label="Refresh dashboard data"
                  title="Refresh dashboard data"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-[#3A1F16] transition disabled:cursor-wait disabled:opacity-65 ${
                    refreshStatus === "error"
                      ? "border-[#C8282B]/40 bg-red-50 text-[#9F1D20] hover:bg-red-100"
                      : refreshStatus === "success"
                        ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                        : "border-[#E7D4BA] bg-white hover:bg-[#FDEDD3]"
                  }`}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className={`h-[17px] w-[17px] ${isRefreshing ? "animate-spin" : ""}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.15"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                    <path d="M21 3v5h-5" />
                  </svg>
                </button>

                <span
                  role="status"
                  aria-live="polite"
                  className={
                    isRefreshing || refreshStatus !== "idle"
                      ? `pointer-events-none absolute right-0 top-full z-40 mt-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold shadow-sm ${
                          refreshStatus === "error"
                            ? "border-[#C8282B]/30 bg-red-50 text-[#9F1D20]"
                            : refreshStatus === "success"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border-[#E7D4BA] bg-[#FFF8ED] text-[#6B4232]"
                        }`
                      : "sr-only"
                  }
                >
                  {isRefreshing
                    ? "Refreshing..."
                    : refreshStatus === "success"
                      ? "Updated"
                      : refreshStatus === "error"
                        ? "Failed"
                        : ""}
                </span>
              </div>
            )}

            <div className="relative" ref={bellMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setBellOpen((prev) => !prev);
                  setProfileMenuOpen(false);
                }}
                aria-label="Order notifications"
                aria-expanded={bellOpen}
                className="relative flex h-9 w-9 items-center justify-center rounded-full text-[#3A1F16] transition hover:bg-[#FDEDD3] sm:h-10 sm:w-10"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-[22px] w-[22px]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>

                {unreadCount > 0 && (
                  <span className="absolute right-1 top-1 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-[#C8282B] px-1 text-[10px] font-black leading-none text-white ring-2 ring-[#FFFBF6]">
                    {unreadCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-72 rounded-2xl border border-[#F0DEC5] bg-white p-3 shadow-xl shadow-[#3A1F16]/10">
                  <p className="px-2 pb-2 text-xs font-extrabold uppercase tracking-wider text-[#6B4232]">
                    Active Order Alerts
                  </p>
                  {activeNotifications.length === 0 ? (
                    <p className="rounded-xl bg-[#FFF8ED] px-3 py-3 text-xs text-[#6B4232]">
                      No preparing or ready order alerts right now.
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {activeNotifications.map((item) => (
                        <li key={item.id}>
                          <Link
                            href={`/order/${encodeURIComponent(item.id)}`}
                            onClick={() => setBellOpen(false)}
                            className="block rounded-xl bg-[#FFF8ED] px-3 py-2.5 text-xs transition hover:bg-[#FDEDD3]"
                          >
                            <p className="font-black text-[#3A1F16]">
                              {item.status === "ready"
                                ? `Token ${item.token} is ready!`
                                : `Token ${item.token} is preparing`}
                            </p>
                            <p className="mt-0.5 text-[#6B4232]">
                              {item.cafeName} · Tap to view →
                            </p>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div className="relative" ref={profileMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen((prev) => !prev);
                  setBellOpen(false);
                }}
                aria-expanded={profileMenuOpen}
                aria-label="Account menu"
                className="flex min-h-9 items-center gap-1 rounded-full py-1 pl-0.5 pr-0.5 transition hover:bg-[#FDEDD3]/70 sm:min-h-10 sm:gap-2.5 sm:pl-1 sm:pr-2"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#3A1F16] text-xs font-black text-white sm:h-9 sm:w-9 sm:text-sm">
                  {initial}
                </span>
                <span className="hidden max-w-44 truncate text-sm font-bold text-[#3A1F16] sm:block">
                  {safeDisplayName}
                </span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-4 w-4 shrink-0 text-[#6B4232]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-2xl border border-[#F0DEC5] bg-white p-2 shadow-xl shadow-[#3A1F16]/10">
                  <div className="border-b border-[#F2E2CC] px-3 pb-2.5 pt-1.5">
                    <p className="truncate text-sm font-black text-[#3A1F16]">
                      {safeDisplayName}
                    </p>
                    <p className="truncate text-xs text-[#6B4232]">{email}</p>
                  </div>
                  <div className="mt-1.5 space-y-1">
                    <Link
                      href="/student/account"
                      onClick={() => setProfileMenuOpen(false)}
                      className="flex min-h-10 items-center rounded-xl px-3 text-sm font-bold text-[#3A1F16] transition hover:bg-[#FFF8ED]"
                    >
                      My Account
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="flex min-h-10 w-full items-center rounded-xl px-3 text-left text-sm font-bold text-[#9F1D20] transition hover:bg-red-50"
                    >
                      Logout
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Content Area (~30px left edge gutter on desktop) */}
        <main className="flex-1 px-4 py-5 sm:px-6 lg:pl-[30px] lg:pr-8 lg:py-6">
          <div className="mx-auto max-w-[1200px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
