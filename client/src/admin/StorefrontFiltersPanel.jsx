import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  ListChecks,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X
} from "lucide-react";
import { adminApi } from "./adminApi.js";
import Art from "../components/Art.jsx";
import {
  buildFilterShelfItems,
  getProductStartingPrice,
  matchStorefrontFilterProducts
} from "../utils/brand.js";

const RULE_TYPES = [
  { value: "max_price", label: "Price Cap (ETB)", hint: "Matches products starting at or under an ETB cap" },
  { value: "flag", label: "Tag / Flag", hint: "Matches popular, in-stock, auto-delivery, or new items" },
  { value: "manual", label: "Manual Pick", hint: "Curate specific products into a custom shelf or pill" },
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

function getEffectivePlacement(filter) {
  if (filter?.placement === "top_bar" || filter?.placement === "home_shelf") {
    return filter.placement;
  }
  return filter?.type === "category" ? "top_bar" : "home_shelf";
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

function FilterEditorModal({
  initial,
  focusItems = false,
  categories,
  products,
  busy,
  onClose,
  onSave
}) {
  const isNew = !initial;
  const pickerRef = useRef(null);
  const [label, setLabel] = useState(initial?.label || "");
  const [slug, setSlug] = useState(initial?.slug || "");
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const [type, setType] = useState(initial?.type || "manual");
  const [placement, setPlacement] = useState(() =>
    initial ? getEffectivePlacement(initial) : "home_shelf"
  );
  const [placementTouched, setPlacementTouched] = useState(!isNew);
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

  // Included & excluded product IDs (works for both manual and rule-based shelves/pills)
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

  // For rule-based shelves: "showing" shows EVERY live item (Pinned + Auto) with 1-click Remove;
  // "excluded" shows hidden items with 1-click Restore.
  const [pickerTab, setPickerTab] = useState("showing"); // "showing" | "excluded"
  const [itemSearch, setItemSearch] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (focusItems && pickerRef.current) {
      window.setTimeout(() => {
        pickerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 40);
    }
  }, [focusItems]);

  const isManual = type === "manual";
  const visibleProds = useMemo(
    () => (products || []).filter((p) => p.visible !== false),
    [products]
  );
  const productById = useMemo(
    () => new Map((products || []).map((p) => [p.id, p])),
    [products]
  );

  const previewFilter = useMemo(
    () => ({
      type,
      placement,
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
    }),
    [type, placement, manualIds, maxPrice, flag, categorySlug, includeIds, excludeIds, categories]
  );

  // Live items currently showing on this shelf/pill (deduplicated by product)
  const liveShowingProducts = useMemo(() => {
    if (isManual) {
      return manualIds.map((id) => productById.get(id)).filter(Boolean);
    }
    // Use buildFilterShelfItems(compact=false) for Popular so order matches exact homepage shelf order
    if (type === "flag" && flag === "popular") {
      const shelf = buildFilterShelfItems(visibleProds, previewFilter, categories, { compact: false });
      const seen = new Set();
      const out = [];
      for (const entry of shelf) {
        if (!entry?.product || seen.has(entry.product.id)) continue;
        seen.add(entry.product.id);
        out.push(entry.product);
      }
      return out;
    }
    return matchStorefrontFilterProducts(visibleProds, previewFilter, categories);
  }, [isManual, manualIds, productById, type, flag, visibleProds, previewFilter, categories]);

  const excludedProducts = useMemo(
    () => excludeIds.map((id) => productById.get(id)).filter(Boolean),
    [excludeIds, productById]
  );

  const showingIdSet = useMemo(
    () => new Set(liveShowingProducts.map((p) => p.id)),
    [liveShowingProducts]
  );

  const searchableProducts = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return visibleProds.slice(0, 50);
    return visibleProds
      .filter(
        (p) =>
          String(p.name || "").toLowerCase().includes(q) ||
          String(p.category || "").toLowerCase().includes(q) ||
          String(p.id || "").toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [visibleProds, itemSearch]);

  const handleTypeChange = (nextType) => {
    setType(nextType);
    if (!placementTouched) {
      setPlacement(nextType === "category" ? "top_bar" : "home_shelf");
    }
  };

  const addItem = (id) => {
    if (isManual) {
      setManualIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      return;
    }
    // Pin to top of shelf & remove from excluded if it was hidden
    setExcludeIds((prev) => prev.filter((x) => x !== id));
    setIncludeIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const removeShowingItem = (id) => {
    if (isManual) {
      setManualIds((prev) => prev.filter((x) => x !== id));
      return;
    }
    // If pinned, unpin it; if it would still auto-match, also exclude it so clicking Remove truly removes it
    const wasPinned = includeIds.includes(id);
    if (wasPinned) {
      setIncludeIds((prev) => prev.filter((x) => x !== id));
    }
    // Check if the base auto-rule still matches this product — if so, add to excludeIds so it disappears cleanly
    const prod = productById.get(id);
    if (prod) {
      const autoOnlyFilter = {
        ...previewFilter,
        config: { ...previewFilter.config, includeProductIds: [], excludeProductIds: [] }
      };
      const stillMatchesAuto = matchStorefrontFilterProducts([prod], autoOnlyFilter, categories).length > 0;
      if (stillMatchesAuto || !wasPinned) {
        setExcludeIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      }
    }
  };

  const restoreExcludedItem = (id) => {
    setExcludeIds((prev) => prev.filter((x) => x !== id));
  };

  const moveItem = (id, dir) => {
    const list = isManual ? manualIds : includeIds;
    const setter = isManual ? setManualIds : setIncludeIds;
    const idx = list.indexOf(id);
    if (idx === -1) return;
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    setter((prev) => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const handleLabelChange = (v) => {
    setLabel(v);
    if (!slugTouched) setSlug(slugify(v));
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setErr("Enter a title (e.g. Under 500 ETB, Popular, or UID Top-Ups).");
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
        placement,
        config,
        visible
      });
    } catch (error) {
      setErr(error?.message || "Could not save changes.");
    }
  };

  return (
    <div
      className="modal-bg"
      role="dialog"
      aria-modal="true"
      aria-label={isNew ? "Add storefront filter or shelf" : `Edit ${initial.label}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal adm-modal adm-filter-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-top">
          <h3>{isNew ? "New Pill / Shelf" : `Edit "${initial.label}"`}</h3>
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
              <span>Title / Label</span>
              <input
                type="text"
                value={label}
                onChange={(e) => handleLabelChange(e.target.value)}
                placeholder="e.g. Popular, Under 500 ETB, UID Top-Ups"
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
            <span>Where to Show on Storefront</span>
            <div className="adm-placement-row" role="radiogroup" aria-label="Storefront location">
              <button
                type="button"
                role="radio"
                aria-checked={placement === "home_shelf"}
                className={`adm-rule-type-btn ${placement === "home_shelf" ? "on" : ""}`}
                onClick={() => {
                  setPlacementTouched(true);
                  setPlacement("home_shelf");
                }}
                data-testid="filter-place-home_shelf"
              >
                <strong>Homepage Shelf (Down)</strong>
                <small>Horizontal product row on the All homepage</small>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={placement === "top_bar"}
                className={`adm-rule-type-btn ${placement === "top_bar" ? "on" : ""}`}
                onClick={() => {
                  setPlacementTouched(true);
                  setPlacement("top_bar");
                }}
                data-testid="filter-place-top_bar"
              >
                <strong>Top Pill Bar</strong>
                <small>Tappable tab beside &ldquo;All&rdquo; under the hero banner</small>
              </button>
            </div>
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
                  onClick={() => handleTypeChange(rt.value)}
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

          {/* Live Items Editor — inspect, add, remove, and reorder items in ANY shelf or pill */}
          <div className="adm-picker-box" ref={pickerRef} data-testid="filter-items-picker">
            <div className="adm-picker-head">
              <div className="adm-picker-title-row">
                <span className="adm-picker-title">
                  {placement === "home_shelf" ? "Shelf Items" : "Included Items"}
                </span>
                <span className="adm-picker-count mono" data-testid="filter-items-count">
                  {liveShowingProducts.length}{" "}
                  {liveShowingProducts.length === 1 ? "item" : "items"}
                </span>
              </div>

              {!isManual ? (
                <div className="adm-picker-tabs" role="tablist" aria-label="Items view">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pickerTab === "showing"}
                    className={`adm-picker-tab ${pickerTab === "showing" ? "on" : ""}`}
                    onClick={() => setPickerTab("showing")}
                    data-testid="filter-tab-showing"
                  >
                    Showing ({liveShowingProducts.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pickerTab === "excluded"}
                    className={`adm-picker-tab ${pickerTab === "excluded" ? "on" : ""}`}
                    onClick={() => setPickerTab("excluded")}
                    data-testid="filter-tab-excluded"
                  >
                    Hidden ({excludedProducts.length})
                  </button>
                </div>
              ) : (
                manualIds.length > 0 && (
                  <button
                    type="button"
                    className="btn-small"
                    onClick={() => setManualIds([])}
                  >
                    Clear all
                  </button>
                )
              )}
            </div>

            {!isManual && (
              <p className="adm-picker-hint">
                {pickerTab === "showing"
                  ? "Every product currently showing in this section. Click Remove to hide any item, or search below to pin extra items to the top."
                  : "Products you removed from this section. Click Restore to show them again."}
              </p>
            )}

            {/* Showing / Selected Items OR Hidden Items */}
            {!isManual && pickerTab === "excluded" ? (
              excludedProducts.length > 0 ? (
                <div className="adm-picked-list" data-testid="filter-excluded-list">
                  {excludedProducts.map((p) => (
                    <div key={p.id} className="adm-picked-row excl">
                      <Art product={p} className="adm-thumb-xs" />
                      <div className="adm-picked-meta">
                        <strong>{p.name}</strong>
                        <small>{p.category}</small>
                      </div>
                      <span className="adm-picked-price mono">{formatPrice(p)}</span>
                      <button
                        type="button"
                        className="adm-add-item-btn"
                        onClick={() => restoreExcludedItem(p.id)}
                        data-testid={`filter-restore-${p.id}`}
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        <span>Restore</span>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="adm-picked-empty">No hidden items in this section.</p>
              )
            ) : liveShowingProducts.length > 0 ? (
              <div className="adm-picked-list" data-testid="filter-selected-list">
                {liveShowingProducts.map((p) => {
                  const isPinned = !isManual && includeIds.includes(p.id);
                  const reorderList = isManual ? manualIds : isPinned ? includeIds : null;
                  const reorderIdx = reorderList ? reorderList.indexOf(p.id) : -1;

                  return (
                    <div
                      key={p.id}
                      className="adm-picked-row"
                      data-testid={`filter-selected-${p.id}`}
                    >
                      <Art product={p} className="adm-thumb-xs" />
                      <div className="adm-picked-meta">
                        <strong>
                          {p.name}
                          {!isManual && (
                            <span className={`adm-item-src ${isPinned ? "pin" : "auto"}`}>
                              {isPinned ? "Pinned" : "Auto"}
                            </span>
                          )}
                        </strong>
                        <small>{p.category}</small>
                      </div>
                      <span className="adm-picked-price mono">{formatPrice(p)}</span>
                      <div className="adm-picked-actions">
                        {reorderList && reorderIdx !== -1 && (
                          <>
                            <button
                              type="button"
                              className="adm-icon-sq"
                              disabled={reorderIdx === 0}
                              onClick={() => moveItem(p.id, -1)}
                              title="Move up"
                              aria-label={`Move ${p.name} up`}
                            >
                              <ArrowUp size={11} />
                            </button>
                            <button
                              type="button"
                              className="adm-icon-sq"
                              disabled={reorderIdx === reorderList.length - 1}
                              onClick={() => moveItem(p.id, 1)}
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
                          onClick={() => removeShowingItem(p.id)}
                          title="Remove from this section"
                          aria-label={`Remove ${p.name}`}
                          data-testid={`filter-remove-${p.id}`}
                        >
                          <X size={12} />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="adm-picked-empty">
                No items showing yet. Search products below and click + Add.
              </p>
            )}

            {/* Fast Search & Add Products */}
            <div className="adm-search-box adm-manual-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Search active products to add / pin to top…"
                data-testid="filter-item-search"
              />
            </div>

            <div className="adm-manual-list" role="listbox" aria-label="Search products to add">
              {searchableProducts.length === 0 ? (
                <p className="adm-manual-empty">No matching active products.</p>
              ) : (
                searchableProducts.map((p) => {
                  const isAdded = isManual
                    ? manualIds.includes(p.id)
                    : includeIds.includes(p.id);
                  const isShowingAuto = !isManual && !isAdded && showingIdSet.has(p.id);

                  return (
                    <div
                      key={p.id}
                      className={`adm-manual-item ${isAdded ? "on" : ""}`}
                    >
                      <Art product={p} className="adm-thumb-xs" />
                      <span className="adm-manual-item-main">
                        <strong>{p.name}</strong>
                        <small>
                          {p.category}
                          {isShowingAuto ? " · Already in shelf (auto)" : ""}
                        </small>
                      </span>
                      <span className="adm-manual-item-price mono">{formatPrice(p)}</span>
                      {isAdded ? (
                        <button
                          type="button"
                          className="adm-add-item-btn added"
                          onClick={() => removeShowingItem(p.id)}
                          data-testid={`filter-toggle-${p.id}`}
                        >
                          <Check size={11} aria-hidden="true" />
                          <span>{isManual ? "Added" : "Pinned"}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="adm-add-item-btn"
                          onClick={() => addItem(p.id)}
                          data-testid={`filter-add-${p.id}`}
                        >
                          <Plus size={11} aria-hidden="true" />
                          <span>{isManual ? "Add" : isShowingAuto ? "Pin top" : "Add"}</span>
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
            <span>Visible on storefront</span>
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
              <span>{busy ? "Saving…" : isNew ? "Add" : "Save Changes"}</span>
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
  const [modalState, setModalState] = useState(null); // null=closed, { filter: null|obj, focusItems: bool }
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
    const target = modalState?.filter;
    const isNew = !target;
    setBusyId(isNew ? "create" : target.id);
    try {
      let res;
      if (isNew) {
        res = await adminApi.createStorefrontFilter(payload);
        showStatus(`Added "${res?.filter?.label || payload.label}".`, true);
      } else {
        res = await adminApi.updateStorefrontFilter(target.id, payload);
        showStatus(`Saved "${res?.filter?.label || payload.label}".`, true);
      }
      setModalState(null);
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
          ? `"${f.label}" is now visible on the storefront.`
          : `"${f.label}" hidden from the storefront.`,
        true
      );
      await onChanged?.(res?.storefrontFilters);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not update visibility.", false);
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
      else showStatus(err.message || "Could not reorder items.", false);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (f) => {
    setBusyId(f.id);
    try {
      const res = await adminApi.deleteStorefrontFilter(f.id);
      setConfirmDeleteId(null);
      showStatus(`Deleted "${f.label}".`, true);
      await onChanged?.(res?.storefrontFilters);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not delete.", false);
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
              <h2>Storefront Filter Pills &amp; Homepage Shelves</h2>
              <span>
                {visibleCount} visible · {(filters || []).length} total
              </span>
            </div>
            <p className="adm-panel-sub">
              Manage top bar tabs (Games &amp; Passes, Subscriptions) and homepage shelves below (Popular, Under 600 ETB, UID Top-Ups, New Items) — click Edit Items to add, remove, or reorder products in any section.
            </p>
          </div>
          <button
            type="button"
            className="btn-small adm-btn-primary"
            onClick={() => setModalState({ filter: null, focusItems: false })}
            data-testid="add-filter-pill-btn"
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add Filter / Shelf</span>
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
            No pills or shelves configured. Click &ldquo;Add Filter / Shelf&rdquo; to create one.
          </p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table adm-filters-table">
              <thead>
                <tr>
                  <th style={{ width: 76 }}>Order</th>
                  <th>Title</th>
                  <th>Location</th>
                  <th>Rule &amp; Overrides</th>
                  <th>Items</th>
                  <th>Visibility</th>
                  <th className="r">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filters.map((f, idx) => {
                  const busy = busyId === f.id;
                  const confirming = confirmDeleteId === f.id;
                  const matches = matchCounts.get(f.id) || 0;
                  const place = getEffectivePlacement(f);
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
                        <span className={`adm-place-badge ${place}`}>
                          {place === "top_bar" ? "Top Bar" : "Homepage Shelf"}
                        </span>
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
                            <span className="adm-confirm-note">Delete?</span>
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
                                setModalState({ filter: f, focusItems: true });
                              }}
                              data-testid={`filter-items-${f.slug}`}
                              title="Add, remove, or reorder products in this section"
                            >
                              <ListChecks size={12} aria-hidden="true" />
                              <span>Edit Items</span>
                            </button>
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busy}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setModalState({ filter: f, focusItems: false });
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

      {modalState && (
        <FilterEditorModal
          initial={modalState.filter}
          focusItems={modalState.focusItems}
          categories={categories}
          products={products}
          busy={
            busyId === "create" ||
            (modalState.filter && busyId === modalState.filter.id)
          }
          onClose={() => setModalState(null)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
