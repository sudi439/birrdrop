import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  RefreshCw,
  Save,
  Search
} from "lucide-react";
import { adminApi } from "./adminApi.js";

const BULKEPIN_KINDS = [
  { id: "topups", label: "Top-Ups" },
  { id: "giftcards", label: "Gift Cards" },
  { id: "gamekeys", label: "Game Keys" },
  { id: "telegram-stars", label: "Telegram Stars" },
  { id: "telegram-premium", label: "Telegram Premium" },
  { id: "steam-topup", label: "Steam Top-Up" }
];

const DIRECT_OFFER_KINDS = new Set([
  "telegram-stars",
  "telegram-premium",
  "steam-topup"
]);

const KIND_LABELS = {
  topups: "Top-Up",
  giftcards: "Gift Card",
  gamekeys: "Game Key",
  "telegram-stars": "TG Stars",
  "telegram-premium": "TG Premium",
  "steam-topup": "Steam Top-Up"
};

const LOCKED_REGION_CODES = [
  "BD", "PK", "ID", "PH", "TH", "TW", "LATAM", "EU", "CIS",
  "BR", "TR", "VN", "KR", "JP", "CN", "IN", "MY", "SG"
];

const LOCKED_REGION_WORDS = [
  "bangladesh", "pakistan", "indonesia", "philippines", "thailand",
  "taiwan", "latin america", "europe", "brazil", "turkey", "vietnam",
  "korea", "japan", "china", "india", "malaysia", "singapore", "russia"
];

const LOCKED_CODE_RE = new RegExp(
  `(?:^|[\\s(\\/\\-_\\[])(?:${LOCKED_REGION_CODES.join("|")})(?:$|[\\s)\\/\\-_\\]])`,
  "i"
);
const LOCKED_WORD_RE = new RegExp(`\\b(?:${LOCKED_REGION_WORDS.join("|")})\\b`, "i");
const GLOBAL_OR_MENA_RE = /(?:^|[\s(\/\-_\[])(?:global|ww|worldwide|mena|middle\s*east|auto|international)(?:$|[\s)\/\-_\]])/i;
const US_REGION_RE = /(?:^|[\s(\/\-_\[])(?:us|usa|united\s*states)(?:$|[\s)\/\-_\]])/i;

function evaluateEthiopiaCompatibility(item, kind) {
  if (DIRECT_OFFER_KINDS.has(kind)) {
    return { allowed: true, badge: "Global", usOnly: false };
  }
  const region = String(item?.region || "").trim();
  const name = String(item?.name || item?.title || "").trim();
  const id = String(item?.id || item?.category_id || item?.game_id || "").trim();
  const combined = `${region} ${name} ${id}`;

  const isGlobalOrMena = GLOBAL_OR_MENA_RE.test(region) || GLOBAL_OR_MENA_RE.test(name);
  const isUs = US_REGION_RE.test(region) || US_REGION_RE.test(name) || /_us$/i.test(id);
  const isLocked =
    LOCKED_CODE_RE.test(region) ||
    LOCKED_WORD_RE.test(region) ||
    LOCKED_CODE_RE.test(name) ||
    LOCKED_WORD_RE.test(name) ||
    new RegExp(`_(?:${LOCKED_REGION_CODES.join("|").toLowerCase()})$`, "i").test(id);

  if (kind === "topups") {
    if (isLocked && !isGlobalOrMena) {
      return { allowed: false, badge: region || "Region Locked", usOnly: false };
    }
    return {
      allowed: true,
      badge: region || (isGlobalOrMena ? "Global" : ""),
      usOnly: false
    };
  }

  // giftcards & gamekeys
  if (isGlobalOrMena) {
    return { allowed: true, badge: region || "Global", usOnly: false };
  }
  if (isUs && !isLocked) {
    return { allowed: true, badge: "US Account Only", usOnly: true };
  }
  if (isLocked || item?.region_restriction) {
    return { allowed: false, badge: region || "Region Locked", usOnly: false };
  }
  if (!region) {
    return { allowed: true, badge: "", usOnly: false };
  }
  return { allowed: false, badge: region, usOnly: false };
}

