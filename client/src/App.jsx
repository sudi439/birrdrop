import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./components/Header.jsx";
import Hero from "./components/Hero.jsx";
import QuickFilterPills from "./components/QuickFilterPills.jsx";
import PackageShelf from "./components/PackageShelf.jsx";
import ProductDetailPage from "./components/ProductDetailPage.jsx";
import BottomNav from "./components/BottomNav.jsx";
import WalletTab from "./components/WalletTab.jsx";
import AccountTab from "./components/AccountTab.jsx";
import OrderHistory from "./components/OrderHistory.jsx";
import {
  authTelegram,
  cancelGeminiOrder,
  createDeposit,
  createOrder,
  fetchCheapToolsCatalog,
  fetchCheapToolsOrderStatus,
  fetchDeposits,
  fetchGeminiAvailability,
  fetchOrders,
  fetchProducts,
  setTelegramInitData,
  submitGeminiOrder,
  syncGeminiOrders
} from "./utils/api.js";
import { useTelegram } from "./context/TelegramContext.jsx";
import {
  buildFilterShelfItems,
  buildGroupedRows,
  buildShelves,
  DEFAULT_STOREFRONT_FILTERS,
  matchStorefrontFilterProducts,
  STORE_CATEGORIES
} from "./utils/brand.js";
import { applyAppTheme } from "./utils/telegram.js";

const DEFAULT_CATEGORIES = STORE_CATEGORIES;

