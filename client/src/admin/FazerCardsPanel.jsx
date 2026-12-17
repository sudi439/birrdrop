import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  Gamepad2,
  Gift,
  Package,
  RefreshCw,
  Save,
  Search,
  Send,
  Sliders,
  Sparkles,
  Trash2,
  TrendingUp,
  Wallet
} from "lucide-react";
import { adminApi } from "./adminApi.js";

const FC_ORDER_STATUS_TONE = {
  completed: "good",
  processing: "info",
  pending: "wait",
  failed: "bad",
  refunded: "bad"
};

function computePreviewEtb(usdPrice, rate, markupMode, markupValue) {
  const usd = Number(usdPrice);
  const r = Number(rate) > 0 ? Number(rate) : 200;
  const m = Number.isFinite(Number(markupValue)) && Number(markupValue) >= 0 ? Number(markupValue) : 25;
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  if (markupMode === "flat") {
    return Math.max(1, Math.ceil(usd * r + m));
  }
  return Math.max(1, Math.ceil(usd * r * (1 + m / 100)));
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
  onImportProduct,
  onEditLinkedProduct,
  onProductsChanged,
  onFlash,
  onUnauthorized
}) {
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
        setAccount({ ok: false, configured: err.status !== 503, error: err.message });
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
    async ({ refresh = false } = {}) => {
      setLoadingCatalog(true);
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
        onFlash?.(err.message || "Could not load FazerCards catalog.", true);
      } finally {
        setLoadingCatalog(false);
      }
    },
    [loadAccount, loadSentOrders, onFlash, onUnauthorized]
  );

  useEffect(() => {
    loadCatalog({ refresh: false });
  }, [loadCatalog]);

  const stats = useMemo(() => {
    let topups = 0;
    let giftCards = 0;
    let imported = 0;
    let importedInStock = 0;
    let importedOutOfStock = 0;
    let notImported = 0;
    for (const c of categories) {
      if (c.kind === "gift_card") giftCards++;
      else topups++;
      const linked = linkedByCategoryId.get(c.category_id);
      if (linked) {
        imported++;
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
      const isOos = linked ? (linked.stock ?? 0) <= 0 || linked.supplierInStock === false : false;

      if (stockFilter === "imported" && !isImported) return false;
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
          recalculatePrices: false,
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
    if (
      !window.confirm(
        `Import & sync ALL ${stats.total} Ethiopia-compatible FazerCards items (Top-Ups + Gift Cards, including unavailable items labeled Out of Stock) at ${numericRate} ETB/USD (${
          markupMode === "flat" ? `+${numericMarkup} ETB` : `+${numericMarkup}%`
        })?`
      )
    ) {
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
    if (
      !window.confirm(
        `Bulk import & sync ${ids.length} selected FazerCards ${
          ids.length === 1 ? "category" : "categories"
        } (including Out of Stock labels if unavailable)?`
      )
    ) {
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
    if (
      !window.confirm(
        `Remove ${importedIds.length} selected FazerCards products from your BirrDrop storefront?`
      )
    ) {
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
    if (!window.confirm("Are you sure you want to delete all items in FazerCards?")) {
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

  const isConnected = Boolean(account?.ok);
  const displayBalanceUsd = remainingBalanceUsd ?? (account?.ok ? Number(account.balance || 0) : 0);
  const anyBusy = loadingCatalog || syncingStock || importingBusy || importingPopular || removingBusy;

  return (
    <section className="adm-gemini ct-panel" data-testid="admin-fazercards-panel">
      {/* 1. Connection Header & Primary Actions */}
      <div className="adm-gemini-head ct-head">
        <div className="ct-head-title">
          <div className="ct-title-row">
            <h2>
              <Gamepad2 size={18} aria-hidden="true" />
              <span>FazerCards Reseller Hub</span>
            </h2>
            {isConnected ? (
              <span className="ct-conn-pill live" data-testid="fazercards-conn-status">
                <span className="ct-dot" aria-hidden="true" />
                Live API Connected
              </span>
            ) : (
              <span className="ct-conn-pill sandbox" data-testid="fazercards-conn-status">
                <span className="ct-dot" aria-hidden="true" />
                {loadingAccount ? "Checking API…" : "API Key Required"}
              </span>
            )}
          </div>
          <p className="adm-sub">
            {account?.account?.login ? (
              <>
                Account: <strong>{account.account.login}</strong>
                {account.account.plan ? ` (${account.account.plan})` : ""} ·{" "}
              </>
            ) : null}
            Automated game UID top-ups &amp; Global/MENA gift cards via <code>FAZERCARDS_API_KEY</code>.
            {Number(catalogMeta?.filteredOutCount || 0) > 0 && (
              <>
                {" "}
                · <strong>{catalogMeta.filteredOutCount}</strong> non-Ethiopia region-locked SKUs auto-filtered.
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
            data-testid="fazercards-sync-stock-btn"
          >
            <RefreshCw size={13} className={syncingStock ? "spin" : ""} />
            <span>{syncingStock ? syncProgress || "Syncing…" : "Sync Stock & Wholesale Prices"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy}
            onClick={() => loadCatalog({ refresh: true })}
            data-testid="fazercards-refresh-btn"
          >
            <RefreshCw size={13} className={loadingCatalog ? "spin" : ""} />
            <span>{loadingCatalog ? "Loading…" : "Refresh Catalog"}</span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy || stats.total <= 0}
            onClick={handleImportFullCatalog}
            data-testid="fazercards-import-all-btn"
          >
            <Download size={13} />
            <span>
              {importingBusy
                ? importProgress || "Importing…"
                : `Import Full Catalog (${stats.total})`}
            </span>
          </button>
          <button
            type="button"
            className="btn-small"
            disabled={anyBusy}
            onClick={handleImportPopular}
          >
            <Sparkles size={13} />
            <span>{importingPopular ? "Importing…" : "Import Popular 25"}</span>
          </button>
          <button
            type="button"
            className="btn-small danger-solid"
            disabled={anyBusy || fazercardsStoreCount === 0}
            onClick={handleRemoveAll}
            data-testid="fazercards-remove-all-btn"
            title={
              fazercardsStoreCount === 0
                ? "No FazerCards items in storefront"
                : `Delete all ${fazercardsStoreCount} FazerCards items from storefront`
            }
          >
            <Trash2 size={13} />
            <span>{removingBusy ? "Removing…" : "Remove All"}</span>
          </button>
        </div>
      </div>

      {!loadingCatalog && fazercardsStoreCount === 0 && (
        <div className="adm-empty-banner" role="status" data-testid="fazercards-empty-banner">
          <strong>No items yet</strong>
          <span>
            No FazerCards items are currently in your storefront. Use <strong>Import Full Catalog</strong> or <strong>Import Popular 25</strong> to add items.
          </span>
        </div>
      )}

      {account && !account.ok && (
        <div className="adm-gemini-alert warn" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>FazerCards Connection Notice:</strong> {account.error || "Could not connect to FazerCards API."}
          </div>
        </div>
      )}

      {/* Top KPI Summary Bar (Mirrors CheapTools Hub + Real-Time Sales Volume) */}
      <div className="ct-kpi-grid">
        <div
          className={`adm-kpi ct-kpi-balance ${isConnected ? "good" : ""}`}
          data-testid="fazercards-balance-kpi"
        >
          <div className="ct-kpi-head">
            <span>
              <Wallet size={12} aria-hidden="true" />
              USD Balance
            </span>
            <button
              type="button"
              className="ct-icon-btn"
              title="Refresh FazerCards USD balance"
              aria-label="Refresh FazerCards USD balance"
              disabled={loadingAccount}
              onClick={() => loadAccount({ silent: false })}
            >
              <RefreshCw size={12} className={loadingAccount ? "spin" : ""} />
            </button>
          </div>
          <b>
            {isConnected
              ? `$${Number(displayBalanceUsd || 0).toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4
                })} USD`
              : "–"}
          </b>
        </div>

        <div className="adm-kpi" data-testid="fc-kpi-total">
          <span>Ethiopia-Compatible</span>
          <b>{stats.total}</b>
        </div>
        <div className="adm-kpi good" data-testid="fc-kpi-instock">
          <span>Imported · In Stock</span>
          <b>{stats.importedInStock}</b>
        </div>
        <div className={`adm-kpi ${stats.importedOutOfStock > 0 ? "warn" : ""}`} data-testid="fc-kpi-oos">
          <span>Imported · Out of Stock</span>
          <b>{stats.importedOutOfStock}</b>
        </div>
        <div className="adm-kpi ct-kpi-accent" data-testid="fc-kpi-sales">
          <span>Sales Volume (ETB)</span>
          <b>{Number(salesAnalytics?.salesVolumeEtb || 0).toLocaleString("en-US")} ETB</b>
        </div>
        <div
          className="adm-kpi ct-kpi-sent"
          data-testid="fc-kpi-sent-orders"
          onClick={() => setSubTab("orders")}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") setSubTab("orders");
          }}
        >
          <span>Total Sent Orders</span>
          <b>{sentOrders.length}</b>
        </div>
      </div>

      {/* Sub-Tabs: Catalog & Import vs. Sent FazerCards Orders & Sales */}
      <div className="ct-subtabs" role="tablist" aria-label="FazerCards workspace views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "catalog"}
          className={`ct-subtab ${subTab === "catalog" ? "on" : ""}`}
          onClick={() => setSubTab("catalog")}
          data-testid="fc-subtab-catalog"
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
          data-testid="fc-subtab-orders"
        >
          <Send size={14} aria-hidden="true" />
          <span>Sent FazerCards Orders &amp; Sales</span>
          <span className="ct-subtab-badge">{sentOrders.length}</span>
        </button>
      </div>

      {subTab === "orders" ? (
        <div className="adm-gemini-card ct-sent-card" data-testid="fazercards-sent-orders-panel">
          <div className="ct-sent-head">
            <div>
              <h3>Sent FazerCards Orders &amp; Real-Time Sales</h3>
              <p className="adm-sub">
                Live sales volume (ETB &amp; USD), remaining USD balance consumption, and fulfillment logs.
              </p>
            </div>
            <div className="ct-sent-actions">
              <button
                type="button"
                className="btn-small solid"
                disabled={syncingAllOrders || loadingOrders || sentOrders.length === 0}
                onClick={handleSyncAllOrders}
                data-testid="fc-sync-all-orders-btn"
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

          {/* Real-Time Sales Volume & Balance Consumption Breakdown */}
          <div className="ct-kpi-grid fc-sales-grid">
            <div className="adm-kpi ct-kpi-accent">
              <span>
                <TrendingUp size={11} style={{ display: "inline", marginRight: 4 }} aria-hidden="true" />
                Sales Volume (ETB)
              </span>
              <b>{Number(salesAnalytics?.salesVolumeEtb || 0).toLocaleString("en-US")} ETB</b>
            </div>
            <div className="adm-kpi">
              <span>Wholesale Consumed (USD)</span>
              <b>${Number(salesAnalytics?.consumedUsd || 0).toFixed(4)} USD</b>
            </div>
            <div className={`adm-kpi ${(salesAnalytics?.netProfitEtb || 0) >= 0 ? "good" : "warn"}`}>
              <span>Est. Net Profit (ETB)</span>
              <b>
                {(salesAnalytics?.netProfitEtb || 0) >= 0 ? "+" : ""}
                {Number(salesAnalytics?.netProfitEtb || 0).toLocaleString("en-US")} ETB
              </b>
            </div>
            <div className="adm-kpi good">
              <span>Remaining USD Balance</span>
              <b>${Number(displayBalanceUsd || 0).toFixed(4)} USD</b>
            </div>
            <div className="adm-kpi">
              <span>Delivered Orders</span>
              <b>{salesAnalytics?.counts?.completed || 0}</b>
            </div>
            <div className="adm-kpi">
              <span>Failed / Refunded</span>
              <b>
                {(salesAnalytics?.counts?.failed || 0) + (salesAnalytics?.counts?.refunded || 0)}
              </b>
            </div>
          </div>

          <div className="ct-filter-stack">
            <div className="adm-vendor-search ct-search-box">
              <Search size={14} className="adm-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="input"
                placeholder="Search by BirrDrop ID, FazerCards ID, Player UID, customer, product, or code…"
                value={sentQuery}
                onChange={(e) => setSentQuery(e.target.value)}
              />
            </div>

            <div className="ct-chip-row" role="group" aria-label="FazerCards order status filter">
              {[
                ["all", "All", sentOrders.length],
                ["completed", "Completed", sentOrders.filter((o) => o.fazercardsStatus === "completed").length],
                ["processing", "Processing", sentOrders.filter((o) => o.fazercardsStatus === "processing").length],
                ["pending", "Pending", sentOrders.filter((o) => o.fazercardsStatus === "pending").length],
                ["failed", "Failed", sentOrders.filter((o) => o.fazercardsStatus === "failed").length],
                ["refunded", "Refunded", sentOrders.filter((o) => o.fazercardsStatus === "refunded").length]
              ].map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  className={`ct-chip ${sentFilter === key ? "on" : ""}`}
                  onClick={() => setSentFilter(key)}
                >
                  <span>{label}</span>
                  <span className="ct-chip-count">{count}</span>
                </button>
              ))}
            </div>
          </div>

          {loadingOrders && sentOrders.length === 0 ? (
            <p className="adm-empty">Loading sent FazerCards orders…</p>
          ) : filteredSentOrders.length === 0 ? (
            <p className="adm-empty">
              {sentOrders.length === 0
                ? "No orders have been fulfilled via FazerCards yet. Approved FazerCards orders will appear here with real-time ETB/USD sales tracking."
                : "No FazerCards orders match your filter."}
            </p>
          ) : (
            <div className="ct-sent-list" data-testid="fazercards-sent-orders-table">
              {filteredSentOrders.map((ord) => (
                <div key={ord.id} className={`ct-sent-row status-${ord.fazercardsStatus}`}>
                  <div className="ct-sent-top">
                    <div className="ct-sent-ids">
                      <code className="ct-sku">{ord.id}</code>
                      {ord.fazercardsOrderId ? (
                        <code className="ct-ctid">FC · {ord.fazercardsOrderId}</code>
                      ) : (
                        <span className="adm-sub">Pending dispatch</span>
                      )}
                      <span className={`tag ${FC_ORDER_STATUS_TONE[ord.fazercardsStatus] || "wait"}`}>
                        {ord.fazercardsStatus}
                      </span>
                    </div>
                    <span className="adm-sub ct-sent-time">{formatShortWhen(ord.dispatchedAt)}</span>
                  </div>

                  <div className="ct-sent-main">
                    <div className="ct-sent-col">
                      <span className="ct-sent-label">Product / Package</span>
                      <strong>{ord.productName}</strong>
                      <span className="adm-sub">
                        {ord.packageLabel}
                        {ord.categoryId ? ` · ${ord.categoryId}` : ""}
                      </span>
                      {ord.targetAccount && (
                        <span className="adm-sub">
                          Target: <code>{ord.targetAccount}</code>
                          {ord.verifiedNickname ? ` (${ord.verifiedNickname})` : ""}
                        </span>
                      )}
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
                        <span className="ct-sent-label">Cost (USD)</span>
                        <strong>{ord.costUsd !== null ? `$${Number(ord.costUsd).toFixed(4)}` : "–"}</strong>
                      </div>
                      <div>
                        <span className="ct-sent-label">Paid (ETB)</span>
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
                        <span className="ct-sent-label">Delivered Redeem Code</span>
                        <code>{ord.deliveredCode}</code>
                      </div>
                      <button
                        type="button"
                        className="btn-small"
                        onClick={() => handleCopyCred(ord.id, ord.deliveredCode)}
                      >
                        {copiedCredId === ord.id ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedCredId === ord.id ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  )}

                  {ord.error && (
                    <div className="adm-vendor-err">FazerCards error: {ord.error}</div>
                  )}

                  <div className="ct-sent-foot">
                    <span className="adm-sub">BirrDrop status: {ord.birrDropStatus}</span>
                    {ord.fazercardsOrderId && (
                      <button
                        type="button"
                        className="btn-small"
                        disabled={refreshingOrderId === ord.id || syncingAllOrders}
                        onClick={() => handleSyncSingleOrder(ord)}
                      >
                        <RefreshCw size={12} className={refreshingOrderId === ord.id ? "spin" : ""} />
                        <span>{refreshingOrderId === ord.id ? "Checking…" : "Refresh Status"}</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* ETB Markup & Profit Calculator */}
          <div className="adm-gemini-card ct-markup-card" data-testid="fazercards-markup-bar">
            <div className="ct-markup-head">
              <div className="ct-markup-title">
                <Sliders size={14} aria-hidden="true" />
                <strong>ETB Pricing &amp; Markup Calculator</strong>
              </div>
              <span className="adm-sub">
                Formula:{" "}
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
                />
              </label>

              <div className="ct-field">
                <span className="label">Markup Type</span>
                <div className="adm-split-mode ct-mode-toggle" role="group" aria-label="FazerCards markup type">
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
                />
              </label>

              <div className="ct-markup-btns">
                <button
                  type="button"
                  className="btn-small"
                  disabled={savingConfig}
                  onClick={() => handleSaveConfig(false)}
                >
                  <Save size={12} />
                  <span>{savingConfig ? "Saving…" : "Save Defaults"}</span>
                </button>
                <button
                  type="button"
                  className="btn-small solid"
                  disabled={savingConfig}
                  onClick={() => handleSaveConfig(true)}
                >
                  <RefreshCw size={12} />
                  <span>Save &amp; Reprice All</span>
                </button>
              </div>
            </div>
          </div>

          {/* Webhook Copy Bar */}
          <div className="adm-gemini-card ct-webhook-card">
            <div className="adm-fc-copy-row ct-copy-row">
              <span className="adm-sub" style={{ whiteSpace: "nowrap" }}>
                FazerCards Webhook URL:
              </span>
              <code className="adm-fc-url">{webhookUrl}</code>
              <button type="button" className="btn-small" onClick={handleCopyWebhook}>
                {copiedWebhook ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedWebhook ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>

          {/* Search, Filter Chips, Kind Tabs & Bulk Controls */}
          <div className="adm-gemini-card ct-catalog-card">
            <div className="ct-filter-stack">
              <div className="adm-vendor-search ct-search-box">
                <Search size={14} className="adm-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="input"
                  placeholder="Search games, gift cards, or category_id (e.g. pubg_mobile_auto)…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              <div className="ct-chip-row" role="group" aria-label="FazerCards stock and import filters">
                {[
                  ["all", "All", stats.total],
                  ["in_stock", "In Stock / Available", stats.total - stats.importedOutOfStock],
                  ["out_of_stock", "Out of Stock", stats.importedOutOfStock],
                  ["not_imported", "Not Imported", stats.notImported],
                  ["imported", "Already Imported", stats.imported]
                ].map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    className={`ct-chip ${stockFilter === key ? "on" : ""}`}
                    onClick={() => setStockFilter(key)}
                  >
                    <span>{label}</span>
                    <span className="ct-chip-count">{count}</span>
                  </button>
                ))}
              </div>

              <div className="ct-cat-tabs" role="tablist" aria-label="FazerCards category kinds">
                {[
                  ["all", "All Kinds", stats.total],
                  ["topup", "Game Top-Ups (UID)", stats.topups],
                  ["gift_card", "Gift Cards (Instant)", stats.giftCards]
                ].map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={kindFilter === key}
                    className={`ct-cat-tab ${kindFilter === key ? "on" : ""}`}
                    onClick={() => setKindFilter(key)}
                  >
                    <span>{label}</span>
                    <span className="ct-cat-count">{count}</span>
                  </button>
                ))}
              </div>

              <div className="ct-select-bar">
                <label className="ct-select-check">
                  <input
                    type="checkbox"
                    checked={allInStockSelected}
                    disabled={visibleInStockCats.length === 0}
                    onChange={toggleSelectAllInStock}
                  />
                  <span>Select All (In Stock · {visibleInStockCats.length})</span>
                </label>

                <label className="ct-select-check">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    disabled={filteredCategories.length === 0}
                    onChange={toggleSelectAllVisible}
                  />
                  <span>Select All (Including Out of Stock · {filteredCategories.length})</span>
                </label>

                {selectedCategoryIds.size > 0 && (
                  <button
                    type="button"
                    className="ct-clear-link"
                    onClick={() => setSelectedCategoryIds(new Set())}
                  >
                    Clear ({selectedCategoryIds.size})
                  </button>
                )}
              </div>
            </div>

            {/* Sticky Bulk Action Bar */}
            {selectedStats.total > 0 && (
              <div className="ct-bulk-bar" role="region" aria-label="FazerCards bulk actions">
                <div className="ct-bulk-summary">
                  <strong>{selectedStats.total} selected</strong>
                  <span className="adm-sub">
                    {selectedStats.newCount} new · {selectedStats.importedCount} imported
                  </span>
                </div>
                <div className="ct-bulk-actions">
                  <button
                    type="button"
                    className="btn-small solid"
                    disabled={anyBusy}
                    onClick={handleBulkImportSelected}
                  >
                    <Download size={13} />
                    <span>
                      {importingBusy
                        ? importProgress || "Importing…"
                        : `Bulk Import Selected (${selectedStats.total})`}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-small danger"
                    disabled={anyBusy || selectedStats.importedCount === 0}
                    onClick={handleRemoveSelected}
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

            {/* Responsive Category List */}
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
              <div className="ct-list" data-testid="fazercards-catalog-table">
                {filteredCategories.map((cat) => {
                  const linked = linkedByCategoryId.get(cat.category_id);
                  const isOos = linked ? (linked.stock ?? 0) <= 0 || linked.supplierInStock === false : false;
                  const checked = selectedCategoryIds.has(cat.category_id);
                  const isExpanded = expandedCat?.category_id === cat.category_id;
                  const minPriceEtb = linked?.packages?.length
                    ? Math.min(...linked.packages.map((p) => Number(p.priceEtb || 0)).filter((n) => n > 0))
                    : null;

                  return (
                    <div
                      key={`${cat.kind}:${cat.category_id}`}
                      className={`fc-cat-wrap ${linked ? "linked" : ""} ${checked ? "selected" : ""}`}
                    >
                      <div className="fc-cat-row">
                        <div className="ct-col-check">
                          <input
                            type="checkbox"
                            aria-label={`Select ${cat.name}`}
                            checked={checked}
                            onChange={() => toggleCategorySelection(cat.category_id)}
                          />
                        </div>

                        <div className="ct-col-info">
                          <div className="ct-row-title-line">
                            <code className="ct-sku">{cat.category_id}</code>
                            <span className="ct-row-title">{cat.name}</span>
                          </div>
                          <div className="ct-row-badges">
                            {linked ? (
                              <span className="tag good ct-badge-inline">
                                <CheckCircle2 size={11} aria-hidden="true" />
                                Imported ({linked.packages?.length || 0} tiers)
                              </span>
                            ) : (
                              <span className="tag ct-badge-muted">Not Imported</span>
                            )}

                            {linked && isOos ? (
                              <span className="tag bad">Out of Stock</span>
                            ) : linked ? (
                              <span className="tag good">In Stock · {linked.stock}</span>
                            ) : (
                              <span className="tag info">Available to Import</span>
                            )}

                            <span className="tag ct-badge-inline">
                              {cat.kind === "gift_card" ? (
                                <>
                                  <Gift size={11} aria-hidden="true" />
                                  Gift Card
                                </>
                              ) : (
                                <>
                                  <Gamepad2 size={11} aria-hidden="true" />
                                  UID Top-Up
                                </>
                              )}
                            </span>

                            <span className="ct-cat-pill">
                              {cat.region || "Global"}
                              {minPriceEtb ? ` · from ${minPriceEtb.toLocaleString("en-US")} ETB` : ""}
                            </span>
                          </div>
                        </div>

                        <div className="ct-col-actions">
                          <button
                            type="button"
                            className="btn-small"
                            onClick={() => handleInspectOffers(cat)}
                          >
                            {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            <span>{isExpanded ? "Hide Offers" : "Offers"}</span>
                          </button>
                          {linked && (
                            <button
                              type="button"
                              className="btn-small"
                              onClick={() => onEditLinkedProduct?.(linked)}
                            >
                              <Edit3 size={12} />
                              <span>Edit</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-small solid"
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
                            <Download size={12} />
                            <span>{linked ? "Sync" : "Import"}</span>
                          </button>
                        </div>
                      </div>

                      {/* Expandable Offer & Package Mapper Drawer */}
                      {isExpanded && (
                        <div className="adm-fc-drawer">
                          {loadingOffers ? (
                            <p className="adm-empty">Loading live FazerCards offers…</p>
                          ) : !offersData?.offers?.length ? (
                            <p className="adm-empty">
                              No active offers right now (importing this category marks it Out of Stock until restocked).
                            </p>
                          ) : (
                            <>
                              <div className="adm-fc-map-bar">
                                <div className="adm-fc-map-group">
                                  <select
                                    className="input"
                                    value={mapTargetProductId}
                                    onChange={(e) => setMapTargetProductId(e.target.value)}
                                  >
                                    <option value="">Create new BirrDrop product</option>
                                    {products.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        Update existing: {p.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <button
                                  type="button"
                                  className="btn-small solid"
                                  disabled={mappingBusy}
                                  onClick={handleMapSelectedOffers}
                                >
                                  <Download size={12} />
                                  <span>
                                    {mappingBusy ? "Saving…" : "Import / Map Selected Offers"}
                                  </span>
                                </button>
                              </div>

                              <div className="ct-list">
                                {offersData.offers.map((o) => {
                                  const retailEtb = computePreviewEtb(
                                    o.price_usd,
                                    numericRate,
                                    markupMode,
                                    numericMarkup
                                  );
                                  const costEtb = Math.round(Number(o.price_usd || 0) * numericRate);
                                  const profitEtb = retailEtb - costEtb;
                                  const oInStock = o.inStock !== false && (o.stock === null || o.stock > 0);
                                  return (
                                    <div key={o.card_id} className="fc-offer-mini">
                                      <label className="ct-select-check">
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
                                        <span>
                                          <strong>{o.name}</strong>{" "}
                                          <code className="ct-sku">{o.card_id}</code>
                                        </span>
                                      </label>
                                      <div className="fc-offer-meta">
                                        <span>${Number(o.price_usd || 0).toFixed(4)}</span>
                                        <strong>{retailEtb.toLocaleString("en-US")} ETB</strong>
                                        <span className={`ct-profit-pill ${profitEtb >= 0 ? "pos" : "neg"}`}>
                                          {profitEtb >= 0 ? "+" : ""}
                                          {profitEtb.toLocaleString("en-US")} ETB
                                        </span>
                                        <span className={`tag ${oInStock ? "good" : "bad"}`}>
                                          {oInStock ? (o.stock !== null ? `${o.stock} left` : "In Stock") : "Out of Stock"}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </>
                          )}
                        </div>
                      )}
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