const ORDER_STATUS_META = {
  completed: { label: "Delivered", tone: "good" },
  processing: { label: "Processing", tone: "info" },
  pending: { label: "Pending", tone: "wait" },
  refunded: { label: "Refunded", tone: "bad" },
  failed: { label: "Failed", tone: "bad" }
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

function getProductKey(item) {
  return String(
    item?.id ??
      item?.category_id ??
      item?.game_id ??
      item?.manual_service_id ??
      item?.slug ??
      item?.key ??
      ""
  ).trim();
}

function getProductTitle(item) {
  return String(item?.name || item?.title || getProductKey(item) || "Product").trim();
}

export default function BulkEpinPanel({
  products = [],
  categoriesList = [],
  fazercardsEnabled = false,
  fazercardsEnvLocked = false,
  savingFazerCardsToggle = false,
  onToggleFazerCards,
  onEditLinkedProduct,
  onProductsChanged,
  onFlash,
  onUnauthorized
}) {
  // Sub-tabs: catalog | imported | orders
  const [subTab, setSubTab] = useState("catalog");

  // Account & API health
  const [pingState, setPingState] = useState({ loading: true, ok: false, error: "" });
  const [balanceState, setBalanceState] = useState({
    loading: true,
    ok: false,
    configured: false,
    balanceUsd: null,
    totalSpentUsd: 0,
    currency: "USD",
    error: ""
  });
  const [lastSyncedAt, setLastSyncedAt] = useState(null);

  // Pricing controls
  const [exchangeRateEtb, setExchangeRateEtb] = useState("200");
  const [markupMode, setMarkupMode] = useState("percent");
  const [markupValue, setMarkupValue] = useState("25");
  const [savingConfig, setSavingConfig] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Catalog & Importer
  const [kind, setKind] = useState("topups");
  const [search, setSearch] = useState("");
  const [ethiopiaOnly, setEthiopiaOnly] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogItems, setCatalogItems] = useState([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogError, setCatalogError] = useState("");
  const [directOffersMode, setDirectOffersMode] = useState(false);

  // Expanded offer drawer
  const [expandedKey, setExpandedKey] = useState("");
  const [expandedProduct, setExpandedProduct] = useState(null);
  const [offersLoading, setOffersLoading] = useState(false);
  const [offersData, setOffersData] = useState(null);
  const [offersError, setOffersError] = useState("");
  const [selectedOfferIds, setSelectedOfferIds] = useState(() => new Set());
  const [importCategoryId, setImportCategoryId] = useState("game-topups");
  const [mapTargetProductId, setMapTargetProductId] = useState("");
  const [importing, setImporting] = useState(false);

  // Syncing & Imported items controls
  const [syncingAll, setSyncingAll] = useState(false);
  const [resyncingProdId, setResyncingProdId] = useState("");
  const [togglingVisId, setTogglingVisId] = useState("");
  const [importedQuery, setImportedQuery] = useState("");

  // Sent orders log
  const [sentOrders, setSentOrders] = useState([]);
  const [salesAnalytics, setSalesAnalytics] = useState(null);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [syncingAllOrders, setSyncingAllOrders] = useState(false);
  const [syncingOrderId, setSyncingOrderId] = useState("");
  const [sentQuery, setSentQuery] = useState("");
  const [sentFilter, setSentFilter] = useState("all");
  const [copiedCredId, setCopiedCredId] = useState("");

  const webhookUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/webhooks/bulkepin";
    return `${window.location.origin}/api/webhooks/bulkepin`;
  }, []);

  const numericRate = Number(exchangeRateEtb) > 0 ? Number(exchangeRateEtb) : 200;
  const numericMarkup =
    Number(markupValue) >= 0 && Number.isFinite(Number(markupValue)) ? Number(markupValue) : 0;

  const importedBulkEpinProducts = useMemo(() => {
    return (products || []).filter(
      (p) =>
        p &&
        (String(p.supplier || "").toLowerCase() === "bulkepin" ||
          p.fulfillmentType === "auto_bulkepin" ||
          Boolean(String(p.bulkepinProductKey || p.bulkepinCategoryId || "").trim()))
    );
  }, [products]);

  const linkedByKey = useMemo(() => {
    const map = new Map();
    for (const p of importedBulkEpinProducts) {
      const k = String(p.bulkepinProductKey || p.bulkepinCategoryId || "").trim().toLowerCase();
      if (k) map.set(k, p);
    }
    return map;
  }, [importedBulkEpinProducts]);

  const importedStats = useMemo(() => {
    let inStock = 0;
    let outOfStock = 0;
    let visible = 0;
    let hidden = 0;
    let latestSync = null;
    for (const p of importedBulkEpinProducts) {
      const isOos = (p.stock ?? 0) <= 0 || p.supplierInStock === false;
      if (isOos) outOfStock++;
      else inStock++;
      if (p.visible === false || p.isHidden === true) hidden++;
      else visible++;
      const ts = p.bulkepinLastSyncedAt || p.supplierLastSyncedAt || p.updatedAt;
      if (ts && (!latestSync || Date.parse(ts) > Date.parse(latestSync))) {
        latestSync = ts;
      }
    }
    return {
      total: importedBulkEpinProducts.length,
      inStock,
      outOfStock,
      visible,
      hidden,
      latestSync
    };
  }, [importedBulkEpinProducts]);

  const loadHealthAndBalance = useCallback(
    async ({ forceRefresh = false, silent = true } = {}) => {
      setPingState((prev) => ({ ...prev, loading: true }));
      setBalanceState((prev) => ({ ...prev, loading: true }));
      try {
        const [pingRes, balRes] = await Promise.allSettled([
          adminApi.bulkepinPing(),
          adminApi.bulkepinBalance(forceRefresh)
        ]);

        if (pingRes.status === "fulfilled") {
          setPingState({
            loading: false,
            ok: Boolean(pingRes.value?.ok),
            error: pingRes.value?.ok ? "" : pingRes.value?.error || "Ping failed"
          });
        } else {
          if (pingRes.reason?.status === 401) {
            onUnauthorized?.();
            return;
          }
          setPingState({
            loading: false,
            ok: false,
            error: pingRes.reason?.message || "Ping failed"
          });
        }

        if (balRes.status === "fulfilled") {
          const v = balRes.value || {};
          const rawSpent = Number(v.totalSpentUsd ?? v.raw?.total_spent ?? 0);
          setBalanceState({
            loading: false,
            ok: Boolean(v.ok),
            configured: Boolean(v.configured ?? v.ok),
            balanceUsd: v.balanceUsd ?? null,
            totalSpentUsd: Number.isFinite(rawSpent) ? rawSpent : 0,
            currency: v.currency || "USD",
            error: v.ok ? "" : v.error || ""
          });
          if (v.pricing) {
            setExchangeRateEtb(String(v.pricing.rate ?? v.pricing.exchangeRateEtb ?? 200));
            setMarkupMode(v.pricing.markupMode === "flat" ? "flat" : "percent");
            setMarkupValue(String(v.pricing.markupValue ?? 25));
          }
          setLastSyncedAt(new Date().toISOString());
          if (!silent && v.ok) {
            onFlash?.(`Bulk Epin balance: $${Number(v.balanceUsd || 0).toFixed(2)} ${v.currency || "USD"}`);
          }
        } else {
          if (balRes.reason?.status === 401) {
            onUnauthorized?.();
            return;
          }
          setBalanceState((prev) => ({
            ...prev,
            loading: false,
            ok: false,
            configured: balRes.reason?.status !== 503,
            error: balRes.reason?.message || "Balance unavailable"
          }));
          if (!silent) onFlash?.(balRes.reason?.message || "Could not refresh balance.", true);
        }
      } catch (err) {
        if (err.status === 401) onUnauthorized?.();
      }
    },
    [onFlash, onUnauthorized]
  );

  const loadCatalog = useCallback(
    async (targetKind = kind, targetSearch = search, { refresh = false } = {}) => {
      const isDirect = DIRECT_OFFER_KINDS.has(targetKind);
      setCatalogLoading(true);
      setCatalogError("");
      setDirectOffersMode(isDirect);

      try {
        const res = await adminApi.bulkepinCatalog({
          kind: targetKind,
          search: isDirect ? "" : targetSearch,
          refresh
        });
        if (!res?.ok) {
          setCatalogItems([]);
          setCatalogTotal(0);
          setOffersData(null);
          setCatalogError(res?.error || `Bulk Epin request failed (${res?.status || "error"}).`);
          return;
        }

        if (res.pricing) {
          setExchangeRateEtb(String(res.pricing.rate ?? 200));
          setMarkupMode(res.pricing.markupMode === "flat" ? "flat" : "percent");
          setMarkupValue(String(res.pricing.markupValue ?? 25));
        }

        if (isDirect || res.directOffers) {
          const directTitle =
            BULKEPIN_KINDS.find((k) => k.id === targetKind)?.label || targetKind;
          setCatalogItems([]);
          setCatalogTotal(Array.isArray(res.offers) ? res.offers.length : 0);
          setExpandedKey(targetKind);
          setExpandedProduct({ id: targetKind, name: directTitle, kind: targetKind });
          setOffersData(res);
          setOffersError("");
          setSelectedOfferIds(
            new Set((res.offers || []).map((o) => String(o.offer_id)).filter(Boolean))
          );
          const existing = linkedByKey.get(targetKind.toLowerCase());
          setMapTargetProductId(existing ? existing.id : "");
          setImportCategoryId(
            existing?.category ||
              (targetKind === "steam-topup" ? "game-topups" : "subscriptions")
          );
        } else {
          const list = Array.isArray(res.items)
            ? res.items
            : Array.isArray(res.products)
            ? res.products
            : [];
          setCatalogItems(list);
          setCatalogTotal(Number(res.total) || list.length);
        }
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        setCatalogItems([]);
        setCatalogTotal(0);
        setOffersData(null);
        setCatalogError(
          err.status
            ? `HTTP ${err.status}: ${err.message || "Failed to load Bulk Epin catalog."}`
            : err.message || "Failed to load Bulk Epin catalog."
        );
      } finally {
        setCatalogLoading(false);
      }
    },
    [kind, search, linkedByKey, onUnauthorized]
  );

  const loadSentOrders = useCallback(
    async ({ silent = true } = {}) => {
      setLoadingOrders(true);
      try {
        const res = await adminApi.bulkepinOrders();
        setSentOrders(Array.isArray(res?.orders) ? res.orders : []);
        setSalesAnalytics(res?.analytics || null);
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        if (!silent) onFlash?.(err.message || "Could not load Bulk Epin orders.", true);
      } finally {
        setLoadingOrders(false);
      }
    },
    [onFlash, onUnauthorized]
  );

  useEffect(() => {
    loadHealthAndBalance({ forceRefresh: false, silent: true });
    loadSentOrders({ silent: true });
  }, [loadHealthAndBalance, loadSentOrders]);

  useEffect(() => {
    setExpandedKey("");
    setExpandedProduct(null);
    setOffersData(null);
    setOffersError("");
    loadCatalog(kind, search);
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRefreshAll = async () => {
    await Promise.all([
      loadHealthAndBalance({ forceRefresh: true, silent: true }),
      loadCatalog(kind, search, { refresh: true }),
      loadSentOrders({ silent: true })
    ]);
    onFlash?.("Bulk Epin refreshed.");
  };

  const handleSyncPricesAndStock = async () => {
    setSyncingAll(true);
    try {
      const res = await adminApi.bulkepinSync({ recalculatePrices: true });
      if (!res?.ok) {
        onFlash?.(res?.error || "Bulk Epin sync failed.", true);
        return;
      }
      setLastSyncedAt(new Date().toISOString());
      const warnNote =
        Array.isArray(res.warnings) && res.warnings.length > 0
          ? ` (${res.warnings.length} warning${res.warnings.length === 1 ? "" : "s"})`
          : "";
      onFlash?.(
        `Synced ${res.syncedProducts || 0} Bulk Epin product(s), ${res.updatedPackages || 0} package(s)${warnNote}.`
      );
      await Promise.all([
        onProductsChanged?.(),
        loadHealthAndBalance({ forceRefresh: true, silent: true })
      ]);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Bulk Epin sync failed.", true);
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSaveConfig = async (repriceAll = false) => {
    setSavingConfig(true);
    try {
      const res = await adminApi.bulkepinSaveConfig({
        exchangeRateEtb: numericRate,
        markupMode,
        markupValue: numericMarkup,
        repriceAll
      });
      if (repriceAll) {
        onFlash?.(
          `Saved Bulk Epin pricing and repriced ${res.repricedPackages || 0} package(s).`
        );
        await onProductsChanged?.();
      } else {
        onFlash?.("Saved Bulk Epin pricing settings.");
      }
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not save pricing settings.", true);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCopyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      onFlash?.("Could not copy webhook URL.", true);
    }
  };

  const handleCopyCred = async (orderId, text) => {
    try {
      await navigator.clipboard.writeText(String(text || ""));
      setCopiedCredId(orderId);
      setTimeout(() => setCopiedCredId(""), 1800);
    } catch {
      onFlash?.("Could not copy code.", true);
    }
  };

  const handleInspectOffers = async (item) => {
    const key = getProductKey(item);
    if (!key) return;
    if (expandedKey === key) {
      setExpandedKey("");
      setExpandedProduct(null);
      setOffersData(null);
      setOffersError("");
      return;
    }

    setExpandedKey(key);
    setExpandedProduct(item);
    setOffersLoading(true);
    setOffersError("");
    setOffersData(null);

    const existing = linkedByKey.get(key.toLowerCase());
    setMapTargetProductId(existing ? existing.id : "");
    if (existing?.category) {
      setImportCategoryId(existing.category);
    } else if (kind === "giftcards") {
      setImportCategoryId("gift-cards");
    } else if (kind === "telegram-stars" || kind === "telegram-premium") {
      setImportCategoryId("subscriptions");
    } else {
      setImportCategoryId("game-topups");
    }

    try {
      const res = await adminApi.bulkepinCatalog({ kind, id: key });
      if (!res?.ok) {
        setOffersError(res?.error || "Could not load offers.");
        setSelectedOfferIds(new Set());
      } else {
        setOffersData(res);
        setSelectedOfferIds(
          new Set((res.offers || []).map((o) => String(o.offer_id)).filter(Boolean))
        );
      }
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setOffersError(err.message || "Could not load offers.");
    } finally {
      setOffersLoading(false);
    }
  };

  const toggleOfferSelection = (offerId) => {
    const id = String(offerId);
    setSelectedOfferIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImportSelected = async () => {
    if (!expandedProduct || !offersData?.offers?.length) return;
    const chosenIds = Array.from(selectedOfferIds);
    if (chosenIds.length === 0) {
      onFlash?.("Select at least one offer to import.", true);
      return;
    }
    setImporting(true);
    try {
      const res = await adminApi.bulkepinImport({
        kind,
        productKey: getProductKey(expandedProduct),
        name: getProductTitle(expandedProduct),
        category: importCategoryId,
        targetProductId: mapTargetProductId || undefined,
        offerIds: chosenIds,
        exchangeRateEtb: numericRate,
        markupMode,
        markupValue: numericMarkup,
        profitMarginPct: markupMode === "percent" ? numericMarkup : undefined
      });
      if (!res?.ok) {
        onFlash?.(res?.error || "Import failed.", true);
        return;
      }
      onFlash?.(
        res.action === "updated"
          ? `Updated "${res.product?.name}" with ${chosenIds.length} Bulk Epin offer(s).`
          : `Imported "${res.product?.name}" with ${chosenIds.length} Bulk Epin offer(s).`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Import failed.", true);
    } finally {
      setImporting(false);
    }
  };

  const handleResyncSingleProduct = async (product) => {
    setResyncingProdId(product.id);
    try {
      const res = await adminApi.bulkepinSync({
        recalculatePrices: true,
        productId: product.id
      });
      if (!res?.ok) {
        onFlash?.(res?.error || `Could not re-sync "${product.name}".`, true);
        return;
      }
      setLastSyncedAt(new Date().toISOString());
      onFlash?.(
        `Re-synced "${product.name}" (${res.updatedPackages || 0} package(s) updated).`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Re-sync failed.", true);
    } finally {
      setResyncingProdId("");
    }
  };

  const handleToggleProductVisible = async (product) => {
    const currentlyHidden = product.visible === false || product.isHidden === true;
    setTogglingVisId(product.id);
    try {
      await adminApi.updateProduct(product.id, {
        visible: currentlyHidden,
        isHidden: !currentlyHidden
      });
      onFlash?.(
        currentlyHidden
          ? `Shown "${product.name}" on storefront.`
          : `Hidden "${product.name}" from storefront.`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not update visibility.", true);
    } finally {
      setTogglingVisId("");
    }
  };

  const handleSyncAllOrders = async () => {
    setSyncingAllOrders(true);
    try {
      const res = await adminApi.bulkepinSyncAllOrders();
      onFlash?.(
        `Synced Bulk Epin orders: ${res.checked || 0} checked, ${res.updated || 0} updated.`
      );
      await Promise.all([
        loadSentOrders({ silent: true }),
        loadHealthAndBalance({ forceRefresh: true, silent: true })
      ]);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Order sync failed.", true);
    } finally {
      setSyncingAllOrders(false);
    }
  };

  const handleSyncSingleOrder = async (ord) => {
    setSyncingOrderId(ord.id);
    try {
      const res = await adminApi.bulkepinSyncOrder(ord.id);
      onFlash?.(
        res?.updated
          ? `Order ${ord.id} updated.`
          : `Order ${ord.id} checked (no status change).`
      );
      await loadSentOrders({ silent: true });
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not sync order status.", true);
    } finally {
      setSyncingOrderId("");
    }
  };

  const visibleCatalogItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalogItems
      .map((item) => ({
        item,
        compat: evaluateEthiopiaCompatibility(item, kind)
      }))
      .filter(({ item, compat }) => {
        if (ethiopiaOnly && !compat.allowed) return false;
        if (!q) return true;
        return (
          getProductKey(item).toLowerCase().includes(q) ||
          getProductTitle(item).toLowerCase().includes(q) ||
          String(item.region || "").toLowerCase().includes(q) ||
          String(item.platform || "").toLowerCase().includes(q)
        );
      });
  }, [catalogItems, kind, ethiopiaOnly, search]);

  const hiddenByRegionCount = useMemo(() => {
    if (!ethiopiaOnly || directOffersMode) return 0;
    let blocked = 0;
    for (const item of catalogItems) {
      if (!evaluateEthiopiaCompatibility(item, kind).allowed) blocked++;
    }
    return blocked;
  }, [catalogItems, kind, ethiopiaOnly, directOffersMode]);

  const filteredImported = useMemo(() => {
    const q = importedQuery.trim().toLowerCase();
    if (!q) return importedBulkEpinProducts;
    return importedBulkEpinProducts.filter(
      (p) =>
        String(p.name || "").toLowerCase().includes(q) ||
        String(p.id || "").toLowerCase().includes(q) ||
        String(p.bulkepinProductKey || "").toLowerCase().includes(q) ||
        String(p.bulkepinKind || "").toLowerCase().includes(q)
    );
  }, [importedBulkEpinProducts, importedQuery]);

  const filteredSentOrders = useMemo(() => {
    const q = sentQuery.trim().toLowerCase();
    return sentOrders.filter((o) => {
      if (sentFilter !== "all" && o.bulkepinStatus !== sentFilter) return false;
      if (!q) return true;
      return (
        String(o.id || "").toLowerCase().includes(q) ||
        String(o.bulkepinOrderId || "").toLowerCase().includes(q) ||
        String(o.productName || "").toLowerCase().includes(q) ||
        String(o.packageLabel || "").toLowerCase().includes(q) ||
        String(o.recipient || "").toLowerCase().includes(q) ||
        String(o.buyerName || "").toLowerCase().includes(q) ||
        String(o.buyerUsername || "").toLowerCase().includes(q) ||
        String(o.deliveredCode || "").toLowerCase().includes(q)
      );
    });
  }, [sentOrders, sentQuery, sentFilter]);

  const isConnected = pingState.ok || balanceState.ok;
  const anyBusy = catalogLoading || syncingAll || importing || balanceState.loading;
  const effectiveLastSync = lastSyncedAt || importedStats.latestSync;

  return (
    <section className="sup-panel" data-testid="admin-bulkepin-panel">
      {/* Compact Header & Controls Strip */}
      <div className="sup-header">
        <div className="sup-header-meta">
          <div className="sup-status-line">
            {isConnected ? (
              <span className="sup-tag good" data-testid="bulkepin-conn-status">
                Live
              </span>
            ) : (
              <span className="sup-tag warn" data-testid="bulkepin-conn-status">
                {pingState.loading || balanceState.loading
                  ? "Checking…"
                  : balanceState.configured === false
                  ? "Key Required"
                  : "Offline"}
              </span>
            )}
            <span className="sup-meta-item">
              Last Sync <code className="mono">{formatShortWhen(effectiveLastSync)}</code>
            </span>
          </div>
        </div>

        <div className="sup-header-actions">
          <button
            type="button"
            className="btn-small adm-btn-primary"
            disabled={anyBusy || importedStats.total === 0}
            onClick={handleSyncPricesAndStock}
            data-testid="bulkepin-sync-btn"
          >
            <RefreshCw size={12} className={syncingAll ? "spin" : ""} aria-hidden="true" />
            <span>{syncingAll ? "Syncing…" : "Sync Prices & Stock"}</span>
          </button>

          <button
            type="button"
            className="btn-small"
            disabled={anyBusy}
            onClick={handleRefreshAll}
            data-testid="bulkepin-refresh-btn"
          >
            <RefreshCw size={12} className={catalogLoading ? "spin" : ""} aria-hidden="true" />
            <span>Refresh</span>
          </button>

          {onToggleFazerCards && (
            <button
              type="button"
              className={`adm-ks-btn compact ${fazercardsEnabled ? "live" : "hidden-on"}`}
              disabled={savingFazerCardsToggle || fazercardsEnvLocked}
              onClick={onToggleFazerCards}
              data-testid="bulkepin-fazercards-toggle"
              title={
                fazercardsEnvLocked
                  ? "Locked OFF by FAZERCARDS_ENABLED=false"
                  : "Toggle FazerCards supplier on or off"
              }
            >
              <span
                className={`adm-ks-dot ${fazercardsEnabled ? "on" : "off"}`}
                aria-hidden="true"
              />
              <span>
                {fazercardsEnvLocked
                  ? "FazerCards OFF (ENV)"
                  : fazercardsEnabled
                  ? "FazerCards ON"
                  : "FazerCards OFF"}
              </span>
            </button>
          )}
        </div>
      </div>

      {!balanceState.loading && !isConnected && (balanceState.error || pingState.error) && (
        <div className="sup-notice warn" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            <strong>Connection notice:</strong> {balanceState.error || pingState.error}
          </span>
        </div>
      )}

      {/* Flat 6-Column Horizontal Stat Strip */}
      <div className="sup-stat-strip" aria-label="Bulk Epin metrics">
        <div className="sup-stat-cell" data-testid="bulkepin-balance-kpi">
          <div className="sup-stat-head">
            <span className="sup-stat-label">USD Balance</span>
            <button
              type="button"
              className="sup-stat-refresh"
              title="Refresh Bulk Epin USD balance"
              aria-label="Refresh Bulk Epin USD balance"
              disabled={balanceState.loading}
              onClick={() => loadHealthAndBalance({ forceRefresh: true, silent: false })}
            >
              <RefreshCw size={11} className={balanceState.loading ? "spin" : ""} />
            </button>
          </div>
          <b className="sup-stat-val">
            {balanceState.ok && balanceState.balanceUsd !== null
              ? `$${Number(balanceState.balanceUsd).toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4
                })} ${balanceState.currency}`
              : "–"}
          </b>
        </div>

        <div className="sup-stat-cell" data-testid="be-kpi-spent">
          <span className="sup-stat-label">Total Spent</span>
          <b className="sup-stat-val">
            {balanceState.ok
              ? `$${Number(balanceState.totalSpentUsd || 0).toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4
                })} USD`
              : "–"}
          </b>
        </div>

        <div
          className="sup-stat-cell clickable"
          data-testid="be-kpi-imported"
          onClick={() => setSubTab("imported")}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") setSubTab("imported");
          }}
        >
          <span className="sup-stat-label">Imported Items</span>
          <b className="sup-stat-val">{importedStats.total}</b>
          <span className="sup-stat-sub">
            {importedStats.visible} visible · {importedStats.hidden} hidden
          </span>
        </div>

        <div className="sup-stat-cell" data-testid="be-kpi-stock">
          <span className="sup-stat-label">In Stock / OOS</span>
          <b className="sup-stat-val">
            {importedStats.inStock} / {importedStats.outOfStock}
          </b>
        </div>

        <div className="sup-stat-cell" data-testid="be-kpi-sales">
          <span className="sup-stat-label">Sales (ETB)</span>
          <b className="sup-stat-val">
            {Number(salesAnalytics?.salesVolumeEtb || 0).toLocaleString("en-US")} ETB
          </b>
        </div>

        <div
          className="sup-stat-cell clickable"
          data-testid="be-kpi-orders"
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
      <div className="sup-subtabs" role="tablist" aria-label="Bulk Epin workspace views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "catalog"}
          className={`sup-subtab ${subTab === "catalog" ? "on" : ""}`}
          onClick={() => setSubTab("catalog")}
          data-testid="be-subtab-catalog"
        >
          <span>Catalog &amp; Importer</span>
          <span className="sup-count mono">
            {directOffersMode ? offersData?.offers?.length || 0 : visibleCatalogItems.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "imported"}
          className={`sup-subtab ${subTab === "imported" ? "on" : ""}`}
          onClick={() => setSubTab("imported")}
          data-testid="be-subtab-imported"
        >
          <span>Imported Items</span>
          <span className="sup-count mono">{importedStats.total}</span>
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
          data-testid="be-subtab-orders"
        >
          <span>Sent Orders Log</span>
          <span className="sup-count mono">{sentOrders.length}</span>
        </button>
      </div>

      {/* SUB-TAB 1: CATALOG & IMPORTER */}
      {subTab === "catalog" && (
        <>
          {/* Compact Pricing & Webhook Strip */}
          <div className="sup-config-bar" data-testid="bulkepin-markup-bar">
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
                <div className="sup-seg" role="group" aria-label="Bulk Epin markup type">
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

          <div className="adm-card sup-card">
            <div className="sup-toolbar">
              {!directOffersMode && (
                <div className="sup-search">
                  <Search size={13} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="Search games, gift cards, keys, or region…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") loadCatalog(kind, search);
                    }}
                  />
                </div>
              )}

              <select
                className="sup-select"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                aria-label="Bulk Epin product kind"
                data-testid="be-kind-select"
              >
                {BULKEPIN_KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>

              {!directOffersMode && (
                <div
                  className="sup-seg"
                  role="group"
                  aria-label="Region compatibility filter"
                  data-testid="be-region-filter"
                >
                  <button
                    type="button"
                    className={ethiopiaOnly ? "on" : ""}
                    onClick={() => setEthiopiaOnly(true)}
                  >
                    Ethiopia Compatible ({visibleCatalogItems.length})
                  </button>
                  <button
                    type="button"
                    className={!ethiopiaOnly ? "on" : ""}
                    onClick={() => setEthiopiaOnly(false)}
                  >
                    All Regions ({catalogTotal || catalogItems.length})
                  </button>
                </div>
              )}

              <div className="sup-toolbar-actions">
                {!directOffersMode && hiddenByRegionCount > 0 && (
                  <span className="sup-meta-item mono">
                    {hiddenByRegionCount} region-locked hidden
                  </span>
                )}
                {!directOffersMode && (
                  <button
                    type="button"
                    className="btn-small"
                    disabled={catalogLoading}
                    onClick={() => loadCatalog(kind, search)}
                  >
                    <Search size={12} aria-hidden="true" />
                    <span>Search</span>
                  </button>
                )}
              </div>
            </div>

            {catalogError ? (
              <div className="sup-notice warn" role="alert" data-testid="bulkepin-catalog-error">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  <strong>Catalog error:</strong> {catalogError}
                </span>
              </div>
            ) : catalogLoading && !directOffersMode && catalogItems.length === 0 ? (
              <p className="adm-empty">Loading Bulk Epin catalog…</p>
            ) : directOffersMode ? (
              <div className="sup-offers-drawer" data-testid="bulkepin-direct-offers-panel">
                {catalogLoading ? (
                  <p className="adm-empty">Loading {KIND_LABELS[kind] || kind} offers…</p>
                ) : !offersData?.offers?.length ? (
                  <p className="adm-empty">No active offers returned for {kind}.</p>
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

                      {!mapTargetProductId && (
                        <select
                          className="sup-select"
                          value={importCategoryId}
                          onChange={(e) => setImportCategoryId(e.target.value)}
                          aria-label="Storefront category"
                        >
                          {(categoriesList.length > 0
                            ? categoriesList
                            : [
                                { id: "game-topups", name: "Game Top-Ups" },
                                { id: "gift-cards", name: "Gift Cards" },
                                { id: "subscriptions", name: "Subscriptions" }
                              ]
                          ).map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      )}

                      {Array.isArray(offersData.fields) && offersData.fields.length > 0 && (
                        <div className="sup-tags">
                          {offersData.fields.map((f) => (
                            <span
                              key={f.key}
                              className="sup-tag muted mono"
                              title={`${f.label} (${f.type})`}
                            >
                              {f.key}
                              {f.required ? "*" : ""}
                            </span>
                          ))}
                        </div>
                      )}

                      <button
                        type="button"
                        className="btn-small adm-btn-primary"
                        disabled={importing || selectedOfferIds.size === 0}
                        onClick={handleImportSelected}
                        data-testid="bulkepin-direct-import-btn"
                      >
                        <Download size={12} aria-hidden="true" />
                        <span>
                          {importing
                            ? "Importing…"
                            : mapTargetProductId
                            ? `Update (${selectedOfferIds.size})`
                            : `Import (${selectedOfferIds.size})`}
                        </span>
                      </button>
                    </div>

                    <div className="adm-table-wrap">
                      <table className="adm-table sup-table sup-subtable">
                        <thead>
                          <tr>
                            <th style={{ width: 32 }}>
                              <input
                                type="checkbox"
                                aria-label="Select all offers"
                                checked={
                                  offersData.offers.length > 0 &&
                                  selectedOfferIds.size === offersData.offers.length
                                }
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedOfferIds(
                                      new Set(offersData.offers.map((o) => String(o.offer_id)))
                                    );
                                  } else {
                                    setSelectedOfferIds(new Set());
                                  }
                                }}
                              />
                            </th>
                            <th>Offer</th>
                            <th>Offer ID</th>
                            <th className="num">Cost USD</th>
                            <th className="num">Retail ETB</th>
                            <th className="num">Profit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {offersData.offers.map((o) => {
                            const oid = String(o.offer_id);
                            const retailEtb = computePreviewEtb(
                              o.price_usd,
                              numericRate,
                              markupMode,
                              numericMarkup
                            );
                            const costEtb = Math.round(Number(o.price_usd || 0) * numericRate);
                            const profitEtb = retailEtb - costEtb;
                            return (
                              <tr key={oid}>
                                <td>
                                  <input
                                    type="checkbox"
                                    checked={selectedOfferIds.has(oid)}
                                    onChange={() => toggleOfferSelection(oid)}
                                  />
                                </td>
                                <td className="sup-primary-text">{o.name || oid}</td>
                                <td>
                                  <code className="sup-mono-id">{oid}</code>
                                </td>
                                <td className="num mono">
                                  ${Number(o.price_usd || 0).toFixed(4)}
                                </td>
                                <td className="num mono strong">
                                  {retailEtb.toLocaleString("en-US")} ETB
                                </td>
                                <td className="num">
                                  <span
                                    className={`sup-tag ${profitEtb >= 0 ? "good" : "bad"} mono`}
                                  >
                                    {profitEtb >= 0 ? "+" : ""}
                                    {profitEtb.toLocaleString("en-US")} ETB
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
            ) : visibleCatalogItems.length === 0 ? (
              <p className="adm-empty">
                {catalogItems.length > 0 && ethiopiaOnly
                  ? "No Ethiopia-compatible products match your search. Switch to All Regions to view region-locked items."
                  : "No Bulk Epin products found."}
              </p>
            ) : (
              <div className="adm-table-wrap sup-table-scroll" data-testid="bulkepin-catalog-table">
                <table className="adm-table sup-table">
                  <thead>
                    <tr>
                      <th>Key</th>
                      <th>Product</th>
                      <th>Region</th>
                      <th>Status</th>
                      <th className="num">From ETB</th>
                      <th className="r">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCatalogItems.map(({ item, compat }) => {
                      const key = getProductKey(item);
                      const title = getProductTitle(item);
                      const linked = linkedByKey.get(key.toLowerCase());
                      const isExpanded = expandedKey === key;
                      const minPriceEtb = linked?.packages?.length
                        ? Math.min(
                            ...linked.packages
                              .map((p) => Number(p.priceEtb || 0))
                              .filter((n) => n > 0)
                          )
                        : null;

                      return (
                        <Fragment key={`${kind}:${key}`}>
                          <tr className={isExpanded ? "sup-row-selected" : ""}>
                            <td>
                              <code className="sup-mono-id sup-slug-trunc" title={key}>
                                {key}
                              </code>
                            </td>
                            <td>
                              <div className="sup-cell-stack">
                                <span className="sup-primary-text">{title}</span>
                                <span className="sup-sub-text">
                                  {linked
                                    ? `${linked.packages?.length || 0} tiers mapped`
                                    : item.platform || KIND_LABELS[kind] || kind}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div className="sup-tags">
                                {compat.usOnly ? (
                                  <span className="sup-tag warn">US Account Only</span>
                                ) : compat.badge ? (
                                  <span
                                    className={`sup-tag ${compat.allowed ? "muted" : "bad"}`}
                                  >
                                    {compat.badge}
                                  </span>
                                ) : (
                                  <span className="sup-tag muted">Global</span>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="sup-tags">
                                <span className={`sup-tag ${linked ? "good" : "muted"}`}>
                                  {linked ? "Imported" : "Not Imported"}
                                </span>
                                {linked && (
                                  <span
                                    className={`sup-tag ${
                                      linked.visible === false || linked.isHidden === true
                                        ? "muted"
                                        : "good"
                                    }`}
                                  >
                                    {linked.visible === false || linked.isHidden === true
                                      ? "Hidden"
                                      : "Visible"}
                                  </span>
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
                                  onClick={() => handleInspectOffers(item)}
                                  data-testid={`be-offers-${key}`}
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
                              </div>
                            </td>
                          </tr>

                          {/* Expandable Live Offers Drawer */}
                          {isExpanded && (
                            <tr className="sup-detail-row">
                              <td colSpan={6}>
                                <div className="sup-offers-drawer" data-testid="bulkepin-offers-drawer">
                                  {offersLoading ? (
                                    <p className="adm-empty">Loading live offers…</p>
                                  ) : offersError ? (
                                    <div className="sup-detail-err">{offersError}</div>
                                  ) : !offersData?.offers?.length ? (
                                    <p className="adm-empty">No active offers returned.</p>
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

                                        {!mapTargetProductId && (
                                          <select
                                            className="sup-select"
                                            value={importCategoryId}
                                            onChange={(e) => setImportCategoryId(e.target.value)}
                                            aria-label="Storefront category"
                                          >
                                            {(categoriesList.length > 0
                                              ? categoriesList
                                              : [
                                                  { id: "game-topups", name: "Game Top-Ups" },
                                                  { id: "gift-cards", name: "Gift Cards" },
                                                  { id: "subscriptions", name: "Subscriptions" }
                                                ]
                                            ).map((c) => (
                                              <option key={c.id} value={c.id}>
                                                {c.name}
                                              </option>
                                            ))}
                                          </select>
                                        )}

                                        {Array.isArray(offersData.fields) &&
                                          offersData.fields.length > 0 && (
                                            <div className="sup-tags">
                                              {offersData.fields.map((f) => (
                                                <span
                                                  key={f.key}
                                                  className="sup-tag muted mono"
                                                  title={`${f.label} (${f.type})`}
                                                >
                                                  {f.key}
                                                  {f.required ? "*" : ""}
                                                </span>
                                              ))}
                                            </div>
                                          )}

                                        <button
                                          type="button"
                                          className="btn-small adm-btn-primary"
                                          disabled={importing || selectedOfferIds.size === 0}
                                          onClick={handleImportSelected}
                                          data-testid="bulkepin-import-btn"
                                        >
                                          <Download size={12} aria-hidden="true" />
                                          <span>
                                            {importing
                                              ? "Importing…"
                                              : mapTargetProductId
                                              ? `Update (${selectedOfferIds.size})`
                                              : `Import (${selectedOfferIds.size})`}
                                          </span>
                                        </button>
                                      </div>

                                      <div className="adm-table-wrap">
                                        <table className="adm-table sup-table sup-subtable">
                                          <thead>
                                            <tr>
                                              <th style={{ width: 32 }}>
                                                <input
                                                  type="checkbox"
                                                  aria-label="Select all offers"
                                                  checked={
                                                    offersData.offers.length > 0 &&
                                                    selectedOfferIds.size === offersData.offers.length
                                                  }
                                                  onChange={(e) => {
                                                    if (e.target.checked) {
                                                      setSelectedOfferIds(
                                                        new Set(
                                                          offersData.offers.map((o) =>
                                                            String(o.offer_id)
                                                          )
                                                        )
                                                      );
                                                    } else {
                                                      setSelectedOfferIds(new Set());
                                                    }
                                                  }}
                                                />
                                              </th>
                                              <th>Offer</th>
                                              <th>Offer ID</th>
                                              <th className="num">Cost USD</th>
                                              <th className="num">Retail ETB</th>
                                              <th className="num">Profit</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {offersData.offers.map((o) => {
                                              const oid = String(o.offer_id);
                                              const retailEtb = computePreviewEtb(
                                                o.price_usd,
                                                numericRate,
                                                markupMode,
                                                numericMarkup
                                              );
                                              const costEtb = Math.round(
                                                Number(o.price_usd || 0) * numericRate
                                              );
                                              const profitEtb = retailEtb - costEtb;
                                              return (
                                                <tr key={oid}>
                                                  <td>
                                                    <input
                                                      type="checkbox"
                                                      checked={selectedOfferIds.has(oid)}
                                                      onChange={() => toggleOfferSelection(oid)}
                                                    />
                                                  </td>
                                                  <td className="sup-primary-text">
                                                    {o.name || oid}
                                                  </td>
                                                  <td>
                                                    <code className="sup-mono-id">{oid}</code>
                                                  </td>
                                                  <td className="num mono">
                                                    ${Number(o.price_usd || 0).toFixed(4)}
                                                  </td>
                                                  <td className="num mono strong">
                                                    {retailEtb.toLocaleString("en-US")} ETB
                                                  </td>
                                                  <td className="num">
                                                    <span
                                                      className={`sup-tag ${
                                                        profitEtb >= 0 ? "good" : "bad"
                                                      } mono`}
                                                    >
                                                      {profitEtb >= 0 ? "+" : ""}
                                                      {profitEtb.toLocaleString("en-US")} ETB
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

      {/* SUB-TAB 2: IMPORTED ITEMS */}
      {subTab === "imported" && (
        <div className="adm-card sup-card" data-testid="bulkepin-imported-panel">
          <div className="sup-toolbar">
            <div className="sup-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                placeholder="Filter imported Bulk Epin products…"
                value={importedQuery}
                onChange={(e) => setImportedQuery(e.target.value)}
              />
            </div>
            <div className="sup-toolbar-actions">
              <button
                type="button"
                className="btn-small adm-btn-primary"
                disabled={syncingAll || importedStats.total === 0}
                onClick={handleSyncPricesAndStock}
              >
                <RefreshCw size={12} className={syncingAll ? "spin" : ""} aria-hidden="true" />
                <span>{syncingAll ? "Syncing…" : "Re-sync All"}</span>
              </button>
            </div>
          </div>

          {filteredImported.length === 0 ? (
            <p className="adm-empty">
              {importedBulkEpinProducts.length === 0
                ? "No BirrDrop products mapped to Bulk Epin yet."
                : "No imported items match your filter."}
            </p>
          ) : (
            <div className="adm-table-wrap" data-testid="bulkepin-imported-table">
              <table className="adm-table sup-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Kind / Key</th>
                    <th className="num">Cost USD</th>
                    <th className="num">Price ETB</th>
                    <th>Stock</th>
                    <th>Visibility</th>
                    <th>Last Sync</th>
                    <th className="r">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredImported.map((prod) => {
                    const pkgs = Array.isArray(prod.packages) ? prod.packages : [];
                    const usdPrices = pkgs
                      .map((pk) => Number(pk.wholesaleUsd ?? pk.baseCostUsd ?? 0))
                      .filter((n) => n > 0);
                    const etbPrices = pkgs
                      .map((pk) => Number(pk.priceEtb || 0))
                      .filter((n) => n > 0);
                    const minUsd = usdPrices.length ? Math.min(...usdPrices) : null;
                    const maxUsd = usdPrices.length ? Math.max(...usdPrices) : null;
                    const minEtb = etbPrices.length ? Math.min(...etbPrices) : null;
                    const maxEtb = etbPrices.length ? Math.max(...etbPrices) : null;
                    const isOos = (prod.stock ?? 0) <= 0 || prod.supplierInStock === false;
                    const isHidden = prod.visible === false || prod.isHidden === true;
                    const pKind = prod.bulkepinKind || "topups";
                    const pKey = prod.bulkepinProductKey || prod.bulkepinCategoryId || "–";

                    return (
                      <tr key={prod.id}>
                        <td>
                          <div className="sup-cell-stack">
                            <span className="sup-primary-text">{prod.name}</span>
                            <span className="sup-sub-text">
                              {pkgs.length} package{pkgs.length === 1 ? "" : "s"}
                              {Array.isArray(prod.requiredFields) && prod.requiredFields.length > 0
                                ? ` · ${prod.requiredFields.map((f) => f.key).join(", ")}`
                                : ""}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="sup-cell-stack">
                            <span className="sup-tag muted">{KIND_LABELS[pKind] || pKind}</span>
                            <code className="sup-sub-mono">{pKey}</code>
                          </div>
                        </td>
                        <td className="num mono">
                          {minUsd !== null
                            ? minUsd === maxUsd
                              ? `$${minUsd.toFixed(4)}`
                              : `$${minUsd.toFixed(2)}–$${maxUsd.toFixed(2)}`
                            : "–"}
                        </td>
                        <td className="num mono">
                          {minEtb !== null
                            ? minEtb === maxEtb
                              ? `${minEtb.toLocaleString("en-US")} ETB`
                              : `${minEtb.toLocaleString("en-US")}–${maxEtb.toLocaleString("en-US")} ETB`
                            : "–"}
                        </td>
                        <td>
                          <span className={`sup-tag ${isOos ? "bad" : "good"} mono`}>
                            {isOos ? "Out of Stock" : `In Stock · ${prod.stock ?? pkgs.length}`}
                          </span>
                        </td>
                        <td>
                          <span className={`sup-tag ${isHidden ? "muted" : "good"}`}>
                            {isHidden ? "Hidden" : "Visible"}
                          </span>
                        </td>
                        <td className="sup-when mono">
                          {formatShortWhen(prod.bulkepinLastSyncedAt || prod.supplierLastSyncedAt)}
                        </td>
                        <td className="r">
                          <div className="sup-row-actions">
                            <button
                              type="button"
                              className="btn-small"
                              disabled={togglingVisId === prod.id}
                              onClick={() => handleToggleProductVisible(prod)}
                              data-testid={`be-toggle-vis-${prod.id}`}
                            >
                              {isHidden ? (
                                <Eye size={12} aria-hidden="true" />
                              ) : (
                                <EyeOff size={12} aria-hidden="true" />
                              )}
                              <span>{isHidden ? "Show" : "Hide"}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-small"
                              disabled={resyncingProdId === prod.id || syncingAll}
                              onClick={() => handleResyncSingleProduct(prod)}
                              data-testid={`be-resync-${prod.id}`}
                            >
                              <RefreshCw
                                size={12}
                                className={resyncingProdId === prod.id ? "spin" : ""}
                                aria-hidden="true"
                              />
                              <span>{resyncingProdId === prod.id ? "Syncing…" : "Re-sync"}</span>
                            </button>
                            {onEditLinkedProduct && (
                              <button
                                type="button"
                                className="btn-small"
                                onClick={() => onEditLinkedProduct(prod)}
                              >
                                <Edit3 size={12} aria-hidden="true" />
                                <span>Edit</span>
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
      )}

      {/* SUB-TAB 3: SENT ORDERS LOG */}
      {subTab === "orders" && (
        <div className="adm-card sup-card" data-testid="bulkepin-sent-orders-panel">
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
              <span className="sup-stat-label">Delivered</span>
              <b className="sup-stat-val">{salesAnalytics?.counts?.completed || 0}</b>
            </div>
            <div className="sup-stat-cell">
              <span className="sup-stat-label">Processing</span>
              <b className="sup-stat-val">
                {(salesAnalytics?.counts?.processing || 0) + (salesAnalytics?.counts?.pending || 0)}
              </b>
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
                placeholder="Search BirrDrop ID, Bulk Epin ID, recipient, item, or code…"
                value={sentQuery}
                onChange={(e) => setSentQuery(e.target.value)}
              />
            </div>

            <select
              className="sup-select"
              value={sentFilter}
              onChange={(e) => setSentFilter(e.target.value)}
              aria-label="Bulk Epin order status filter"
            >
              <option value="all">All statuses ({sentOrders.length})</option>
              <option value="completed">
                Delivered ({sentOrders.filter((o) => o.bulkepinStatus === "completed").length})
              </option>
              <option value="processing">
                Processing ({sentOrders.filter((o) => o.bulkepinStatus === "processing").length})
              </option>
              <option value="pending">
                Pending ({sentOrders.filter((o) => o.bulkepinStatus === "pending").length})
              </option>
              <option value="refunded">
                Refunded ({sentOrders.filter((o) => o.bulkepinStatus === "refunded").length})
              </option>
              <option value="failed">
                Failed ({sentOrders.filter((o) => o.bulkepinStatus === "failed").length})
              </option>
            </select>

            <div className="sup-toolbar-actions">
              <button
                type="button"
                className="btn-small adm-btn-primary"
                disabled={syncingAllOrders || loadingOrders || sentOrders.length === 0}
                onClick={handleSyncAllOrders}
                data-testid="be-sync-all-orders-btn"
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
            <p className="adm-empty">Loading Bulk Epin orders…</p>
          ) : filteredSentOrders.length === 0 ? (
            <p className="adm-empty">
              {sentOrders.length === 0
                ? "No orders have been dispatched to Bulk Epin yet."
                : "No Bulk Epin orders match your filter."}
            </p>
          ) : (
            <div className="adm-table-wrap" data-testid="bulkepin-sent-orders-table">
              <table className="adm-table sup-table">
                <thead>
                  <tr>
                    <th>Order / Bulk Epin ID</th>
                    <th>Item / Offer</th>
                    <th>Recipient</th>
                    <th className="num">Cost USD</th>
                    <th className="num">Paid ETB</th>
                    <th>Status</th>
                    <th>When</th>
                    <th className="r">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSentOrders.map((ord) => {
                    const meta = ORDER_STATUS_META[ord.bulkepinStatus] || {
                      label: ord.birrDropStatus || "Processing",
                      tone: "info"
                    };
                    const hasDetail = Boolean(ord.deliveredCode || ord.error);
                    return (
                      <Fragment key={ord.id}>
                        <tr>
                          <td>
                            <div className="sup-cell-stack">
                              <code className="sup-mono-id">{ord.id}</code>
                              <span className="sup-sub-mono">
                                {ord.bulkepinOrderId
                                  ? `BE · ${ord.bulkepinOrderId}`
                                  : "Pending dispatch"}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className="sup-primary-text">{ord.productName}</span>
                              <span className="sup-sub-text">
                                {ord.packageLabel}
                                {ord.bulkepinOfferId ? ` · ${ord.bulkepinOfferId}` : ""}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="sup-cell-stack">
                              <span className="sup-sub-mono">{ord.recipient || "–"}</span>
                              <span className="sup-sub-text">
                                {ord.buyerName}
                                {ord.buyerUsername ? ` (@${ord.buyerUsername})` : ""}
                              </span>
                            </div>
                          </td>
                          <td className="num mono">
                            {ord.costUsd !== null ? `$${Number(ord.costUsd).toFixed(4)}` : "–"}
                          </td>
                          <td className="num mono">
                            {Number(ord.priceEtb || 0).toLocaleString("en-US")} ETB
                          </td>
                          <td>
                            <span className={`sup-tag ${meta.tone}`}>{meta.label}</span>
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
                                  {copiedCredId === ord.id ? (
                                    <Check size={12} />
                                  ) : (
                                    <Copy size={12} />
                                  )}
                                  <span>{copiedCredId === ord.id ? "Copied" : "Code"}</span>
                                </button>
                              )}
                              {ord.bulkepinOrderId && (
                                <button
                                  type="button"
                                  className="btn-small"
                                  disabled={syncingOrderId === ord.id || syncingAllOrders}
                                  onClick={() => handleSyncSingleOrder(ord)}
                                  data-testid={`be-sync-order-${ord.id}`}
                                >
                                  <RefreshCw
                                    size={12}
                                    className={syncingOrderId === ord.id ? "spin" : ""}
                                  />
                                  <span>
                                    {syncingOrderId === ord.id ? "Syncing…" : "Sync Status"}
                                  </span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {hasDetail && (
                          <tr className="sup-detail-row">
                            <td colSpan={8}>
                              <div className="sup-detail-stack">
                                {ord.deliveredCode && (
                                  <div className="sup-detail-line">
                                    <span className="sup-detail-k">Delivered</span>
                                    <code className="sup-cred-code">{ord.deliveredCode}</code>
                                  </div>
                                )}
                                {ord.error && (
                                  <div className="sup-detail-err">
                                    Bulk Epin error: {ord.error}
                                  </div>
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
      )}
    </section>
  );
}
