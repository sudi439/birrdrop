import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./components/Header.jsx";
import Hero from "./components/Hero.jsx";
import CategoryGrid from "./components/CategoryGrid.jsx";
import PackageShelf from "./components/PackageShelf.jsx";
import ProductDetailPage from "./components/ProductDetailPage.jsx";
import BottomNav from "./components/BottomNav.jsx";
import SupportFab from "./components/SupportFab.jsx";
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
  buildCategoryRows,
  buildGroupedCatalog,
  buildPopularGroupedShelf,
  classifyProductGroup,
  sortGroupsOutOfStockLast,
  STOREFRONT_CATEGORIES
} from "./utils/catalogGroups.js";
import { applyAppTheme, isTelegramMiniApp } from "./utils/telegram.js";

export default function App() {
  const telegram = useTelegram();
  const [tgUser, setTgUser] = useState(() => telegram.user);
  const [walletBalance, setWalletBalance] = useState(0);
  const [activeTab, setActiveTab] = useState("store");

  const [activeCategoryId, setActiveCategoryId] = useState("all");
  const [expandedCategoryId, setExpandedCategoryId] = useState(null);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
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
  const [launchPromo, setLaunchPromo] = useState({
    enabled: true,
    text: "Launch Promo — Wholesale rates active for a limited time"
  });
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [selectedGroupKey, setSelectedGroupKey] = useState(null);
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
        if (data?.launchPromo && typeof data.launchPromo === "object") {
          setLaunchPromo({
            enabled: Boolean(data.launchPromo.enabled),
            text:
              String(data.launchPromo.text || "").trim() ||
              "Launch Promo — Wholesale rates active for a limited time"
          });
        }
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
      if (res.autoApproved || vState === "auto_approved") {
        showToast("Deposit verified & credited to your wallet!");
      } else if (vState === "phase1_passed") {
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

  const handleBuyPackage = async ({
    productId,
    packageId,
    targetAccount,
    userId,
    zoneId,
    server,
    verifiedNickname
  }) => {
    setSubmittingOrder(true);
    try {
      const res = await createOrder({
        telegramId: String(tgUser.id),
        user: tgUser,
        productId,
        packageId,
        targetAccount,
        ...(userId ? { userId } : {}),
        ...(zoneId ? { zoneId } : {}),
        ...(server ? { server } : {}),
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
      setSelectedGroupKey(null);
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
      setSelectedGroupKey(null);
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

  const groupedCatalog = useMemo(() => buildGroupedCatalog(allProducts), [allProducts]);

  const popularGroups = useMemo(
    () => buildPopularGroupedShelf(groupedCatalog, 8),
    [groupedCatalog]
  );

  const categoryRows = useMemo(
    () => buildCategoryRows(groupedCatalog),
    [groupedCatalog]
  );

  const categoryCounts = useMemo(() => {
    const map = {};
    for (const cat of STOREFRONT_CATEGORIES) map[cat.id] = 0;
    for (const g of groupedCatalog) {
      map[g.categoryId] = (map[g.categoryId] || 0) + 1;
    }
    return map;
  }, [groupedCatalog]);

  const openGroup = (group, packageId = null, shouldFocusReviews = false) => {
    if (!group) return;
    setSelectedGroupKey(group.groupKey);
    setSelectedProduct(group.representativeProduct || group.members?.[0] || null);
    setSelectedPackageId(packageId);
    setFocusReviews(Boolean(shouldFocusReviews));
    window.scrollTo({ top: 0 });
  };

  const openProduct = (product, packageId = null, shouldFocusReviews = false) => {
    if (!product) return;
    const { groupKey } = classifyProductGroup(product);
    const matchingGroup = groupedCatalog.find((g) => g.groupKey === groupKey) || null;
    setSelectedGroupKey(matchingGroup ? matchingGroup.groupKey : null);
    setSelectedProduct(product);
    setSelectedPackageId(packageId);
    setFocusReviews(Boolean(shouldFocusReviews));
    window.scrollTo({ top: 0 });
  };

  const closeProduct = () => {
    setSelectedGroupKey(null);
    setSelectedProduct(null);
    setSelectedPackageId(null);
    setFocusReviews(false);
  };

  const scrollToCatalog = () => {
    window.requestAnimationFrame(() => {
      catalogRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handleSelectCategory = (catId) => {
    setSearchQuery("");
    setExpandedCategoryId(null);
    const nextId = catId || "all";
    setActiveCategoryId(nextId);
    if (nextId !== "all") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleHeroPick = (catId) => {
    setSearchQuery("");
    setExpandedCategoryId(null);
    setActiveCategoryId(catId || "all");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleBackFromExpanded = () => {
    setExpandedCategoryId(null);
    setActiveCategoryId("all");
    scrollToCatalog();
  };

  const searchGridGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const matched = groupedCatalog.filter(
      (g) =>
        g.title.toLowerCase().includes(q) ||
        g.members.some(
          (m) =>
            String(m.name || "").toLowerCase().includes(q) ||
            String(m.category || "").toLowerCase().includes(q)
        ) ||
        g.options.some((o) => String(o.label || "").toLowerCase().includes(q))
    );
    return sortGroupsOutOfStockLast(matched);
  }, [groupedCatalog, searchQuery]);

  const activeCategoryGrid = useMemo(() => {
    const targetId = expandedCategoryId || (activeCategoryId !== "all" ? activeCategoryId : null);
    if (!targetId) return null;
    const meta = STOREFRONT_CATEGORIES.find((c) => c.id === targetId);
    const items = sortGroupsOutOfStockLast(
      groupedCatalog.filter((g) => g.categoryId === targetId)
    );
    return {
      id: targetId,
      title: meta?.label || targetId,
      items
    };
  }, [expandedCategoryId, activeCategoryId, groupedCatalog]);

  const isSearching = Boolean(searchQuery.trim());
  const showHomeShelves = !activeCategoryGrid && !isSearching && !loadingProducts;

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

  const activeGroup = useMemo(
    () => (selectedGroupKey ? groupedCatalog.find((g) => g.groupKey === selectedGroupKey) || null : null),
    [selectedGroupKey, groupedCatalog]
  );

  const activeProduct = selectedProduct
    ? allProducts.find((p) => p.id === selectedProduct.id) || selectedProduct
    : activeGroup?.representativeProduct || null;

  const pdpOpen = Boolean(activeGroup || activeProduct);

  // Detect Telegram Mini App WebView vs. standalone web browser
  const inTelegramMiniApp = useMemo(
    () => Boolean(telegram.isTelegram || isTelegramMiniApp()),
    [telegram.isTelegram]
  );

  // Only hide the in-app header Back button when running inside a real Telegram Mini App
  // WebView whose native BackButton is supported. Standalone web/browser sessions ALWAYS
  // keep the visible in-app Back button on sub-pages.
  const hasNativeBackButton = Boolean(
    inTelegramMiniApp &&
      telegram.tg?.BackButton &&
      typeof telegram.tg.BackButton.show === "function" &&
      (typeof telegram.tg.isVersionAtLeast !== "function" || telegram.tg.isVersionAtLeast("6.1"))
  );

  // Show header Back button in standalone browser mode on any sub-page (never on root Storefront)
  const isOnSubPage = Boolean(
    pdpOpen ||
      (activeTab === "store" && Boolean(expandedCategoryId || activeCategoryId !== "all")) ||
      activeTab === "wallet" ||
      activeTab === "orders" ||
      activeTab === "account"
  );
  const showWebHeaderBack = !hasNativeBackButton && isOnSubPage;

  const handleWebHeaderBack = useCallback(() => {
    if (pdpOpen) {
      closeProduct();
      return;
    }
    if (activeTab === "orders" && selectedOrderId) {
      setSelectedOrderId(null);
      return;
    }
    if (activeTab === "store" && (expandedCategoryId || activeCategoryId !== "all")) {
      setExpandedCategoryId(null);
      setActiveCategoryId("all");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    // Direct-link / sub-tab fallback: safely return to main Storefront instead of leaving the site
    setSelectedOrderId(null);
    setExpandedCategoryId(null);
    setActiveCategoryId("all");
    setActiveTab("store");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [pdpOpen, activeTab, selectedOrderId, expandedCategoryId, activeCategoryId]);

  // Unified Telegram Native BackButton across PDP, Order Details, Expanded "See all", and Category view
  useEffect(() => {
    const backBtn = hasNativeBackButton ? telegram.tg?.BackButton : null;
    if (!backBtn) return undefined;

    const canGoBack =
      pdpOpen ||
      (activeTab === "orders" && Boolean(selectedOrderId)) ||
      (activeTab === "store" && Boolean(expandedCategoryId || activeCategoryId !== "all"));

    if (canGoBack) {
      const onNativeBack = () => {
        if (pdpOpen) {
          closeProduct();
          return;
        }
        if (activeTab === "orders" && selectedOrderId) {
          setSelectedOrderId(null);
          return;
        }
        if (expandedCategoryId || activeCategoryId !== "all") {
          handleBackFromExpanded();
        }
      };
      backBtn.show();
      backBtn.onClick(onNativeBack);
      return () => {
        backBtn.offClick(onNativeBack);
        backBtn.hide();
      };
    }

    backBtn.hide();
    return undefined;
  }, [pdpOpen, activeTab, selectedOrderId, expandedCategoryId, activeCategoryId, hasNativeBackButton, telegram]);

  const goToTab = (tab) => {
    setSelectedGroupKey(null);
    setSelectedProduct(null);
    setSelectedPackageId(null);
    if (tab !== "orders") setSelectedOrderId(null);
    setActiveTab(tab);
    window.scrollTo({ top: 0 });
    if (tab === "orders" || tab === "wallet") {
      syncAccount().catch(() => {});
    }
  };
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
    <div className={`app-shell ${pdpOpen ? "pdp-open" : ""}`}>
      {!pdpOpen && (
        <Header
          walletBalance={walletBalance}
          onOpenWallet={() => goToTab("wallet")}
          onTopUp={openTopUpFlow}
          showBack={showWebHeaderBack}
          onBack={handleWebHeaderBack}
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

      {pdpOpen ? (
        <ProductDetailPage
          product={activeProduct}
          group={activeGroup}
          initialPackageId={selectedPackageId}
          focusReviews={focusReviews}
          walletBalance={walletBalance}
          submitting={submittingOrder}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          activeOrdersCount={activeOrdersCount}
          pendingDepositsCount={pendingDepositsCount}
          hideBackButton={hasNativeBackButton}
          onBack={closeProduct}
          onBuy={handleBuyPackage}
          onOpenWallet={() => goToTab("wallet")}
          onOpenOrders={() => goToTab("orders")}
        />
      ) : (
        <main className="main">
          {activeTab === "store" ? (
            <>
              {/* 0. Slim Launch Promo Banner (toggleable from Admin Settings) */}
              {!isSearching && launchPromo.enabled && (
                <div className="launch-promo-bar" role="status" data-testid="launch-promo-banner">
                  <span className="launch-promo-pill">PROMO</span>
                  <span className="launch-promo-text">{launchPromo.text}</span>
                </div>
              )}

              {/* 1. Promo Banner — visible across All and every category view (hidden only while searching) */}
              {!isSearching && <Hero onPick={handleHeroPick} />}

              {/* 2. Sticky single-row Category Chips (direct child of .main so sticky persists across entire scroll) */}
              <div ref={catalogRef} className="catalog-anchor" aria-hidden="true" />
              <CategoryGrid
                activeCategoryId={expandedCategoryId || activeCategoryId}
                counts={categoryCounts}
                loading={loadingProducts}
                onSelect={handleSelectCategory}
              />

              {isSearching && (
                <div className="search-banner">
                  <span>
                    Results for <strong>&ldquo;{searchQuery.trim()}&rdquo;</strong> ({searchGridGroups.length})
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
                searchGridGroups.length === 0 ? (
                  <div className="empty">
                    <strong>Nothing found</strong>
                    Try a different word or switch category.
                  </div>
                ) : (
                  <PackageShelf
                    layout="grid"
                    title="Search results"
                    hideHeader
                    items={searchGridGroups}
                    onSelect={openGroup}
                  />
                )
              ) : activeCategoryGrid ? (
                activeCategoryGrid.items.length === 0 ? (
                  <div className="empty">
                    <strong>No items in &ldquo;{activeCategoryGrid.title}&rdquo;</strong>
                    Try another category or view all products.
                    {!hasNativeBackButton && (
                      <div style={{ marginTop: 12 }}>
                        <button
                          type="button"
                          className="btn-small"
                          onClick={handleBackFromExpanded}
                        >
                          ← Back
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <PackageShelf
                    layout="grid"
                    title={activeCategoryGrid.title}
                    count={activeCategoryGrid.items.length}
                    backLabel="All"
                    onBack={handleBackFromExpanded}
                    hideBackButton={hasNativeBackButton}
                    items={activeCategoryGrid.items}
                    onSelect={openGroup}
                  />
                )
              ) : showHomeShelves ? (
                <>
                  {/* 3. Popular Shelf (max 8 in-stock items, mixed across categories) */}
                  {popularGroups.length > 0 && (
                    <PackageShelf
                      layout="carousel"
                      title="Popular"
                      items={popularGroups}
                      onSelect={openGroup}
                    />
                  )}

                  {/* 4. One horizontal row per category */}
                  {categoryRows.map((row) => (
                    <PackageShelf
                      key={row.id}
                      layout="carousel"
                      title={row.title}
                      actionLabel="See all"
                      onAction={() => {
                        setExpandedCategoryId(row.id);
                        setActiveCategoryId(row.id);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      items={row.items}
                      onSelect={openGroup}
                    />
                  ))}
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
                selectedOrderId={selectedOrderId}
                onSelectOrderId={setSelectedOrderId}
                hideBackButton={hasNativeBackButton || showWebHeaderBack}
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

      {!pdpOpen && (
        <SupportFab orderId={activeTab === "orders" ? selectedOrderId : null} />
      )}

      <BottomNav active={activeTab} onChange={goToTab} hasActiveOrders={hasActiveOrders} />
    </div>
  );
}
