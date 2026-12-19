import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X
} from "lucide-react";
import { adminApi } from "./adminApi.js";
import Art from "../components/Art.jsx";
import { getProductStartingPrice, matchStorefrontFilterProducts } from "../utils/brand.js";

const RULE_TYPES = [
  { value: "max_price", label: "Price Cap (ETB)", hint: "Matches products starting at or under an ETB cap" },
  { value: "flag", label: "Tag / Flag", hint: "Matches popular, in-stock, auto-delivery, or new items" },
  { value: "manual", label: "Manual Pick", hint: "Curate specific products into a custom collection" },
  { value: "category", label: "Category", hint: "Links directly to a storefront category" }
];

const FLAG_OPTIONS = [
  { value: "popular", label: "Popular" },
  { value: "in_stock", label: "In Stock" },
  { value: "auto_delivery", label: "Auto Delivery" },
  { value: "new", label: "New" }
];

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function formatPrice(product) {
  const startPrice = getProductStartingPrice(product);
  return Number.isFinite(startPrice) ? `${startPrice.toLocaleString("en-US")} ETB` : "—";
}

function describeRule(filter, categories) {
  const cfg = filter.config || {};
  if (filter.type === "max_price") {
    return `Price ≤ ${Number(cfg.maxPrice || 0).toLocaleString("en-US")} ETB`;
  }
  if (filter.type === "flag") {
    const found = FLAG_OPTIONS.find((f) => f.value === cfg.flag);
    return `Flag · ${found ? found.label : cfg.flag || "Popular"}`;
  }
  if (filter.type === "manual") {
    const n = Array.isArray(cfg.productIds) ? cfg.productIds.length : 0;
    return `Manual · ${n} ${n === 1 ? "item" : "items"}`;
  }
  if (filter.type === "category") {
    const match = categories.find(
      (c) => c.slug === cfg.categorySlug || c.name === cfg.categoryName
    );
    return `Category · ${match?.name || cfg.categoryName || cfg.categorySlug || "—"}`;
  }
  return filter.type;
}

