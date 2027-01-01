import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./components/Header.jsx";
import Hero from "./components/Hero.jsx";
import CategoryGrid from "./components/CategoryGrid.jsx";
import PackageShelf, { ShelfSkeleton } from "./components/PackageShelf.jsx";
import ProductDetailPage from "./components/ProductDetailPage.jsx";
import ProductErrorBoundary from "./components/ProductErrorBoundary.jsx";
import BottomNav from "./components/BottomNav.jsx";
import DesktopFooter from "./components/DesktopFooter.jsx";
import SupportFab from "./components/SupportFab.jsx";
import WalletTab from "./components/WalletTab.jsx";
import AccountTab from "./components/AccountTab.jsx";
import OrderHistory from "./components/OrderHistory.jsx";
import { SignInModal } from "./components/AuthButtons.jsx";
import {
  authTelegram,
  authWithGoogle,
  cancelGeminiOrder,
  completeGoogleLink,
  createDeposit,
  createOrder,
  fetchAuthMe,
  fetchAuthProviders,
  fetchCategories,
  fetchCheapToolsCatalog,
  fetchCheapToolsOrderStatus,
  fetchDeposits,
  fetchGeminiAvailability,
  fetchOrderLiveStatus,
  fetchOrders,
  fetchProducts,
  logoutSession,
  setTelegramInitData,
  startGoogleLink,
  submitGeminiOrder,
  syncGeminiOrders
} from "./utils/api.js";
import { useTelegram } from "./context/TelegramContext.jsx";
import {
  buildCategoryRows,
  buildGroupedCatalog,
  buildGroupedShelfForFilter,
  classifyProductGroup,
  resolveProductCategorySlug,
  sortGroupsOutOfStockLast,
  STOREFRONT_CATEGORIES
} from "./utils/catalogGroups.js";
import { applyAppTheme, hasTelegramBackButton, isTelegramMiniApp } from "./utils/telegram.js";
import { useAutoSync } from "./utils/useAutoSync.js";

const AUTH_ERROR_MESSAGES = {
  telegram_cancelled: "Telegram sign-in was cancelled.",
  telegram_not_configured: "Telegram browser sign-in is not configured yet.",
  telegram_state_invalid: "Telegram sign-in session expired. Please try again.",
  telegram_invalid_callback: "Invalid Telegram sign-in response. Please try again.",
  telegram_token_exchange_failed: "Could not complete Telegram sign-in. Please try again.",
  telegram_id_token_invalid: "Could not verify Telegram identity token. Please try again.",
  telegram_nonce_mismatch: "Security check failed for Telegram sign-in. Please try again.",
  telegram_missing_id: "Telegram did not return a user ID. Please try again.",
  telegram_network_error: "Network error reaching Telegram. Please try again.",
  storage_busy: "Storage temporarily busy, please try signing in again.",
  telegram_already_linked: "This Telegram account is already linked to another BirrDrop account.",
  google_cancelled: "Google sign-in was cancelled.",
  google_not_configured: "Google sign-in is not configured yet.",
  google_state_invalid: "Google sign-in session expired. Please try again.",
  google_invalid_callback: "Invalid Google sign-in response. Please try again.",
  google_token_exchange_failed: "Could not complete Google sign-in. Please try again.",
  google_id_token_invalid: "Could not verify Google identity token. Please try again.",
  google_nonce_mismatch: "Security check failed for Google sign-in. Please try again.",
  google_email_unverified: "Your Google email address must be verified to sign in.",
  google_network_error: "Network error reaching Google. Please try again.",
  google_already_linked: "This Google account is already linked to another BirrDrop account.",
  google_link_failed: "Could not link your Google account. Please try again.",
  invalid_link_token: "Link session expired or already used. Please start linking again from Telegram.",
  sign_in_required: "Please sign in first before linking an account.",
  account_not_found: "Account could not be found."
};

