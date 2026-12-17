import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Package,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Sliders,
  Terminal,
  Trash2,
  Wallet
} from "lucide-react";
import { adminApi } from "./adminApi.js";

const CT_ORDER_STATUS_TONE = {
  completed: "good",
  processing: "info",
  pending: "wait",
  failed: "bad",
  refunded: "bad"
};

function formatShortWhen(iso) {
  if (!iso) return "–";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return String(iso);
  }
}

function computeRetailEtb(usdPrice, rate, markupMode, markupValue) {
  const usd = Number(usdPrice);
  const r = Number(rate);
  const m = Number(markupValue);
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(r) || r <= 0) return 250;
  const baseEtb = usd * r;
  const safeM = Number.isFinite(m) && m >= 0 ? m : 0;
  if (markupMode === "flat") {
    return Math.max(1, Math.ceil(baseEtb + safeM));
  }
  return Math.max(1, Math.ceil(baseEtb * (1 + safeM / 100)));
}

function normalizeCategoryLabel(raw) {
  const s = String(raw || "").trim();
  return s || "General";
}

export default function CheapToolsCatalogPanel({
  products = [],
  onImportProduct,
  onEditLinkedProduct,
  onBulkImported,
  onFlash,
  onUnauthorized
}) {
  const [catalog, setCatalog] = useState(null);
  const [balanceInfo, setBalanceInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshingBalance, setRefreshingBalance] = useState(false);
  const [syncingStock, setSyncingStock] = useState(false);
  const [importingBusy, setImportingBusy] = useState(false);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [error, setError] = useState("");

  // Sub-tab: Catalog & Import vs. Sent CheapTools Orders
  const [subTab, setSubTab] = useState("catalog"); // catalog | orders
  const [sentOrders, setSentOrders] = useState([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [syncingAllOrders, setSyncingAllOrders] = useState(false);
  const [refreshingOrderId, setRefreshingOrderId] = useState(null);
  const [sentOrderQuery, setSentOrderQuery] = useState("");
  const [sentOrderFilter, setSentOrderFilter] = useState("all");
  const [copiedCredId, setCopiedCredId] = useState(null);
  const [openLogIds, setOpenLogIds] = useState(() => new Set());

  // Search, stock filter chips & category tabs
  const [query, setQuery] = useState("");
  const [stockFilter, setStockFilter] = useState("all"); // all | in_stock | out_of_stock | not_imported | imported
  const [activeCategory, setActiveCategory] = useState("All");

  // ETB Markup & per-item override controls
  const [exchangeRateEtb, setExchangeRateEtb] = useState("200");
  const [markupMode, setMarkupMode] = useState("percent"); // percent | flat
  const [markupValue, setMarkupValue] = useState("25");
  const [priceOverrides, setPriceOverrides] = useState({}); // { [variant_id]: "650" }

  // Bulk selection
  const [selectedVariantIds, setSelectedVariantIds] = useState(() => new Set());
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const webhookUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/webhooks/cheaptools";
    return `${window.location.origin}/api/webhooks/cheaptools`;
  }, []);

  const refreshBalance = useCallback(
    async ({ silent = false } = {}) => {
      setRefreshingBalance(true);
      try {
        const res = await adminApi.cheaptoolsBalance();
        setBalanceInfo(res);
        if (res?.pricingConfig) {
          setExchangeRateEtb(String(res.pricingConfig.exchangeRateEtb ?? 200));
          setMarkupMode(res.pricingConfig.markupMode === "flat" ? "flat" : "percent");
          setMarkupValue(String(res.pricingConfig.markupValue ?? 25));
        }
        if (!silent) {
          onFlash?.(
            `CheapTools balance refreshed: $${Number(res.wallet_balance_usd || 0).toFixed(2)} ${
              res.currency || "USD"
            }`
          );
        }
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        // When API key is unset (503), keep graceful null balance without scaring the admin
        if (err.status !== 503 && !silent) {
          onFlash?.(err.message || "Could not refresh CheapTools balance.", true);
        }
      } finally {
        setRefreshingBalance(false);
      }
    },
    [onFlash, onUnauthorized]
  );

  const loadSentOrders = useCallback(
    async ({ silent = false } = {}) => {
      setLoadingOrders(true);
      try {
        const res = await adminApi.cheaptoolsOrders();
        setSentOrders(Array.isArray(res?.orders) ? res.orders : []);
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        if (!silent) {
          onFlash?.(err.message || "Could not load sent CheapTools orders.", true);
        }
      } finally {
        setLoadingOrders(false);
      }
    },
    [onFlash, onUnauthorized]
  );

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [catRes] = await Promise.all([
        adminApi.cheaptoolsCatalog(),
        refreshBalance({ silent: true }),
        loadSentOrders({ silent: true })
      ]);
      setCatalog(catRes);
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setError(err.message || "Could not load CheapTools catalog.");
      onFlash?.(err.message || "Could not load CheapTools catalog.", true);
    } finally {
      setLoading(false);
    }
  }, [onFlash, onUnauthorized, refreshBalance, loadSentOrders]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const linkedByVariantId = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      const vid = Number(p.cheaptoolsVariantId);
      if (Number.isFinite(vid) && vid > 0) {
        map.set(vid, p);
      }
    }
    return map;
  }, [products]);

  const items = catalog?.products || [];

  const categories = useMemo(() => {
    const counts = new Map();
    for (const item of items) {
      const cat = normalizeCategoryLabel(item.category);
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    return [
      { key: "All", label: "All Categories", count: items.length },
      ...[...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([key, count]) => ({ key, label: key, count }))
    ];
  }, [items]);

  const stats = useMemo(() => {
    let inStock = 0;
    let outOfStock = 0;
    let imported = 0;
    let notImported = 0;
    for (const item of items) {
      const isIn = item.in_stock === true && Number(item.available_count || 0) > 0;
      if (isIn) inStock++;
      else outOfStock++;
      if (linkedByVariantId.has(item.variant_id)) imported++;
      else notImported++;
    }
    return {
      total: items.length,
      inStock,
      outOfStock,
      imported,
      notImported
    };
  }, [items, linkedByVariantId]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const isIn = item.in_stock === true && Number(item.available_count || 0) > 0;
      const isImported = linkedByVariantId.has(item.variant_id);

      if (stockFilter === "in_stock" && !isIn) return false;
      if (stockFilter === "out_of_stock" && isIn) return false;
      if (stockFilter === "imported" && !isImported) return false;
      if (stockFilter === "not_imported" && isImported) return false;

      if (activeCategory !== "All" && normalizeCategoryLabel(item.category) !== activeCategory) {
        return false;
      }

      if (!q) return true;
      const vidStr = String(item.variant_id);
      return (
        vidStr.includes(q) ||
        `v#${vidStr}`.includes(q) ||
        String(item.productId || "").includes(q) ||
        String(item.slug || "").toLowerCase().includes(q) ||
        String(item.title || "").toLowerCase().includes(q) ||
        String(item.productName || "").toLowerCase().includes(q) ||
        String(item.variantName || "").toLowerCase().includes(q) ||
        normalizeCategoryLabel(item.category).toLowerCase().includes(q)
      );
    });
  }, [items, query, stockFilter, activeCategory, linkedByVariantId]);

  const numericRate = Number(exchangeRateEtb) > 0 ? Number(exchangeRateEtb) : 200;
  const numericMarkup = Number(markupValue) >= 0 && Number.isFinite(Number(markupValue)) ? Number(markupValue) : 0;

  const getRowPricing = useCallback(
    (item) => {
      const usd = Number(item.price_usd || 0);
      const baseCostEtb = Math.round(usd * numericRate);
      const calcEtb = computeRetailEtb(usd, numericRate, markupMode, numericMarkup);
      const rawOverride = priceOverrides[String(item.variant_id)];
      const hasOverride = rawOverride !== undefined && String(rawOverride).trim() !== "";
      const overrideNum = Number(rawOverride);
      const retailEtb = hasOverride && Number.isFinite(overrideNum) && overrideNum > 0
        ? Math.round(overrideNum)
        : calcEtb;
      const netProfitEtb = retailEtb - baseCostEtb;
      return { usd, baseCostEtb, calcEtb, retailEtb, netProfitEtb, hasOverride };
    },
    [numericRate, markupMode, numericMarkup, priceOverrides]
  );

  // Bulk selection helpers
  const inStockFiltered = useMemo(
    () => filteredItems.filter((i) => i.in_stock && Number(i.available_count || 0) > 0),
    [filteredItems]
  );

  const allInStockSelected =
    inStockFiltered.length > 0 &&
    inStockFiltered.every((i) => selectedVariantIds.has(i.variant_id));

  const allIncludingOosSelected =
    filteredItems.length > 0 &&
    filteredItems.every((i) => selectedVariantIds.has(i.variant_id));

  const selectedStats = useMemo(() => {
    let importedCount = 0;
    let unlinkedCount = 0;
    for (const vid of selectedVariantIds) {
      if (linkedByVariantId.has(vid)) importedCount++;
      else unlinkedCount++;
    }
    return { total: selectedVariantIds.size, importedCount, unlinkedCount };
  }, [selectedVariantIds, linkedByVariantId]);

  const toggleVariantSelection = (variantId) => {
    setSelectedVariantIds((prev) => {
      const next = new Set(prev);
      if (next.has(variantId)) next.delete(variantId);
      else next.add(variantId);
      return next;
    });
  };

  const handleToggleSelectAllInStock = () => {
    setSelectedVariantIds((prev) => {
      const next = new Set(prev);
      if (allInStockSelected) {
        for (const item of inStockFiltered) next.delete(item.variant_id);
      } else {
        for (const item of inStockFiltered) next.add(item.variant_id);
      }
      return next;
    });
  };

  const handleToggleSelectAllIncludingOos = () => {
    setSelectedVariantIds((prev) => {
      const next = new Set(prev);
      if (allIncludingOosSelected) {
        for (const item of filteredItems) next.delete(item.variant_id);
      } else {
        for (const item of filteredItems) next.add(item.variant_id);
      }
      return next;
    });
  };

  const buildOverridesPayload = (variantIdList = null) => {
    const out = {};
    const allow = variantIdList ? new Set(variantIdList.map(Number)) : null;
    for (const [k, v] of Object.entries(priceOverrides)) {
      const vid = Number(k);
      const num = Math.round(Number(v));
      if (!Number.isFinite(vid) || !Number.isFinite(num) || num <= 0) continue;
      if (allow && !allow.has(vid)) continue;
      out[String(vid)] = num;
    }
    return out;
  };

  const handleSavePricingDefaults = async () => {
    setSavingConfig(true);
    try {
      const res = await adminApi.cheaptoolsSaveConfig({
        exchangeRateEtb: numericRate,
        markupMode,
        markupValue: numericMarkup
      });
      if (res.pricingConfig) {
        setExchangeRateEtb(String(res.pricingConfig.exchangeRateEtb));
        setMarkupMode(res.pricingConfig.markupMode);
        setMarkupValue(String(res.pricingConfig.markupValue));
      }
      onFlash?.(
        `Saved CheapTools pricing defaults (${numericRate} ETB/USD · ${
          markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
        }).`
      );
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not save pricing defaults.", true);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSyncStockAndWholesale = async () => {
    setSyncingStock(true);
    try {
      const res = await adminApi.cheaptoolsSync({ recalculatePrices: false });
      onFlash?.(
        `Synced ${res.syncedCount}/${res.totalImported} imported items (` +
          `${res.backInStockCount} back in stock, ${res.newlyOutOfStockCount} out of stock, ` +
          `${res.wholesaleUpdatedCount} wholesale costs updated). Custom art & descriptions preserved.`
      );
      await onBulkImported?.();
      await loadCatalog();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Stock & wholesale price sync failed.", true);
    } finally {
      setSyncingStock(false);
    }
  };

  const handleBulkImportSelected = async () => {
    const ids = [...selectedVariantIds];
    if (ids.length === 0) return;
    if (
      !window.confirm(
        `Bulk import & sync ${ids.length} selected CheapTools ${
          ids.length === 1 ? "item" : "items"
        } using ${numericRate} ETB/USD (${
          markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
        }) and any custom row overrides?`
      )
    ) {
      return;
    }
    setImportingBusy(true);
    try {
      const res = await adminApi.cheaptoolsImportAvailable({
        variantIds: ids,
        rate: numericRate,
        markupMode,
        markupValue: numericMarkup,
        priceOverrides: buildOverridesPayload(ids),
        includeOutOfStock: true
      });
      onFlash?.(
        `Bulk imported ${res.importedCount} items (${res.importedOutOfStockCount || 0} Out of Stock), ${res.updatedExisting} updated.`
      );
      setSelectedVariantIds(new Set());
      await onBulkImported?.();
      await loadCatalog();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Bulk import failed.", true);
    } finally {
      setImportingBusy(false);
    }
  };

  const handleRemoveSelectedFromStorefront = async () => {
    const importedIds = [...selectedVariantIds].filter((vid) => linkedByVariantId.has(vid));
    if (importedIds.length === 0) {
      onFlash?.("None of the selected items are currently imported in the storefront.", true);
      return;
    }
    if (
      !window.confirm(
        `Remove ${importedIds.length} selected CheapTools ${
          importedIds.length === 1 ? "item" : "items"
        } from your BirrDrop storefront? (You can re-import anytime.)`
      )
    ) {
      return;
    }
    setRemovingBusy(true);
    try {
      const res = await adminApi.cheaptoolsRemoveSelected(importedIds);
      onFlash?.(`Removed ${res.removedCount} CheapTools items from storefront.`);
      setSelectedVariantIds(new Set());
      await onBulkImported?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not remove selected items.", true);
    } finally {
      setRemovingBusy(false);
    }
  };

  const cheaptoolsStoreCount = useMemo(
    () =>
      products.filter(
        (p) => p && (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0)
      ).length,
    [products]
  );

  const handleRemoveAll = async () => {
    if (cheaptoolsStoreCount === 0) return;
    if (!window.confirm("Are you sure you want to delete all items in CheapTools?")) {
      return;
    }
    setRemovingBusy(true);
    try {
      const res = await adminApi.cheaptoolsRemoveAll();
      setSelectedVariantIds(new Set());
      setStockFilter("imported");
      onFlash?.(`Removed all ${res.removedCount} CheapTools items from storefront.`);
      await onBulkImported?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not remove all CheapTools items.", true);
    } finally {
      setRemovingBusy(false);
    }
  };

  const handleImportAll = async () => {
    if (
      !window.confirm(
        `Import & sync all ${stats.total} Ethiopia-compatible CheapTools items (${stats.inStock} in stock + ${stats.outOfStock} labeled Out of Stock) at ${numericRate} ETB/USD (${
          markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
        })?`
      )
    ) {
      return;
    }
    setImportingBusy(true);
    try {
      const res = await adminApi.cheaptoolsImportAvailable({
        rate: numericRate,
        markupMode,
        markupValue: numericMarkup,
        priceOverrides: buildOverridesPayload(),
        includeOutOfStock: true
      });
      onFlash?.(
        `CheapTools synced: ${res.importedCount} imported (${res.importedOutOfStockCount || 0} Out of Stock), ${res.updatedExisting} updated.`
      );
      await onBulkImported?.();
      await loadCatalog();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Bulk import failed.", true);
    } finally {
      setImportingBusy(false);
    }
  };

  const handleImportSingleClick = (item) => {
    const pricing = getRowPricing(item);
    const isInStock = item.in_stock === true && Number(item.available_count || 0) > 0;
    const warrantyLine =
      item.has_warranty && item.warranty_duration_days > 0
        ? `\n• Warranty: ${item.warranty_duration_days} days included`
        : "";
    onImportProduct?.({
      name: item.title,
      category: "Subscriptions",
      region: item.region || "Global",
      deliveryType: "Instant Code",
      fulfillmentType: "auto_cheaptools",
      cheaptoolsVariantId: item.variant_id,
      cheaptoolsProductId: item.productId,
      hasWarranty: Boolean(item.has_warranty),
      warrantyDurationDays: item.warranty_duration_days || 0,
      stock: isInStock ? item.available_count : 0,
      supplierInStock: isInStock,
      badge: isInStock
        ? item.has_warranty && item.warranty_duration_days > 0
          ? `${item.warranty_duration_days}d Warranty`
          : "Instant"
        : "Out of Stock",
      requiresId: false,
      inputType: "none",
      description:
        (item.description ||
          `${item.title} — instant automated digital delivery straight to your BirrDrop Orders tab.`) +
        warrantyLine,
      packages: [
        {
          id: "",
          label: item.title,
          priceEtb: pricing.retailEtb,
          wholesaleUsd: item.price_usd,
          tag: isInStock ? "Instant" : "Out of Stock"
        }
      ],
      _cheaptoolsMeta: {
        wholesaleUsd: item.price_usd,
        variantId: item.variant_id,
        suggestedEtb: pricing.retailEtb
      }
    });
  };

  const handleCopyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      window.setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      onFlash?.("Copy failed — copy the webhook URL manually.", true);
    }
  };

  const handleCopyCredential = async (orderId, text) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCredId(orderId);
      window.setTimeout(() => setCopiedCredId((prev) => (prev === orderId ? null : prev)), 1800);
    } catch {
      onFlash?.("Copy failed — select and copy manually.", true);
    }
  };

  const handleRefreshSingleOrder = async (ord) => {
    if (!ord?.cheaptoolsOrderId) return;
    setRefreshingOrderId(ord.id);
    try {
      await adminApi.cheaptoolsOrderStatus(ord.cheaptoolsOrderId, ord.id);
      onFlash?.(`Refreshed status for ${ord.cheaptoolsOrderId}.`);
      await Promise.all([loadSentOrders({ silent: true }), onBulkImported?.()]);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not refresh CheapTools order status.", true);
    } finally {
      setRefreshingOrderId(null);
    }
  };

  const handleSyncAllOrderStatuses = async () => {
    setSyncingAllOrders(true);
    try {
      const res = await adminApi.cheaptoolsSyncAllOrders();
      if (Array.isArray(res?.orders)) setSentOrders(res.orders);
      onFlash?.(
        `Synced ${res.checkedCount} CheapTools orders (${res.updatedCount} updated, ${res.deliveredCount} delivered).`
      );
      await onBulkImported?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not sync CheapTools order statuses.", true);
    } finally {
      setSyncingAllOrders(false);
    }
  };

  const filteredSentOrders = useMemo(() => {
    const q = sentOrderQuery.trim().toLowerCase();
    return sentOrders.filter((o) => {
      if (sentOrderFilter !== "all" && o.cheaptoolsStatus !== sentOrderFilter) return false;
      if (!q) return true;
      return (
        String(o.id || "").toLowerCase().includes(q) ||
        String(o.cheaptoolsOrderId || "").toLowerCase().includes(q) ||
        String(o.productName || "").toLowerCase().includes(q) ||
        String(o.packageLabel || "").toLowerCase().includes(q) ||
        String(o.customerLabel || "").toLowerCase().includes(q) ||
        String(o.deliveredCode || "").toLowerCase().includes(q)
      );
    });
  }, [sentOrders, sentOrderQuery, sentOrderFilter]);

  const totalSentCount = sentOrders.length || Number(balanceInfo?.sentOrdersCount || 0);

  const isConfigured = Boolean(catalog?.configured || balanceInfo?.ok);
  const isSandbox = Boolean(
    balanceInfo?.ok ? balanceInfo.sandbox : catalog?.sandbox
  );
  const liveBalanceUsd = balanceInfo?.ok
    ? Number(balanceInfo.wallet_balance_usd || 0)
    : Number(catalog?.wallet_balance_usd || 0);
  const balanceCurrency = balanceInfo?.currency || catalog?.currency || "USD";
  const keyName = balanceInfo?.keyName || catalog?.keyName || null;
  const overrideCount = Object.values(priceOverrides).filter((v) => String(v || "").trim() !== "").length;
  const anyBusy = loading || syncingStock || importingBusy || removingBusy;

  return (
    <section className="adm-gemini ct-panel" data-testid="admin-cheaptools-panel">
      {/* 1. Connection Status Header & Primary Actions */}
      <div className="adm-gemini-head ct-head">
        <div className="ct-head-title">
          <div className="ct-title-row">
            <h2>
              <Package size={18} aria-hidden="true" />
              <span>CheapTools Reseller Hub</span>
            </h2>
            {isConfigured && !isSandbox ? (
              <span className="ct-conn-pill live" data-testid="cheaptools-conn-status">
                <span className="ct-dot" aria-hidden="true" />
                Live API Connected
              </span>
            ) : isConfigured && isSandbox ? (
              <span className="ct-conn-pill sandbox" data-testid="cheaptools-conn-status">
                <span className="ct-dot" aria-hidden="true" />
                Sandbox API Connected
              </span>
            ) : (
              <span className="ct-conn-pill sandbox" data-testid="cheaptools-sandbox-fallback-badge">
                <span className="ct-dot" aria-hidden="true" />
                Sandbox Catalog Mode (No API Key)
              </span>
            )}
          </div>
          <p className="adm-sub">
            {keyName ? (
              <>
                Key: <strong>{keyName}</strong> ·{" "}
              </>
            ) : null}
            Ethiopia-compatible AI &amp; digital subscriptions (server-side <code>CHEAPTOOLS_API_KEY</code>).
            {Number(catalog?.filteredOutCount || 0) > 0 && (
              <>
                {" "}
                · <strong>{catalog.filteredOutCount}</strong> region-locked SKU
                {catalog.filteredOutCount === 1 ? "" : "s"} auto-filtered.
              </>
            )}
          </p>
        </div>

        <div className="adm-gemini-actions ct-head-actions">
          <button
            type="button"
            className="btn-small solid"
            disabled={anyBusy || stats.imported <= 0}
            onClick={handleSyncStockAndWholesale}
            data-testid="cheaptools-sync-stock-btn"
          >
            <RefreshCw size={13} className={syncingStock ? "spin" : ""} />
            <span>{syncingStock ? "Syncing…" : "Sync Stock & Wholesale Prices"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy}
            onClick={loadCatalog}
            data-testid="cheaptools-refresh-btn"
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
            <span>{loading ? "Loading…" : "Refresh Catalog"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy || stats.total <= 0}
            onClick={handleImportAll}
            data-testid="cheaptools-import-all-btn"
          >
            <Download size={13} />
            <span>
              {importingBusy
                ? "Importing…"
                : stats.notImported > 0
                ? `Import All (${stats.notImported})`
                : `Sync All (${stats.total})`}
            </span>
          </button>
          <button
            type="button"
            className="btn-small danger-solid"
            disabled={anyBusy || cheaptoolsStoreCount === 0}
            onClick={handleRemoveAll}
            data-testid="cheaptools-remove-all-btn"
            title={
              cheaptoolsStoreCount === 0
                ? "No CheapTools items in storefront"
                : `Delete all ${cheaptoolsStoreCount} CheapTools items from storefront`
            }
          >
            <Trash2 size={13} />
            <span>{removingBusy ? "Removing…" : "Remove All"}</span>
          </button>
        </div>
      </div>

      {!loading && cheaptoolsStoreCount === 0 && (
        <div className="adm-empty-banner" role="status" data-testid="cheaptools-empty-banner">
          <strong>No items yet</strong>
          <span>
            No CheapTools items are currently in your storefront. Use <strong>Import All</strong> or import individual items below.
          </span>
        </div>
      )}

      {error && (
        <div className="adm-gemini-alert warn" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>CheapTools Connection Notice:</strong> {error}
          </div>
        </div>
      )}

      {catalog?.ok && !isConfigured && (
        <div className="adm-gemini-alert warn" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>Sandbox Catalog Mode (No API Key):</strong> Reading public Ethiopia-compatible catalog from{" "}
            <code>/api/v1/sandbox/products</code>. Set <code>CHEAPTOOLS_API_KEY</code> in Vercel for live balance &amp;
            automated purchases.
          </div>
        </div>
      )}

      {/* Top KPI Summary Bar */}
      <div className="ct-kpi-grid">
        <div
          className={`adm-kpi ct-kpi-balance ${isConfigured ? "good" : ""}`}
          data-testid="cheaptools-balance-kpi"
        >
          <div className="ct-kpi-head">
            <span>
              <Wallet size={12} aria-hidden="true" />
              USD Balance {isSandbox ? "(Sandbox)" : "(Live)"}
            </span>
            <button
              type="button"
              className="ct-icon-btn"
              title="Refresh USD reseller balance"
              aria-label="Refresh USD reseller balance"
              disabled={refreshingBalance}
              onClick={() => refreshBalance({ silent: false })}
              data-testid="cheaptools-refresh-balance-btn"
            >
              <RefreshCw size={12} className={refreshingBalance ? "spin" : ""} />
            </button>
          </div>
          <b>
            {isConfigured
              ? `$${liveBalanceUsd.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })} ${balanceCurrency}`
              : "Key needed"}
          </b>
        </div>

        <div className="adm-kpi" data-testid="ct-kpi-total">
          <span>Total Ethiopia-Compatible</span>
          <b>{stats.total}</b>
        </div>
        <div className="adm-kpi good" data-testid="ct-kpi-instock">
          <span>In Stock</span>
          <b>{stats.inStock}</b>
        </div>
        <div className={`adm-kpi ${stats.outOfStock > 0 ? "warn" : ""}`} data-testid="ct-kpi-oos">
          <span>Out of Stock</span>
          <b>{stats.outOfStock}</b>
        </div>
        <div className="adm-kpi ct-kpi-accent" data-testid="ct-kpi-imported">
          <span>Imported to Storefront</span>
          <b>{stats.imported}</b>
        </div>
        <div
          className="adm-kpi ct-kpi-sent"
          data-testid="ct-kpi-sent-orders"
          onClick={() => setSubTab("orders")}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") setSubTab("orders");
          }}
        >
          <span>Total Sent Orders</span>
          <b>{totalSentCount}</b>
        </div>
      </div>

      {/* Sub-Tabs: Catalog & Import vs. Sent CheapTools Orders */}
      <div className="ct-subtabs" role="tablist" aria-label="CheapTools workspace views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "catalog"}
          className={`ct-subtab ${subTab === "catalog" ? "on" : ""}`}
          onClick={() => setSubTab("catalog")}
          data-testid="ct-subtab-catalog"
        >
          <Package size={14} aria-hidden="true" />
          <span>Catalog &amp; Import</span>
          <span className="ct-subtab-badge">{stats.total}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "orders"}
          className={`ct-subtab ${subTab === "orders" ? "on" : ""}`}
          onClick={() => {
            setSubTab("orders");
            loadSentOrders({ silent: true });
          }}
          data-testid="ct-subtab-orders"
        >
          <Send size={14} aria-hidden="true" />
          <span>Sent CheapTools Orders</span>
          <span className="ct-subtab-badge">{totalSentCount}</span>
        </button>
      </div>

      {subTab === "orders" ? (
        <div className="adm-gemini-card ct-sent-card" data-testid="cheaptools-sent-orders-panel">
          <div className="ct-sent-head">
            <div>
              <h3>Sent CheapTools Orders</h3>
              <p className="adm-sub">
                Orders dispatched to CheapTools after admin approval, with live status sync &amp; net ETB profit.
              </p>
            </div>
            <div className="ct-sent-actions">
              <button
                type="button"
                className="btn-small solid"
                disabled={syncingAllOrders || loadingOrders || sentOrders.length === 0}
                onClick={handleSyncAllOrderStatuses}
                data-testid="ct-sync-all-orders-btn"
              >
                <RefreshCw size={13} className={syncingAllOrders ? "spin" : ""} />
                <span>{syncingAllOrders ? "Syncing…" : "Sync All Order Statuses"}</span>
              </button>
              <button
                type="button"
                className="btn-small"
                disabled={loadingOrders || syncingAllOrders}
                onClick={() => loadSentOrders({ silent: false })}
              >
                <RefreshCw size={13} className={loadingOrders ? "spin" : ""} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          <div className="ct-filter-stack">
            <div className="adm-vendor-search ct-search-box">
              <Search size={14} className="adm-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="input"
                placeholder="Search by BirrDrop ID, CheapTools ID (SBX-/CT-), customer, product, or key…"
                value={sentOrderQuery}
                onChange={(e) => setSentOrderQuery(e.target.value)}
              />
            </div>

            <div className="ct-chip-row" role="group" aria-label="Sent order status filter">
              {[
                ["all", "All", sentOrders.length],
                ["completed", "Completed", sentOrders.filter((o) => o.cheaptoolsStatus === "completed").length],
                ["processing", "Processing", sentOrders.filter((o) => o.cheaptoolsStatus === "processing").length],
                ["pending", "Pending", sentOrders.filter((o) => o.cheaptoolsStatus === "pending").length],
                ["failed", "Failed", sentOrders.filter((o) => o.cheaptoolsStatus === "failed").length],
                ["refunded", "Refunded", sentOrders.filter((o) => o.cheaptoolsStatus === "refunded").length]
              ].map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  className={`ct-chip ${sentOrderFilter === key ? "on" : ""}`}
                  onClick={() => setSentOrderFilter(key)}
                >
                  <span>{label}</span>
                  <span className="ct-chip-count">{count}</span>
                </button>
              ))}
            </div>
          </div>

          {loadingOrders && sentOrders.length === 0 ? (
            <p className="adm-empty">Loading dispatched CheapTools orders…</p>
          ) : filteredSentOrders.length === 0 ? (
            <p className="adm-empty">
              {sentOrders.length === 0
                ? "No orders have been dispatched to CheapTools yet. Approve a CheapTools order in the Orders tab to dispatch it."
                : "No sent CheapTools orders match your filter."}
            </p>
          ) : (
            <div className="ct-sent-list" data-testid="cheaptools-sent-orders-table">
              {filteredSentOrders.map((ord) => (
                <div key={ord.id} className={`ct-sent-row status-${ord.cheaptoolsStatus}`}>
                  <div className="ct-sent-top">
                    <div className="ct-sent-ids">
                      <code className="ct-sku">{ord.id}</code>
                      {ord.cheaptoolsOrderId ? (
                        <code className="ct-ctid">
                          {ord.cheaptoolsOrderId}
                          {ord.sandbox ? " · SBX" : ""}
                        </code>
                      ) : (
                        <span className="adm-sub">No CheapTools ID</span>
                      )}
                      <span className={`tag ${CT_ORDER_STATUS_TONE[ord.cheaptoolsStatus] || "wait"}`}>
                        {ord.cheaptoolsStatus}
                      </span>
                    </div>
                    <span className="adm-sub ct-sent-time">{formatShortWhen(ord.dispatchedAt)}</span>
                  </div>

                  <div className="ct-sent-main">
                    <div className="ct-sent-col">
                      <span className="ct-sent-label">Product / Variant</span>
                      <strong>{ord.productName}</strong>
                      <span className="adm-sub">
                        {ord.packageLabel}
                        {ord.variantId ? ` · v#${ord.variantId}` : ""}
                      </span>
                    </div>

                    <div className="ct-sent-col">
                      <span className="ct-sent-label">Customer</span>
                      <strong>{ord.buyerName}</strong>
                      <span className="adm-sub">
                        {ord.buyerUsername ? `@${ord.buyerUsername}` : `#${ord.telegramId}`}
                      </span>
                    </div>

                    <div className="ct-sent-col ct-sent-money">
                      <div>
                        <span className="ct-sent-label">Wholesale</span>
                        <strong>{ord.costUsd !== null ? `$${Number(ord.costUsd).toFixed(2)}` : "–"}</strong>
                      </div>
                      <div>
                        <span className="ct-sent-label">Paid</span>
                        <strong>{Number(ord.priceEtb || 0).toLocaleString("en-US")} ETB</strong>
                      </div>
                      <div>
                        <span className="ct-sent-label">Net Profit</span>
                        {ord.netProfitEtb !== null ? (
                          <span className={`ct-profit-pill ${ord.netProfitEtb >= 0 ? "pos" : "neg"}`}>
                            {ord.netProfitEtb >= 0 ? "+" : ""}
                            {ord.netProfitEtb.toLocaleString("en-US")} ETB
                          </span>
                        ) : (
                          <span className="adm-sub">–</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {ord.deliveredCode && (
                    <div className="ct-cred-box">
                      <div className="ct-cred-text">
                        <span className="ct-sent-label">Delivered Key / Credentials</span>
                        <code>{ord.deliveredCode}</code>
                      </div>
                      <button
                        type="button"
                        className="btn-small"
                        onClick={() => handleCopyCredential(ord.id, ord.deliveredCode)}
                      >
                        {copiedCredId === ord.id ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedCredId === ord.id ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  )}

                  {(ord.error || ord.message) && (
                    <div className="adm-vendor-err">
                      Supplier error: <code>{ord.error || "failed"}</code>
                      {ord.message ? ` — ${ord.message}` : ""}
                    </div>
                  )}

                  <div className="ct-sent-foot">
                    <span className="adm-sub">BirrDrop status: {ord.birrDropStatus}</span>
                    <div className="ct-sent-foot-actions">
                      <button
                        type="button"
                        className={`btn-small ${openLogIds.has(ord.id) ? "solid" : ""}`}
                        onClick={() =>
                          setOpenLogIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(ord.id)) next.delete(ord.id);
                            else next.add(ord.id);
                            return next;
                          })
                        }
                        data-testid={`ct-raw-log-btn-${ord.id}`}
                      >
                        <Terminal size={12} />
                        <span>{openLogIds.has(ord.id) ? "Hide API Log" : "API Log"}</span>
                      </button>
                      {ord.cheaptoolsOrderId && (
                        <button
                          type="button"
                          className="btn-small"
                          disabled={refreshingOrderId === ord.id || syncingAllOrders}
                          onClick={() => handleRefreshSingleOrder(ord)}
                          data-testid={`ct-refresh-order-${ord.id}`}
                        >
                          <RefreshCw size={12} className={refreshingOrderId === ord.id ? "spin" : ""} />
                          <span>
                            {refreshingOrderId === ord.id ? "Checking…" : "Re-sync Status"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>

                  {openLogIds.has(ord.id) && (
                    <pre className="ct-raw-log" data-testid={`ct-raw-log-${ord.id}`}>
                      {JSON.stringify(
                        ord.rawResponse || {
                          orderId: ord.cheaptoolsOrderId || null,
                          status: ord.cheaptoolsStatus,
                          birrDropStatus: ord.birrDropStatus,
                          error: ord.error || null,
                          message: ord.message || null,
                          costUsd: ord.costUsd,
                          sandbox: Boolean(ord.sandbox),
                          updatedAt: ord.updatedAt || ord.dispatchedAt || null
                        },
                        null,
                        2
                      )}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
      {/* 3. ETB Markup & Profit Preview Controls */}
      <div className="adm-gemini-card ct-markup-card" data-testid="cheaptools-markup-bar">
        <div className="ct-markup-head">
          <div className="ct-markup-title">
            <Sliders size={14} aria-hidden="true" />
            <strong>ETB Pricing &amp; Profit Calculator</strong>
          </div>
          <span className="adm-sub">
            Preview:{" "}
            <code>
              {markupMode === "flat"
                ? `ceil(USD × ${numericRate} + ${numericMarkup} ETB)`
                : `ceil(USD × ${numericRate} × ${(1 + numericMarkup / 100).toFixed(2)})`}
            </code>
          </span>
        </div>

        <div className="ct-markup-controls">
          <label className="ct-field">
            <span className="label">USD → ETB Rate</span>
            <input
              type="number"
              min="1"
              step="1"
              className="input"
              value={exchangeRateEtb}
              onChange={(e) => setExchangeRateEtb(e.target.value)}
              data-testid="ct-rate-input"
            />
          </label>

          <div className="ct-field">
            <span className="label">Markup Type</span>
            <div className="adm-split-mode ct-mode-toggle" role="group" aria-label="Markup type">
              <button
                type="button"
                className={markupMode === "percent" ? "on" : ""}
                onClick={() => {
                  setMarkupMode("percent");
                  if (Number(markupValue) > 300) setMarkupValue("25");
                }}
              >
                % Percent
              </button>
              <button
                type="button"
                className={markupMode === "flat" ? "on" : ""}
                onClick={() => {
                  setMarkupMode("flat");
                  if (Number(markupValue) <= 50) setMarkupValue("200");
                }}
              >
                + Flat ETB
              </button>
            </div>
          </div>

          <label className="ct-field">
            <span className="label">
              Default Markup ({markupMode === "flat" ? "ETB" : "%"})
            </span>
            <input
              type="number"
              min="0"
              step={markupMode === "flat" ? "10" : "1"}
              className="input"
              value={markupValue}
              onChange={(e) => setMarkupValue(e.target.value)}
              data-testid="ct-markup-input"
            />
          </label>

          <div className="ct-markup-btns">
            <button
              type="button"
              className="btn-small"
              disabled={savingConfig}
              onClick={handleSavePricingDefaults}
            >
              <Save size={12} />
              <span>{savingConfig ? "Saving…" : "Save Defaults"}</span>
            </button>
            {overrideCount > 0 && (
              <button
                type="button"
                className="btn-small"
                onClick={() => setPriceOverrides({})}
              >
                <RotateCcw size={12} />
                <span>Reset Overrides ({overrideCount})</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Webhook Copy Bar */}
      <div className="adm-gemini-card ct-webhook-card">
        <div className="adm-fc-copy-row ct-copy-row">
          <span className="adm-sub" style={{ whiteSpace: "nowrap" }}>
            Webhook (<code>order.fulfilled</code>):
          </span>
          <code className="adm-fc-url" data-testid="cheaptools-webhook-url">
            {webhookUrl}
          </code>
          <button type="button" className="btn-small" onClick={handleCopyWebhook}>
            {copiedWebhook ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedWebhook ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      {/* 2 & 4. Search, Category Tabs, Stock Filter Chips & Catalog List */}
      <div className="adm-gemini-card ct-catalog-card">
        <div className="ct-filter-stack">
          <div className="adm-vendor-search ct-search-box">
            <Search size={14} className="adm-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              placeholder="Search by product name, variant, category, or SKU (e.g. v#157)…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="ct-search-input"
            />
          </div>

          {/* Stock & Import Filter Chips */}
          <div className="ct-chip-row" role="group" aria-label="Stock and import filters">
            {[
              ["all", "All", stats.total],
              ["in_stock", "In Stock Only", stats.inStock],
              ["out_of_stock", "Out of Stock", stats.outOfStock],
              ["not_imported", "Not Imported", stats.notImported],
              ["imported", "Already Imported", stats.imported]
            ].map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={`ct-chip ${stockFilter === key ? "on" : ""}`}
                onClick={() => setStockFilter(key)}
                data-testid={`ct-filter-${key}`}
              >
                <span>{label}</span>
                <span className="ct-chip-count">{count}</span>
              </button>
            ))}
          </div>

          {/* Category Filter Tabs */}
          {categories.length > 2 && (
            <div className="ct-cat-tabs" role="tablist" aria-label="CheapTools categories">
              {categories.map((cat) => (
                <button
                  key={cat.key}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === cat.key}
                  className={`ct-cat-tab ${activeCategory === cat.key ? "on" : ""}`}
                  onClick={() => setActiveCategory(cat.key)}
                >
                  <span>{cat.label}</span>
                  <span className="ct-cat-count">{cat.count}</span>
                </button>
              ))}
            </div>
          )}

          {/* Select All Controls */}
          <div className="ct-select-bar">
            <label className="ct-select-check">
              <input
                type="checkbox"
                checked={allInStockSelected}
                disabled={inStockFiltered.length === 0}
                onChange={handleToggleSelectAllInStock}
                data-testid="ct-select-all-instock"
              />
              <span>Select All (In Stock · {inStockFiltered.length})</span>
            </label>

            <label className="ct-select-check">
              <input
                type="checkbox"
                checked={allIncludingOosSelected}
                disabled={filteredItems.length === 0}
                onChange={handleToggleSelectAllIncludingOos}
                data-testid="ct-select-all-including-oos"
              />
              <span>Select All (Including Out of Stock · {filteredItems.length})</span>
            </label>

            {selectedVariantIds.size > 0 && (
              <button
                type="button"
                className="ct-clear-link"
                onClick={() => setSelectedVariantIds(new Set())}
              >
                Clear ({selectedVariantIds.size})
              </button>
            )}
          </div>
        </div>

        {/* Sticky Bulk Action Bar when items selected */}
        {selectedStats.total > 0 && (
          <div className="ct-bulk-bar" role="region" aria-label="Bulk actions" data-testid="ct-bulk-bar">
            <div className="ct-bulk-summary">
              <strong>{selectedStats.total} selected</strong>
              <span className="adm-sub">
                {selectedStats.unlinkedCount} new · {selectedStats.importedCount} imported
              </span>
            </div>
            <div className="ct-bulk-actions">
              <button
                type="button"
                className="btn-small solid"
                disabled={anyBusy}
                onClick={handleBulkImportSelected}
                data-testid="cheaptools-import-selected-btn"
              >
                <Download size={13} />
                <span>
                  {importingBusy ? "Importing…" : `Bulk Import Selected (${selectedStats.total})`}
                </span>
              </button>
              <button
                type="button"
                className="btn-small danger"
                disabled={anyBusy || selectedStats.importedCount === 0}
                onClick={handleRemoveSelectedFromStorefront}
                data-testid="cheaptools-remove-selected-btn"
              >
                <Trash2 size={13} />
                <span>
                  {removingBusy
                    ? "Removing…"
                    : `Remove Selected from Storefront (${selectedStats.importedCount})`}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Responsive Catalog Rows (Desktop Grid -> Mobile Stacked Cards) */}
        {loading && !catalog ? (
          <p className="adm-empty">Loading CheapTools catalog…</p>
        ) : filteredItems.length === 0 ? (
          <p className="adm-empty" data-testid="cheaptools-empty-state">
            {stockFilter === "imported" && cheaptoolsStoreCount === 0
              ? "No items yet. Import CheapTools products to display them on your storefront."
              : items.length === 0
              ? "No items yet."
              : "No CheapTools variants match your current search or filter."}
          </p>
        ) : (
          <div className="ct-list" data-testid="cheaptools-catalog-table">
            <div className="ct-list-header" aria-hidden="true">
              <span />
              <span>Product &amp; Status</span>
              <span>Wholesale</span>
              <span>Retail ETB (Editable)</span>
              <span>Net Profit</span>
              <span>Actions</span>
            </div>

            {filteredItems.map((item) => {
              const linked = linkedByVariantId.get(item.variant_id);
              const isInStock = item.in_stock === true && Number(item.available_count || 0) > 0;
              const checked = selectedVariantIds.has(item.variant_id);
              const pricing = getRowPricing(item);
              const currentStoreEtb = linked?.packages?.[0]?.priceEtb ?? null;

              return (
                <div
                  key={item.variant_id}
                  className={`ct-row ${linked ? "linked" : ""} ${checked ? "selected" : ""}`}
                >
                  <div className="ct-col-check">
                    <input
                      type="checkbox"
                      aria-label={`Select ${item.title}`}
                      checked={checked}
                      onChange={() => toggleVariantSelection(item.variant_id)}
                    />
                  </div>

                  <div className="ct-col-info">
                    <div className="ct-row-title-line">
                      <code className="ct-sku">v#{item.variant_id}</code>
                      <span className="ct-row-title">{item.title}</span>
                    </div>
                    <div className="ct-row-badges">
                      {linked ? (
                        <span className="tag good ct-badge-inline">
                          <CheckCircle2 size={11} aria-hidden="true" />
                          Imported
                        </span>
                      ) : (
                        <span className="tag ct-badge-muted">Not Imported</span>
                      )}

                      {isInStock ? (
                        <span className={`tag ${item.available_count <= 5 ? "wait" : "good"}`}>
                          In Stock · {item.available_count}
                        </span>
                      ) : (
                        <span className="tag bad">Out of Stock</span>
                      )}

                      {item.has_warranty && item.warranty_duration_days > 0 && (
                        <span className="tag info ct-badge-inline">
                          <ShieldCheck size={11} aria-hidden="true" />
                          {item.warranty_duration_days}d Warranty
                        </span>
                      )}

                      <span className="ct-cat-pill">
                        {normalizeCategoryLabel(item.category)} · {item.region || "Global"}
                      </span>
                    </div>
                  </div>

                  <div className="ct-col-wholesale">
                    <span className="ct-mobile-label">Wholesale</span>
                    <div className="ct-price-stack">
                      <strong>${pricing.usd.toFixed(2)}</strong>
                      <span className="adm-sub">≈ {pricing.baseCostEtb.toLocaleString("en-US")} ETB</span>
                    </div>
                  </div>

                  <div className="ct-col-retail">
                    <span className="ct-mobile-label">Retail ETB</span>
                    <div className="ct-retail-input-wrap">
                      <input
                        type="number"
                        min="1"
                        step="1"
                        className={`input ct-etb-input ${pricing.hasOverride ? "overridden" : ""}`}
                        aria-label={`Retail ETB price for ${item.title}`}
                        placeholder={String(pricing.calcEtb)}
                        value={
                          pricing.hasOverride
                            ? priceOverrides[String(item.variant_id)]
                            : String(pricing.calcEtb)
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          setPriceOverrides((prev) => ({
                            ...prev,
                            [String(item.variant_id)]: val
                          }));
                        }}
                      />
                      <span className="ct-etb-unit">ETB</span>
                      {pricing.hasOverride && (
                        <button
                          type="button"
                          className="ct-icon-btn"
                          title="Reset to calculated price"
                          aria-label="Reset custom price"
                          onClick={() =>
                            setPriceOverrides((prev) => {
                              const next = { ...prev };
                              delete next[String(item.variant_id)];
                              return next;
                            })
                          }
                        >
                          <RotateCcw size={11} />
                        </button>
                      )}
                    </div>
                    {currentStoreEtb !== null && currentStoreEtb !== pricing.retailEtb && (
                      <span className="adm-sub">
                        Live store: {currentStoreEtb.toLocaleString("en-US")} ETB
                      </span>
                    )}
                  </div>

                  <div className="ct-col-profit">
                    <span className="ct-mobile-label">Net Profit</span>
                    <span
                      className={`ct-profit-pill ${
                        pricing.netProfitEtb > 0 ? "pos" : "neg"
                      }`}
                    >
                      {pricing.netProfitEtb >= 0 ? "+" : ""}
                      {pricing.netProfitEtb.toLocaleString("en-US")} ETB
                    </span>
                  </div>

                  <div className="ct-col-actions">
                    {linked ? (
                      <button
                        type="button"
                        className="btn-small"
                        onClick={() => onEditLinkedProduct?.(linked)}
                      >
                        <Edit3 size={12} />
                        <span>Edit</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn-small solid"
                      onClick={() => handleImportSingleClick(item)}
                    >
                      <Download size={12} />
                      <span>{linked ? "Re-import" : "Import"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
        </>
      )}
    </section>
  );
}