function FilterEditorModal({ initial, categories, products, busy, onClose, onSave }) {
  const isNew = !initial;
  const [label, setLabel] = useState(initial?.label || "");
  const [slug, setSlug] = useState(initial?.slug || "");
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const [type, setType] = useState(initial?.type || "max_price");
  const [visible, setVisible] = useState(initial ? initial.visible !== false : true);

  // Rule configs
  const [maxPrice, setMaxPrice] = useState(
    initial?.type === "max_price" ? String(initial.config?.maxPrice ?? 600) : "600"
  );
  const [flag, setFlag] = useState(
    initial?.type === "flag" ? initial.config?.flag || "popular" : "popular"
  );
  const [categorySlug, setCategorySlug] = useState(() => {
    if (initial?.type === "category") {
      return initial.config?.categorySlug || categories[0]?.slug || "";
    }
    return categories[0]?.slug || "";
  });

  // Included & excluded product IDs (works for both manual and rule-based pills)
  const [manualIds, setManualIds] = useState(() => {
    if (initial?.type === "manual" && Array.isArray(initial.config?.productIds)) {
      return initial.config.productIds;
    }
    return [];
  });
  const [includeIds, setIncludeIds] = useState(() =>
    Array.isArray(initial?.config?.includeProductIds) ? initial.config.includeProductIds : []
  );
  const [excludeIds, setExcludeIds] = useState(() =>
    Array.isArray(initial?.config?.excludeProductIds) ? initial.config.excludeProductIds : []
  );

  // For rule-based pills: toggle between adding Pinned/Included items vs Excluded items
  const [pickerMode, setPickerMode] = useState("include"); // "include" | "exclude"
  const [itemSearch, setItemSearch] = useState("");
  const [err, setErr] = useState("");

  const isManual = type === "manual";
  const productById = useMemo(
    () => new Map((products || []).map((p) => [p.id, p])),
    [products]
  );

  // Active products for search picker (visible products first, still searchable across catalog)
  const searchableProducts = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const list = (products || []).filter((p) => p.visible !== false);
    if (!q) return list.slice(0, 50);
    return list
      .filter(
        (p) =>
          String(p.name || "").toLowerCase().includes(q) ||
          String(p.category || "").toLowerCase().includes(q) ||
          String(p.id || "").toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [products, itemSearch]);

  // Active list being viewed/edited in the picker
  const activeIds = isManual ? manualIds : pickerMode === "exclude" ? excludeIds : includeIds;
  const activeProducts = useMemo(
    () => activeIds.map((id) => productById.get(id)).filter(Boolean),
    [activeIds, productById]
  );

  const addItem = (id) => {
    if (isManual) {
      setManualIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      return;
    }
    if (pickerMode === "exclude") {
      setIncludeIds((prev) => prev.filter((x) => x !== id));
      setExcludeIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    } else {
      setExcludeIds((prev) => prev.filter((x) => x !== id));
      setIncludeIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    }
  };

  const removeItem = (id) => {
    if (isManual) {
      setManualIds((prev) => prev.filter((x) => x !== id));
      return;
    }
    if (pickerMode === "exclude") {
      setExcludeIds((prev) => prev.filter((x) => x !== id));
    } else {
      setIncludeIds((prev) => prev.filter((x) => x !== id));
    }
  };

  const moveManualItem = (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= manualIds.length) return;
    setManualIds((prev) => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const clearActiveItems = () => {
    if (isManual) setManualIds([]);
    else if (pickerMode === "exclude") setExcludeIds([]);
    else setIncludeIds([]);
  };

  // Live preview of total matched storefront products
  const liveMatchCount = useMemo(() => {
    const visibleProds = (products || []).filter((p) => p.visible !== false);
    const previewFilter = {
      type,
      config:
        type === "manual"
          ? { productIds: manualIds }
          : type === "max_price"
          ? { maxPrice: Number(maxPrice) || 0, includeProductIds: includeIds, excludeProductIds: excludeIds }
          : type === "flag"
          ? { flag, includeProductIds: includeIds, excludeProductIds: excludeIds }
          : {
              categorySlug,
              categoryName: categories.find((c) => c.slug === categorySlug)?.name || categorySlug,
              includeProductIds: includeIds,
              excludeProductIds: excludeIds
            }
    };
    return matchStorefrontFilterProducts(visibleProds, previewFilter, categories).length;
  }, [products, type, manualIds, maxPrice, flag, categorySlug, includeIds, excludeIds, categories]);

  const handleLabelChange = (v) => {
    setLabel(v);
    if (!slugTouched) setSlug(slugify(v));
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setErr("Enter a pill label (e.g. Under 500 ETB or Weekend Deals).");
      return;
    }

    let config = {};
    if (type === "max_price") {
      const cap = Math.round(Number(maxPrice));
      if (!Number.isFinite(cap) || cap <= 0) {
        setErr("Enter a positive ETB price cap.");
        return;
      }
      config = {
        maxPrice: cap,
        includeProductIds: includeIds,
        excludeProductIds: excludeIds
      };
    } else if (type === "flag") {
      config = {
        flag,
        includeProductIds: includeIds,
        excludeProductIds: excludeIds
      };
    } else if (type === "manual") {
      config = { productIds: manualIds };
    } else if (type === "category") {
      const picked = categories.find((c) => c.slug === categorySlug);
      if (!picked && !categorySlug) {
        setErr("Select a category.");
        return;
      }
      config = {
        categorySlug: picked?.slug || categorySlug,
        categoryName: picked?.name || categorySlug,
        includeProductIds: includeIds,
        excludeProductIds: excludeIds
      };
    }

    try {
      await onSave({
        label: trimmedLabel,
        slug: slug.trim() || slugify(trimmedLabel),
        type,
        config,
        visible
      });
    } catch (error) {
      setErr(error?.message || "Could not save filter pill.");
    }
  };

  return (
    <div
      className="modal-bg"
      role="dialog"
      aria-modal="true"
      aria-label={isNew ? "Add storefront filter pill" : `Edit ${initial.label}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal adm-modal adm-filter-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-top">
          <h3>{isNew ? "New Filter Pill" : `Edit "${initial.label}"`}</h3>
          <button
            type="button"
            className="btn-small"
            disabled={busy}
            onClick={onClose}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        <form className="adm-filter-form" onSubmit={submit}>
          <div className="adm-filter-grid">
            <label className="adm-pay-field">
              <span>Pill Label</span>
              <input
                type="text"
                value={label}
                onChange={(e) => handleLabelChange(e.target.value)}
                placeholder="e.g. Under 500 ETB"
                maxLength={60}
                required
                data-testid="filter-modal-label"
              />
            </label>
            <label className="adm-pay-field">
              <span>Slug</span>
              <input
                type="text"
                className="mono"
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value);
                }}
                placeholder="under-500-etb"
                maxLength={60}
                data-testid="filter-modal-slug"
              />
            </label>
          </div>

          <div className="adm-pay-field">
            <span>Rule Type</span>
            <div className="adm-rule-types" role="radiogroup" aria-label="Filter rule type">
              {RULE_TYPES.map((rt) => (
                <button
                  key={rt.value}
                  type="button"
                  role="radio"
                  aria-checked={type === rt.value}
                  className={`adm-rule-type-btn ${type === rt.value ? "on" : ""}`}
                  onClick={() => setType(rt.value)}
                  data-testid={`filter-type-${rt.value}`}
                >
                  <strong>{rt.label}</strong>
                  <small>{rt.hint}</small>
                </button>
              ))}
            </div>
          </div>

          {type === "max_price" && (
            <label className="adm-pay-field">
              <span>Maximum Starting Price (ETB)</span>
              <input
                type="number"
                className="mono"
                min={1}
                step={1}
                value={maxPrice}
                onChange={(e) => setMaxPrice(e.target.value)}
                placeholder="600"
                required
                data-testid="filter-max-price"
              />
            </label>
          )}

          {type === "flag" && (
            <label className="adm-pay-field">
              <span>Product Flag</span>
              <select
                className="adm-cat-select"
                value={flag}
                onChange={(e) => setFlag(e.target.value)}
                data-testid="filter-flag-select"
              >
                {FLAG_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {type === "category" && (
            <label className="adm-pay-field">
              <span>Target Category</span>
              <select
                className="adm-cat-select"
                value={categorySlug}
                onChange={(e) => setCategorySlug(e.target.value)}
                data-testid="filter-category-select"
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.slug}>
                    {cat.name} ({cat.slug})
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Included Items / Product Picker (works for BOTH manual & rule-based pills) */}
          <div className="adm-picker-box" data-testid="filter-items-picker">
            <div className="adm-picker-head">
              <div className="adm-picker-title-row">
                <span className="adm-picker-title">Included Items</span>
                <span className="adm-picker-count mono" data-testid="filter-items-count">
                  {isManual
                    ? `${manualIds.length} ${manualIds.length === 1 ? "item" : "items"}`
                    : `${liveMatchCount} total on store`}
                </span>
              </div>

              {!isManual ? (
                <div className="adm-picker-tabs" role="tablist" aria-label="Item override mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pickerMode === "include"}
                    className={`adm-picker-tab ${pickerMode === "include" ? "on" : ""}`}
                    onClick={() => setPickerMode("include")}
                    data-testid="filter-mode-include"
                  >
                    Pinned / Included ({includeIds.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pickerMode === "exclude"}
                    className={`adm-picker-tab ${pickerMode === "exclude" ? "on" : ""}`}
                    onClick={() => setPickerMode("exclude")}
                    data-testid="filter-mode-exclude"
                  >
                    Excluded ({excludeIds.length})
                  </button>
                </div>
              ) : (
                manualIds.length > 0 && (
                  <button
                    type="button"
                    className="btn-small"
                    onClick={clearActiveItems}
                  >
                    Clear all
                  </button>
                )
              )}
            </div>

            {!isManual && (
              <p className="adm-picker-hint">
                {pickerMode === "include"
                  ? "Pin extra products to always appear first in this filter pill, even outside the automatic rule."
                  : "Hide specific products from this filter pill even if they match the automatic rule."}
              </p>
            )}

            {/* Selected Items List */}
            {activeProducts.length > 0 ? (
              <div className="adm-picked-list" data-testid="filter-selected-list">
                {activeProducts.map((p, idx) => (
                  <div
                    key={p.id}
                    className={`adm-picked-row ${!isManual && pickerMode === "exclude" ? "excl" : ""}`}
                    data-testid={`filter-selected-${p.id}`}
                  >
                    <Art product={p} className="adm-thumb-xs" />
                    <div className="adm-picked-meta">
                      <strong>{p.name}</strong>
                      <small>{p.category}</small>
                    </div>
                    <span className="adm-picked-price mono">{formatPrice(p)}</span>
                    <div className="adm-picked-actions">
                      {isManual && (
                        <>
                          <button
                            type="button"
                            className="adm-icon-sq"
                            disabled={idx === 0}
                            onClick={() => moveManualItem(idx, -1)}
                            title="Move up"
                            aria-label={`Move ${p.name} up`}
                          >
                            <ArrowUp size={11} />
                          </button>
                          <button
                            type="button"
                            className="adm-icon-sq"
                            disabled={idx === activeProducts.length - 1}
                            onClick={() => moveManualItem(idx, 1)}
                            title="Move down"
                            aria-label={`Move ${p.name} down`}
                          >
                            <ArrowDown size={11} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="adm-picked-remove"
                        onClick={() => removeItem(p.id)}
                        title="Remove"
                        aria-label={`Remove ${p.name}`}
                        data-testid={`filter-remove-${p.id}`}
                      >
                        <X size={12} />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="adm-picked-empty">
                {isManual
                  ? "No items selected yet. Search below and click + Add."
                  : pickerMode === "include"
                  ? "No pinned items yet. Search below to pin extra products on top of the automatic rule."
                  : "No excluded items. Search below to hide specific products from this pill."}
              </p>
            )}

            {/* Search & Add Products */}
            <div className="adm-search-box adm-manual-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Search active products by title or category…"
                data-testid="filter-item-search"
              />
            </div>

            <div className="adm-manual-list" role="listbox" aria-label="Search products to add">
              {searchableProducts.length === 0 ? (
                <p className="adm-manual-empty">No matching active products.</p>
              ) : (
                searchableProducts.map((p) => {
                  const isInActive = activeIds.includes(p.id);
                  const isPinnedOther = !isManual && pickerMode === "exclude" && includeIds.includes(p.id);
                  const isExcludedOther = !isManual && pickerMode === "include" && excludeIds.includes(p.id);

                  return (
                    <div
                      key={p.id}
                      className={`adm-manual-item ${isInActive ? "on" : ""}`}
                    >
                      <Art product={p} className="adm-thumb-xs" />
                      <span className="adm-manual-item-main">
                        <strong>{p.name}</strong>
                        <small>
                          {p.category}
                          {isPinnedOther ? " · Currently pinned" : ""}
                          {isExcludedOther ? " · Currently excluded" : ""}
                        </small>
                      </span>
                      <span className="adm-manual-item-price mono">{formatPrice(p)}</span>
                      {isInActive ? (
                        <button
                          type="button"
                          className="adm-add-item-btn added"
                          onClick={() => removeItem(p.id)}
                          data-testid={`filter-toggle-${p.id}`}
                        >
                          <Check size={11} aria-hidden="true" />
                          <span>{!isManual && pickerMode === "exclude" ? "Excluded" : "Added"}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="adm-add-item-btn"
                          onClick={() => addItem(p.id)}
                          data-testid={`filter-add-${p.id}`}
                        >
                          <Plus size={11} aria-hidden="true" />
                          <span>{!isManual && pickerMode === "exclude" ? "Exclude" : "Add"}</span>
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <label className="adm-check-inline">
            <input
              type="checkbox"
              checked={visible}
              onChange={(e) => setVisible(e.target.checked)}
              data-testid="filter-modal-visible"
            />
            <span>Visible on storefront filter bar</span>
          </label>

          {err && (
            <p className="note warn" role="alert">
              {err}
            </p>
          )}

          <div className="adm-filter-foot">
            <button type="button" className="btn-small" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn-small adm-btn-primary"
              disabled={busy}
              data-testid="filter-modal-save"
            >
              <Check size={13} aria-hidden="true" />
              <span>{busy ? "Saving…" : isNew ? "Add Filter Pill" : "Save Changes"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function StorefrontFiltersPanel({
  filters,
  categories,
  products,
  onChanged,
  onNotify,
  onUnauthorized
}) {
  const [busyId, setBusyId] = useState(null);
  const [modalFilter, setModalFilter] = useState(undefined); // undefined=closed, null=new, object=edit
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [inlineStatus, setInlineStatus] = useState(null); // { ok: boolean, text: string }

  const showStatus = (text, ok = true) => {
    setInlineStatus({ ok, text });
    onNotify?.(text, !ok);
  };

  const visibleProducts = useMemo(
    () => (products || []).filter((p) => p.visible !== false),
    [products]
  );

  const matchCounts = useMemo(() => {
    const map = new Map();
    for (const f of filters || []) {
      map.set(f.id, matchStorefrontFilterProducts(visibleProducts, f, categories).length);
    }
    return map;
  }, [filters, visibleProducts, categories]);

  const handleSave = async (payload) => {
    const isNew = modalFilter === null;
    setBusyId(isNew ? "create" : modalFilter.id);
    try {
      let res;
      if (isNew) {
        res = await adminApi.createStorefrontFilter(payload);
        showStatus(`Added filter pill "${res?.filter?.label || payload.label}".`, true);
      } else {
        res = await adminApi.updateStorefrontFilter(modalFilter.id, payload);
        showStatus(`Saved "${res?.filter?.label || payload.label}".`, true);
      }
      setModalFilter(undefined);
      await onChanged?.(res?.storefrontFilters);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      throw err;
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVisible = async (f) => {
    setBusyId(f.id);
    try {
      const res = await adminApi.updateStorefrontFilter(f.id, { visible: !f.visible });
      showStatus(
        !f.visible
          ? `"${f.label}" is now visible in the storefront pill bar.`
          : `"${f.label}" hidden from the storefront pill bar.`,
        true
      );
      await onChanged?.(res?.storefrontFilters);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not update filter visibility.", false);
    } finally {
      setBusyId(null);
    }
  };

  const handleMove = async (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= filters.length) return;
    const next = [...filters];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    setBusyId(moved.id);
    try {
      const res = await adminApi.reorderStorefrontFilters(next.map((f) => f.id));
      showStatus(`Moved "${moved.label}" ${dir < 0 ? "up" : "down"}.`, true);
      await onChanged?.(res?.storefrontFilters);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not reorder filter pills.", false);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (f) => {
    setBusyId(f.id);
    try {
      const res = await adminApi.deleteStorefrontFilter(f.id);
      setConfirmDeleteId(null);
      showStatus(`Deleted filter pill "${f.label}".`, true);
      await onChanged?.(res?.storefrontFilters);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not delete filter pill.", false);
    } finally {
      setBusyId(null);
    }
  };

  const visibleCount = (filters || []).filter((f) => f.visible !== false).length;

  return (
    <div className="adm-filters-mgr" data-testid="admin-storefront-filters-panel">
      <section className="adm-card">
        <div className="adm-card-head">
          <div className="adm-panel-head-col">
            <div className="adm-card-title">
              <SlidersHorizontal size={15} className="adm-head-ic" aria-hidden="true" />
              <h2>Storefront Filter Pills</h2>
              <span>
                {visibleCount} visible · {(filters || []).length} total
              </span>
            </div>
            <p className="adm-panel-sub">
              Top pill bar under the hero banner — e.g., Popular, Under 600 ETB, UID Top-Ups.
            </p>
          </div>
          <button
            type="button"
            className="btn-small adm-btn-primary"
            onClick={() => setModalFilter(null)}
            data-testid="add-filter-pill-btn"
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add Filter Pill</span>
          </button>
        </div>

        {inlineStatus && (
          <div
            className={`adm-inline-status ${inlineStatus.ok ? "ok" : "err"}`}
            role={inlineStatus.ok ? "status" : "alert"}
            data-testid="filters-inline-status"
          >
            <span>{inlineStatus.text}</span>
            <button
              type="button"
              className="adm-inline-dismiss"
              onClick={() => setInlineStatus(null)}
              aria-label="Dismiss status"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {(filters || []).length === 0 ? (
          <p className="adm-empty">
            No filter pills configured. Click &ldquo;Add Filter Pill&rdquo; to create quick filters like Popular or Under 600 ETB.
          </p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table adm-filters-table">
              <thead>
                <tr>
                  <th style={{ width: 76 }}>Order</th>
                  <th>Pill Label</th>
                  <th>Rule &amp; Overrides</th>
                  <th>Matches</th>
                  <th>Visibility</th>
                  <th className="r">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filters.map((f, idx) => {
                  const busy = busyId === f.id;
                  const confirming = confirmDeleteId === f.id;
                  const matches = matchCounts.get(f.id) || 0;
                  const pinnedCount =
                    f.type !== "manual" && Array.isArray(f.config?.includeProductIds)
                      ? f.config.includeProductIds.length
                      : 0;
                  const excludedCount =
                    f.type !== "manual" && Array.isArray(f.config?.excludeProductIds)
                      ? f.config.excludeProductIds.length
                      : 0;

                  return (
                    <tr
                      key={f.id}
                      className={f.visible === false ? "adm-row-muted" : ""}
                      data-testid={`filter-row-${f.slug}`}
                    >
                      <td>
                        <div className="adm-order-btns">
                          <button
                            type="button"
                            className="adm-icon-sq"
                            disabled={busy || idx === 0}
                            onClick={() => handleMove(idx, -1)}
                            title="Move up"
                            aria-label={`Move ${f.label} up`}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="adm-icon-sq"
                            disabled={busy || idx === filters.length - 1}
                            onClick={() => handleMove(idx, 1)}
                            title="Move down"
                            aria-label={`Move ${f.label} down`}
                          >
                            <ArrowDown size={12} />
                          </button>
                        </div>
                      </td>
                      <td>
                        <div className="adm-cell-main">
                          <span className="strong">{f.label}</span>
                          <small className="mono">{f.slug}</small>
                        </div>
                      </td>
                      <td>
                        <div className="adm-rule-cell">
                          <span className="adm-rule-pill">{describeRule(f, categories)}</span>
                          {pinnedCount > 0 && (
                            <span className="adm-override-pill inc">+{pinnedCount} pinned</span>
                          )}
                          {excludedCount > 0 && (
                            <span className="adm-override-pill exc">-{excludedCount} hidden</span>
                          )}
                        </div>
                      </td>
                      <td className="mono">
                        {matches} {matches === 1 ? "item" : "items"}
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`adm-vis-toggle ${f.visible !== false ? "on" : "off"}`}
                          disabled={busy}
                          onClick={() => handleToggleVisible(f)}
                          title={f.visible !== false ? "Hide from storefront" : "Show on storefront"}
                          data-testid={`filter-vis-${f.slug}`}
                        >
                          {f.visible !== false ? <Eye size={12} /> : <EyeOff size={12} />}
                          <span>{f.visible !== false ? "Visible" : "Hidden"}</span>
                        </button>
                      </td>
                      <td className="r">
                        {confirming ? (
                          <div className="adm-actions adm-confirm-inline">
                            <span className="adm-confirm-note">Delete pill?</span>
                            <button
                              type="button"
                              className="btn-small adm-btn-danger"
                              disabled={busy}
                              onClick={() => handleDelete(f)}
                              data-testid={`filter-confirm-del-${f.slug}`}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="adm-actions">
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busy}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setModalFilter(f);
                              }}
                              data-testid={`filter-edit-${f.slug}`}
                            >
                              <Pencil size={12} aria-hidden="true" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              className="btn-small adm-btn-reject"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(f.id)}
                              data-testid={`filter-del-${f.slug}`}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {modalFilter !== undefined && (
        <FilterEditorModal
          initial={modalFilter}
          categories={categories}
          products={products}
          busy={busyId === "create" || (modalFilter && busyId === modalFilter.id)}
          onClose={() => setModalFilter(undefined)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