export default function App() {
  const telegram = useTelegram();
  const [tgUser, setTgUser] = useState(() => telegram.user);
  const [walletBalance, setWalletBalance] = useState(0);
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const t = new URLSearchParams(window.location.search).get("tab");
      if (t === "wallet" || t === "orders" || t === "account" || t === "store") return t;
      if (window.location.pathname === "/account") return "account";
    } catch {
      // ignore
    }
    return "store";
  });
  const [authProviders, setAuthProviders] = useState(() => {
    try {
      const raw = window.sessionStorage?.getItem("birrdrop_auth_providers_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch {
      // ignore storage restrictions
    }
    return {
      googleEnabled: true,
      telegramOidcEnabled: true
    };
  });
  const [accountMounted, setAccountMounted] = useState(() => activeTab === "account");
  const [signInModalOpen, setSignInModalOpen] = useState(false);
  const [hasAuthenticatedSession, setHasAuthenticatedSession] = useState(false);
  const [authHydrated, setAuthHydrated] = useState(() => Boolean(telegram.isTelegram || telegram.isMockUser));
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [walletAuthNotice, setWalletAuthNotice] = useState("");
  const [pendingLinkToken, setPendingLinkToken] = useState("");

  const [activeCategoryId, setActiveCategoryId] = useState("all");
  const [expandedCategoryId, setExpandedCategoryId] = useState(null);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [returnFromDeposit, setReturnFromDeposit] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return window.localStorage.getItem("birrdrop_theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  // Instant-hydrate storefront product cards from localStorage so returning
  // mobile users see Popular & Category cards at 0ms while refreshing silently.
  const [allProducts, setAllProducts] = useState(() => {
    try {
      const raw = window.localStorage.getItem("birrdrop_catalog_cache_v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.products) ? parsed.products : [];
    } catch {
      return [];
    }
  });
  const [loadingProducts, setLoadingProducts] = useState(() => allProducts.length === 0);
  const [loadingCategoryId, setLoadingCategoryId] = useState(null);
  const loadedCategoriesRef = useRef(new Set());
  const fullCatalogLoadedRef = useRef(false);

  // Instant-hydrate live category records & storefront shelves from localStorage
  // so returning users see the exact saved layout at 0ms while refreshing silently.
  const [categorySummaries, setCategorySummaries] = useState(() => {
    try {
      const raw = window.localStorage.getItem("birrdrop_categories_cache_v2");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.categories) ? parsed.categories : null;
    } catch {
      return null;
    }
  });
  const [storefrontFilters, setStorefrontFilters] = useState(() => {
    try {
      const raw = window.localStorage.getItem("birrdrop_storefront_filters_cache_v2");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.filters) ? parsed.filters : null;
    } catch {
      return null;
    }
  });
  const [loadingCategories, setLoadingCategories] = useState(() => !categorySummaries);

  const [selectedGroupKey, setSelectedGroupKey] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [selectedPackageId, setSelectedPackageId] = useState(null);

  const [orders, setOrders] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const submittingOrderRef = useRef(false);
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

  // Load available browser sign-in providers & handle OAuth / link query parameters on mount
  useEffect(() => {
    fetchAuthProviders()
      .then((res) => {
        if (res && typeof res === "object") {
          setAuthProviders((prev) => {
            const next = { ...prev, ...res };
            try {
              window.sessionStorage?.setItem("birrdrop_auth_providers_v1", JSON.stringify(next));
            } catch {
              // ignore
            }
            if (
              prev.googleEnabled === next.googleEnabled &&
              prev.googleClientId === next.googleClientId &&
              prev.telegramOidcEnabled === next.telegramOidcEnabled
            ) {
              return prev;
            }
            return next;
          });
        }
      })
      .catch(() => {});

    try {
      const params = new URLSearchParams(window.location.search);
      const errCode = params.get("auth_error") || params.get("link_error");
      const linkTok = params.get("link_token");
      if (errCode) {
        setAuthError(AUTH_ERROR_MESSAGES[errCode] || "Sign-in could not be completed. Please try again.");
        setAccountMounted(true);
        setActiveTab("account");
      }
      if (linkTok) {
        setPendingLinkToken(linkTok);
        setAccountMounted(true);
        setActiveTab("account");
      }
      if (errCode || linkTok) {
        params.delete("auth_error");
        params.delete("link_error");
        params.delete("link_token");
        const cleanQs = params.toString();
        const nextUrl = `${window.location.pathname}${cleanQs ? `?${cleanQs}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", nextUrl);
      }
    } catch {
      // ignore URL parsing errors
    }
  }, []);

  const hydrateUserFromAuthResponse = useCallback(
    (res) => {
      if (!res?.user) return null;
      const u = res.user;
      const userObj = {
        id: String(u.telegramId || u.id || ""),
        telegramId: String(u.telegramId || u.id || ""),
        telegram_id: u.telegram_id || null,
        name: u.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || "Buyer",
        first_name: u.firstName || u.first_name || u.name || "Buyer",
        last_name: u.lastName || u.last_name || "",
        username: u.username || "",
        email: u.email || null,
        avatar: u.avatar || u.photo_url || telegram.user?.photo_url || null,
        photo_url: u.avatar || u.photo_url || telegram.user?.photo_url || null,
        googleLinked: Boolean(u.googleLinked),
        telegramLinked: Boolean(u.telegramLinked)
      };
      setTgUser(userObj);
      setHasAuthenticatedSession(true);
      setWalletAuthNotice("");
      setWalletBalance(Number(u.walletBalance || 0));
      if (Array.isArray(res.orders)) setOrders(res.orders);
      if (Array.isArray(res.deposits)) setDeposits(res.deposits);
      setLastSyncedAt(new Date());
      return userObj;
    },
    [telegram.user?.photo_url]
  );

  // Pull balance, orders and deposits for the authenticated user (Mini App initData OR web session cookie).
  const syncAccount = useCallback(
    async ({ manual = false } = {}) => {
      const seq = ++syncSeqRef.current;
      if (manual) setRefreshingAccount(true);
      setTelegramInitData(telegram.initData);

      try {
        if (telegram.isTelegram && telegram.initData) {
          const authRes = await authTelegram({
            initData: telegram.initData,
            user: telegram.user
          });
          if (seq !== syncSeqRef.current) return;
          const userObj = hydrateUserFromAuthResponse(authRes);
          if (userObj && (!Array.isArray(authRes.orders) || !Array.isArray(authRes.deposits))) {
            const [ordersRes, depositsRes] = await Promise.all([
              fetchOrders(userObj.id),
              fetchDeposits(userObj.id)
            ]);
            if (seq !== syncSeqRef.current) return;
            setOrders(ordersRes.orders || []);
            setDeposits(depositsRes.deposits || []);
          }
          return;
        }

        // Web browser mode: verify HttpOnly cookie / X-Buyer-Session via /api/auth/me
        const meRes = await fetchAuthMe();
        if (seq !== syncSeqRef.current) return;
        if (meRes?.authenticated && meRes.user) {
          hydrateUserFromAuthResponse(meRes);
          try {
            window.sessionStorage?.setItem("birrdrop_had_session_v1", "1");
          } catch {}
        } else if (!telegram.isMockUser) {
          setHasAuthenticatedSession((prev) => (prev ? false : prev));
          setTgUser((prev) => (prev === null ? prev : null));
          setWalletBalance((prev) => (prev === 0 ? prev : 0));
          setOrders((prev) => (prev.length ? [] : prev));
          setDeposits((prev) => (prev.length ? [] : prev));
          try {
            window.sessionStorage?.removeItem("birrdrop_had_session_v1");
          } catch {}
        }
      } finally {
        setAuthHydrated(true);
        if (manual) setRefreshingAccount(false);
      }
    },
    [telegram, hydrateUserFromAuthResponse]
  );

  const handleGoogleCredential = useCallback(
    async (credential) => {
      setAuthBusy(true);
      setAuthError("");
      try {
        const res = await authWithGoogle(credential);
        hydrateUserFromAuthResponse(res);
        setSignInModalOpen(false);
        showToast("Signed in with Google.");
      } catch (err) {
        setAuthError(err?.message || "Google sign-in failed.");
      } finally {
        setAuthBusy(false);
      }
    },
    [hydrateUserFromAuthResponse]
  );

  const handleStartGoogleLink = useCallback(async () => {
    setAuthBusy(true);
    setAuthError("");
    try {
      const res = await startGoogleLink();
      if (!res?.url) throw new Error("Could not generate link URL.");
      const tg = window.Telegram?.WebApp;
      if (isTelegramMiniApp() && typeof tg?.openLink === "function") {
        tg.openLink(res.url);
      } else {
        const w = window.open(res.url, "_blank", "noopener,noreferrer");
        if (!w) window.location.assign(res.url);
      }
    } catch (err) {
      setAuthError(err?.message || "Could not start Google account linking.");
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleCompleteGoogleLink = useCallback(
    async (credential, token = "") => {
      setAuthBusy(true);
      setAuthError("");
      try {
        const res = await completeGoogleLink({ credential, linkToken: token });
        hydrateUserFromAuthResponse(res);
        setPendingLinkToken("");
        showToast("Google account linked to your BirrDrop profile.");
      } catch (err) {
        setAuthError(err?.message || "Could not link Google account.");
      } finally {
        setAuthBusy(false);
      }
    },
    [hydrateUserFromAuthResponse]
  );

  const handleLogout = useCallback(async () => {
    setAuthBusy(true);
    setAuthError("");
    try {
      await logoutSession();
      setHasAuthenticatedSession(false);
      setTgUser(null);
      setWalletBalance(0);
      setOrders([]);
      setDeposits([]);
      showToast("Signed out.");
    } catch (err) {
      setAuthError(err?.message || "Could not sign out.");
    } finally {
      setAuthBusy(false);
    }
  }, []);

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

  const processingSupplierOrderIdsKey = orders
    .filter(
      (o) =>
        o &&
        o.status === "Processing" &&
        Boolean(
          o.canRefreshStatus ||
            o.bulkepin?.orderId ||
            o.bulkepinOrderId ||
            o.fazercards?.orderId ||
            o.cheaptoolsOrderId ||
            o.cheaptools?.orderId
        )
    )
    .slice(0, 3)
    .map((o) => String(o.id))
    .join(",");

  // Adaptive live status polling for active Processing Bulk Epin / CheapTools / FazerCards orders.
  // Polls every 15s while visible (matching server per-order cooldown); pauses when hidden and
  // refreshes on focus; stops automatically when no active Processing orders remain.
  useEffect(() => {
    if (!processingSupplierOrderIdsKey || !tgUser?.id) return undefined;

    const orderIds = processingSupplierOrderIdsKey.split(",").filter(Boolean);
    if (!orderIds.length) return undefined;

    let cancelled = false;
    let timerId = null;
    const startedAt = Date.now();
    const getNextDelayMs = () => (Date.now() - startedAt < 120_000 ? 15_000 : 25_000);

    const pollProcessingOrders = async () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        try {
          const results = await Promise.all(
            orderIds.map((id) => fetchOrderLiveStatus(id).catch(() => null))
          );
          if (!cancelled) {
            const freshById = new Map();
            let latestBalance = null;
            let anyTerminated = false;
            for (const res of results) {
              if (res?.order?.id) {
                freshById.set(String(res.order.id), res.order);
                if (res.order.status !== "Processing") anyTerminated = true;
              }
              if (typeof res?.walletBalance === "number") latestBalance = res.walletBalance;
            }
            if (freshById.size > 0) {
              setOrders((prev) =>
                prev.map((o) => freshById.get(String(o.id)) || o)
              );
              setLastSyncedAt(new Date());
            }
            if (latestBalance !== null) {
              setWalletBalance(latestBalance);
            }
            if (anyTerminated) {
              // Refresh wallet activity & account state silently in the background
              syncAccount({ manual: false }).catch(() => {});
            }
          }
        } catch {
          // Keep polling quietly on transient errors
        }
      }
      if (!cancelled) {
        timerId = window.setTimeout(pollProcessingOrders, getNextDelayMs());
      }
    };

    const handleResume = () => {
      if (document.visibilityState === "visible" && !cancelled) {
        if (timerId) window.clearTimeout(timerId);
        pollProcessingOrders();
      }
    };

    timerId = window.setTimeout(pollProcessingOrders, getNextDelayMs());
    document.addEventListener("visibilitychange", handleResume);
    window.addEventListener("focus", handleResume);
    return () => {
      cancelled = true;
      if (timerId) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", handleResume);
      window.removeEventListener("focus", handleResume);
    };
  }, [processingSupplierOrderIdsKey, tgUser?.id]);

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

  // Lightweight cached category summary & storefront shelf fetch on mount (Upstash Redis cached).
  useEffect(() => {
    let cancelled = false;
    fetchCategories()
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res?.categories)) {
          setCategorySummaries(res.categories);
          try {
            window.localStorage.setItem(
              "birrdrop_categories_cache_v2",
              JSON.stringify({ categories: res.categories, cachedAt: Date.now() })
            );
          } catch {
            // Ignore storage quota / private-mode restrictions
          }
        }
        if (Array.isArray(res?.storefrontFilters)) {
          setStorefrontFilters(res.storefrontFilters);
          try {
            window.localStorage.setItem(
              "birrdrop_storefront_filters_cache_v2",
              JSON.stringify({ filters: res.storefrontFilters, cachedAt: Date.now() })
            );
          } catch {
            // Ignore storage quota / private-mode restrictions
          }
        }
        setLoadingCategories(false);
      })
      .catch(() => {
        if (!cancelled) setLoadingCategories(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadCategoryProducts = useCallback(async (catId) => {
    const cleanId = String(catId || "").trim().toLowerCase();
    if (!cleanId || cleanId === "all" || cleanId.startsWith("filter:")) return;
    if (fullCatalogLoadedRef.current || loadedCategoriesRef.current.has(cleanId)) return;

    setLoadingCategoryId(cleanId);
    try {
      const data = await fetchProducts("All", "", { categoryId: cleanId });
      const fetched = Array.isArray(data?.products) ? data.products : [];
      loadedCategoriesRef.current.add(cleanId);
      if (fetched.length > 0) {
        setAllProducts((prev) => {
          const byId = new Map(prev.map((p) => [String(p.id), p]));
          for (const p of fetched) byId.set(String(p.id), p);
          return Array.from(byId.values());
        });
      }
    } catch {
      // Fall back silently to full catalog sync
    } finally {
      setLoadingCategoryId((curr) => (curr === cleanId ? null : curr));
    }
  }, []);

  const loadCatalog = useCallback(async ({ silent = false, fresh = false } = {}) => {
    if (!silent && !fullCatalogLoadedRef.current && allProducts.length === 0) {
      setLoadingProducts(true);
    }
    try {
      const [data, geminiAvail] = await Promise.all([
        fetchProducts("All", "", { fresh }),
        fetchGeminiAvailability().catch(() => null)
      ]);
      const hydrated = (data.products || []).map((p) => {
        if ((p.productType === "gemini-3m" || p.id === "gemini-pro-3m") && geminiAvail) {
          const liveUses = geminiAvail.available
            ? Number(geminiAvail.remaining_uses ?? geminiAvail.remainingUses ?? 0)
            : 0;
          return { ...p, stock: liveUses, availableStock: liveUses, inStock: liveUses > 0 };
        }
        return p;
      });
      fullCatalogLoadedRef.current = true;
      setAllProducts(hydrated);
      if (Array.isArray(data.categoryRecords)) {
        const normalizedCats = data.categoryRecords.map((c) => ({
          ...c,
          id: String(c.slug || c.id || ""),
          categoryId: String(c.id || "")
        }));
        setCategorySummaries(normalizedCats);
        setLoadingCategories(false);
        try {
          window.localStorage.setItem(
            "birrdrop_categories_cache_v2",
            JSON.stringify({ categories: normalizedCats, cachedAt: Date.now() })
          );
        } catch {
          // Ignore storage quota / private-mode restrictions
        }
      }
      if (Array.isArray(data.storefrontFilters)) {
        setStorefrontFilters(data.storefrontFilters);
        try {
          window.localStorage.setItem(
            "birrdrop_storefront_filters_cache_v2",
            JSON.stringify({ filters: data.storefrontFilters, cachedAt: Date.now() })
          );
        } catch {
          // Ignore storage quota / private-mode restrictions
        }
      }
      try {
        window.localStorage.setItem(
          "birrdrop_catalog_cache_v1",
          JSON.stringify({ products: hydrated, cachedAt: Date.now() })
        );
      } catch {
        // Ignore storage quota / private-mode restrictions
      }
      return hydrated;
    } catch (err) {
      if (!silent) showToast(err.message, true);
      throw err;
    } finally {
      if (!silent) setLoadingProducts(false);
    }
  }, []);

  // Auto-sync account (wallet, orders, deposits) ONLY when signed in (or during initial hydration);
  // pauses completely when tab is hidden and uses gentle intervals to conserve Upstash Redis bandwidth.
  const hasLivePending = hasActiveOrders || hasPendingDeposits;
  const accountSyncIntervalMs = hasLivePending ? 20_000 : 180_000;
  useAutoSync(
    ({ silent }) => syncAccount({ manual: !silent }),
    accountSyncIntervalMs,
    {
      enabled: Boolean(isTelegramMiniApp() || (hasAuthenticatedSession && tgUser && tgUser.id) || !authHydrated),
      runOnMount: true,
      minFocusGapMs: hasLivePending ? 5_000 : 30_000
    }
  );

  // Auto-sync storefront catalog (backed by Edge CDN + 10m Redis cache) every 5m while visible
  useAutoSync(
    ({ silent }) => loadCatalog({ silent }),
    300_000,
    { enabled: true, runOnMount: true, minFocusGapMs: 5_000 }
  );

  const handleSubmitDeposit = async ({ amount, method, referenceId, cbeAccountSuffix, receiptImage }) => {
    if (!isDesktopSignedIn || !tgUser?.id) {
      setHasAuthenticatedSession(false);
      setTgUser(null);
      setWalletBalance(0);
      setOrders([]);
      setDeposits([]);
      setWalletAuthNotice("Session expired. Please sign in to continue.");
      throw new Error("Please sign in to make a deposit.");
    }
    setSubmittingDeposit(true);
    try {
      const res = await createDeposit({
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
    } catch (err) {
      if (err?.status === 401 || err?.code === "AUTH_REQUIRED") {
        setHasAuthenticatedSession(false);
        setTgUser(null);
        setWalletBalance(0);
        setOrders([]);
        setDeposits([]);
        try {
          window.sessionStorage?.removeItem("birrdrop_had_session_v1");
        } catch {}
        setWalletAuthNotice("Session expired. Please sign in to continue.");
      }
      throw err;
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
    fields,
    verifiedNickname
  }) => {
    if (!tgUser?.id) {
      setSignInModalOpen(true);
      showToast("Please sign in to place an order.", true);
      return;
    }
    if (submittingOrderRef.current) return;
    submittingOrderRef.current = true;
    setSubmittingOrder(true);
    const idempotencyKey = `chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      // Pre-checkout live stock re-check (bypasses Edge/Redis cache; never lets buyers order OOS items)
      const freshCatalog = await loadCatalog({ silent: true, fresh: true }).catch(() => null);
      if (Array.isArray(freshCatalog)) {
        const freshProd = freshCatalog.find((p) => String(p.id) === String(productId));
        if (!freshProd) {
          const msg = "This product is no longer available.";
          showToast(msg, true);
          throw new Error(msg);
        }
        const freshPkg = (freshProd.packages || []).find((k) => String(k.id) === String(packageId));
        const prodOos =
          freshProd.inStock === false ||
          Number(freshProd.availableStock ?? freshProd.stock ?? 0) <= 0;
        const pkgOos =
          freshPkg &&
          (freshPkg.inStock === false ||
            (typeof freshPkg.stock === "number" && freshPkg.stock <= 0));
        if (prodOos || pkgOos) {
          const msg = "Sorry, this item just went out of stock.";
          showToast(msg, true);
          throw new Error(msg);
        }
      }

      const res = await createOrder({
        telegramId: String(tgUser.id),
        user: tgUser,
        productId,
        packageId,
        targetAccount,
        idempotencyKey,
        ...(userId ? { userId } : {}),
        ...(zoneId ? { zoneId } : {}),
        ...(server ? { server } : {}),
        ...(fields && typeof fields === "object" && !Array.isArray(fields) ? { fields } : {}),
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
      submittingOrderRef.current = false;
      setSubmittingOrder(false);
    }
  };

  const handleBuyGeminiOrder = async (payload) => {
    if (!tgUser?.id) {
      setSignInModalOpen(true);
      showToast("Please sign in to place an order.", true);
      return;
    }
    if (submittingOrderRef.current) return;
    submittingOrderRef.current = true;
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
      submittingOrderRef.current = false;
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
    if (!order?.id) return;
    setRefreshingSupplierOrderId(order.id);
    try {
      const ctId = order?.cheaptools?.orderId;
      if (ctId) {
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
          return;
        }
      }
      await syncAccount();
      showToast("Checked latest order status.");
    } catch (err) {
      showToast(err.message || "Could not check order status.", true);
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

  // Single source of truth: visible categories saved in birrdrop:catalog (exact Admin order).
  // Falls back to STOREFRONT_CATEGORIES only when catalog has not hydrated yet.
  const activeCategories = useMemo(() => {
    if (Array.isArray(categorySummaries)) {
      if (categorySummaries.length > 0) {
        return [...categorySummaries]
          .filter((c) => c && c.visible !== false)
          .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
          .map((c) => ({
            ...c,
            id: String(c.slug || c.id || ""),
            slug: String(c.slug || c.id || ""),
            name: String(c.name || c.label || "").trim(),
            label: String(c.name || c.label || "").trim(),
            shortLabel: String(c.shortLabel || c.name || c.label || "").trim(),
            icon: String(c.icon || c.slug || c.id || "folder").trim()
          }));
      }
      if (fullCatalogLoadedRef.current) return [];
    }
    return STOREFRONT_CATEGORIES;
  }, [categorySummaries]);

  const groupedCatalog = useMemo(
    () => buildGroupedCatalog(allProducts, Date.now(), activeCategories),
    [allProducts, activeCategories]
  );

  // Visible storefront filter pills & homepage shelves from birrdrop:catalog (exact Admin order).
  const activeStorefrontFilters = useMemo(() => {
    if (Array.isArray(storefrontFilters)) {
      return [...storefrontFilters]
        .filter((f) => f && f.visible !== false)
        .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    }
    // Safe initial cold-load fallback before first API response arrives
    return [
      {
        id: "filter-popular",
        label: "Popular",
        slug: "popular",
        type: "flag",
        placement: "home_shelf",
        config: { flag: "popular" },
        sortOrder: 0,
        visible: true
      }
    ];
  }, [storefrontFilters]);

  const topBarFilters = useMemo(
    () =>
      activeStorefrontFilters.filter(
        (f) => (f.placement || (f.type === "category" ? "top_bar" : "home_shelf")) === "top_bar"
      ),
    [activeStorefrontFilters]
  );

  const homeShelves = useMemo(() => {
    const shelfFilters = activeStorefrontFilters.filter(
      (f) => (f.placement || (f.type === "category" ? "top_bar" : "home_shelf")) === "home_shelf"
    );
    return shelfFilters
      .map((filter) => {
        const allMatches = buildGroupedShelfForFilter(
          groupedCatalog,
          filter,
          activeCategories,
          { limit: Infinity }
        );
        const items = allMatches.slice(0, 12);
        return {
          id: `filter:${filter.slug}`,
          slug: filter.slug,
          filter,
          title: filter.label,
          items,
          totalCount: allMatches.length
        };
      })
      .filter((s) => s.items.length > 0);
  }, [activeStorefrontFilters, groupedCatalog, activeCategories]);

  const categoryRows = useMemo(
    () => buildCategoryRows(groupedCatalog, activeCategories),
    [groupedCatalog, activeCategories]
  );

  const categoryCounts = useMemo(() => {
    const map = {};
    for (const cat of activeCategories) map[cat.id] = 0;
    for (const f of topBarFilters) {
      map[`filter:${f.slug}`] = buildGroupedShelfForFilter(
        groupedCatalog,
        f,
        activeCategories,
        { limit: Infinity }
      ).length;
    }
    if (groupedCatalog.length > 0 && fullCatalogLoadedRef.current) {
      for (const g of groupedCatalog) {
        map[g.categoryId] = (map[g.categoryId] || 0) + 1;
      }
      return map;
    }
    if (Array.isArray(categorySummaries) && categorySummaries.length > 0) {
      for (const c of categorySummaries) {
        const key = String(c?.slug || c?.id || "");
        if (key && c.itemCount !== undefined) map[key] = Number(c.itemCount || 0);
      }
      if (Object.values(map).some((v) => v > 0)) return map;
    }
    for (const g of groupedCatalog) {
      map[g.categoryId] = (map[g.categoryId] || 0) + 1;
    }
    return map;
  }, [groupedCatalog, categorySummaries, activeCategories, topBarFilters]);

  const openGroup = useCallback((group, packageId = null) => {
    if (!group) return;
    setSelectedGroupKey(group.groupKey);
    setSelectedProduct(group.representativeProduct || group.members?.[0] || null);
    setSelectedPackageId(packageId);
    window.scrollTo({ top: 0 });
  }, []);

  const openProduct = useCallback(
    (product, packageId = null) => {
      if (!product) return;
      const { groupKey } = classifyProductGroup(product);
      const resolvedCat = resolveProductCategorySlug(product, activeCategories);
      const matchingGroup =
        groupedCatalog.find((g) => (g.members || []).some((m) => String(m.id) === String(product.id))) ||
        groupedCatalog.find((g) => g.groupKey === `${resolvedCat}--${groupKey}` || g.groupKey === groupKey) ||
        null;
      setSelectedGroupKey(matchingGroup ? matchingGroup.groupKey : null);
      setSelectedProduct(product);
      setSelectedPackageId(packageId);
      window.scrollTo({ top: 0 });
    },
    [groupedCatalog, activeCategories]
  );

  const closeProduct = useCallback(() => {
    setSelectedGroupKey(null);
    setSelectedProduct(null);
    setSelectedPackageId(null);
  }, []);

  // Support Telegram Mini App & web deep-links: ?startapp=product_<id> or tgWebAppStartParam=product_<id>
  const handledStartParamRef = useRef(false);
  useEffect(() => {
    if (handledStartParamRef.current || !Array.isArray(allProducts) || allProducts.length === 0) {
      return;
    }
    const qs = new URLSearchParams(window.location.search || "");
    const rawParam = String(
      window.Telegram?.WebApp?.initDataUnsafe?.start_param ||
        qs.get("tgWebAppStartParam") ||
        qs.get("startapp") ||
        ""
    ).trim();
    if (!rawParam.startsWith("product_")) {
      handledStartParamRef.current = true;
      return;
    }
    const targetId = rawParam.slice("product_".length).trim();
    const matched = allProducts.find((p) => String(p.id) === targetId);
    if (matched) {
      handledStartParamRef.current = true;
      setActiveTab("store");
      openProduct(matched);
    }
  }, [allProducts, openProduct]);

  const scrollToCatalog = useCallback(() => {
    window.requestAnimationFrame(() => {
      catalogRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, []);

  const handleSelectCategory = useCallback(
    (catId) => {
      setSearchQuery("");
      setExpandedCategoryId(null);
      const nextId = catId || "all";
      setActiveCategoryId(nextId);
      if (nextId !== "all") {
        loadCategoryProducts(nextId);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [loadCategoryProducts]
  );

  const handleHeroPick = useCallback(
    (catId) => {
      setSearchQuery("");
      setExpandedCategoryId(null);
      const nextId = catId || "all";
      setActiveCategoryId(nextId);
      if (nextId !== "all") {
        loadCategoryProducts(nextId);
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [loadCategoryProducts]
  );

  const handleBackFromExpanded = useCallback(() => {
    setExpandedCategoryId(null);
    setActiveCategoryId("all");
    scrollToCatalog();
  }, [scrollToCatalog]);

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
    if (String(targetId).startsWith("filter:")) {
      const slug = String(targetId).slice("filter:".length);
      const matchedFilter = activeStorefrontFilters.find((f) => f.slug === slug);
      if (!matchedFilter) return null;
      const items = buildGroupedShelfForFilter(
        groupedCatalog,
        matchedFilter,
        activeCategories,
        { limit: Infinity }
      );
      return {
        id: targetId,
        title: matchedFilter.label,
        items
      };
    }
    const meta = activeCategories.find((c) => c.id === targetId || c.slug === targetId);
    const items = sortGroupsOutOfStockLast(
      groupedCatalog.filter((g) => g.categoryId === targetId)
    );
    return {
      id: targetId,
      title: meta?.label || meta?.name || targetId,
      items
    };
  }, [expandedCategoryId, activeCategoryId, groupedCatalog, activeCategories, activeStorefrontFilters]);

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

  // Only hide the in-app header Back button when running inside a real Telegram Mini App
  // WebView (initData or known platform like "android"/"ios") whose native BackButton is supported.
  // Standalone web/PWA sessions ALWAYS keep the visible in-app Back button on inner pages.
  const telegramWebApp =
    telegram.tg || (typeof window !== "undefined" ? window.Telegram?.WebApp || null : null);
  const hasNativeBackButton = Boolean(
    telegram.hasNativeBackButton || hasTelegramBackButton(telegramWebApp)
  );

  // Show header Back button in standalone browser mode on any sub-page (never on root Storefront)
  const isOnSubPage = Boolean(
    pdpOpen ||
      (activeTab === "store" &&
        Boolean(expandedCategoryId || activeCategoryId !== "all" || searchOpen || isSearching)) ||
      activeTab === "wallet" ||
      activeTab === "orders" ||
      activeTab === "account"
  );
  const showWebHeaderBack = !hasNativeBackButton && isOnSubPage;

  const restoreFromDepositFlow = useCallback(() => {
    const ret = returnFromDeposit;
    setReturnFromDeposit(null);
    if (ret?.fromPdp && (ret.groupKey || ret.product)) {
      setActiveTab("store");
      setSelectedGroupKey(ret.groupKey || null);
      setSelectedProduct(ret.product || null);
      setSelectedPackageId(ret.packageId || null);
      window.scrollTo({ top: 0 });
      return;
    }
    setActiveTab(ret?.fromTab || "store");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [returnFromDeposit]);

  const handleWebHeaderBack = useCallback(() => {
    if (signInModalOpen) {
      setSignInModalOpen(false);
      return;
    }
    if (pdpOpen) {
      closeProduct();
      return;
    }
    if (activeTab === "wallet" && returnFromDeposit) {
      restoreFromDepositFlow();
      return;
    }
    if (activeTab === "orders" && selectedOrderId) {
      setSelectedOrderId(null);
      return;
    }
    if (activeTab === "store" && (searchOpen || isSearching)) {
      setSearchQuery("");
      setSearchOpen(false);
      return;
    }
    if (activeTab === "store" && (expandedCategoryId || activeCategoryId !== "all")) {
      setExpandedCategoryId(null);
      setActiveCategoryId("all");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    // Direct-link / sub-tab fallback: safely return to main Storefront instead of leaving the site
    setReturnFromDeposit(null);
    setSelectedOrderId(null);
    setExpandedCategoryId(null);
    setActiveCategoryId("all");
    setActiveTab("store");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [
    signInModalOpen,
    pdpOpen,
    closeProduct,
    activeTab,
    returnFromDeposit,
    restoreFromDepositFlow,
    selectedOrderId,
    searchOpen,
    isSearching,
    expandedCategoryId,
    activeCategoryId
  ]);

  // Unified Telegram Native BackButton across every non-root view or overlay:
  // SignInModal -> PDP -> Deposit flow (from PDP / Top-Up) -> Order Details -> Search -> See all / Category
  // Hidden on root bottom-nav screens (Store, Wallet, Orders, Account) so Telegram shows "X Close".
  const canGoBackInTelegram = Boolean(
    signInModalOpen ||
      pdpOpen ||
      (activeTab === "wallet" && Boolean(returnFromDeposit)) ||
      (activeTab === "orders" && Boolean(selectedOrderId)) ||
      (activeTab === "store" &&
        Boolean(searchOpen || isSearching || expandedCategoryId || activeCategoryId !== "all"))
  );

  const nativeBackHandlerRef = useRef(null);
  nativeBackHandlerRef.current = () => {
    if (signInModalOpen) {
      setSignInModalOpen(false);
      return;
    }
    if (pdpOpen) {
      closeProduct();
      return;
    }
    if (activeTab === "wallet" && returnFromDeposit) {
      restoreFromDepositFlow();
      return;
    }
    if (activeTab === "orders" && selectedOrderId) {
      setSelectedOrderId(null);
      return;
    }
    if (activeTab === "store" && (searchOpen || isSearching)) {
      setSearchQuery("");
      setSearchOpen(false);
      return;
    }
    if (expandedCategoryId || activeCategoryId !== "all") {
      handleBackFromExpanded();
    }
  };

  // Single stable BackButton click listener (never hides/flickers when state updates while canGoBack stays true)
  useEffect(() => {
    const backBtn = hasNativeBackButton ? telegramWebApp?.BackButton : null;
    if (!backBtn) return undefined;

    const stableHandler = () => {
      nativeBackHandlerRef.current?.();
    };
    backBtn.onClick(stableHandler);
    return () => {
      try {
        backBtn.offClick(stableHandler);
        backBtn.hide();
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [hasNativeBackButton, telegramWebApp]);

  // Toggle native BackButton visibility strictly when canGoBack transitions
  useEffect(() => {
    const backBtn = hasNativeBackButton ? telegramWebApp?.BackButton : null;
    if (!backBtn) return;
    try {
      if (canGoBackInTelegram) {
        backBtn.show();
      } else {
        backBtn.hide();
      }
    } catch {
      // Ignore outside strict Telegram clients
    }
  }, [hasNativeBackButton, telegramWebApp, canGoBackInTelegram]);

  const goToTab = (tab) => {
    setReturnFromDeposit(null);
    setSelectedGroupKey(null);
    setSelectedProduct(null);
    setSelectedPackageId(null);
    if (tab !== "orders") setSelectedOrderId(null);
    if (tab === "account") setAccountMounted(true);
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

  const openTopUpFlow = (fromContext = null) => {
    const returnCtx =
      fromContext ||
      (pdpOpen
        ? {
            fromPdp: true,
            groupKey: selectedGroupKey,
            product: selectedProduct,
            packageId: selectedPackageId
          }
        : activeTab !== "wallet"
        ? { fromTab: activeTab }
        : null);
    setSelectedGroupKey(null);
    setSelectedProduct(null);
    setSelectedPackageId(null);
    setSelectedOrderId(null);
    setReturnFromDeposit(returnCtx);
    setActiveTab("wallet");
    window.scrollTo({ top: 0 });
    syncAccount().catch(() => {});
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const el = document.getElementById("wallet-topup-section");
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }, 60);
    });
  };

  const isDesktopSignedIn = Boolean(
    isTelegramMiniApp() || (hasAuthenticatedSession && tgUser && tgUser.id)
  );

  return (
    <div className={`app-shell ${pdpOpen ? "pdp-open" : ""}`}>
      {!pdpOpen && (
        <Header
          walletBalance={walletBalance}
          isSignedIn={isDesktopSignedIn}
          onOpenSignIn={() => setSignInModalOpen(true)}
          onOpenWallet={() => goToTab("wallet")}
          onTopUp={openTopUpFlow}
          activeTab={activeTab}
          onChangeTab={goToTab}
          hasActiveOrders={hasActiveOrders}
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
        <ProductErrorBoundary
          resetKey={`${activeProduct?.id || ""}:${activeGroup?.groupKey || ""}:${selectedPackageId || ""}`}
          onBack={closeProduct}
        >
          <ProductDetailPage
            product={activeProduct}
            group={activeGroup}
            initialPackageId={selectedPackageId}
            walletBalance={walletBalance}
            submitting={submittingOrder}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            activeOrdersCount={activeOrdersCount}
            pendingDepositsCount={pendingDepositsCount}
            hideBackButton={hasNativeBackButton}
            onBack={closeProduct}
            onBuy={handleBuyPackage}
            onOpenWallet={() => openTopUpFlow()}
            onOpenOrders={() => goToTab("orders")}
          />
        </ProductErrorBoundary>
      ) : (
        <main className="main">
          {activeTab === "store" ? (
            <>
              {/* 1. Promo Banner — visible across All and every category view (hidden only while searching) */}
              {!isSearching && <Hero onPick={handleHeroPick} />}

              {/* 2. Sticky single-row Category Chips (direct child of .main so sticky persists across entire scroll) */}
              <div ref={catalogRef} className="catalog-anchor" aria-hidden="true" />
              <CategoryGrid
                categories={activeCategories}
                topBarFilters={topBarFilters}
                activeCategoryId={expandedCategoryId || activeCategoryId}
                counts={categoryCounts}
                loading={loadingCategories && loadingProducts}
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

              {activeCategoryGrid &&
              loadingCategoryId === activeCategoryGrid.id &&
              activeCategoryGrid.items.length === 0 ? (
                <ShelfSkeleton layout="grid" title={activeCategoryGrid.title} count={6} />
              ) : loadingProducts && allProducts.length === 0 ? (
                <>
                  <ShelfSkeleton layout="carousel" title="Popular" count={5} />
                  <ShelfSkeleton layout="carousel" title="Game Top-Ups" count={5} />
                </>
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
                    eagerCount={6}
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
                    eagerCount={6}
                    items={activeCategoryGrid.items}
                    onSelect={openGroup}
                  />
                )
              ) : showHomeShelves ? (
                <>
                  {/* 3. Dynamic Admin-configured Homepage Shelves (Popular, Under 600 ETB, custom shelves) in exact Admin order */}
                  {homeShelves.map((shelf, shelfIdx) => (
                    <PackageShelf
                      key={shelf.id}
                      layout="carousel"
                      title={shelf.title}
                      eagerCount={shelfIdx === 0 ? 6 : 0}
                      actionLabel={
                        shelf.totalCount > shelf.items.length || shelf.filter.type !== "manual"
                          ? "See all"
                          : undefined
                      }
                      onAction={
                        shelf.totalCount > shelf.items.length || shelf.filter.type !== "manual"
                          ? () => {
                              setExpandedCategoryId(shelf.id);
                              setActiveCategoryId(shelf.id);
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }
                          : undefined
                      }
                      items={shelf.items}
                      onSelect={openGroup}
                    />
                  ))}

                  {/* 4. One horizontal row per visible category in exact Admin order */}
                  {categoryRows.map((row, rowIdx) => (
                    <PackageShelf
                      key={row.id}
                      layout="carousel"
                      title={row.title}
                      eagerCount={homeShelves.length === 0 && rowIdx === 0 ? 6 : 0}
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
              isSignedIn={isDesktopSignedIn}
              authHydrated={authHydrated}
              authNotice={walletAuthNotice}
              providers={authProviders}
              authBusy={authBusy}
              onSubmitDeposit={handleSubmitDeposit}
            />
          ) : activeTab === "orders" ? (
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
                onViewProduct={(prod, pkgId) => openProduct(prod, pkgId)}
                onRefresh={handleManualOrdersRefresh}
                refreshing={refreshingAccount}
                lastSyncedAt={lastSyncedAt}
                onCancelGeminiOrder={handleCancelGeminiOrder}
                cancellingOrderId={cancellingOrderId}
                onRefreshSupplierOrder={handleRefreshCheapToolsOrder}
                refreshingSupplierOrderId={refreshingSupplierOrderId}
                isSignedIn={isDesktopSignedIn}
                providers={authProviders}
                authBusy={authBusy}
                onGoogleCredential={handleGoogleCredential}
                onSignIn={() => setSignInModalOpen(true)}
                onBrowseStore={() => goToTab("store")}
              />
            </>
          ) : null}

          {/* Keep AccountTab mounted once visited so switching tabs never destroys/re-fetches the Google GIS iframe */}
          {accountMounted && (
            <div hidden={activeTab !== "account"}>
              <AccountTab
                user={tgUser}
                walletBalance={walletBalance}
                orders={orders}
                isMockUser={telegram.isMockUser}
                isSignedIn={isDesktopSignedIn}
                authHydrated={authHydrated}
                providers={authProviders}
                authBusy={authBusy}
                authError={authError}
                linkToken={pendingLinkToken}
                onGoogleCredential={handleGoogleCredential}
                onStartGoogleLink={handleStartGoogleLink}
                onCompleteGoogleLink={handleCompleteGoogleLink}
                onLogout={handleLogout}
              />
            </div>
          )}
        </main>
      )}

      <SignInModal
        open={signInModalOpen}
        onClose={() => setSignInModalOpen(false)}
        providers={authProviders}
        nextPath={`/?tab=${activeTab}`}
        onGoogleCredential={handleGoogleCredential}
        busy={authBusy}
        error={authError}
      />

      {!pdpOpen && (
        <DesktopFooter onSelectCategory={handleSelectCategory} onChangeTab={goToTab} />
      )}

      {!pdpOpen && activeTab !== "account" && (
        <SupportFab orderId={activeTab === "orders" ? selectedOrderId : null} />
      )}

      <BottomNav active={activeTab} onChange={goToTab} hasActiveOrders={hasActiveOrders} />
    </div>
  );
}
