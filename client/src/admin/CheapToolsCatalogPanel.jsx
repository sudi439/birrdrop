import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Edit3,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Terminal,
  Trash2,
  X
} from "lucide-react";
import { adminApi } from "./adminApi.js";
import { useConfirmDialog } from "./ConfirmDialog.jsx";
import { formatAutoSyncAgo, useAutoSync } from "../utils/useAutoSync.js";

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

function roundToNiceEtb(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const clean = Math.round(n * 1e6) / 1e6;
  if (clean < 500) return Math.ceil(clean / 10) * 10;
  if (clean < 3000) return Math.ceil(clean / 50) * 50;
  return Math.ceil(clean / 100) * 100;
}

function computeRetailEtb(usdPrice, rate, markupMode, markupValue) {
  const usd = Number(usdPrice);
  const r = Number(rate);
  const m = Number(markupValue);
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(r) || r <= 0) return 250;
  const baseEtb = usd * r;
  const safeM = Number.isFinite(m) && m >= 0 ? m : 0;
  const raw = markupMode === "flat" ? baseEtb + safeM : baseEtb * (1 + safeM / 100);
  return roundToNiceEtb(raw);
}

function normalizeCategoryLabel(raw) {
  const s = String(raw || "").trim();
  return s || "General";
}

export default function CheapToolsCatalogPanel({
  products = [],
  supplierHidden = false,
  supplierProductCount = 0,
  togglingSupplier = false,
  onToggleSupplierHidden = null,
  onImportProduct,
  onEditLinkedProduct,
  onBulkImported,
  onFlash,
  onUnauthorized
}) {
  const [catalog, setCatalog] = useState(null);
  const [balanceInfo, setBalanceInfo] = useState(null);
  const { confirm, ConfirmModal } = useConfirmDialog();
  const [loading, setLoading] = useState(true);
  const [refreshingBalance, setRefreshingBalance] = useState(false);
  const [syncingStock, setSyncingStock] = useState(false);
  const [importingBusy, setImportingBusy] = useState(false);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [unimportingHidden, setUnimportingHidden] = useState(false);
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
  const [stockFilter, setStockFilter] = useState("all"); // all | in_stock | out_of_stock | not_imported | imported | visible | imported_hidden
  const [activeCategory, setActiveCategory] = useState("All");

  // Header overflow menu & destructive/bulk confirmation modal
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null); // "import_all" | "remove_all" | null
  const overflowRef = useRef(null);

  useEffect(() => {
    if (!overflowOpen) return;
    const handleOutside = (e) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target)) {
        setOverflowOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === "Escape") setOverflowOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [overflowOpen]);

  useEffect(() => {
    if (!confirmAction) return;
    const handleEsc = (e) => {
      if (e.key === "Escape" && !importingBusy && !removingBusy) setConfirmAction(null);
    };
    document.addEventListener("keydown", handleEsc);
    return () => document.removeEventListener("keydown", handleEsc);
  }, [confirmAction, importingBusy, removingBusy]);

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

  const loadCatalog = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true);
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
        if (!silent) {
          setError(err.message || "Could not load CheapTools catalog.");
          onFlash?.(err.message || "Could not load CheapTools catalog.", true);
        }
        throw err;
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onFlash, onUnauthorized, refreshBalance, loadSentOrders]
  );

  const {
    isSyncing: ctAutoSyncing,
    lastSyncedAt: ctLastSyncedAt,
    syncNow: ctSyncNow,
    error: ctSyncError
  } = useAutoSync(({ silent }) => loadCatalog({ silent }), 0, { syncOnFocus: false });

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
    let importedVisible = 0;
    let importedHidden = 0;
    for (const item of items) {
      const isIn = item.in_stock === true && Number(item.available_count || 0) > 0;
      if (isIn) inStock++;
      else outOfStock++;
      const linked = linkedByVariantId.get(item.variant_id);
      if (linked) {
        imported++;
        if (linked.visible === false) importedHidden++;
        else importedVisible++;
      } else {
        notImported++;
      }
    }
    return {
      total: items.length,
      inStock,
      outOfStock,
      imported,
      notImported,
      importedVisible,
      importedHidden
    };
  }, [items, linkedByVariantId]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const isIn = item.in_stock === true && Number(item.available_count || 0) > 0;
      const linked = linkedByVariantId.get(item.variant_id);
      const isImported = Boolean(linked);
      const isVisible = isImported && linked.visible !== false;
      const isImportedHidden = isImported && linked.visible === false;

      if (stockFilter === "in_stock" && !isIn) return false;
      if (stockFilter === "out_of_stock" && isIn) return false;
      if (stockFilter === "imported" && !isImported) return false;
      if (stockFilter === "not_imported" && isImported) return false;
      if (stockFilter === "visible" && !isVisible) return false;
      if (stockFilter === "imported_hidden" && !isImportedHidden) return false;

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

  const handleSavePricingDefaults = async (recalculatePrices = false) => {
    setSavingConfig(true);
    try {
      const res = await adminApi.cheaptoolsSaveConfig({
        exchangeRateEtb: numericRate,
        markupMode,
        markupValue: numericMarkup,
        recalculatePrices
      });
      if (res.pricingConfig) {
        setExchangeRateEtb(String(res.pricingConfig.exchangeRateEtb));
        setMarkupMode(res.pricingConfig.markupMode);
        setMarkupValue(String(res.pricingConfig.markupValue ?? 0));
      }
      if (recalculatePrices) {
        await onBulkImported?.();
        await loadCatalog();
      }
      onFlash?.(
        recalculatePrices
          ? `Saved & repriced ${res.repricedPackages ?? 0} CheapTools package(s) (${numericRate} ETB/USD · ${
              markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
            }).`
          : `Saved CheapTools pricing defaults (${numericRate} ETB/USD · ${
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
      const res = await adminApi.cheaptoolsSync({ recalculatePrices: true });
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
    const ok = await confirm({
      title: "Bulk import CheapTools items?",
      message: `Bulk import & sync ${ids.length} selected CheapTools ${
        ids.length === 1 ? "item" : "items"
      } using ${numericRate} ETB/USD (${
        markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
      }) and any custom row overrides?`,
      confirmLabel: "Import & Sync"
    });
    if (!ok) {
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
    const ok = await confirm({
      title: "Remove selected items?",
      message: `Remove ${importedIds.length} selected CheapTools ${
        importedIds.length === 1 ? "item" : "items"
      } from your BirrDrop storefront? (You can re-import anytime.)`,
      confirmLabel: "Remove selected",
      danger: true
    });
    if (!ok) {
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
    setRemovingBusy(true);
    try {
      const res = await adminApi.cheaptoolsRemoveAll();
      setSelectedVariantIds(new Set());
      setStockFilter("imported");
      setConfirmAction(null);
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
    setImportingBusy(true);
    try {
      const res = await adminApi.cheaptoolsImportAvailable({
        rate: numericRate,
        markupMode,
        markupValue: numericMarkup,
        priceOverrides: buildOverridesPayload(),
        includeOutOfStock: true
      });
      setConfirmAction(null);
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
      cheaptoolsSlug: item.slug || "",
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
        productId: item.productId || null,
        slug: item.slug || "",
        hasWarranty: Boolean(item.has_warranty),
        warrantyDurationDays: item.warranty_duration_days || 0,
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
  const hiddenCounts = useMemo(() => {
    let fazercards = 0;
    let cheaptools = 0;
    for (const p of products || []) {
      const isHidden = p && (p.visible === false || p.isHidden === true);
      if (!isHidden) continue;
      if (p.fulfillmentType === "auto_fazercards" || String(p.fazercardsCategoryId || "").trim()) {
        fazercards++;
      } else if (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0) {
        cheaptools++;
      }
    }
    return { fazercards, cheaptools, total: fazercards + cheaptools };
  }, [products]);

  const handleUnimportHidden = async (scope = "cheaptools") => {
    setUnimportingHidden(true);
    try {
      const res = await adminApi.unimportHiddenSuppliers(scope);
      setConfirmAction(null);
      onFlash?.(
        res.totalRemoved > 0
          ? `Unimported ${res.totalRemoved} hidden product${res.totalRemoved === 1 ? "" : "s"} (${res.unimportedCheapTools} CheapTools · ${res.unimportedFazerCards} FazerCards).`
          : "No hidden supplier products to unimport."
      );
      await onBulkImported?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not unimport hidden products.", true);
    } finally {
      setUnimportingHidden(false);
    }
  };

  const handleUnimportSingle = async (item) => {
    const ok = await confirm({
      title: "Unimport item?",
      message: `Unimport "${item.title}" from your BirrDrop catalog? (Order history is kept.)`,
      confirmLabel: "Unimport",
      danger: true
    });
    if (!ok) {
      return;
    }
    setRemovingBusy(true);
    try {
      await adminApi.cheaptoolsRemoveSelected([item.variant_id]);
      onFlash?.(`Unimported "${item.title}" from catalog.`);
      await onBulkImported?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not unimport item.", true);
    } finally {
      setRemovingBusy(false);
    }
  };

  const anyBusy = loading || syncingStock || importingBusy || removingBusy || unimportingHidden;

  return (
    <section className="sup-panel" data-testid="admin-cheaptools-panel">
      {/* Top Bar: Status & Primary Action (restrained single #ff4d2e primary CTA) */}
      <div className="sup-header">
        <div className="sup-header-meta">
          <div className="sup-status-line">
            {isConfigured && !isSandbox ? (
              <span className="sup-tag good" data-testid="cheaptools-conn-status">
                Live
              </span>
            ) : isConfigured && isSandbox ? (
              <span className="sup-tag warn" data-testid="cheaptools-conn-status">
                Sandbox
              </span>
            ) : (
              <span className="sup-tag warn" data-testid="cheaptools-sandbox-fallback-badge">
                Sandbox · No API Key
              </span>
            )}
            {keyName && (
              <span className="sup-meta-item">
                Key <code className="mono">{keyName}</code>
              </span>
            )}
            {Number(catalog?.filteredOutCount || 0) > 0 && (
              <span className="sup-meta-item">
                {catalog.filteredOutCount} region-locked filtered
              </span>
            )}
            {supplierHidden && (
              <span className="adm-sup-hidden-badge" data-testid="cheaptools-killswitch-badge">
                Storefront Hidden ({supplierProductCount})
              </span>
            )}
          </div>
        </div>

        <div className="sup-header-actions">
          {ctSyncError ? (
            <span className="ops-autosync-pill warn" title={ctSyncError}>
              <span className="ops-autosync-dot" aria-hidden="true" />
              <span>Sync warning · retrying</span>
            </span>
          ) : ctLastSyncedAt ? (
            <span className="ops-autosync-pill">
              <span className="ops-autosync-dot" aria-hidden="true" />
              <span>Auto-synced {formatAutoSyncAgo(ctLastSyncedAt)}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="btn-small adm-btn-primary"
            disabled={anyBusy || stats.imported <= 0}
            onClick={handleSyncStockAndWholesale}
            data-testid="cheaptools-sync-stock-btn"
          >
            <RefreshCw size={12} className={syncingStock ? "spin" : ""} aria-hidden="true" />
            <span>{syncingStock ? "Syncing…" : "Sync Stock & Prices"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy || ctAutoSyncing}
            onClick={() => ctSyncNow()}
            data-testid="cheaptools-refresh-btn"
          >
            <RefreshCw size={12} className={loading || ctAutoSyncing ? "spin" : ""} aria-hidden="true" />
            <span>{loading || ctAutoSyncing ? "Syncing…" : "Refresh"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy || hiddenCounts.total === 0}
            onClick={() => setConfirmAction("unimport_hidden")}
            data-testid="cheaptools-unimport-hidden-btn"
            title={
              hiddenCounts.total === 0
                ? "No hidden supplier products"
                : `Unimport hidden products (${hiddenCounts.cheaptools} CheapTools · ${hiddenCounts.fazercards} FazerCards)`
            }
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>
              Unimport Hidden ({hiddenCounts.cheaptools > 0 ? hiddenCounts.cheaptools : hiddenCounts.total})
            </span>
          </button>
          {onToggleSupplierHidden && (
            <button
              type="button"
              className={`adm-ks-btn compact ${supplierHidden ? "hidden-on" : "live"}`}
              disabled={togglingSupplier}
              onClick={onToggleSupplierHidden}
              data-testid="cheaptools-killswitch-btn"
            >
              <span className={`adm-ks-dot ${supplierHidden ? "off" : "on"}`} aria-hidden="true" />
              <span>
                {supplierHidden
                  ? `Hidden (${supplierProductCount}) — Restore`
                  : `Hide CheapTools (${supplierProductCount})`}
              </span>
            </button>
          )}
          <div className="adm-row-menu-wrap" ref={overflowRef}>
            <button
              type="button"
              className="btn-small adm-more-btn"
              disabled={anyBusy}
              aria-label="More CheapTools actions"
              aria-haspopup="menu"
              aria-expanded={overflowOpen}
              onClick={() => setOverflowOpen((prev) => !prev)}
              data-testid="cheaptools-overflow-btn"
              title="More actions"
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
            {overflowOpen && (
              <div className="adm-row-menu" role="menu" data-testid="cheaptools-overflow-menu">
                <button
                  type="button"
                  role="menuitem"
                  className="adm-row-menu-item"
                  disabled={anyBusy || stats.total <= 0}
                  onClick={() => {
                    setOverflowOpen(false);
                    setConfirmAction("import_all");
                  }}
                  data-testid="cheaptools-import-all-btn"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>
                    {stats.notImported > 0
                      ? `Import All (${stats.notImported})`
                      : `Sync All (${stats.total})`}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="adm-row-menu-item danger"
                  disabled={anyBusy || cheaptoolsStoreCount === 0}
                  onClick={() => {
                    setOverflowOpen(false);
                    setConfirmAction("remove_all");
                  }}
                  data-testid="cheaptools-remove-all-btn"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Remove All ({cheaptoolsStoreCount})</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline Notices */}
      {!loading && cheaptoolsStoreCount === 0 && (
        <div className="sup-notice" role="status" data-testid="cheaptools-empty-banner">
          <strong>No CheapTools items in storefront.</strong> Use <strong>Import All</strong> or import individual rows below.
        </div>
      )}

      {error && (
        <div className="sup-notice warn" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            <strong>Connection notice:</strong> {error}
          </span>
        </div>
      )}

      {catalog?.ok && !isConfigured && (
        <div className="sup-notice warn" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            <strong>Sandbox mode:</strong> Set <code>CHEAPTOOLS_API_KEY</code> on the server for live USD balance &amp; automated fulfillment.
          </span>
        </div>
      )}

      {/* Flat 6-Column Horizontal Stat Strip (1px vertical dividers, tabular-nums) */}
      <div className="sup-stat-strip" aria-label="CheapTools metrics">
        <div className="sup-stat-cell" data-testid="cheaptools-balance-kpi">
          <div className="sup-stat-head">
            <span className="sup-stat-label">
              USD Balance {isSandbox ? "(SBX)" : "(Live)"}
            </span>
            <button
              type="button"
              className="sup-stat-refresh"
              title="Refresh USD balance"
              aria-label="Refresh USD balance"
              disabled={refreshingBalance}
              onClick={() => refreshBalance({ silent: false })}
              data-testid="cheaptools-refresh-balance-btn"
            >
              <RefreshCw size={11} className={refreshingBalance ? "spin" : ""} />
            </button>
          </div>
          <b className="sup-stat-val">
            {isConfigured
              ? `$${liveBalanceUsd.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })} ${balanceCurrency}`
              : "Key needed"}
          </b>
        </div>
        <div className="sup-stat-cell" data-testid="ct-kpi-total">
          <span className="sup-stat-label">Compatible SKUs</span>
          <b className="sup-stat-val">{stats.total}</b>
        </div>
        <div className="sup-stat-cell" data-testid="ct-kpi-instock">
          <span className="sup-stat-label">In Stock</span>
          <b className="sup-stat-val">{stats.inStock}</b>
        </div>
        <div className="sup-stat-cell" data-testid="ct-kpi-oos">
          <span className="sup-stat-label">Out of Stock</span>
          <b className={`sup-stat-val ${stats.outOfStock > 0 ? "muted" : ""}`}>{stats.outOfStock}</b>
        </div>
        <div className="sup-stat-cell" data-testid="ct-kpi-imported">
          <span className="sup-stat-label">Imported</span>
          <b className="sup-stat-val">{stats.imported}</b>
          <span className="sup-stat-sub" data-testid="ct-kpi-imported-sub">
            {stats.importedVisible} visible · {stats.importedHidden} hidden
          </span>
        </div>
        <div
          className="sup-stat-cell clickable"
          data-testid="ct-kpi-sent-orders"
          onClick={() => {
            setSubTab("orders");
            loadSentOrders({ silent: true });
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              setSubTab("orders");
              loadSentOrders({ silent: true });
            }
          }}
        >
          <span className="sup-stat-label">Sent Orders</span>
          <b className="sup-stat-val">{totalSentCount}</b>
        </div>
      </div>

      {/* Sub-Tabs Bar */}
      <div className="sup-subtabs" role="tablist" aria-label="CheapTools workspace views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "catalog"}
          className={`sup-subtab ${subTab === "catalog" ? "on" : ""}`}
          onClick={() => setSubTab("catalog")}
          data-testid="ct-subtab-catalog"
        >
          <span>Catalog &amp; Import</span>
          <span className="sup-count mono">{stats.total}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "orders"}
          className={`sup-subtab ${subTab === "orders" ? "on" : ""}`}
          onClick={() => {
            setSubTab("orders");
            loadSentOrders({ silent: true });
          }}
          data-testid="ct-subtab-orders"
        >
          <span>Sent Orders</span>
          <span className="sup-count mono">{totalSentCount}</span>
        </button>
      </div>

      {subTab === "orders" ? (
        <div className="adm-card sup-card" data-testid="cheaptools-sent-orders-panel">
          <div className="sup-toolbar">
            <div className="sup-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                placeholder="Search BirrDrop ID, CheapTools ID, customer, product, or key…"
                value={sentOrderQuery}
                onChange={(e) => setSentOrderQuery(e.target.value)}
              />
            </div>
            <select
              className="sup-select"
              value={sentOrderFilter}
              onChange={(e) => setSentOrderFilter(e.target.value)}
              aria-label="Order status filter"
            >
              <option value="all">All statuses ({sentOrders.length})</option>
              <option value="completed">
                Completed ({sentOrders.filter((o) => o.cheaptoolsStatus === "completed").length})
              </option>
              <option value="processing">
                Processing ({sentOrders.filter((o) => o.cheaptoolsStatus === "processing").length})
              </option>
              <option value="pending">
                Pending ({sentOrders.filter((o) => o.cheaptoolsStatus === "pending").length})
              </option>
              <option value="failed">
                Failed ({sentOrders.filter((o) => o.cheaptoolsStatus === "failed").length})
              </option>
              <option value="refunded">
                Refunded ({sentOrders.filter((o) => o.cheaptoolsStatus === "refunded").length})
              </option>
            </select>
            <div className="sup-toolbar-actions">
              <button
                type="button"
                className="btn-small adm-btn-primary"
                disabled={syncingAllOrders || loadingOrders || sentOrders.length === 0}
                onClick={handleSyncAllOrderStatuses}
                data-testid="ct-sync-all-orders-btn"
              >
                <RefreshCw size={12} className={syncingAllOrders ? "spin" : ""} aria-hidden="true" />
                <span>{syncingAllOrders ? "Syncing…" : "Sync All Statuses"}</span>
              </button>
              <button
                type="button"
                className="btn-small"
                disabled={loadingOrders || syncingAllOrders}
                onClick={() => loadSentOrders({ silent: false })}
              >
                <RefreshCw size={12} className={loadingOrders ? "spin" : ""} aria-hidden="true" />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {loadingOrders && sentOrders.length === 0 ? (
            <p className="adm-empty">Loading dispatched CheapTools orders…</p>
          ) : filteredSentOrders.length === 0 ? (
            <p className="adm-empty">
              {sentOrders.length === 0
                ? "No orders have been dispatched to CheapTools yet."
                : "No sent CheapTools orders match your filter."}
            </p>
          ) : (
            <div className="adm-table-wrap" data-testid="cheaptools-sent-orders-table">
              <table className="adm-table sup-table">
                <thead>
                  <tr>
                    <th>Order / Supplier ID</th>
                    <th>Product</th>
                    <th>Customer</th>
                    <th className="num">Cost</th>
                    <th className="num">Paid</th>
                    <th className="num">Profit</th>
                    <th>Status</th>
                    <th>When</th>
                    <th className="r">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSentOrders.map((ord) => {
                    const logOpen = openLogIds.has(ord.id);
                    const hasDetail = Boolean(ord.deliveredCode || ord.error || ord.message || logOpen);
                    return (
                      <Fragment key={ord.id}>
                        <tr>
                          <td>
                            <div className="sup-cell-stack">
                              <code className="sup-mono-id">{ord.id}</code>
                              <span className="sup-sub-mono">
                                {ord.cheaptoolsOrderId
                                  ? `${ord.cheaptoolsOrderId}${ord.sandbox ? " · SBX" : ""}`
                                  : "No supplier ID"}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className="sup-primary-text">{ord.productName}</span>
                              <span className="sup-sub-text">
                                {ord.packageLabel}
                                {ord.variantId ? ` · v#${ord.variantId}` : ""}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className="sup-primary-text">{ord.buyerName}</span>
                              <span className="sup-sub-mono">
                                {ord.buyerUsername ? `@${ord.buyerUsername}` : `#${ord.telegramId}`}
                              </span>
                            </div>
                          </td>
                          <td className="num mono">
                            {ord.costUsd !== null ? `$${Number(ord.costUsd).toFixed(2)}` : "–"}
                          </td>
                          <td className="num mono">
                            {Number(ord.priceEtb || 0).toLocaleString("en-US")} ETB
                          </td>
                          <td className="num">
                            {ord.netProfitEtb !== null ? (
                              <span className={`sup-tag ${ord.netProfitEtb >= 0 ? "good" : "bad"} mono`}>
                                {ord.netProfitEtb >= 0 ? "+" : ""}
                                {ord.netProfitEtb.toLocaleString("en-US")} ETB
                              </span>
                            ) : (
                              <span className="sup-sub-text">–</span>
                            )}
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className={`sup-tag ${CT_ORDER_STATUS_TONE[ord.cheaptoolsStatus] || "wait"}`}>
                                {ord.cheaptoolsStatus}
                              </span>
                              <span className="sup-sub-text">{ord.birrDropStatus}</span>
                            </div>
                          </td>
                          <td className="sup-when mono">{formatShortWhen(ord.dispatchedAt)}</td>
                          <td className="r">
                            <div className="sup-row-actions">
                              {ord.deliveredCode && (
                                <button
                                  type="button"
                                  className="btn-small"
                                  onClick={() => handleCopyCredential(ord.id, ord.deliveredCode)}
                                >
                                  {copiedCredId === ord.id ? <Check size={12} /> : <Copy size={12} />}
                                  <span>{copiedCredId === ord.id ? "Copied" : "Key"}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn-small"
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
                                <span>{logOpen ? "Hide Log" : "Log"}</span>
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
                                  <span>{refreshingOrderId === ord.id ? "Syncing…" : "Sync"}</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {hasDetail && (
                          <tr className="sup-detail-row">
                            <td colSpan={9}>
                              <div className="sup-detail-stack">
                                {ord.deliveredCode && (
                                  <div className="sup-detail-line">
                                    <span className="sup-detail-k">Delivered key</span>
                                    <code className="sup-cred-code">{ord.deliveredCode}</code>
                                  </div>
                                )}
                                {(ord.error || ord.message) && (
                                  <div className="sup-detail-err">
                                    Supplier error: <code>{ord.error || "failed"}</code>
                                    {ord.message ? ` — ${ord.message}` : ""}
                                  </div>
                                )}
                                {logOpen && (
                                  <pre className="sup-raw-log" data-testid={`ct-raw-log-${ord.id}`}>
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
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Compact Pricing & Webhook Strip */}
          <div className="sup-config-bar" data-testid="cheaptools-markup-bar">
            <div className="sup-config-group">
              <label className="sup-inline-field">
                <span>Rate (ETB/USD)</span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  className="sup-num-input"
                  value={exchangeRateEtb}
                  onChange={(e) => setExchangeRateEtb(e.target.value)}
                  data-testid="ct-rate-input"
                />
              </label>
              <div className="sup-inline-field">
                <span>Markup</span>
                <div className="sup-seg" role="group" aria-label="Markup type">
                  <button
                    type="button"
                    className={markupMode === "percent" ? "on" : ""}
                    onClick={() => {
                      setMarkupMode("percent");
                      if (Number(markupValue) > 300) setMarkupValue("25");
                    }}
                  >
                    %
                  </button>
                  <button
                    type="button"
                    className={markupMode === "flat" ? "on" : ""}
                    onClick={() => {
                      setMarkupMode("flat");
                      if (markupValue === "") setMarkupValue("0");
                    }}
                  >
                    ETB
                  </button>
                </div>
                <input
                  type="number"
                  min="0"
                  step={markupMode === "flat" ? "10" : "1"}
                  className="sup-num-input sm"
                  value={markupValue}
                  onChange={(e) => setMarkupValue(e.target.value)}
                  data-testid="ct-markup-input"
                />
              </div>
              <button
                type="button"
                className="btn-small"
                disabled={savingConfig}
                onClick={() => handleSavePricingDefaults(false)}
                data-testid="ct-save-btn"
              >
                <Save size={12} aria-hidden="true" />
                <span>{savingConfig ? "Saving…" : "Save"}</span>
              </button>
              <button
                type="button"
                className="btn-small primary"
                disabled={savingConfig}
                onClick={() => handleSavePricingDefaults(true)}
                data-testid="ct-save-reprice-btn"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>{savingConfig ? "Repricing…" : "Save & Reprice All"}</span>
              </button>
              {overrideCount > 0 && (
                <button
                  type="button"
                  className="btn-small"
                  onClick={() => setPriceOverrides({})}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Reset ({overrideCount})</span>
                </button>
              )}
            </div>

            <div className="sup-webhook-inline">
              <span className="sup-stat-label">Webhook</span>
              <code className="sup-webhook-code" data-testid="cheaptools-webhook-url">
                {webhookUrl}
              </code>
              <button type="button" className="btn-small" onClick={handleCopyWebhook}>
                {copiedWebhook ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedWebhook ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>

          {/* Main Full-Width Catalog Card */}
          <div className="adm-card sup-card">
            {/* Single Compact Toolbar Row */}
            <div className="sup-toolbar">
              <div className="sup-search">
                <Search size={13} aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Search product, variant, category, or SKU (v#157)…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  data-testid="ct-search-input"
                />
              </div>

              <select
                className="sup-select"
                value={stockFilter}
                onChange={(e) => setStockFilter(e.target.value)}
                aria-label="Stock and import filter"
                data-testid="ct-stock-select"
              >
                <option value="all">All ({stats.total})</option>
                <option value="visible">Imported (Live) ({stats.importedVisible})</option>
                <option value="imported_hidden">Hidden ({stats.importedHidden})</option>
                <option value="out_of_stock">Out of Stock ({stats.outOfStock})</option>
                <option value="not_imported">Not Imported ({stats.notImported})</option>
                <option value="in_stock">In Stock ({stats.inStock})</option>
                <option value="imported">Imported (All) ({stats.imported})</option>
              </select>

              {categories.length > 2 && (
                <select
                  className="sup-select"
                  value={activeCategory}
                  onChange={(e) => setActiveCategory(e.target.value)}
                  aria-label="CheapTools category filter"
                >
                  {categories.map((cat) => (
                    <option key={cat.key} value={cat.key}>
                      {cat.label} ({cat.count})
                    </option>
                  ))}
                </select>
              )}

              <div className="sup-toolbar-actions">
                <button
                  type="button"
                  className="btn-small"
                  disabled={inStockFiltered.length === 0}
                  onClick={handleToggleSelectAllInStock}
                  data-testid="ct-select-all-instock"
                >
                  {allInStockSelected ? "Unselect In Stock" : `Select In Stock (${inStockFiltered.length})`}
                </button>
                <button
                  type="button"
                  className="btn-small"
                  disabled={filteredItems.length === 0}
                  onClick={handleToggleSelectAllIncludingOos}
                  data-testid="ct-select-all-including-oos"
                >
                  {allIncludingOosSelected ? "Clear All" : `Select All (${filteredItems.length})`}
                </button>
              </div>
            </div>

            {/* Inline Bulk Action Bar when rows selected */}
            {selectedStats.total > 0 && (
              <div className="sup-bulk-bar" role="region" aria-label="Bulk actions" data-testid="ct-bulk-bar">
                <span className="sup-bulk-meta mono">
                  <strong>{selectedStats.total}</strong> selected ({selectedStats.unlinkedCount} new · {selectedStats.importedCount} imported)
                </span>
                <div className="sup-row-actions">
                  <button
                    type="button"
                    className="btn-small adm-btn-primary"
                    disabled={anyBusy}
                    onClick={handleBulkImportSelected}
                    data-testid="cheaptools-import-selected-btn"
                  >
                    <Download size={12} aria-hidden="true" />
                    <span>{importingBusy ? "Importing…" : `Import Selected (${selectedStats.total})`}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-small adm-btn-reject"
                    disabled={anyBusy || selectedStats.importedCount === 0}
                    onClick={handleRemoveSelectedFromStorefront}
                    data-testid="cheaptools-remove-selected-btn"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>{removingBusy ? "Removing…" : `Remove (${selectedStats.importedCount})`}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={() => setSelectedVariantIds(new Set())}
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {/* Dense Full-Width Data Table */}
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
              <div className="adm-table-wrap" data-testid="cheaptools-catalog-table">
                <table className="adm-table sup-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all visible rows"
                          checked={allIncludingOosSelected}
                          onChange={handleToggleSelectAllIncludingOos}
                        />
                      </th>
                      <th style={{ width: 78 }}>SKU</th>
                      <th>Product</th>
                      <th>Status</th>
                      <th className="num">Wholesale</th>
                      <th className="num" style={{ width: 156 }}>Retail ETB</th>
                      <th className="num">Margin</th>
                      <th className="r">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((item) => {
                      const linked = linkedByVariantId.get(item.variant_id);
                      const isInStock = item.in_stock === true && Number(item.available_count || 0) > 0;
                      const checked = selectedVariantIds.has(item.variant_id);
                      const pricing = getRowPricing(item);
                      const currentStoreEtb = linked?.packages?.[0]?.priceEtb ?? null;

                      return (
                        <tr
                          key={item.variant_id}
                          className={checked ? "sup-row-selected" : ""}
                        >
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${item.title}`}
                              checked={checked}
                              onChange={() => toggleVariantSelection(item.variant_id)}
                            />
                          </td>
                          <td>
                            <code className="sup-mono-id">v#{item.variant_id}</code>
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className="sup-primary-text">{item.title}</span>
                              <span className="sup-sub-text">
                                {normalizeCategoryLabel(item.category)} · {item.region || "Global"}
                                {item.has_warranty && item.warranty_duration_days > 0
                                  ? ` · ${item.warranty_duration_days}d warranty`
                                  : ""}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="sup-tags">
                              <span className={`sup-tag ${linked ? "good" : "muted"}`}>
                                {linked ? "Imported" : "Not Imported"}
                              </span>
                              {linked && (
                                <span
                                  className={`sup-tag ${linked.visible === false ? "muted" : "good"}`}
                                  data-testid={`ct-vis-${item.variant_id}`}
                                >
                                  {linked.visible === false ? "Hidden" : "Visible"}
                                </span>
                              )}
                              <span
                                className={`sup-tag ${
                                  !isInStock ? "bad" : item.available_count <= 5 ? "warn" : "good"
                                } mono`}
                              >
                                {isInStock ? `In Stock · ${item.available_count}` : "Out of Stock"}
                              </span>
                            </div>
                          </td>
                          <td className="num">
                            <div className="sup-cell-stack r">
                              <span className="sup-primary-text mono">${pricing.usd.toFixed(2)}</span>
                              <span className="sup-sub-mono">{pricing.baseCostEtb.toLocaleString("en-US")} ETB</span>
                            </div>
                          </td>
                          <td className="num">
                            <div className="sup-cell-stack r">
                              <div className="sup-retail-cell">
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  className={`sup-etb-input ${pricing.hasOverride ? "overridden" : ""}`}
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
                                {pricing.hasOverride && (
                                  <button
                                    type="button"
                                    className="sup-stat-refresh"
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
                                <span className="sup-sub-mono">
                                  Live: {currentStoreEtb.toLocaleString("en-US")} ETB
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="num">
                            {(() => {
                              const liveMarginEtb =
                                currentStoreEtb !== null && !pricing.hasOverride
                                  ? Math.round(currentStoreEtb - pricing.baseCostEtb)
                                  : pricing.netProfitEtb;
                              return (
                                <span
                                  className={`ops-margin-badge ${liveMarginEtb < 0 ? "neg" : ""} mono`}
                                  title="Live Selling Price (ETB) minus Wholesale Cost (ETB)"
                                >
                                  {liveMarginEtb >= 0 ? "+" : ""}
                                  {liveMarginEtb.toLocaleString("en-US")} ETB
                                </span>
                              );
                            })()}
                          </td>
                          <td className="r">
                            <div className="sup-row-actions">
                              {linked && (
                                <button
                                  type="button"
                                  className="btn-small"
                                  onClick={() => onEditLinkedProduct?.(linked)}
                                >
                                  <Edit3 size={12} aria-hidden="true" />
                                  <span>Edit</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn-small"
                                onClick={() => handleImportSingleClick(item)}
                              >
                                <Download size={12} aria-hidden="true" />
                                <span>{linked ? "Re-import" : "Import"}</span>
                              </button>
                              {linked && (
                                <button
                                  type="button"
                                  className="btn-small adm-btn-reject"
                                  disabled={anyBusy}
                                  onClick={() => handleUnimportSingle(item)}
                                  data-testid={`ct-unimport-${item.variant_id}`}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                  <span>Unimport</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {confirmAction && (
        <div
          className="scrim adm-scrim"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ct-confirm-title"
          data-testid="cheaptools-confirm-modal"
          onClick={() => {
            if (!importingBusy && !removingBusy) setConfirmAction(null);
          }}
        >
          <div className="sheet adm-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <h2 id="ct-confirm-title" style={{ fontSize: 16 }}>
                {confirmAction === "unimport_hidden"
                  ? "Unimport hidden products?"
                  : confirmAction === "remove_all"
                  ? "Remove all CheapTools items?"
                  : "Import all CheapTools items?"}
              </h2>
              <button
                type="button"
                className="x-btn"
                aria-label="Close"
                disabled={importingBusy || removingBusy || unimportingHidden}
                onClick={() => setConfirmAction(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="sheet-body" style={{ paddingTop: 6 }}>
              {confirmAction === "unimport_hidden" ? (
                <>
                  <p className="adm-sub" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                    This removes hidden supplier products so they revert to <strong>Not Imported</strong>. All live/visible storefront products and customer order history remain 100% untouched.
                  </p>
                  <p className="adm-sub mono" style={{ marginTop: 8, fontSize: 12.5 }}>
                    Hidden right now: <strong style={{ color: "var(--ink)" }}>{hiddenCounts.cheaptools}</strong> CheapTools ·{" "}
                    <strong style={{ color: "var(--ink)" }}>{hiddenCounts.fazercards}</strong> FazerCards ({hiddenCounts.total} total)
                  </p>
                  <div className="adm-confirm-actions" style={{ flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-small"
                      disabled={unimportingHidden}
                      onClick={() => setConfirmAction(null)}
                    >
                      Cancel
                    </button>
                    {hiddenCounts.cheaptools > 0 && (
                      <button
                        type="button"
                        className="btn-small"
                        disabled={unimportingHidden}
                        onClick={() => handleUnimportHidden("cheaptools")}
                        data-testid="ct-confirm-unimport-self"
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>
                          {unimportingHidden
                            ? "Unimporting…"
                            : `CheapTools Only (${hiddenCounts.cheaptools})`}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-small adm-btn-reject"
                      disabled={unimportingHidden || hiddenCounts.total === 0}
                      onClick={() => handleUnimportHidden("all")}
                      data-testid="ct-confirm-unimport-both"
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>
                        {unimportingHidden
                          ? "Unimporting…"
                          : `Both Suppliers (${hiddenCounts.total})`}
                      </span>
                    </button>
                  </div>
                </>
              ) : confirmAction === "remove_all" ? (
                <p className="adm-sub" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                  This will remove all{" "}
                  <strong style={{ color: "var(--ink)" }}>{cheaptoolsStoreCount}</strong>{" "}
                  CheapTools products from your BirrDrop catalog. Existing order history is kept
                  intact, and you can re-import individual SKUs anytime.
                </p>
              ) : (
                <p className="adm-sub" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                  This will import and sync all{" "}
                  <strong style={{ color: "var(--ink)" }}>{stats.total}</strong>{" "}
                  Ethiopia-compatible CheapTools SKUs ({stats.inStock} in stock ·{" "}
                  {stats.outOfStock} out of stock) at{" "}
                  <strong style={{ color: "var(--ink)" }}>{numericRate} ETB/USD</strong> (
                  {markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`}).
                </p>
              )}
              <div className="adm-confirm-actions">
                <button
                  type="button"
                  className="btn-small"
                  disabled={importingBusy || removingBusy}
                  onClick={() => setConfirmAction(null)}
                  data-testid="cheaptools-confirm-cancel"
                >
                  Cancel
                </button>
                {confirmAction === "remove_all" ? (
                  <button
                    type="button"
                    className="btn-small adm-btn-reject"
                    disabled={removingBusy}
                    onClick={handleRemoveAll}
                    data-testid="cheaptools-confirm-proceed"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>{removingBusy ? "Removing…" : `Remove All (${cheaptoolsStoreCount})`}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-small adm-btn-primary"
                    disabled={importingBusy}
                    onClick={handleImportAll}
                    data-testid="cheaptools-confirm-proceed"
                  >
                    <Download size={12} aria-hidden="true" />
                    <span>{importingBusy ? "Importing…" : `Confirm Import (${stats.total})`}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {ConfirmModal}
    </section>
  );
}