export default function App() {
  const telegram = useTelegram();
  const [tgUser, setTgUser] = useState(() => telegram.user);
  const [walletBalance, setWalletBalance] = useState(0);
  const [activeTab, setActiveTab] = useState("store");

  const [activeCategory, setActiveCategory] = useState("All");
  const [storeCategories, setStoreCategories] = useState(DEFAULT_CATEGORIES);
  const [categoryRecords, setCategoryRecords] = useState([]);
  const [storefrontFilters, setStorefrontFilters] = useState(DEFAULT_STOREFRONT_FILTERS);
  const [activeFilterId, setActiveFilterId] = useState(null);
  const [expandedShelf, setExpandedShelf] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return window.localStorage.getItem("birrdrop_theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [allProducts, setAllProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [selectedProduct, setSelectedProduct] = useState(null);
  const [selectedPackageId, setSelectedPackageId] = useState(null);
  const [focusReviews, setFocusReviews] = useState(false);

  const [orders, setOrders] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [cancellingOrderId, setCancellingOrderId] = useState(null);
  const [refreshingSupplierOrderId, setRefreshingSupplierOrderId] = useState(null);
  const [submittingDeposit, setSubmittingDeposit] = useState(false);
  const [refreshingAccount, setRefreshingAccount] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const syncSeqRef = useRef(0);
  const catalogRef = useRef(null);

  const [toast, setToast] = useState(null);

  const showToast = (message, isError = false) => {
    setToast({ message, isError });
    window.clearTimeout(window.__birrDropToastTimer);
    window.__birrDropToastTimer = window.setTimeout(() => setToast(null), 3200);
  };

  // Pull balance, orders and deposits for the authenticated Telegram user.
  const syncAccount = useCallback(
    async ({ manual = false } = {}) => {
      const seq = ++syncSeqRef.current;
      if (manual) setRefreshingAccount(true);
      setTelegramInitData(telegram.initData);

      try {
        const authRes = await authTelegram({
          initData: telegram.initData,
          user: telegram.user
        });
        if (seq !== syncSeqRef.current) return;

        const userObj = {
          id: String(authRes.user.telegramId),
          first_name: authRes.user.firstName,
          last_name: authRes.user.lastName || "",
          username: authRes.user.username || "",
          photo_url: telegram.user?.photo_url || null
        };
        setTgUser(userObj);
        setWalletBalance(authRes.user.walletBalance || 0);

        if (Array.isArray(authRes.orders) && Array.isArray(authRes.deposits)) {
          setOrders(authRes.orders);
          setDeposits(authRes.deposits);
        } else {
          const [ordersRes, depositsRes] = await Promise.all([
            fetchOrders(userObj.id),
            fetchDeposits(userObj.id)
          ]);
          if (seq !== syncSeqRef.current) return;
          setOrders(ordersRes.orders || []);
          setDeposits(depositsRes.deposits || []);
        }
        setLastSyncedAt(new Date());
      } finally {
        if (manual) setRefreshingAccount(false);
      }
    },
    [telegram]
  );

  const hasActiveOrders = orders.some(
    (o) =>
      o.status === "pending_approval" ||
      o.status === "approved_failed" ||
      o.status === "Pending Fulfillment" ||
      o.status === "Processing" ||
      o.status === "Manual Review"
  );
  const hasActiveGeminiOrders = orders.some(
    (o) =>
      o.gemini &&
      [
        "submitting",
        "submission_outcome_unknown",
        "rate_limited",
        "pending",
        "queued",
        "processing",
        "running"
      ].includes(String(o.gemini.status || "").toLowerCase())
  );
  const hasPendingDeposits = deposits.some(
    (d) => d.status === "pending" || d.status === "pending_review"
  );

  // Dedicated 12-second batch status sync for active Gemini 3M reseller orders.
  useEffect(() => {
    if (!hasActiveGeminiOrders || !tgUser?.id) return undefined;
    let cancelled = false;
    let timerId = null;

    const runSync = async () => {
      if (cancelled) return;
      let nextMs = 12000;
      if (document.visibilityState === "visible") {
        try {
          const res = await syncGeminiOrders({
            telegramId: String(tgUser.id),
            user: tgUser
          });
          if (!cancelled) {
            if (Array.isArray(res.orders)) setOrders(res.orders);
            if (typeof res.walletBalance === "number") setWalletBalance(res.walletBalance);
            setLastSyncedAt(new Date());
            if (res.retryAfter && Number(res.retryAfter) > 0) {
              nextMs = Math.max(12000, Number(res.retryAfter) * 1000);
            }
          }
        } catch {
          // Keep polling quietly on transient errors
        }
      }
      if (!cancelled) {
        timerId = window.setTimeout(runSync, nextMs);
      }
    };

    timerId = window.setTimeout(runSync, 12000);
    return () => {
      cancelled = true;
      if (timerId) window.clearTimeout(timerId);
    };
  }, [hasActiveGeminiOrders, tgUser]);

  useEffect(() => {
    let cancelled = false;
    setTelegramInitData(telegram.initData);

    async function bootstrap() {
      try {
        await syncAccount();
      } catch (err) {
        if (!cancelled) showToast(err.message, true);
      }
    }

    bootstrap();

    return () => {
      cancelled = true;
    };
  }, [syncAccount, telegram.initData]);

  useEffect(() => {
    const fastSync = hasActiveOrders || hasPendingDeposits;
    const intervalMs = fastSync ? 15000 : 60000;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") syncAccount().catch(() => {});
    }, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") syncAccount().catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [syncAccount, activeTab, hasActiveOrders, hasPendingDeposits]);

  useEffect(() => {
    let cancelled = false;

    async function loadCatalog() {
      setLoadingProducts(true);
      try {
        const [data, geminiAvail, cheaptoolsCat] = await Promise.all([
          fetchProducts("All", ""),
          fetchGeminiAvailability().catch(() => null),
          fetchCheapToolsCatalog().catch(() => null)
        ]);
        if (cancelled) return;
        const ctMap = new Map();
        if (cheaptoolsCat?.ok && Array.isArray(cheaptoolsCat.products)) {
          for (const item of cheaptoolsCat.products) {
            ctMap.set(Number(item.variant_id), item);
          }
        }
        const hydrated = (data.products || []).map((p) => {
          if ((p.productType === "gemini-3m" || p.id === "gemini-pro-3m") && geminiAvail) {
            const liveUses = geminiAvail.available
              ? Number(geminiAvail.remaining_uses ?? geminiAvail.remainingUses ?? 0)
              : 0;
            return { ...p, stock: liveUses };
          }
          const ctVarId = Number(p.cheaptoolsVariantId);
          if (Number.isFinite(ctVarId) && ctVarId > 0 && cheaptoolsCat?.ok) {
            const supplierItem = ctMap.get(ctVarId);
            if (
              !supplierItem ||
              supplierItem.in_stock === false ||
              Number(supplierItem.available_count || 0) <= 0
            ) {
              return { ...p, stock: 0, supplierInStock: false, badge: "Out of Stock" };
            }
            const nextBadge =
              String(p.badge || "").toLowerCase() === "out of stock"
                ? supplierItem.has_warranty && supplierItem.warranty_duration_days > 0
                  ? `${supplierItem.warranty_duration_days}d Warranty`
                  : "Instant"
                : p.badge;
            return {
              ...p,
              stock: Number(supplierItem.available_count),
              supplierInStock: true,
              badge: nextBadge
            };
          }
          return p;
        });
        if (Array.isArray(data.categories) && data.categories.length > 0) {
          setStoreCategories(data.categories);
          setActiveCategory((prev) => (data.categories.includes(prev) ? prev : "All"));
        }
        if (Array.isArray(data.categoryRecords)) {
          setCategoryRecords(data.categoryRecords);
        }
        if (Array.isArray(data.storefrontFilters)) {
          const visibleLive = data.storefrontFilters.filter((f) => f && f.visible !== false);
          setStorefrontFilters(visibleLive);
          setActiveFilterId((prev) =>
            prev && visibleLive.some((f) => f.id === prev) ? prev : null
          );
        } else {
          setStorefrontFilters(DEFAULT_STOREFRONT_FILTERS);
        }
        setAllProducts(hydrated);
      } catch (err) {
        if (!cancelled) showToast(err.message, true);
      } finally {
        if (!cancelled) setLoadingProducts(false);
      }
    }

    loadCatalog();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmitDeposit = async ({ amount, method, referenceId, cbeAccountSuffix, receiptImage }) => {
    setSubmittingDeposit(true);
    try {
      const res = await createDeposit({
        telegramId: String(tgUser.id),
        user: tgUser,
        amount,
        method,
        referenceId,
        cbeAccountSuffix,
        receiptImage
      });
      syncSeqRef.current++;
      setDeposits((prev) => [res.deposit, ...prev]);
      if (typeof res.walletBalance === "number") {
        setWalletBalance(res.walletBalance);
      }
      setLastSyncedAt(new Date());
      const vState = res.verification?.state;
      if (vState === "phase1_passed") {
        showToast("Receipt verified (Phase 1 passed) — awaiting manual approval.");
      } else if (vState === "failed") {
        showToast(res.verification?.message || "Verification failed.");
      } else {
        showToast("Deposit submitted — awaiting manual review.");
      }
      return res;
    } finally {
      setSubmittingDeposit(false);
    }
  };

  const handleBuyPackage = async ({ productId, packageId, targetAccount, verifiedNickname }) => {
    setSubmittingOrder(true);
    try {
      const res = await createOrder({
        telegramId: String(tgUser.id),
        user: tgUser,
        productId,
        packageId,
        targetAccount,
        verifiedNickname
      });
      syncSeqRef.current++;
      setWalletBalance(res.walletBalance);
      setOrders((prev) => [res.order, ...prev]);
      setLastSyncedAt(new Date());
      if (typeof res.productStock === "number") {
        const updateStock = (list) =>
          list.map((p) => {
            if (p.id !== productId) return p;
            const nextPkgs = Array.isArray(p.packages)
              ? p.packages.map((pkg) => {
                  if (String(pkg.id) !== String(packageId)) return pkg;
                  if (typeof pkg.stock === "number") {
                    const nextPkgStock = Math.max(0, pkg.stock - 1);
                    return { ...pkg, stock: nextPkgStock, inStock: nextPkgStock > 0 };
                  }
                  return pkg;
                })
              : p.packages;
            return {
              ...p,
              stock: res.productStock,
              availableStock: res.productStock,
              inStock: res.productStock > 0,
              packages: nextPkgs
            };
          });
        setAllProducts(updateStock);
      }
      setSelectedProduct(null);
      setSelectedPackageId(null);
      setActiveTab("orders");
      showToast(
        res.refunded || res.order.status === "Refunded"
          ? `Automated delivery failed — ${res.order.priceEtb.toLocaleString()} ETB refunded to your wallet.`
          : res.order.status === "pending_approval"
          ? "Order received! Awaiting admin approval — track live progress in Orders."
          : res.order.voucherCode
          ? `Delivered! Code: ${res.order.voucherCode}`
          : res.order.status === "Manual Review" || res.order.status === "approved_failed"
          ? "Payment confirmed! Our team is completing your delivery shortly."
          : res.order.fazercards?.orderId && res.order.status === "Processing"
          ? "Top-up sent! Your Orders tab will update automatically once delivered."
          : res.order.cheaptools?.orderId
          ? "Order processing! Tap Refresh Status in Orders to check your credential."
          : "Order placed! Track live progress in the Orders tab.",
        Boolean(res.refunded || res.order.status === "Refunded")
      );
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleBuyGeminiOrder = async (payload) => {
    setSubmittingOrder(true);
    try {
      const res = await submitGeminiOrder({
        telegramId: String(tgUser.id),
        user: tgUser,
        ...payload
      });
      syncSeqRef.current++;
      if (typeof res.walletBalance === "number") setWalletBalance(res.walletBalance);
      if (res.order) setOrders((prev) => [res.order, ...prev]);
      setLastSyncedAt(new Date());
      if (typeof res.productStock === "number") {
        const updateStock = (list) =>
          list.map((p) =>
            p.id === payload.productId
              ? {
                  ...p,
                  stock: res.productStock,
                  availableStock: res.productStock,
                  inStock: res.productStock > 0
                }
              : p
          );
        setAllProducts(updateStock);
      }
      setSelectedProduct(null);
      setSelectedPackageId(null);
      setActiveTab("orders");
      showToast(
        res.order?.gemini?.status === "submission_outcome_unknown"
          ? "Order placed! Confirming with activation server automatically."
          : "Gemini Pro activation queued! Track live queue & ETA in Orders."
      );
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleCancelGeminiOrder = async (orderId) => {
    setCancellingOrderId(orderId);
    try {
      const res = await cancelGeminiOrder({
        orderId,
        telegramId: String(tgUser.id),
        user: tgUser
      });
      syncSeqRef.current++;
      if (res.order) {
        setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
      }
      if (typeof res.walletBalance === "number") {
        setWalletBalance(res.walletBalance);
      }
      setLastSyncedAt(new Date());
      showToast("Order cancelled and full payment refunded to your wallet.");
    } catch (err) {
      showToast(err.message, true);
      syncAccount().catch(() => {});
    } finally {
      setCancellingOrderId(null);
    }
  };

  const handleRefreshCheapToolsOrder = async (order) => {
    const ctId = order?.cheaptools?.orderId;
    if (!ctId) return;
    setRefreshingSupplierOrderId(order.id);
    try {
      const res = await fetchCheapToolsOrderStatus(ctId, order.id);
      if (res.birrDropOrder) {
        setOrders((prev) =>
          prev.map((o) => (o.id === order.id ? res.birrDropOrder : o))
        );
        setLastSyncedAt(new Date());
        if (res.birrDropOrder.status === "Delivered") {
          showToast(
            res.birrDropOrder.voucherCode
              ? "Delivered! Tap Copy to grab your credential."
              : "Order delivered!"
          );
        } else {
          showToast("Still preparing your code — check again in a few seconds.");
        }
      } else {
        await syncAccount();
        showToast("Checked latest CheapTools order status.");
      }
    } catch (err) {
      showToast(err.message || "Could not check CheapTools order status.", true);
    } finally {
      setRefreshingSupplierOrderId(null);
    }
  };

  const handleManualOrdersRefresh = async () => {
    if (hasActiveGeminiOrders && tgUser?.id) {
      setRefreshingAccount(true);
      try {
        const res = await syncGeminiOrders({ telegramId: String(tgUser.id), user: tgUser });
        if (Array.isArray(res.orders)) setOrders(res.orders);
        if (typeof res.walletBalance === "number") setWalletBalance(res.walletBalance);
        setLastSyncedAt(new Date());
      } catch {
        // Fall back to regular account sync
      } finally {
        setRefreshingAccount(false);
      }
    }
    await syncAccount({ manual: true });
  };

  const openProduct = (product, packageId = null, shouldFocusReviews = false) => {
    setSelectedProduct(product);
    setSelectedPackageId(packageId);
    setFocusReviews(Boolean(shouldFocusReviews));
    window.scrollTo({ top: 0 });
  };

  const closeProduct = () => {
    setSelectedProduct(null);
    setSelectedPackageId(null);
    setFocusReviews(false);
  };

  const scrollToCatalog = () => {
    window.requestAnimationFrame(() => {
      catalogRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handleSelectAll = () => {
    setActiveFilterId(null);
    setActiveCategory("All");
    setExpandedShelf(null);
  };

  const handleBackFromExpanded = () => {
    setExpandedShelf(null);
    setActiveCategory("All");
    scrollToCatalog();
  };

  const handleSelectFilter = (filter) => {
    const wasExpanded = Boolean(expandedShelf);
    setExpandedShelf(null);
    setActiveCategory("All");
    if (!filter) {
      setActiveFilterId(null);
      return;
    }
    setActiveFilterId((prev) => (prev === filter.id && !wasExpanded ? null : filter.id));
  };

  const filteredBySearch = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allProducts;
    return allProducts.filter(
      (p) =>
        String(p.name || "").toLowerCase().includes(q) ||
        String(p.category || "").toLowerCase().includes(q) ||
        (p.packages || []).some((pkg) => String(pkg.label || "").toLowerCase().includes(q))
    );
  }, [allProducts, searchQuery]);

  // Placement controls whether an entry sits in the top bar beside "All" or down as a homepage shelf.
  const isHomeShelfFilter = (f) =>
    Boolean(f && (f.placement ? f.placement === "home_shelf" : f.type !== "category"));

  const topBarFilters = useMemo(
    () => storefrontFilters.filter((f) => f && f.visible !== false && !isHomeShelfFilter(f)),
    [storefrontFilters]
  );

  const homeShelfFilterDefs = useMemo(
    () => storefrontFilters.filter((f) => f && f.visible !== false && isHomeShelfFilter(f)),
    [storefrontFilters]
  );

  const handleHeroPick = (category) => {
    setSearchQuery("");
    const targetLower = String(category || "").toLowerCase();
    const matchingPill = topBarFilters.find((f) => {
      const catName = String(f.config?.categoryName || "").toLowerCase();
      const label = String(f.label || "").toLowerCase();
      return (
        catName === targetLower ||
        label === targetLower ||
        (targetLower === "subscriptions" && (catName === "subscriptions" || label.includes("subscription")))
      );
    });
    if (matchingPill) {
      setActiveCategory("All");
      setActiveFilterId(matchingPill.id);
      setExpandedShelf(null);
      scrollToCatalog();
      return;
    }
    setActiveFilterId(null);
    setActiveCategory("All");
    setExpandedShelf({
      kind: "home_category",
      category,
      title: category === "Subscriptions" ? "AI & Subscriptions" : category
    });
    scrollToCatalog();
  };

  const homeShelfCollections = useMemo(
    () =>
      homeShelfFilterDefs
        .map((filter) => ({
          filter,
          items: buildFilterShelfItems(allProducts, filter, categoryRecords, { compact: true })
        }))
        .filter((entry) => entry.items.length > 0),
    [allProducts, homeShelfFilterDefs, categoryRecords]
  );

  const activeFilter = useMemo(
    () => storefrontFilters.find((f) => f.id === activeFilterId) || null,
    [storefrontFilters, activeFilterId]
  );

  // Deduplicate grouped category rows to 1 representative card per product so
  // expanded category grids show every matching product cleanly without repeating packages.
  const flattenRowsToProductCards = (rows) => {
    if (!Array.isArray(rows) || !rows.length) return [];
    const seenProd = new Set();
    const out = [];
    for (const row of rows) {
      for (const item of row.items || []) {
        const prod = item?.product;
        if (!prod || seenProd.has(prod.id)) continue;
        seenProd.add(prod.id);
        const preferredPkg =
          prod.packages?.find((k) => k.popular && k.active !== false) ||
          prod.packages?.find((k) => k.active !== false) ||
          item.pkg;
        out.push({ product: prod, pkg: preferredPkg || item.pkg });
      }
    }
    return out;
  };

  // Grouped horizontal shelves for an active top filter pill (same shelf + "See all" layout as All)
  const activeFilterShelves = useMemo(() => {
    if (!activeFilter) return [];
    const pillProducts = matchStorefrontFilterProducts(allProducts, activeFilter, categoryRecords);
    if (!pillProducts.length) return [];

    const result = [];
    const usedTitles = new Set();

    // 1. Matching homepage highlight shelves scoped to this pill (e.g., Popular, Under 600 ETB, New Items)
    for (const hf of homeShelfFilterDefs) {
      if (hf.id === activeFilter.id) continue;
      if (String(hf.label || "").toLowerCase() === String(activeFilter.label || "").toLowerCase()) {
        continue;
      }
      const previewItems = buildFilterShelfItems(pillProducts, hf, categoryRecords, {
        compact: true
      });
      if (!previewItems.length) continue;
      const fullItems = buildFilterShelfItems(pillProducts, hf, categoryRecords, {
        compact: false
      });
      const titleKey = String(hf.label || "").toLowerCase();
      usedTitles.add(titleKey);
      result.push({
        key: `pill-hf-${hf.id}`,
        title: hf.label,
        previewItems,
        fullItems: fullItems.length ? fullItems : previewItems
      });
    }

    // 2. Brand / sub-group horizontal shelves (e.g., Gemini, ChatGPT, Netflix / PUBG, Free Fire)
    const groupScope =
      activeFilter.type === "category"
        ? activeFilter.config?.categoryName || activeFilter.label
        : "All";
    const rows = buildGroupedRows(pillProducts, groupScope);
    for (const row of rows) {
      if (!row.items?.length) continue;
      const titleKey = String(row.title || "").toLowerCase();
      if (usedTitles.has(titleKey)) continue;
      usedTitles.add(titleKey);
      result.push({
        key: `pill-row-${row.key}`,
        title: row.title,
        previewItems: row.items.slice(0, 12),
        fullItems: row.items
      });
    }

    return result;
  }, [allProducts, activeFilter, categoryRecords, homeShelfFilterDefs]);

  // Resolve the active expanded vertical grid when "See all" is tapped on any shelf
  const expandedGridData = useMemo(() => {
    if (!expandedShelf) return null;

    if (expandedShelf.kind === "pill_shelf") {
      const shelf = activeFilterShelves.find((s) => s.key === expandedShelf.key);
      if (!shelf) return { title: expandedShelf.title, items: [] };
      return { title: shelf.title, items: shelf.fullItems };
    }

    if (expandedShelf.kind === "home_filter") {
      const filterObj = storefrontFilters.find((f) => f.id === expandedShelf.filterId);
      if (!filterObj) return { title: expandedShelf.title, items: [] };
      if (filterObj.type === "category") {
        const matched = matchStorefrontFilterProducts(allProducts, filterObj, categoryRecords);
        const catName = filterObj.config?.categoryName || filterObj.label;
        const rows = buildGroupedRows(matched, catName);
        return { title: filterObj.label, items: flattenRowsToProductCards(rows) };
      }
      const items = buildFilterShelfItems(allProducts, filterObj, categoryRecords, {
        compact: false
      });
      return { title: filterObj.label, items };
    }

    if (expandedShelf.kind === "home_category") {
      const rows = buildGroupedRows(allProducts, expandedShelf.category);
      return {
        title: expandedShelf.title,
        items: flattenRowsToProductCards(rows)
      };
    }

    return null;
  }, [expandedShelf, activeFilterShelves, storefrontFilters, allProducts, categoryRecords]);

  const shelves = useMemo(() => buildShelves(allProducts), [allProducts]);
  const groupedRows = useMemo(
    () => buildGroupedRows(filteredBySearch, searchQuery.trim() ? "All" : activeCategory),
    [filteredBySearch, activeCategory, searchQuery]
  );

  const searchGridItems = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const seenPkg = new Set();
    const out = [];
    for (const row of groupedRows) {
      for (const item of row.items || []) {
        const key = `${item.product?.id}:${item.pkg?.id}`;
        if (!item.product || !item.pkg || seenPkg.has(key)) continue;
        seenPkg.add(key);
        out.push(item);
      }
    }
    return out;
  }, [groupedRows, searchQuery]);

  const isSearching = Boolean(searchQuery.trim());
  const showAllHighlights =
    !activeFilter && !expandedShelf && !isSearching && !loadingProducts;

  useEffect(() => {
    try {
      window.localStorage.setItem("birrdrop_theme", theme);
    } catch {
      // Ignore storage failures in restricted webviews
    }
    applyAppTheme(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const handleToggleSearch = () => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (next && activeTab !== "store") {
        setActiveTab("store");
        window.scrollTo({ top: 0 });
      }
      if (!next) {
        setSearchQuery("");
      }
      return next;
    });
  };

  const handleSearchChange = (value) => {
    setSearchQuery(value);
    if (value.trim() && activeTab !== "store") {
      setActiveTab("store");
      window.scrollTo({ top: 0 });
    }
  };

  useEffect(() => {
    const backBtn = telegram.isTelegram ? telegram.tg?.BackButton : null;
    if (!backBtn) return undefined;

    if (selectedProduct) {
      const onNativeBack = () => closeProduct();
      backBtn.show();
      backBtn.onClick(onNativeBack);
      return () => {
        backBtn.offClick(onNativeBack);
        backBtn.hide();
      };
    }

    backBtn.hide();
    return undefined;
  }, [selectedProduct, telegram]);

  const goToTab = (tab) => {
    setSelectedProduct(null);
    setSelectedPackageId(null);
    setActiveTab(tab);
    window.scrollTo({ top: 0 });
    if (tab === "orders" || tab === "wallet") {
      syncAccount().catch(() => {});
    }
  };

  const activeProduct = selectedProduct
    ? allProducts.find((p) => p.id === selectedProduct.id) || selectedProduct
    : null;
  const activeOrdersCount = orders.filter(
    (o) =>
      o.status === "Pending Fulfillment" ||
      o.status === "Processing" ||
      o.status === "Manual Review"
  ).length;
  const pendingDepositsCount = deposits.filter(
    (d) => d.status === "pending" || d.status === "pending_review"
  ).length;

  const openTopUpFlow = () => {
    goToTab("wallet");
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const el = document.getElementById("wallet-topup-section");
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }, 60);
    });
  };

  return (
    <div className={`app-shell ${activeProduct ? "pdp-open" : ""}`}>
      {!activeProduct && (
        <Header
          walletBalance={walletBalance}
          onOpenWallet={() => goToTab("wallet")}
          onTopUp={openTopUpFlow}
          searchOpen={searchOpen}
          onToggleSearch={handleToggleSearch}
          searchQuery={searchQuery}
          onSearchChange={handleSearchChange}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />
      )}

      {toast && (
        <div className={`toast ${toast.isError ? "error" : ""}`} role="status">
          {toast.message}
        </div>
      )}

      {activeProduct ? (
        <ProductDetailPage
          product={activeProduct}
          initialPackageId={selectedPackageId}
          focusReviews={focusReviews}
          walletBalance={walletBalance}
          submitting={submittingOrder}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          activeOrdersCount={activeOrdersCount}
          pendingDepositsCount={pendingDepositsCount}
          onBack={closeProduct}
          onBuy={handleBuyPackage}
          onOpenWallet={() => goToTab("wallet")}
          onOpenOrders={() => goToTab("orders")}
        />
      ) : (
        <main className="main">
          {activeTab === "store" ? (
            <>
              {!searchQuery.trim() && <Hero onPick={handleHeroPick} />}

              <div ref={catalogRef} className="catalog-anchor">
                <QuickFilterPills
                  filters={topBarFilters}
                  activeFilterId={activeFilterId}
                  isAllActive={!activeFilterId}
                  onSelectAll={handleSelectAll}
                  onSelectFilter={handleSelectFilter}
                />
              </div>

              {isSearching && (
                <div className="search-banner">
                  <span>
                    Results for <strong>&ldquo;{searchQuery.trim()}&rdquo;</strong> ({filteredBySearch.length})
                  </span>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchOpen(false);
                    }}
                  >
                    Clear
                  </button>
                </div>
              )}

              {loadingProducts ? (
                <p className="empty">Loading catalog…</p>
              ) : isSearching ? (
                searchGridItems.length === 0 ? (
                  <div className="empty">
                    <strong>Nothing found</strong>
                    Try a different word or switch category.
                  </div>
                ) : (
                  <PackageShelf
                    layout="grid"
                    title="Search results"
                    hideHeader
                    items={searchGridItems}
                    onSelect={openProduct}
                  />
                )
              ) : expandedGridData ? (
                expandedGridData.items.length === 0 ? (
                  <div className="empty">
                    <strong>No items in &ldquo;{expandedGridData.title}&rdquo;</strong>
                    Try another section or browse all products.
                    <div style={{ marginTop: 12 }}>
                      <button
                        type="button"
                        className="btn-small"
                        onClick={handleBackFromExpanded}
                      >
                        ← Back
                      </button>
                    </div>
                  </div>
                ) : (
                  <PackageShelf
                    layout="grid"
                    title={expandedGridData.title}
                    count={expandedGridData.items.length}
                    backLabel="Back"
                    onBack={handleBackFromExpanded}
                    items={expandedGridData.items}
                    onSelect={openProduct}
                  />
                )
              ) : activeFilter ? (
                activeFilterShelves.length === 0 ? (
                  <div className="empty">
                    <strong>No items in &ldquo;{activeFilter.label}&rdquo;</strong>
                    Try another filter or browse all products.
                  </div>
                ) : (
                  <>
                    {activeFilterShelves.map((shelf) => (
                      <PackageShelf
                        key={shelf.key}
                        layout="carousel"
                        title={shelf.title}
                        actionLabel="See all"
                        onAction={() => {
                          setExpandedShelf({
                            kind: "pill_shelf",
                            key: shelf.key,
                            title: shelf.title
                          });
                          scrollToCatalog();
                        }}
                        items={shelf.previewItems}
                        onSelect={openProduct}
                      />
                    ))}
                  </>
                )
              ) : showAllHighlights ? (
                <>
                  {homeShelfCollections.map(({ filter, items }) => (
                    <PackageShelf
                      key={filter.id}
                      layout="carousel"
                      title={filter.label}
                      actionLabel="See all"
                      onAction={() => {
                        setExpandedShelf({
                          kind: "home_filter",
                          filterId: filter.id,
                          title: filter.label
                        });
                        scrollToCatalog();
                      }}
                      items={items}
                      onSelect={openProduct}
                    />
                  ))}
                  {storeCategories
                    .filter((cat) => cat !== "All")
                    .map((cat) => {
                      if (cat === "Games & Passes") {
                        return (
                          <PackageShelf
                            key={cat}
                            layout="carousel"
                            title="Games & Passes"
                            actionLabel="See all"
                            onAction={() => {
                              setExpandedShelf({
                                kind: "home_category",
                                category: "Games & Passes",
                                title: "Games & Passes"
                              });
                              scrollToCatalog();
                            }}
                            items={shelves.gameHighlights}
                            onSelect={openProduct}
                          />
                        );
                      }
                      if (cat === "Subscriptions") {
                        return (
                          <PackageShelf
                            key={cat}
                            layout="carousel"
                            title="AI & Subscriptions"
                            actionLabel="See all"
                            onAction={() => {
                              setExpandedShelf({
                                kind: "home_category",
                                category: "Subscriptions",
                                title: "AI & Subscriptions"
                              });
                              scrollToCatalog();
                            }}
                            items={shelves.subHighlights}
                            onSelect={openProduct}
                          />
                        );
                      }
                      const customItems = [];
                      for (const prod of allProducts) {
                        if (prod.category !== cat || !prod.packages?.length) continue;
                        if (customItems.length >= 12) break;
                        const pickPkg =
                          prod.packages.find((k) => k.popular) || prod.packages[0];
                        if (pickPkg) customItems.push({ product: prod, pkg: pickPkg });
                      }
                      if (!customItems.length) return null;
                      return (
                        <PackageShelf
                          key={cat}
                          layout="carousel"
                          title={cat}
                          actionLabel="See all"
                          onAction={() => {
                            setExpandedShelf({
                              kind: "home_category",
                              category: cat,
                              title: cat
                            });
                            scrollToCatalog();
                          }}
                          items={customItems}
                          onSelect={openProduct}
                        />
                      );
                    })}
                </>
              ) : null}
            </>
          ) : activeTab === "wallet" ? (
            <WalletTab
              walletBalance={walletBalance}
              deposits={deposits}
              orders={orders}
              submitting={submittingDeposit}
              onSubmitDeposit={handleSubmitDeposit}
            />
          ) : activeTab === "account" ? (
            <AccountTab
              user={tgUser}
              walletBalance={walletBalance}
              orders={orders}
              isMockUser={telegram.isMockUser}
            />
          ) : (
            <>
              <div className="page-head orders-page-head">
                <h1>Orders</h1>
              </div>

              <OrderHistory
                orders={orders}
                products={allProducts}
                onViewProduct={(prod, pkgId, shouldFocusReviews) =>
                  openProduct(prod, pkgId, shouldFocusReviews)
                }
                onRefresh={handleManualOrdersRefresh}
                refreshing={refreshingAccount}
                lastSyncedAt={lastSyncedAt}
                onCancelGeminiOrder={handleCancelGeminiOrder}
                cancellingOrderId={cancellingOrderId}
                onRefreshSupplierOrder={handleRefreshCheapToolsOrder}
                refreshingSupplierOrderId={refreshingSupplierOrderId}
              />
            </>
          )}
        </main>
      )}

      <BottomNav active={activeTab} onChange={goToTab} hasActiveOrders={hasActiveOrders} />
    </div>
  );
}
