import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./components/Header.jsx";
import Hero from "./components/Hero.jsx";
import CategoryTabs from "./components/CategoryTabs.jsx";
import PackageShelf from "./components/PackageShelf.jsx";
import ProductGrid from "./components/ProductGrid.jsx";
import ProductDetailPage from "./components/ProductDetailPage.jsx";
import BottomNav from "./components/BottomNav.jsx";
import WalletTab from "./components/WalletTab.jsx";
import AccountTab from "./components/AccountTab.jsx";
import OrderHistory from "./components/OrderHistory.jsx";
import {
  authTelegram,
  createDeposit,
  createOrder,
  fetchDeposits,
  fetchOrders,
  fetchProducts,
  setTelegramInitData
} from "./utils/api.js";
import { useTelegram } from "./context/TelegramContext.jsx";
import { buildShelves } from "./utils/brand.js";
import { applyAppTheme } from "./utils/telegram.js";

const DEFAULT_CATEGORIES = ["All", "Game Currencies", "Game Passes", "Subscriptions"];

export default function App() {
  const telegram = useTelegram();
  const [tgUser, setTgUser] = useState(() => telegram.user);
  const [walletBalance, setWalletBalance] = useState(0);
  const [activeTab, setActiveTab] = useState("store");

  const [categories, setCategories] = useState(DEFAULT_CATEGORIES);
  const [activeCategory, setActiveCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return window.localStorage.getItem("birrdrop_theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [products, setProducts] = useState([]);
  const [allProducts, setAllProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [selectedProduct, setSelectedProduct] = useState(null);
  const [selectedPackageId, setSelectedPackageId] = useState(null);

  const [orders, setOrders] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [submittingOrder, setSubmittingOrder] = useState(false);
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
    (o) => o.status === "Pending Fulfillment" || o.status === "Processing"
  );
  const hasPendingDeposits = deposits.some((d) => d.status === "pending");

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
    const fastSync =
      activeTab === "orders" ||
      activeTab === "wallet" ||
      hasActiveOrders ||
      hasPendingDeposits;
    const intervalMs = fastSync ? 5000 : 20000;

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
        const data = await fetchProducts(activeCategory, searchQuery);
        if (cancelled) return;
        setProducts(data.products || []);
        if (activeCategory === "All" && !searchQuery.trim()) {
          setAllProducts(data.products || []);
        }
        if (Array.isArray(data.categories) && data.categories.length) {
          setCategories(data.categories);
        }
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
  }, [activeCategory, searchQuery]);

  const handleSubmitDeposit = async ({ amount, method, referenceId }) => {
    setSubmittingDeposit(true);
    try {
      const res = await createDeposit({
        telegramId: String(tgUser.id),
        user: tgUser,
        amount,
        method,
        referenceId
      });
      syncSeqRef.current++;
      setDeposits((prev) => [res.deposit, ...prev]);
      setLastSyncedAt(new Date());
      showToast("Deposit sent. Your wallet is credited once we confirm the payment.");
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
          list.map((p) => (p.id === productId ? { ...p, stock: res.productStock } : p));
        setProducts(updateStock);
        setAllProducts(updateStock);
      }
      setSelectedProduct(null);
      setSelectedPackageId(null);
      setActiveTab("orders");
      showToast(
        res.order.voucherCode
          ? `Delivered! Code: ${res.order.voucherCode}`
          : "Order placed! Track live progress in the Orders tab."
      );
    } finally {
      setSubmittingOrder(false);
    }
  };

  const openProduct = (product, packageId = null) => {
    setSelectedProduct(product);
    setSelectedPackageId(packageId);
    window.scrollTo({ top: 0 });
  };

  const closeProduct = () => {
    setSelectedProduct(null);
    setSelectedPackageId(null);
  };

  const handleHeroPick = (category) => {
    setSearchQuery("");
    setActiveCategory(category);
    window.requestAnimationFrame(() => {
      catalogRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const shelves = useMemo(() => buildShelves(allProducts), [allProducts]);
  const showShelves = activeCategory === "All" && !searchQuery.trim() && !loadingProducts;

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
    ? products.find((p) => p.id === selectedProduct.id) ||
      allProducts.find((p) => p.id === selectedProduct.id) ||
      selectedProduct
    : null;
  const activeOrdersCount = orders.filter(
    (o) => o.status === "Pending Fulfillment" || o.status === "Processing"
  ).length;
  const pendingDepositsCount = deposits.filter((d) => d.status === "pending").length;

  return (
    <div className={`app-shell ${activeProduct ? "pdp-open" : ""}`}>
      {!activeProduct && (
        <Header
          walletBalance={walletBalance}
          onOpenWallet={() => goToTab("wallet")}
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
                <CategoryTabs
                  categories={categories}
                  activeCategory={activeCategory}
                  onSelectCategory={setActiveCategory}
                />
              </div>

              {searchQuery.trim() && (
                <div className="search-banner">
                  <span>
                    Results for <strong>&ldquo;{searchQuery.trim()}&rdquo;</strong> ({products.length})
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

              {showShelves && (
                <>
                  <PackageShelf
                    title="Popular packages"
                    hint="Tap to buy"
                    items={shelves.popular}
                    onSelect={openProduct}
                  />
                  <PackageShelf
                    title={`Under ${shelves.budgetLimit} ETB`}
                    hint="Quick top-ups"
                    items={shelves.budget}
                    onSelect={openProduct}
                  />
                  <div className="section-head">
                    <h2>All products</h2>
                    <span>{products.length} items</span>
                  </div>
                </>
              )}

              <ProductGrid
                products={products}
                loading={loadingProducts}
                onSelectProduct={(product) => openProduct(product)}
              />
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
              <div className="page-head">
                <h1>Your orders</h1>
                <p>Track live delivery progress for top-ups, subscriptions, and instant codes.</p>
              </div>

              <OrderHistory
                orders={orders}
                onRefresh={() => syncAccount({ manual: true })}
                refreshing={refreshingAccount}
                lastSyncedAt={lastSyncedAt}
              />
            </>
          )}
        </main>
      )}

      <BottomNav active={activeTab} onChange={goToTab} hasActiveOrders={hasActiveOrders} />
    </div>
  );
}
