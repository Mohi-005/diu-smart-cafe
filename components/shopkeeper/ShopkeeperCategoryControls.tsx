"use client";

import { useCallback, useEffect, useState } from "react";
import type { GlobalFoodCategory } from "@/lib/categories";

type CategoryItem = {
  id: string;
  name: string;
};

type FoodSummary = {
  id: string;
  name: string;
  category_name: string;
};

type ItemMeta = {
  global_food_category_id: string | null;
  preparation_minutes: number;
};

type ShopkeeperCategoryControlsProps = {
  cafeId: string;
  categories: CategoryItem[];
  foods: FoodSummary[];
  onChanged: () => Promise<void> | void;
};

export default function ShopkeeperCategoryControls({
  cafeId,
  categories,
  foods,
  onChanged,
}: ShopkeeperCategoryControlsProps) {
  const [phase34Ready, setPhase34Ready] = useState(true);
  const [globalCategories, setGlobalCategories] = useState<GlobalFoodCategory[]>([]);
  const [capacity, setCapacity] = useState("1");
  const [itemMeta, setItemMeta] = useState<Record<string, ItemMeta>>({});

  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState("");

  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/shopkeeper/manage?cafeId=${encodeURIComponent(cafeId)}`,
        { method: "GET", cache: "no-store" }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) return;

      setPhase34Ready(Boolean(json?.phase34Ready));
      setCapacity(String(json?.preparationCapacity ?? 1));
      setGlobalCategories(
        Array.isArray(json?.globalCategories) ? json.globalCategories : []
      );
      setItemMeta((json?.itemMeta ?? {}) as Record<string, ItemMeta>);
    } catch {
      // Non-blocking fallback
    }
  }, [cafeId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadSettings();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loadSettings]);

  async function handleSaveCapacity() {
    setBusy(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch("/api/shopkeeper/manage", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "capacity",
          cafeId,
          preparationCapacity: Number(capacity),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMessage(json?.error || "Unable to update kitchen capacity.");
      } else {
        setStatusMessage(
          `Kitchen preparation capacity saved (${json.preparationCapacity}).`
        );
        await loadSettings();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCategory() {
    const trimmed = newCategoryName.trim();
    if (!trimmed) {
      setErrorMessage("Enter a category name.");
      return;
    }

    setBusy(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch("/api/shopkeeper/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cafeId, name: trimmed }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMessage(json?.error || "Unable to create category.");
      } else {
        setNewCategoryName("");
        setStatusMessage(`Created shop category "${trimmed}".`);
        await onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameCategory(categoryId: string) {
    const trimmed = editingCategoryName.trim();
    if (!trimmed) {
      setErrorMessage("Category name cannot be empty.");
      return;
    }

    setBusy(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch("/api/shopkeeper/manage", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "category",
          cafeId,
          categoryId,
          name: trimmed,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMessage(json?.error || "Unable to rename category.");
      } else {
        setEditingCategoryId(null);
        setEditingCategoryName("");
        setStatusMessage("Category updated.");
        await onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCategory(category: CategoryItem) {
    if (!window.confirm(`Delete shop category "${category.name}"?`)) {
      return;
    }

    setBusy(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch(
        `/api/shopkeeper/manage?cafeId=${encodeURIComponent(cafeId)}&categoryId=${encodeURIComponent(category.id)}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMessage(json?.error || "Unable to delete category.");
      } else {
        setStatusMessage(`Deleted category "${category.name}".`);
        await onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateItemMeta(
    menuItemId: string,
    updates: { globalFoodCategoryId?: string | null; preparationMinutes?: number }
  ) {
    setBusy(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch("/api/shopkeeper/manage", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "menu_item",
          cafeId,
          menuItemId,
          ...updates,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMessage(json?.error || "Unable to update food item settings.");
      } else {
        setStatusMessage("Food category / preparation time updated.");
        await loadSettings();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div>
        <p className="text-sm font-bold uppercase tracking-wider text-emerald-600">
          Categories & Kitchen Capacity
        </p>
        <h2 className="mt-1 text-2xl font-black text-slate-950">
          Shop Categories, Global Category Links & Prep Settings
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Keep your cafe&apos;s own menu categories separate from the five
          platform-wide global food categories.
        </p>
      </div>

      {!phase34Ready && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Phase 34 migration not yet applied:</strong> Shop-specific
          category CRUD works right now, while global category assignment,{" "}
          <code>preparation_minutes</code>, and{" "}
          <code>preparation_capacity</code> saving will activate after Phase 34
          is deployed.
        </div>
      )}

      {errorMessage && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">
          {statusMessage}
        </div>
      )}

      {/* Cafe Preparation Capacity */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <label
              htmlFor="prepCapacity"
              className="block text-sm font-bold text-slate-900"
            >
              Kitchen Preparation Capacity (parallel orders)
            </label>
            <p className="mt-0.5 text-xs text-slate-500">
              How many orders your kitchen can prepare concurrently (default 1,
              range 1–100).
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="prepCapacity"
              type="number"
              min={1}
              max={100}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              className="w-24 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveCapacity}
              className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Save Capacity
            </button>
          </div>
        </div>
      </div>

      {/* Shop-Specific Menu Categories CRUD */}
      <div>
        <h3 className="text-base font-black text-slate-950">
          Your Shop-Specific Menu Categories
        </h3>

        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            placeholder="New shop category name (e.g. Lunch Combos)"
            className="flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={handleCreateCategory}
            className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            + Add Category
          </button>
        </div>

        <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {categories.length === 0 ? (
            <p className="p-4 text-center text-xs text-slate-500">
              No shop-specific categories yet.
            </p>
          ) : (
            categories.map((cat) => (
              <div
                key={cat.id}
                className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                {editingCategoryId === cat.id ? (
                  <div className="flex flex-1 gap-2">
                    <input
                      type="text"
                      value={editingCategoryName}
                      onChange={(e) => setEditingCategoryName(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRenameCategory(cat.id)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCategoryId(null);
                        setEditingCategoryName("");
                      }}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="text-sm font-bold text-slate-900">
                      {cat.name}
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditingCategoryId(cat.id);
                          setEditingCategoryName(cat.name);
                        }}
                        className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDeleteCategory(cat)}
                        className="rounded-lg border border-red-200 bg-red-50 px-3 py-1 text-xs font-bold text-red-700 hover:bg-red-100"
                      >
                        Delete
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Per-Item Global Category & Preparation Minutes */}
      {foods.length > 0 && (
        <div>
          <h3 className="text-base font-black text-slate-950">
            Global Food Category & Preparation Time per Item
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Assign each dish to one of the five global food categories and set
            its preparation time in minutes (default 5 min).
          </p>

          <div className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {foods.map((food) => {
              const meta = itemMeta[food.id] ?? {
                global_food_category_id: null,
                preparation_minutes: 5,
              };

              return (
                <div
                  key={food.id}
                  className="grid gap-3 px-4 py-3 sm:grid-cols-[1.4fr_1fr_auto] sm:items-center"
                >
                  <div>
                    <p className="text-sm font-bold text-slate-950">
                      {food.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Shop section: {food.category_name}
                    </p>
                  </div>

                  <select
                    value={meta.global_food_category_id ?? ""}
                    disabled={busy}
                    onChange={(e) =>
                      handleUpdateItemMeta(food.id, {
                        globalFoodCategoryId: e.target.value || null,
                      })
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    <option value="">Unassigned (Global)</option>
                    {globalCategories.map((gc) => (
                      <option key={gc.id} value={gc.id}>
                        {gc.name}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor={`prep-${food.id}`}
                      className="text-[11px] font-bold text-slate-500"
                    >
                      Min:
                    </label>
                    <input
                      id={`prep-${food.id}`}
                      type="number"
                      min={1}
                      max={180}
                      defaultValue={meta.preparation_minutes}
                      key={`${food.id}-${meta.preparation_minutes}`}
                      disabled={busy}
                      onBlur={(e) => {
                        const val = Number(e.target.value);
                        if (
                          Number.isInteger(val) &&
                          val >= 1 &&
                          val <= 180 &&
                          val !== meta.preparation_minutes
                        ) {
                          void handleUpdateItemMeta(food.id, {
                            preparationMinutes: val,
                          });
                        }
                      }}
                      className="w-20 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-bold"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
