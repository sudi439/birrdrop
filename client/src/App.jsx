import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./components/Header.jsx";
import Hero from "./components/Hero.jsx";
import CategoryTabs from "./components/CategoryTabs.jsx";
import PackageShelf from "./components/PackageShelf.jsx";
import ProductGrid from "./components/ProductGrid.jsx";
import PackageModal from "./components/PackageModal.jsx";
import WalletModal from "./components/WalletModal.jsx";
import OrderHistory from "./components/OrderHistory.jsx";
import {
  authTelegram,
  createDeposit,
  createOrder,
  fetchDeposits,
  fetchOrders,
  fetchProducts
} from "./utils/api.js";
import { buildShelves } from "./utils/brand.js";
import { initTelegramApp } from "./utils/telegram.js";

const DEFAULT_CATEGORIES = ["All", "Game Currencies", "Game Passes", "Subscriptions"];

export default function App() {
  const [tgUser, setTgUser] = useState({ id: 1001, first_name: "Sudais", username: "sudais_et" });
  const [walletBalance, setWalletBalance] = useState(0);
  const [activeTab, setActiveTab] = useState("store");

  const [categories, setCategories] = useState(DEFAULT_CATEGORIES);
  const [activeCategory, setActiveCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [products, setProducts] = useState([]);
  const [allProducts, setAllProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [selectedProduct, setSelectedProduct] = useState(null);
  const [selectedPackageId, setSelectedPackageId] = useState(null);
  const [walletOpen, setWalletOpen] = useState(false);

  const [orders, setOrders] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [submittingDeposit, setSubmittingDeposit] = useState(false);
  const sessionRef = useRef(null);
  const catalogRef = useRef(null);

  const [toast, setToast] = useState(null);

  const showToast = (message, isError = false) => {
    setToast({ message, isError });
    window.clearTimeout(window.__birrDropToastTimer);
    window.__birrDropToastTimer = window.setTimeout(() => setToast(null), 3200);
  };

  // Pull balance, orders and deposits from the server. Deposits are approved and
  // orders fulfilled from the admin page, so the app re-syncs now and then.
  const syncAccount = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;

    const authRes = await authTelegram({
      initData: session.initData,
      user: session.user
    });
    const userObj = {
      id: authRes.user.telegramId,
      first_name: authRes.user.firstName,
      username: authRes.user.username
    };
    setTgUser(userObj);
    setWalletBalance(authRes.user.walletBalance || 0);

    const [ordersRes, depositsRes] = await Promise.all([
      fetchOrders(userObj.id),
      fetchDeposits(userObj.id)
    ]);
    setOrders(ordersRes.orders || []);
    setDeposits(depositsRes.deposits || []);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      sessionRef.current = initTelegramApp();
      try {
        await syncAccount();
      } catch (err) {
        if (!cancelled) showToast(err.message, true);
      }
    }

    bootstrap();

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") syncAccount().catch(() => {});
    }, 20000);
    const onVisible = () => {
      if (document.visibilityState === "visible") syncAccount().catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [syncAccount]);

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
        telegramId: tgUser.id,
        amount,
        method,
        referenceId
      });
      setDeposits((prev) => [res.deposit, ...prev]);
      showToast("Deposit sent. Your wallet is credited once we confirm the payment.");
    } finally {
      setSubmittingDeposit(false);
    }
  };

  const handleBuyPackage = async ({ productId, packageId, targetAccount, verifiedNickname }) => {
    setSubmittingOrder(true);
    try {
      const res = await createOrder({
        telegramId: tgUser.id,
        productId,
        packageId,
        targetAccount,
        verifiedNickname
      });
      setWalletBalance(res.walletBalance);
      setOrders((prev) => [res.order, ...prev]);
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
          : "Order placed! Check Orders tab for status."
      );
    } finally {
      setSubmittingOrder(false);
    }
  };

  const openProduct = (product, packageId = null) => {
    setSelectedProduct(product);
    setSelectedPackageId(packageId);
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

  return (
    <div className="app-shell">
      <Header
        user={tgUser}
        walletBalance={walletBalance}
        onOpenWallet={() => setWalletOpen(true)}
      />

      {toast && (
        <div className={`toast ${toast.isError ? "error" : ""}`} role="status">
          {toast.message}
        </div>
      )}

      <main className="main">
        {activeTab === "store" ? (
          <>
            <Hero onPick={handleHeroPick} />

            <div ref={catalogRef} className="catalog-anchor">
              <CategoryTabs
                categories={categories}
                activeCategory={activeCategory}
                onSelectCategory={setActiveCategory}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
              />
            </div>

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
        ) : (
          <>
            <div className="page-head">
              <h1>Your orders</h1>
              <p>Instant codes show up here. Top-ups and subscriptions stay pending until we fulfil them.</p>
            </div>

            <OrderHistory orders={orders} />
          </>
        )}
      </main>

      <nav className="tabbar" aria-label="Primary navigation">
        <button
          type="button"
          className={`tab ${activeTab === "store" ? "active" : ""}`}
          onClick={() => setActiveTab("store")}
        >
          Store
        </button>
        <button
          type="button"
          className={`tab ${activeTab === "orders" ? "active" : ""}`}
          onClick={() => setActiveTab("orders")}
        >
          Orders
          {orders.length > 0 && <span className="tab-count">{orders.length}</span>}
        </button>
      </nav>

      {selectedProduct && (
        <PackageModal
          product={selectedProduct}
          initialPackageId={selectedPackageId}
          walletBalance={walletBalance}
          submitting={submittingOrder}
          onClose={() => {
            setSelectedProduct(null);
            setSelectedPackageId(null);
          }}
          onBuy={handleBuyPackage}
          onOpenWallet={() => {
            setSelectedProduct(null);
            setSelectedPackageId(null);
            setWalletOpen(true);
          }}
        />
      )}

      {walletOpen && (
        <WalletModal
          deposits={deposits}
          submitting={submittingDeposit}
          onClose={() => setWalletOpen(false)}
          onSubmitDeposit={handleSubmitDeposit}
        />
      )}
    </div>
  );
}
