import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  MoreHorizontal,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X
} from "lucide-react";
import { adminApi } from "./adminApi.js";
import { useConfirmDialog } from "./ConfirmDialog.jsx";
import { formatAutoSyncAgo, useAutoSync } from "../utils/useAutoSync.js";

const FC_ORDER_STATUS_TONE = {
  completed: "good",
  processing: "info",
  pending: "wait",
  failed: "bad",
  refunded: "bad"
};

function roundToNiceEtb(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const clean = Math.round(n * 1e6) / 1e6;
  if (clean < 500) return Math.ceil(clean / 10) * 10;
  if (clean < 3000) return Math.ceil(clean / 50) * 50;
  return Math.ceil(clean / 100) * 100;
}

function computePreviewEtb(usdPrice, rate, markupMode, markupValue) {
  const usd = Number(usdPrice);
  const r = Number(rate) > 0 ? Number(rate) : 200;
  const m =
    markupValue === "" || markupValue === null || markupValue === undefined
      ? 0
      : Number.isFinite(Number(markupValue)) && Number(markupValue) >= 0
      ? Number(markupValue)
      : 0;
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  const raw = markupMode === "flat" ? usd * r + m : usd * r * (1 + m / 100);
  return roundToNiceEtb(raw);
}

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

export default function FazerCardsPanel({
  products = [],
  supplierHidden = false,
  supplierProductCount = 0,
  togglingSupplier = false,
  onToggleSupplierHidden = null,
  onImportProduct,
  onEditLinkedProduct,
  onProductsChanged,
  onFlash,
  onUnauthorized
}) {
  const { confirm, ConfirmModal } = useConfirmDialog();
  const [account, setAccount] = useState(null);
  const [catalogMeta, setCatalogMeta] = useState(null);
  const [categories, setCategories] = useState([]);
  const [sentOrders, setSentOrders] = useState([]);
  const [salesAnalytics, setSalesAnalytics] = useState(null);
  const [remainingBalanceUsd, setRemainingBalanceUsd] = useState(null);

  const [loadingAccount, setLoadingAccount] = useState(true);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loadingOrders, setLoadingOrders] = useState(false);

  // Sub-tab: Catalog & Import vs. Sent Orders & Sales
  const [subTab, setSubTab] = useState("catalog"); // catalog | orders

  // Pricing controls
  const [exchangeRateEtb, setExchangeRateEtb] = useState("200");
  const [markupMode, setMarkupMode] = useState("percent");
  const [markupValue, setMarkupValue] = useState("25");
  const [savingConfig, setSavingConfig] = useState(false);

  // Filters & search (Catalog)
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all"); // all | topup | gift_card
  const [stockFilter, setStockFilter] = useState("all"); // all | in_stock | out_of_stock | not_imported | imported
  const [selectedCategoryIds, setSelectedCategoryIds] = useState(() => new Set());

  // Bulk operation progress
  const [syncingStock, setSyncingStock] = useState(false);
  const [syncProgress, setSyncProgress] = useState("");
  const [importingBusy, setImportingBusy] = useState(false);
  const [importProgress, setImportProgress] = useState("");
  const [importingPopular, setImportingPopular] = useState(false);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [unimportingHidden, setUnimportingHidden] = useState(false);

  // Header overflow menu & confirmation modals
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null); // "unimport_hidden" | "import_all" | "import_popular" | "remove_all" | null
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
      if (e.key === "Escape" && !importingBusy && !importingPopular && !removingBusy && !unimportingHidden) {
        setConfirmAction(null);
      }
    };
    document.addEventListener("keydown", handleEsc);
    return () => document.removeEventListener("keydown", handleEsc);
  }, [confirmAction, importingBusy, importingPopular, removingBusy, unimportingHidden]);

  // Offer inspection drawer
  const [expandedCat, setExpandedCat] = useState(null);
  const [offersData, setOffersData] = useState(null);
  const [loadingOffers, setLoadingOffers] = useState(false);
  const [selectedOfferIds, setSelectedOfferIds] = useState({});
  const [mapTargetProductId, setMapTargetProductId] = useState("");
  const [mappingBusy, setMappingBusy] = useState(false);

  // Sent orders controls
  const [sentQuery, setSentQuery] = useState("");
  const [sentFilter, setSentFilter] = useState("all");
  const [syncingAllOrders, setSyncingAllOrders] = useState(false);
  const [refreshingOrderId, setRefreshingOrderId] = useState(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [copiedCredId, setCopiedCredId] = useState(null);

  const webhookUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/webhooks/fazercards";
    return `${window.location.origin}/api/webhooks/fazercards`;
  }, []);

  const linkedByCategoryId = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      if (p.fazercardsCategoryId) {
        map.set(String(p.fazercardsCategoryId), p);
      }
    }
    return map;
  }, [products]);

  const loadAccount = useCallback(
    async ({ silent = true } = {}) => {
      setLoadingAccount(true);
      try {
        const res = await adminApi.fazercardsMe();
        setAccount(res);
        if (res?.ok && Number.isFinite(Number(res.balance))) {
          setRemainingBalanceUsd(Number(res.balance));
        }
        if (res?.config) {
          setExchangeRateEtb(String(res.config.exchangeRateEtb ?? 200));
          setMarkupMode(res.config.markupMode === "flat" ? "flat" : "percent");
          setMarkupValue(String(res.config.markupValue ?? res.config.profitMarginPct ?? 25));
        }
        if (!silent) {
          onFlash?.(`FazerCards balance refreshed: $${Number(res.balance || 0).toFixed(4)} ${res.currency || "USD"}`);
        }
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        // Preserve any previously known good balance/account details on transient timeouts
        setAccount((prev) =>
          prev?.ok
            ? { ...prev, transientError: err.message }
            : { ok: false, configured: err.status !== 503, error: err.message }
        );
        if (!silent) onFlash?.(err.message || "Could not refresh FazerCards balance.", true);
      } finally {
        setLoadingAccount(false);
      }
    },
    [onFlash, onUnauthorized]
  );

  const loadSentOrders = useCallback(
    async ({ silent = true } = {}) => {
      setLoadingOrders(true);
      try {
        const res = await adminApi.fazercardsOrders();
        setSentOrders(Array.isArray(res?.orders) ? res.orders : []);
        setSalesAnalytics(res?.analytics || null);
        if (res?.remainingBalanceUsd !== null && res?.remainingBalanceUsd !== undefined) {
          setRemainingBalanceUsd(Number(res.remainingBalanceUsd));
        }
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        if (!silent) onFlash?.(err.message || "Could not load FazerCards orders.", true);
      } finally {
        setLoadingOrders(false);
      }
    },
    [onFlash, onUnauthorized]
  );

  const loadCatalog = useCallback(
    async ({ refresh = false, silent = false } = {}) => {
      if (!silent) setLoadingCatalog(true);
      try {
        const [catRes] = await Promise.all([
          adminApi.fazercardsCatalog({ kind: "all", refresh }),
          loadAccount({ silent: true }),
          loadSentOrders({ silent: true })
        ]);
        setCatalogMeta(catRes);
        setCategories(Array.isArray(catRes?.categories) ? catRes.categories : []);
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        if (!silent) onFlash?.(err.message || "Could not load FazerCards catalog.", true);
        throw err;
      } finally {
        if (!silent) setLoadingCatalog(false);
      }
    },
    [loadAccount, loadSentOrders, onFlash, onUnauthorized]
  );

  const {
    isSyncing: fcAutoSyncing,
    lastSyncedAt: fcLastSyncedAt,
    syncNow: fcSyncNow,
    error: fcSyncError
  } = useAutoSync(({ reason, silent }) => loadCatalog({ refresh: reason === "manual", silent }), 0, {
    enabled: !syncingStock && !importingBusy && !importingPopular && !removingBusy && !unimportingHidden,
    syncOnFocus: false
  });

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

  const handleUnimportHidden = async (scope = "fazercards") => {
    setUnimportingHidden(true);
    try {
      const res = await adminApi.unimportHiddenSuppliers(scope);
      setConfirmAction(null);
      onFlash?.(
        res.totalRemoved > 0
          ? `Unimported ${res.totalRemoved} hidden product${res.totalRemoved === 1 ? "" : "s"} (${res.unimportedFazerCards} FazerCards · ${res.unimportedCheapTools} CheapTools).`
          : "No hidden supplier products to unimport."
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not unimport hidden products.", true);
    } finally {
      setUnimportingHidden(false);
    }
  };

  const handleUnimportSingle = async (cat) => {
    const ok = await confirm({
      title: "Unimport category?",
      message: `Unimport "${cat.name}" from your BirrDrop catalog? (Order history is kept.)`,
      confirmLabel: "Unimport",
      danger: true
    });
    if (!ok) {
      return;
    }
    setRemovingBusy(true);
    try {
      await adminApi.fazercardsRemoveSelected([cat.category_id]);
      onFlash?.(`Unimported "${cat.name}" from catalog.`);
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not unimport item.", true);
    } finally {
      setRemovingBusy(false);
    }
  };

  const stats = useMemo(() => {
    let topups = 0;
    let giftCards = 0;
    let imported = 0;
    let importedVisible = 0;
    let importedHidden = 0;
    let importedInStock = 0;
    let importedOutOfStock = 0;
    let notImported = 0;
    for (const c of categories) {
      if (c.kind === "gift_card") giftCards++;
      else topups++;
      const linked = linkedByCategoryId.get(c.category_id);
      if (linked) {
        imported++;
        if (linked.visible === false || linked.isHidden === true) importedHidden++;
        else importedVisible++;
        const isIn = (linked.stock ?? 0) > 0 && linked.supplierInStock !== false;
        if (isIn) importedInStock++;
        else importedOutOfStock++;
      } else {
        notImported++;
      }
    }
    return {
      total: categories.length,
      topups,
      giftCards,
      imported,
      importedVisible,
      importedHidden,
      importedInStock,
      importedOutOfStock,
      notImported
    };
  }, [categories, linkedByCategoryId]);

  const filteredCategories = useMemo(() => {
    const q = query.trim().toLowerCase();
    return categories.filter((c) => {
      if (kindFilter !== "all" && c.kind !== kindFilter) return false;
      const linked = linkedByCategoryId.get(c.category_id);
      const isImported = Boolean(linked);
      const isVisible = isImported && linked.visible !== false && linked.isHidden !== true;
      const isHidden = isImported && (linked.visible === false || linked.isHidden === true);
      const isOos = linked ? (linked.stock ?? 0) <= 0 || linked.supplierInStock === false : false;

      if (stockFilter === "imported" && !isImported) return false;
      if (stockFilter === "visible" && !isVisible) return false;
      if (stockFilter === "imported_hidden" && !isHidden) return false;
      if (stockFilter === "not_imported" && isImported) return false;
      if (stockFilter === "out_of_stock" && (!isImported || !isOos)) return false;
      if (stockFilter === "in_stock" && isOos) return false;

      if (!q) return true;
      return (
        String(c.name || "").toLowerCase().includes(q) ||
        String(c.category_id || "").toLowerCase().includes(q) ||
        String(c.region || "").toLowerCase().includes(q)
      );
    });
  }, [categories, query, kindFilter, stockFilter, linkedByCategoryId]);

  const numericRate = Number(exchangeRateEtb) > 0 ? Number(exchangeRateEtb) : 200;
  const numericMarkup = Number.isFinite(Number(markupValue)) && Number(markupValue) >= 0 ? Number(markupValue) : 0;

  // Bulk selection helpers
  const visibleInStockCats = useMemo(
    () =>
      filteredCategories.filter((c) => {
        const linked = linkedByCategoryId.get(c.category_id);
        if (!linked) return true;
        return (linked.stock ?? 0) > 0 && linked.supplierInStock !== false;
      }),
    [filteredCategories, linkedByCategoryId]
  );

  const allInStockSelected =
    visibleInStockCats.length > 0 &&
    visibleInStockCats.every((c) => selectedCategoryIds.has(c.category_id));
  const allVisibleSelected =
    filteredCategories.length > 0 &&
    filteredCategories.every((c) => selectedCategoryIds.has(c.category_id));

  const selectedStats = useMemo(() => {
    let importedCount = 0;
    let newCount = 0;
    for (const cid of selectedCategoryIds) {
      if (linkedByCategoryId.has(cid)) importedCount++;
      else newCount++;
    }
    return { total: selectedCategoryIds.size, importedCount, newCount };
  }, [selectedCategoryIds, linkedByCategoryId]);

  const toggleCategorySelection = (categoryId) => {
    setSelectedCategoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  };

  const toggleSelectAllInStock = () => {
    setSelectedCategoryIds((prev) => {
      const next = new Set(prev);
      if (allInStockSelected) {
        for (const c of visibleInStockCats) next.delete(c.category_id);
      } else {
        for (const c of visibleInStockCats) next.add(c.category_id);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedCategoryIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const c of filteredCategories) next.delete(c.category_id);
      } else {
        for (const c of filteredCategories) next.add(c.category_id);
      }
      return next;
    });
  };

  const handleSaveConfig = async (recalculatePrices = false) => {
    setSavingConfig(true);
    try {
      const res = await adminApi.fazercardsSaveConfig({
        exchangeRateEtb: numericRate,
        markupMode,
        markupValue: numericMarkup,
        profitMarginPct: markupMode === "percent" ? numericMarkup : 25,
        recalculatePrices
      });
      onFlash?.(
        recalculatePrices
          ? `Saved pricing & updated ${res.repricedPackages || 0} FazerCards packages.`
          : `Saved FazerCards pricing (${numericRate} ETB/USD · ${
              markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
            }).`
      );
      if (recalculatePrices) await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not save pricing config.", true);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSyncStockAndWholesale = async () => {
    if (syncingStock || fcAutoSyncing || loadingAccount || loadingCatalog || importingBusy) {
      return;
    }
    setSyncingStock(true);
    setSyncProgress("Starting sync…");
    let offset = 0;
    let totalSynced = 0;
    let totalBackIn = 0;
    let totalNewOos = 0;
    let totalWholesale = 0;
    let totalImported = 0;
    try {
      while (true) {
        const res = await adminApi.fazercardsSync({
          recalculatePrices: true,
          offset,
          limit: 40
        });
        totalImported = res.totalImported || totalImported;
        totalSynced += res.syncedCount || 0;
        totalBackIn += res.backInStockCount || 0;
        totalNewOos += res.newlyOutOfStockCount || 0;
        totalWholesale += res.wholesaleUpdatedCount || 0;
        setSyncProgress(`Synced ${Math.min(res.nextOffset || 0, totalImported)} / ${totalImported}…`);
        if (!res.hasMore) break;
        offset = res.nextOffset;
      }
      onFlash?.(
        `FazerCards sync complete: ${totalSynced}/${totalImported} updated (${totalBackIn} restocked & re-enabled, ${totalNewOos} marked Out of Stock, ${totalWholesale} wholesale prices updated).`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "FazerCards stock sync failed.", true);
    } finally {
      setSyncingStock(false);
      setSyncProgress("");
    }
  };

  const handleImportFullCatalog = async () => {
    const ok = await confirm({
      title: "Import full FazerCards catalog?",
      message: `Import & sync ALL ${stats.total} Ethiopia-compatible FazerCards items (Top-Ups + Gift Cards, including unavailable items labeled Out of Stock) at ${numericRate} ETB/USD (${
        markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
      })?`,
      confirmLabel: "Import all"
    });
    if (!ok) {
      return;
    }
    setImportingBusy(true);
    setImportProgress("Starting full import…");
    let offset = 0;
    let totalImported = 0;
    let totalOos = 0;
    let totalUpdated = 0;
    let totalBackIn = 0;
    try {
      while (true) {
        const res = await adminApi.fazercardsImportAll({
          rate: numericRate,
          markupMode,
          markupValue: numericMarkup,
          kind: "all",
          includeOutOfStock: true,
          offset,
          limit: 40
        });
        totalImported += res.importedCount || 0;
        totalOos += res.importedOutOfStockCount || 0;
        totalUpdated += res.updatedExisting || 0;
        totalBackIn += res.backInStockCount || 0;
        setImportProgress(`Processed ${res.processedCount || 0} / ${res.totalCategories || stats.total}…`);
        if (!res.hasMore) break;
        offset = res.nextOffset;
      }
      onFlash?.(
        `Full FazerCards import complete: ${totalImported} imported (${totalOos} Out of Stock), ${totalUpdated} updated (${totalBackIn} restocked).`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Full FazerCards import failed.", true);
    } finally {
      setImportingBusy(false);
      setImportProgress("");
    }
  };

  const handleImportPopular = async () => {
    setImportingPopular(true);
    try {
      const res = await adminApi.fazercardsImportPopular();
      onFlash?.(
        `Popular FazerCards games imported: ${res.importedCount} new, ${res.updatedCount} updated.`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Popular import failed.", true);
    } finally {
      setImportingPopular(false);
    }
  };

  const handleBulkImportSelected = async () => {
    const ids = [...selectedCategoryIds];
    if (ids.length === 0) return;
    const ok = await confirm({
      title: "Bulk import selected?",
      message: `Bulk import & sync ${ids.length} selected FazerCards ${
        ids.length === 1 ? "category" : "categories"
      } (including Out of Stock labels if unavailable)?`,
      confirmLabel: "Import selected"
    });
    if (!ok) {
      return;
    }
    setImportingBusy(true);
    setImportProgress(`Importing ${ids.length} selected…`);
    try {
      let totalImported = 0;
      let totalUpdated = 0;
      let totalOos = 0;
      for (let i = 0; i < ids.length; i += 40) {
        const chunk = ids.slice(i, i + 40);
        const res = await adminApi.fazercardsImportAll({
          rate: numericRate,
          markupMode,
          markupValue: numericMarkup,
          categoryIds: chunk,
          includeOutOfStock: true
        });
        totalImported += res.importedCount || 0;
        totalUpdated += res.updatedExisting || 0;
        totalOos += res.importedOutOfStockCount || 0;
      }
      onFlash?.(
        `Imported ${totalImported} selected items (${totalOos} Out of Stock), ${totalUpdated} updated.`
      );
      setSelectedCategoryIds(new Set());
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Selected FazerCards import failed.", true);
    } finally {
      setImportingBusy(false);
      setImportProgress("");
    }
  };

  const handleRemoveSelected = async () => {
    const importedIds = [...selectedCategoryIds].filter((cid) => linkedByCategoryId.has(cid));
    if (importedIds.length === 0) {
      onFlash?.("None of the selected FazerCards categories are currently in the storefront.", true);
      return;
    }
    const ok = await confirm({
      title: "Remove selected products?",
      message: `Remove ${importedIds.length} selected FazerCards products from your BirrDrop storefront?`,
      confirmLabel: "Remove selected",
      danger: true
    });
    if (!ok) {
      return;
    }
    setRemovingBusy(true);
    try {
      const res = await adminApi.fazercardsRemoveSelected(importedIds);
      onFlash?.(`Removed ${res.removedCount} FazerCards products from storefront.`);
      setSelectedCategoryIds(new Set());
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not remove selected items.", true);
    } finally {
      setRemovingBusy(false);
    }
  };

  const fazercardsStoreCount = useMemo(
    () =>
      products.filter(
        (p) => p && (p.fulfillmentType === "auto_fazercards" || Boolean(p.fazercardsCategoryId))
      ).length,
    [products]
  );

  const handleRemoveAll = async () => {
    if (fazercardsStoreCount === 0) return;
    const ok = await confirm({
      title: "Delete all FazerCards items?",
      message: "Are you sure you want to delete all items in FazerCards? Order history is preserved.",
      confirmLabel: "Delete all",
      danger: true
    });
    if (!ok) {
      return;
    }
    setRemovingBusy(true);
    try {
      const res = await adminApi.fazercardsRemoveAll();
      setSelectedCategoryIds(new Set());
      setStockFilter("imported");
      onFlash?.(`Removed all ${res.removedCount} FazerCards items from storefront.`);
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not remove all FazerCards items.", true);
    } finally {
      setRemovingBusy(false);
    }
  };

  const handleInspectOffers = async (cat) => {
    if (expandedCat?.category_id === cat.category_id) {
      setExpandedCat(null);
      setOffersData(null);
      return;
    }
    setExpandedCat(cat);
    setLoadingOffers(true);
    setOffersData(null);
    const linked = linkedByCategoryId.get(cat.category_id);
    setMapTargetProductId(linked?.id || "");
    try {
      const res = await adminApi.fazercardsCatalog({
        kind: cat.kind,
        category_id: cat.category_id
      });
      setOffersData(res);
      const defaults = {};
      (res.offers || []).slice(0, 6).forEach((o) => {
        defaults[o.card_id] = true;
      });
      setSelectedOfferIds(defaults);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not load offers for this category.", true);
    } finally {
      setLoadingOffers(false);
    }
  };

  const handleMapSelectedOffers = async () => {
    if (!expandedCat || !offersData) return;
    const chosen = (offersData.offers || []).filter((o) => selectedOfferIds[o.card_id]);
    if (chosen.length === 0) {
      onFlash?.("Select at least one offer to import/map.", true);
      return;
    }
    setMappingBusy(true);
    try {
      const fieldKey = offersData.fields?.[0]?.key || "player_id";
      const res = await adminApi.fazercardsMapProduct({
        productId: mapTargetProductId || "",
        category_id: expandedCat.category_id,
        name: expandedCat.name,
        kind: expandedCat.kind,
        fieldKey,
        description: expandedCat.note || "",
        offers: chosen.map((o) => ({
          card_id: o.card_id,
          name: o.name,
          price_usd: o.price_usd,
          priceEtb: computePreviewEtb(o.price_usd, numericRate, markupMode, numericMarkup) || 250,
          stock: o.stock
        }))
      });
      onFlash?.(
        res.mode === "mapped"
          ? `Updated ${chosen.length} packages on "${res.product.name}".`
          : `Imported "${res.product.name}" with ${chosen.length} packages.`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not map offers.", true);
    } finally {
      setMappingBusy(false);
    }
  };

  const handleSyncSingleOrder = async (ord) => {
    setRefreshingOrderId(ord.id);
    try {
      await adminApi.fazercardsSyncOrder(ord.id);
      onFlash?.(`Refreshed FazerCards order ${ord.fazercardsOrderId || ord.id}.`);
      await Promise.all([loadSentOrders({ silent: true }), onProductsChanged?.()]);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not refresh FazerCards order.", true);
    } finally {
      setRefreshingOrderId(null);
    }
  };

  const handleSyncAllOrders = async () => {
    setSyncingAllOrders(true);
    try {
      const res = await adminApi.fazercardsSyncAllOrders();
      if (Array.isArray(res?.orders)) setSentOrders(res.orders);
      if (res?.analytics) setSalesAnalytics(res.analytics);
      onFlash?.(
        `Synced ${res.checkedCount} FazerCards orders (${res.updatedCount} updated, ${res.deliveredCount} delivered).`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not sync FazerCards orders.", true);
    } finally {
      setSyncingAllOrders(false);
    }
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

  const handleCopyCred = async (orderId, text) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCredId(orderId);
      window.setTimeout(() => setCopiedCredId((prev) => (prev === orderId ? null : prev)), 1800);
    } catch {
      onFlash?.("Copy failed.", true);
    }
  };

  const filteredSentOrders = useMemo(() => {
    const q = sentQuery.trim().toLowerCase();
    return sentOrders.filter((o) => {
      if (sentFilter !== "all" && o.fazercardsStatus !== sentFilter) return false;
      if (!q) return true;
      return (
        String(o.id || "").toLowerCase().includes(q) ||
        String(o.fazercardsOrderId || "").toLowerCase().includes(q) ||
        String(o.productName || "").toLowerCase().includes(q) ||
        String(o.packageLabel || "").toLowerCase().includes(q) ||
        String(o.targetAccount || "").toLowerCase().includes(q) ||
        String(o.customerLabel || "").toLowerCase().includes(q) ||
        String(o.deliveredCode || "").toLowerCase().includes(q)
      );
    });
  }, [sentOrders, sentQuery, sentFilter]);

  const hasKnownBalance =
    remainingBalanceUsd !== null && Number.isFinite(Number(remainingBalanceUsd));
  const isConnected = Boolean(account?.ok || hasKnownBalance);
  const displayBalanceUsd = hasKnownBalance
    ? Number(remainingBalanceUsd)
    : account?.ok
    ? Number(account.balance || 0)
    : 0;
  const anyBusy =
    loadingCatalog ||
    loadingAccount ||
    fcAutoSyncing ||
    syncingStock ||
    importingBusy ||
    importingPopular ||
    removingBusy ||
    unimportingHidden;

  return (
    <section className="sup-panel" data-testid="admin-fazercards-panel">
      {/* Top Bar: Connection Status & Single Primary Action */}
      <div className="sup-header">
        <div className="sup-header-meta">
          <div className="sup-status-line">
            {isConnected ? (
              <span className="sup-tag good" data-testid="fazercards-conn-status">
                Live
              </span>
            ) : (
              <span className="sup-tag warn" data-testid="fazercards-conn-status">
                {loadingAccount || fcAutoSyncing
                  ? "Checking…"
                  : account?.configured === false
                  ? "Key Required"
                  : "Retrying…"}
              </span>
            )}
            {account?.account?.login && (
              <span className="sup-meta-item">
                Account <code className="mono">{account.account.login}</code>
                {account.account.plan ? ` (${account.account.plan})` : ""}
              </span>
            )}
            {Number(catalogMeta?.filteredOutCount || 0) > 0 && (
              <span className="sup-meta-item">
                {catalogMeta.filteredOutCount} region-locked filtered
              </span>
            )}
            {supplierHidden && (
              <span className="adm-sup-hidden-badge" data-testid="fazercards-killswitch-badge">
                Storefront Hidden ({supplierProductCount})
              </span>
            )}
          </div>
        </div>

        <div className="sup-header-actions">
          <button
            type="button"
            className="btn-small adm-btn-primary"
            disabled={anyBusy || stats.imported <= 0}
            onClick={handleSyncStockAndWholesale}
            data-testid="fazercards-sync-stock-btn"
          >
            <RefreshCw size={12} className={syncingStock ? "spin" : ""} aria-hidden="true" />
            <span>
              {syncingStock
                ? syncProgress || "Syncing…"
                : fcAutoSyncing || loadingAccount
                ? "Syncing…"
                : "Sync Stock & Prices"}
            </span>
          </button>
          {fcSyncError ? (
            <span className="ops-autosync-pill warn" title={fcSyncError}>
              <span className="ops-autosync-dot" aria-hidden="true" />
              <span>Sync warning · retrying</span>
            </span>
          ) : fcLastSyncedAt ? (
            <span className="ops-autosync-pill">
              <span className="ops-autosync-dot" aria-hidden="true" />
              <span>Auto-synced {formatAutoSyncAgo(fcLastSyncedAt)}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy || fcAutoSyncing}
            onClick={() => fcSyncNow()}
            data-testid="fazercards-refresh-btn"
          >
            <RefreshCw size={12} className={loadingCatalog || fcAutoSyncing ? "spin" : ""} aria-hidden="true" />
            <span>{loadingCatalog || fcAutoSyncing ? "Syncing…" : "Refresh"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy || hiddenCounts.total === 0}
            onClick={() => setConfirmAction("unimport_hidden")}
            data-testid="fazercards-unimport-hidden-btn"
            title={
              hiddenCounts.total === 0
                ? "No hidden supplier products"
                : `Unimport hidden products (${hiddenCounts.fazercards} FazerCards · ${hiddenCounts.cheaptools} CheapTools)`
            }
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>
              Unimport Hidden ({hiddenCounts.fazercards > 0 ? hiddenCounts.fazercards : hiddenCounts.total})
            </span>
          </button>
          {onToggleSupplierHidden && (
            <button
              type="button"
              className={`adm-ks-btn compact ${supplierHidden ? "hidden-on" : "live"}`}
              disabled={togglingSupplier}
              onClick={onToggleSupplierHidden}
              data-testid="fazercards-killswitch-btn"
            >
              <span className={`adm-ks-dot ${supplierHidden ? "off" : "on"}`} aria-hidden="true" />
              <span>
                {supplierHidden
                  ? `Hidden (${supplierProductCount}) — Restore`
                  : `Hide FazerCards (${supplierProductCount})`}
              </span>
            </button>
          )}
          <div className="adm-row-menu-wrap" ref={overflowRef}>
            <button
              type="button"
              className="btn-small adm-more-btn"
              disabled={anyBusy}
              aria-label="More FazerCards actions"
              aria-haspopup="menu"
              aria-expanded={overflowOpen}
              onClick={() => setOverflowOpen((prev) => !prev)}
              data-testid="fazercards-overflow-btn"
              title="More bulk & destructive actions"
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
            {overflowOpen && (
              <div className="adm-row-menu" role="menu" data-testid="fazercards-overflow-menu">
                <button
                  type="button"
                  role="menuitem"
                  className="adm-row-menu-item"
                  disabled={anyBusy}
                  onClick={() => {
                    setOverflowOpen(false);
                    setConfirmAction("import_popular");
                  }}
                  data-testid="fazercards-import-popular-btn"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Import Popular 25</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="adm-row-menu-item"
                  disabled={anyBusy || stats.total <= 0}
                  onClick={() => {
                    setOverflowOpen(false);
                    setConfirmAction("import_all");
                  }}
                  data-testid="fazercards-import-all-btn"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Import All ({stats.total})</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="adm-row-menu-item danger"
                  disabled={anyBusy || fazercardsStoreCount === 0}
                  onClick={() => {
                    setOverflowOpen(false);
                    setConfirmAction("remove_all");
                  }}
                  data-testid="fazercards-remove-all-btn"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Remove All ({fazercardsStoreCount})</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {!loadingCatalog && fazercardsStoreCount === 0 && (
        <div className="sup-notice" role="status" data-testid="fazercards-empty-banner">
          <strong>No FazerCards items in storefront.</strong> Use <strong>Import All</strong> or <strong>Import Popular 25</strong> to add items.
        </div>
      )}

      {account && !account.ok && (
        <div className="sup-notice warn" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            <strong>Connection notice:</strong> {account.error || "Could not connect to FazerCards API."}
          </span>
        </div>
      )}

      {/* Flat 6-Column Horizontal Stat Strip */}
      <div className="sup-stat-strip" aria-label="FazerCards metrics">
        <div className="sup-stat-cell" data-testid="fazercards-balance-kpi">
          <div className="sup-stat-head">
            <span className="sup-stat-label">USD Balance</span>
            <button
              type="button"
              className="sup-stat-refresh"
              title="Refresh FazerCards USD balance"
              aria-label="Refresh FazerCards USD balance"
              disabled={loadingAccount || syncingStock || fcAutoSyncing}
              onClick={() => loadAccount({ silent: false })}
            >
              <RefreshCw size={11} className={loadingAccount ? "spin" : ""} />
            </button>
          </div>
          <b className="sup-stat-val">
            {isConnected
              ? `$${Number(displayBalanceUsd || 0).toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4
                })} USD`
              : "–"}
          </b>
        </div>
        <div className="sup-stat-cell" data-testid="fc-kpi-total">
          <span className="sup-stat-label">Compatible</span>
          <b className="sup-stat-val">{stats.total}</b>
        </div>
        <div className="sup-stat-cell" data-testid="fc-kpi-instock">
          <span className="sup-stat-label">Imported · In Stock</span>
          <b className="sup-stat-val">{stats.importedInStock}</b>
        </div>
        <div className="sup-stat-cell" data-testid="fc-kpi-oos">
          <span className="sup-stat-label">Imported · OOS</span>
          <b className={`sup-stat-val ${stats.importedOutOfStock > 0 ? "muted" : ""}`}>
            {stats.importedOutOfStock}
          </b>
        </div>
        <div className="sup-stat-cell" data-testid="fc-kpi-sales">
          <span className="sup-stat-label">Sales (ETB)</span>
          <b className="sup-stat-val">
            {Number(salesAnalytics?.salesVolumeEtb || 0).toLocaleString("en-US")} ETB
          </b>
        </div>
        <div
          className="sup-stat-cell clickable"
          data-testid="fc-kpi-sent-orders"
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
          <b className="sup-stat-val">{sentOrders.length}</b>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="sup-subtabs" role="tablist" aria-label="FazerCards workspace views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "catalog"}
          className={`sup-subtab ${subTab === "catalog" ? "on" : ""}`}
          onClick={() => setSubTab("catalog")}
          data-testid="fc-subtab-catalog"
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
          data-testid="fc-subtab-orders"
        >
          <span>Sent Orders &amp; Sales</span>
          <span className="sup-count mono">{sentOrders.length}</span>
        </button>
      </div>

      {subTab === "orders" ? (
        <div className="adm-card sup-card" data-testid="fazercards-sent-orders-panel">
          {/* Flat Sales Breakdown Strip */}
          <div className="sup-stat-strip inside">
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Sales Volume</span>
              <b className="sup-stat-val">
                {Number(salesAnalytics?.salesVolumeEtb || 0).toLocaleString("en-US")} ETB
              </b>
            </div>
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Wholesale USD</span>
              <b className="sup-stat-val">
                ${Number(salesAnalytics?.consumedUsd || 0).toFixed(4)}
              </b>
            </div>
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Est. Net Profit</span>
              <b className="sup-stat-val">
                {(salesAnalytics?.netProfitEtb || 0) >= 0 ? "+" : ""}
                {Number(salesAnalytics?.netProfitEtb || 0).toLocaleString("en-US")} ETB
              </b>
            </div>
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Remaining USD</span>
              <b className="sup-stat-val">${Number(displayBalanceUsd || 0).toFixed(4)}</b>
            </div>
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Delivered</span>
              <b className="sup-stat-val">{salesAnalytics?.counts?.completed || 0}</b>
            </div>
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Failed / Refunded</span>
              <b className="sup-stat-val">
                {(salesAnalytics?.counts?.failed || 0) + (salesAnalytics?.counts?.refunded || 0)}
              </b>
            </div>
          </div>

          <div className="sup-toolbar">
            <div className="sup-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                placeholder="Search BirrDrop ID, FazerCards ID, Player UID, customer, product, or code…"
                value={sentQuery}
                onChange={(e) => setSentQuery(e.target.value)}
              />
            </div>
            <select
              className="sup-select"
              value={sentFilter}
              onChange={(e) => setSentFilter(e.target.value)}
              aria-label="FazerCards order status filter"
            >
              <option value="all">All statuses ({sentOrders.length})</option>
              <option value="completed">
                Completed ({sentOrders.filter((o) => o.fazercardsStatus === "completed").length})
              </option>
              <option value="processing">
                Processing ({sentOrders.filter((o) => o.fazercardsStatus === "processing").length})
              </option>
              <option value="pending">
                Pending ({sentOrders.filter((o) => o.fazercardsStatus === "pending").length})
              </option>
              <option value="failed">
                Failed ({sentOrders.filter((o) => o.fazercardsStatus === "failed").length})
              </option>
              <option value="refunded">
                Refunded ({sentOrders.filter((o) => o.fazercardsStatus === "refunded").length})
              </option>
            </select>
            <div className="sup-toolbar-actions">
              <button
                type="button"
                className="btn-small adm-btn-primary"
                disabled={syncingAllOrders || loadingOrders || sentOrders.length === 0}
                onClick={handleSyncAllOrders}
                data-testid="fc-sync-all-orders-btn"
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
            <p className="adm-empty">Loading sent FazerCards orders…</p>
          ) : filteredSentOrders.length === 0 ? (
            <p className="adm-empty">
              {sentOrders.length === 0
                ? "No orders have been fulfilled via FazerCards yet."
                : "No FazerCards orders match your filter."}
            </p>
          ) : (
            <div className="adm-table-wrap" data-testid="fazercards-sent-orders-table">
              <table className="adm-table sup-table">
                <thead>
                  <tr>
                    <th>Order / FC ID</th>
                    <th>Product &amp; Target</th>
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
                    const hasDetail = Boolean(ord.deliveredCode || ord.error);
                    return (
                      <Fragment key={ord.id}>
                        <tr>
                          <td>
                            <div className="sup-cell-stack">
                              <code className="sup-mono-id">{ord.id}</code>
                              <span className="sup-sub-mono">
                                {ord.fazercardsOrderId ? `FC · ${ord.fazercardsOrderId}` : "Pending dispatch"}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className="sup-primary-text">{ord.productName}</span>
                              <span className="sup-sub-text">
                                {ord.packageLabel}
                                {ord.categoryId ? ` · ${ord.categoryId}` : ""}
                              </span>
                              {ord.targetAccount && (
                                <span className="sup-sub-mono">
                                  UID: {ord.targetAccount}
                                  {ord.verifiedNickname ? ` (${ord.verifiedNickname})` : ""}
                                </span>
                              )}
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
                            {ord.costUsd !== null ? `$${Number(ord.costUsd).toFixed(4)}` : "–"}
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
                              <span className={`sup-tag ${FC_ORDER_STATUS_TONE[ord.fazercardsStatus] || "wait"}`}>
                                {ord.fazercardsStatus}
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
                                  onClick={() => handleCopyCred(ord.id, ord.deliveredCode)}
                                >
                                  {copiedCredId === ord.id ? <Check size={12} /> : <Copy size={12} />}
                                  <span>{copiedCredId === ord.id ? "Copied" : "Code"}</span>
                                </button>
                              )}
                              {ord.fazercardsOrderId && (
                                <button
                                  type="button"
                                  className="btn-small"
                                  disabled={refreshingOrderId === ord.id || syncingAllOrders}
                                  onClick={() => handleSyncSingleOrder(ord)}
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
                                    <span className="sup-detail-k">Redeem code</span>
                                    <code className="sup-cred-code">{ord.deliveredCode}</code>
                                  </div>
                                )}
                                {ord.error && (
                                  <div className="sup-detail-err">FazerCards error: {ord.error}</div>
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
          <div className="sup-config-bar" data-testid="fazercards-markup-bar">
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
                />
              </label>
              <div className="sup-inline-field">
                <span>Markup</span>
                <div className="sup-seg" role="group" aria-label="FazerCards markup type">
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
                      if (Number(markupValue) <= 50) setMarkupValue("200");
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
                />
              </div>
              <button
                type="button"
                className="btn-small"
                disabled={savingConfig}
                onClick={() => handleSaveConfig(false)}
              >
                <Save size={12} aria-hidden="true" />
                <span>{savingConfig ? "Saving…" : "Save"}</span>
              </button>
              <button
                type="button"
                className="btn-small"
                disabled={savingConfig}
                onClick={() => handleSaveConfig(true)}
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Save &amp; Reprice All</span>
              </button>
            </div>

            <div className="sup-webhook-inline">
              <span className="sup-stat-label">Webhook</span>
              <code className="sup-webhook-code">{webhookUrl}</code>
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
                  placeholder="Search games, gift cards, or slug (e.g. pubg_mobile_auto)…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              <select
                className="sup-select"
                value={stockFilter}
                onChange={(e) => setStockFilter(e.target.value)}
                aria-label="FazerCards stock and import filter"
                data-testid="fc-stock-select"
              >
                <option value="all">All ({stats.total})</option>
                <option value="visible">Imported (Live) ({stats.importedVisible})</option>
                <option value="imported_hidden">Hidden ({stats.importedHidden})</option>
                <option value="out_of_stock">Out of Stock ({stats.importedOutOfStock})</option>
                <option value="not_imported">Not Imported ({stats.notImported})</option>
                <option value="imported">Imported (All) ({stats.imported})</option>
              </select>

              <select
                className="sup-select"
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value)}
                aria-label="FazerCards product kind filter"
              >
                <option value="all">All Types ({stats.total})</option>
                <option value="topup">UID Top-Ups ({stats.topups})</option>
                <option value="gift_card">Gift Cards ({stats.giftCards})</option>
              </select>

              <div className="sup-toolbar-actions">
                <button
                  type="button"
                  className="btn-small"
                  disabled={visibleInStockCats.length === 0}
                  onClick={toggleSelectAllInStock}
                >
                  {allInStockSelected ? "Unselect Available" : `Select Available (${visibleInStockCats.length})`}
                </button>
                <button
                  type="button"
                  className="btn-small"
                  disabled={filteredCategories.length === 0}
                  onClick={toggleSelectAllVisible}
                >
                  {allVisibleSelected ? "Clear All" : `Select All (${filteredCategories.length})`}
                </button>
              </div>
            </div>

            {/* Inline Bulk Action Bar */}
            {selectedStats.total > 0 && (
              <div className="sup-bulk-bar" role="region" aria-label="FazerCards bulk actions">
                <span className="sup-bulk-meta mono">
                  <strong>{selectedStats.total}</strong> selected ({selectedStats.newCount} new · {selectedStats.importedCount} imported)
                </span>
                <div className="sup-row-actions">
                  <button
                    type="button"
                    className="btn-small adm-btn-primary"
                    disabled={anyBusy}
                    onClick={handleBulkImportSelected}
                  >
                    <Download size={12} aria-hidden="true" />
                    <span>
                      {importingBusy
                        ? importProgress || "Importing…"
                        : `Import Selected (${selectedStats.total})`}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-small adm-btn-reject"
                    disabled={anyBusy || selectedStats.importedCount === 0}
                    onClick={handleRemoveSelected}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>{removingBusy ? "Removing…" : `Remove (${selectedStats.importedCount})`}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={() => setSelectedCategoryIds(new Set())}
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {/* Full-Width Dense Data Table */}
            {loadingCatalog && categories.length === 0 ? (
              <p className="adm-empty">Loading Ethiopia-compatible FazerCards catalog…</p>
            ) : filteredCategories.length === 0 ? (
              <p className="adm-empty" data-testid="fazercards-empty-state">
                {stockFilter === "imported" && fazercardsStoreCount === 0
                  ? "No items yet. Import FazerCards games or gift cards to display them on your storefront."
                  : categories.length === 0
                  ? "No items yet."
                  : "No FazerCards categories match your current search or filter."}
              </p>
            ) : (
              <div className="adm-table-wrap sup-table-scroll" data-testid="fazercards-catalog-table">
                <table className="adm-table sup-table fc-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all visible rows"
                          checked={allVisibleSelected}
                          onChange={toggleSelectAllVisible}
                        />
                      </th>
                      <th>Slug</th>
                      <th>Product</th>
                      <th>Type</th>
                      <th>Status</th>
                      <th className="num">From ETB</th>
                      <th className="r">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCategories.map((cat) => {
                      const linked = linkedByCategoryId.get(cat.category_id);
                      const isOos = linked ? (linked.stock ?? 0) <= 0 || linked.supplierInStock === false : false;
                      const checked = selectedCategoryIds.has(cat.category_id);
                      const isExpanded = expandedCat?.category_id === cat.category_id;
                      const minPriceEtb = linked?.packages?.length
                        ? Math.min(...linked.packages.map((p) => Number(p.priceEtb || 0)).filter((n) => n > 0))
                        : null;

                      return (
                        <Fragment key={`${cat.kind}:${cat.category_id}`}>
                          <tr className={checked ? "sup-row-selected" : ""}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${cat.name}`}
                                checked={checked}
                                onChange={() => toggleCategorySelection(cat.category_id)}
                              />
                            </td>
                            <td>
                              <code className="sup-mono-id sup-slug-trunc" title={cat.category_id}>
                                {cat.category_id}
                              </code>
                            </td>
                            <td>
                              <div className="sup-cell-stack">
                                <span className="sup-primary-text">{cat.name}</span>
                                <span className="sup-sub-text">
                                  {cat.region || "Global"}
                                  {linked ? ` · ${linked.packages?.length || 0} tiers` : ""}
                                </span>
                              </div>
                            </td>
                            <td>
                              <span className="sup-tag muted">
                                {cat.kind === "gift_card" ? "Gift Card" : "UID Top-Up"}
                              </span>
                            </td>
                            <td>
                              <div className="sup-tags">
                                <span className={`sup-tag ${linked ? "good" : "muted"}`}>
                                  {linked ? "Imported" : "Not Imported"}
                                </span>
                                {linked && (
                                  <span
                                    className={`sup-tag ${
                                      linked.visible === false || linked.isHidden === true ? "muted" : "good"
                                    }`}
                                    data-testid={`fc-vis-${cat.category_id}`}
                                  >
                                    {linked.visible === false || linked.isHidden === true ? "Hidden" : "Visible"}
                                  </span>
                                )}
                                {linked ? (
                                  <span className={`sup-tag ${isOos ? "bad" : "good"} mono`}>
                                    {isOos ? "Out of Stock" : `In Stock · ${linked.stock}`}
                                  </span>
                                ) : (
                                  <span className="sup-tag info">Available</span>
                                )}
                              </div>
                            </td>
                            <td className="num mono">
                              {minPriceEtb ? `${minPriceEtb.toLocaleString("en-US")} ETB` : "–"}
                            </td>
                            <td className="r">
                              <div className="sup-row-actions">
                                <button
                                  type="button"
                                  className="btn-small"
                                  onClick={() => handleInspectOffers(cat)}
                                >
                                  {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                  <span>{isExpanded ? "Hide" : "Offers"}</span>
                                </button>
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
                                  disabled={anyBusy}
                                  onClick={async () => {
                                    setImportingBusy(true);
                                    try {
                                      const res = await adminApi.fazercardsImportAll({
                                        rate: numericRate,
                                        markupMode,
                                        markupValue: numericMarkup,
                                        categoryIds: [cat.category_id],
                                        includeOutOfStock: true
                                      });
                                      onFlash?.(
                                        res.importedCount > 0
                                          ? `Imported "${cat.name}" (${res.importedOutOfStockCount ? "Out of Stock" : "In Stock"}).`
                                          : `Synced "${cat.name}" stock & pricing.`
                                      );
                                      await onProductsChanged?.();
                                    } catch (err) {
                                      if (err.status === 401) onUnauthorized?.();
                                      else onFlash?.(err.message || "Import failed.", true);
                                    } finally {
                                      setImportingBusy(false);
                                    }
                                  }}
                                >
                                  <Download size={12} aria-hidden="true" />
                                  <span>{linked ? "Sync" : "Import"}</span>
                                </button>
                                {linked && (
                                  <button
                                    type="button"
                                    className="btn-small adm-btn-reject"
                                    disabled={anyBusy}
                                    onClick={() => handleUnimportSingle(cat)}
                                    data-testid={`fc-unimport-${cat.category_id}`}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                    <span>Unimport</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {/* Expandable Live Offers Sub-Table */}
                          {isExpanded && (
                            <tr className="sup-detail-row">
                              <td colSpan={7}>
                                <div className="sup-offers-drawer">
                                  {loadingOffers ? (
                                    <p className="adm-empty">Loading live FazerCards offers…</p>
                                  ) : !offersData?.offers?.length ? (
                                    <p className="adm-empty">
                                      No active offers right now (importing marks it Out of Stock until restocked).
                                    </p>
                                  ) : (
                                    <>
                                      <div className="sup-offers-bar">
                                        <select
                                          className="sup-select sup-offers-target"
                                          value={mapTargetProductId}
                                          onChange={(e) => setMapTargetProductId(e.target.value)}
                                          aria-label="Target BirrDrop product"
                                        >
                                          <option value="">Create new BirrDrop product</option>
                                          {products.map((p) => (
                                            <option key={p.id} value={p.id}>
                                              Update existing: {p.name}
                                            </option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          className="btn-small adm-btn-primary"
                                          disabled={mappingBusy}
                                          onClick={handleMapSelectedOffers}
                                        >
                                          <Download size={12} aria-hidden="true" />
                                          <span>{mappingBusy ? "Saving…" : "Import / Map Selected"}</span>
                                        </button>
                                      </div>

                                      <div className="adm-table-wrap">
                                        <table className="adm-table sup-table sup-subtable">
                                          <thead>
                                            <tr>
                                              <th style={{ width: 32 }} />
                                              <th>Offer</th>
                                              <th>Card ID</th>
                                              <th className="num">Cost USD</th>
                                              <th className="num">Retail ETB</th>
                                              <th className="num">Profit</th>
                                              <th>Stock</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {offersData.offers.map((o) => {
                                              const retailEtb = computePreviewEtb(
                                                o.price_usd,
                                                numericRate,
                                                markupMode,
                                                numericMarkup
                                              );
                                              const costEtb = Math.round(Number(o.price_usd || 0) * numericRate);
                                              const profitEtb = retailEtb - costEtb;
                                              const oInStock =
                                                o.inStock !== false && (o.stock === null || o.stock > 0);
                                              return (
                                                <tr key={o.card_id}>
                                                  <td>
                                                    <input
                                                      type="checkbox"
                                                      checked={Boolean(selectedOfferIds[o.card_id])}
                                                      onChange={() =>
                                                        setSelectedOfferIds((prev) => ({
                                                          ...prev,
                                                          [o.card_id]: !prev[o.card_id]
                                                        }))
                                                      }
                                                    />
                                                  </td>
                                                  <td className="sup-primary-text">{o.name}</td>
                                                  <td>
                                                    <code className="sup-mono-id">{o.card_id}</code>
                                                  </td>
                                                  <td className="num mono">
                                                    ${Number(o.price_usd || 0).toFixed(4)}
                                                  </td>
                                                  <td className="num mono strong">
                                                    {retailEtb.toLocaleString("en-US")} ETB
                                                  </td>
                                                  <td className="num">
                                                    <span className={`sup-tag ${profitEtb >= 0 ? "good" : "bad"} mono`}>
                                                      {profitEtb >= 0 ? "+" : ""}
                                                      {profitEtb.toLocaleString("en-US")} ETB
                                                    </span>
                                                  </td>
                                                  <td>
                                                    <span className={`sup-tag ${oInStock ? "good" : "bad"} mono`}>
                                                      {oInStock
                                                        ? o.stock !== null
                                                          ? `${o.stock} left`
                                                          : "In Stock"
                                                        : "Out of Stock"}
                                                    </span>
                                                  </td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>
                                        </table>
                                      </div>
                                    </>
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
        </>
      )}

      {confirmAction && (
        <div
          className="scrim adm-scrim"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fc-confirm-title"
          data-testid="fazercards-confirm-modal"
          onClick={() => {
            if (!importingBusy && !importingPopular && !removingBusy && !unimportingHidden) {
              setConfirmAction(null);
            }
          }}
        >
          <div className="sheet adm-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <h2 id="fc-confirm-title" style={{ fontSize: 16 }}>
                {confirmAction === "unimport_hidden"
                  ? "Unimport hidden products?"
                  : confirmAction === "remove_all"
                  ? "Remove all FazerCards items?"
                  : confirmAction === "import_popular"
                  ? "Import Popular 25 FazerCards games?"
                  : "Import all FazerCards items?"}
              </h2>
              <button
                type="button"
                className="x-btn"
                aria-label="Close"
                disabled={importingBusy || importingPopular || removingBusy || unimportingHidden}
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
                    Hidden right now: <strong style={{ color: "var(--ink)" }}>{hiddenCounts.fazercards}</strong> FazerCards ·{" "}
                    <strong style={{ color: "var(--ink)" }}>{hiddenCounts.cheaptools}</strong> CheapTools ({hiddenCounts.total} total)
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
                    {hiddenCounts.fazercards > 0 && (
                      <button
                        type="button"
                        className="btn-small"
                        disabled={unimportingHidden}
                        onClick={() => handleUnimportHidden("fazercards")}
                        data-testid="fc-confirm-unimport-self"
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>
                          {unimportingHidden
                            ? "Unimporting…"
                            : `FazerCards Only (${hiddenCounts.fazercards})`}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-small adm-btn-reject"
                      disabled={unimportingHidden || hiddenCounts.total === 0}
                      onClick={() => handleUnimportHidden("all")}
                      data-testid="fc-confirm-unimport-both"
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
                <>
                  <p className="adm-sub" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                    This will remove all <strong style={{ color: "var(--ink)" }}>{fazercardsStoreCount}</strong> FazerCards products from your BirrDrop catalog. Customer orders remain intact.
                  </p>
                  <div className="adm-confirm-actions">
                    <button type="button" className="btn-small" disabled={removingBusy} onClick={() => setConfirmAction(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-small adm-btn-reject"
                      disabled={removingBusy}
                      onClick={async () => {
                        setConfirmAction(null);
                        await handleRemoveAll();
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>{removingBusy ? "Removing…" : `Remove All (${fazercardsStoreCount})`}</span>
                    </button>
                  </div>
                </>
              ) : confirmAction === "import_popular" ? (
                <>
                  <p className="adm-sub" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                    Import and sync the Popular 25 FazerCards games &amp; gift cards using your current rate ({numericRate} ETB/USD).
                  </p>
                  <div className="adm-confirm-actions">
                    <button type="button" className="btn-small" disabled={importingPopular} onClick={() => setConfirmAction(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-small adm-btn-primary"
                      disabled={importingPopular}
                      onClick={async () => {
                        setConfirmAction(null);
                        await handleImportPopular();
                      }}
                    >
                      <Download size={12} aria-hidden="true" />
                      <span>{importingPopular ? "Importing…" : "Confirm Import Popular 25"}</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="adm-sub" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                    Import and sync all <strong style={{ color: "var(--ink)" }}>{stats.total}</strong> Ethiopia-compatible FazerCards categories at {numericRate} ETB/USD.
                  </p>
                  <div className="adm-confirm-actions">
                    <button type="button" className="btn-small" disabled={importingBusy} onClick={() => setConfirmAction(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-small adm-btn-primary"
                      disabled={importingBusy}
                      onClick={async () => {
                        setConfirmAction(null);
                        await handleImportFullCatalog();
                      }}
                    >
                      <Download size={12} aria-hidden="true" />
                      <span>{importingBusy ? "Importing…" : `Confirm Import (${stats.total})`}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {ConfirmModal}
    </section>
  );
}
