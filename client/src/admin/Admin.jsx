import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Boxes,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  FileDown,
  Image as ImageIcon,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  MoreHorizontal,
  Package,
  Pencil,
  Power,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  KeyRound,
  ShoppingCart,
  Trash2,
  Users,
  Wallet,
  X
} from "lucide-react";
import {
  adminApi,
  checkAdminSession,
  loginAdminWithRecoveryToken,
  loginAdminWithTotp,
  logoutAdmin
} from "./adminApi.js";
import { downloadSourcePricesPdf } from "./exportSourcePricesPdf.js";
import {
  downloadDepositsReportPdf,
  downloadOrdersReportPdf
} from "./exportAdminReportsPdf.js";
import ProductEditorModal from "./ProductEditorModal.jsx";
import DashboardHub, { formatRelativeSync } from "./DashboardHub.jsx";
import BuyersHub from "./BuyersHub.jsx";
import CategoriesPanel from "./CategoriesPanel.jsx";
import StorefrontFiltersPanel from "./StorefrontFiltersPanel.jsx";
import AdminAgentDrawer from "./AdminAgentDrawer.jsx";
import GeminiCdkPanel from "./GeminiCdkPanel.jsx";
import CheapToolsCatalogPanel from "./CheapToolsCatalogPanel.jsx";
const FazerCardsPanel = lazy(() => import("./FazerCardsPanel.jsx"));
import BulkEpinPanel from "./BulkEpinPanel.jsx";
import { useConfirmDialog } from "./ConfirmDialog.jsx";
import AdminErrorBoundary from "./AdminErrorBoundary.jsx";
import Art from "../components/Art.jsx";
import BrandWordmark from "../components/BrandWordmark.jsx";
import { brandFor } from "../utils/brand.js";
import { isTelegramMiniApp } from "../utils/telegram.js";
import { formatAutoSyncAgo, useAutoSync } from "../utils/useAutoSync.js";
import "./admin.css";

const etb = (n) => `${Number(n || 0).toLocaleString("en-US")} ETB`;
const isPendingDeposit = (status) => status === "pending" || status === "pending_review";
const when = (iso) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function getPhase1Meta(d) {
  const audit = d.linksEtAudit || null;
  const hasShot = Boolean(d.hasReceiptProof || d.receiptProof);
  const isScreenshotOnly =
    !d.submittedReference && (hasShot || /^SCREENSHOT-/i.test(String(d.referenceId || "")));

  let badge = null;
  let tone = "muted";

  if (d.phase1Passed || d.verificationStatus === "phase1_passed") {
    badge = "Phase 1: Passed";
    tone = "passed";
  } else if (
    d.verificationStatus === "config_missing" ||
    audit?.errorCode === "missing_api_key"
  ) {
    badge = "Phase 1: API Key Missing";
    tone = "failed";
  } else if (
    d.verificationStatus === "bank_timeout" ||
    audit?.timedOut ||
    audit?.error === "timeout"
  ) {
    badge = "Phase 1: Bank Timeout";
    tone = "review";
  } else if (d.verificationStatus === "failed") {
    badge = "Phase 1: Failed";
    tone = "failed";
  } else if (isScreenshotOnly) {
    badge = "Screenshot Only";
    tone = "shot";
  } else if (d.status === "pending_review" || audit) {
    badge = "Phase 1: Needs Review";
    tone = "review";
  } else if (d.status === "pending") {
    badge = "Phase 1: Needs Review";
    tone = "review";
  }

  // Build concise summary of links.et matched amount / receiver / sender
  const parts = [];
  const matchedAmt =
    audit?.amountCheck?.paid ?? audit?.amount ?? (d.phase1Passed ? d.settledAmount : null);
  if (matchedAmt != null && Number.isFinite(Number(matchedAmt))) {
    parts.push(`${Number(matchedAmt).toLocaleString("en-US")} ETB`);
  }
  const receiverLabel = audit?.receiver || audit?.receiverAccount || null;
  if (receiverLabel) {
    parts.push(`→ ${receiverLabel}`);
  }
  if (audit?.sender) {
    parts.push(`From ${audit.sender}`);
  }

  let summary = parts.join(" · ");
  if (!summary && audit?.upstreamReason === "provider_needs_full_url") {
    summary = "Screenshot needs manual suffix check";
  } else if (!summary && audit?.error) {
    summary = `Check skipped: ${audit.error}`;
  } else if (!summary && d.verificationMessage && !d.phase1Passed) {
    summary = d.verificationMessage;
  }

  return { badge, tone, summary };
}

function ReceiptLightboxModal({ deposit, busy, onClose, onApprove, onReject }) {
  const [imgUrl, setImgUrl] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let objectUrl = null;
    setLoading(true);
    setError("");
    setImgUrl(null);

    async function loadProof() {
      try {
        const res = await fetch(`/api/admin/deposits/${encodeURIComponent(deposit.id)}/proof`, {
          credentials: "include"
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Could not load receipt (${res.status})`);
        }
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        if (active) setImgUrl(objectUrl);
      } catch (err) {
        if (active) setError(err.message || "Could not load receipt screenshot.");
      } finally {
        if (active) setLoading(false);
      }
    }

    loadProof();

    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      active = false;
      window.removeEventListener("keydown", onKeyDown);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [deposit.id, onClose]);

  const p1 = getPhase1Meta(deposit);
  const audit = deposit.linksEtAudit || null;
  const awaiting = isPendingDeposit(deposit.status);

  return (
    <div
      className="adm-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Receipt screenshot for ${deposit.referenceId}`}
      onClick={onClose}
      data-testid="admin-receipt-lightbox"
    >
      <div className="adm-lightbox-card" onClick={(e) => e.stopPropagation()}>
        <div className="adm-lightbox-head">
          <div>
            <h3>Receipt Proof · {etb(deposit.amount)}</h3>
            <p>
              {deposit.method} · <code>{deposit.referenceId}</code> · {deposit.buyerName || deposit.userLabel}
            </p>
          </div>
          <button
            type="button"
            className="adm-lightbox-close"
            onClick={onClose}
            aria-label="Close receipt viewer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="adm-lightbox-stage">
          {loading ? (
            <div className="adm-lightbox-state">
              <Loader2 size={20} className="spin" />
              <span>Loading receipt screenshot…</span>
            </div>
          ) : error ? (
            <div className="adm-lightbox-state err">
              <span>{error}</span>
            </div>
          ) : (
            <img
              src={imgUrl}
              alt={`Deposit receipt ${deposit.referenceId}`}
              className="adm-lightbox-img"
              data-testid="admin-lightbox-image"
            />
          )}
        </div>

        <div className="adm-lightbox-meta">
          {p1.badge && <span className={`adm-p1-badge ${p1.tone}`}>{p1.badge}</span>}
          {p1.summary && <span className="adm-lightbox-summary">{p1.summary}</span>}
          {audit?.fetchedAt && (
            <span className="adm-lightbox-ts">Checked {when(audit.fetchedAt)}</span>
          )}
        </div>

        <div className="adm-lightbox-foot">
          <div className="adm-lightbox-foot-left">
            {imgUrl && (
              <a
                href={imgUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-small"
              >
                Open full size
              </a>
            )}
          </div>
          <div className="adm-lightbox-foot-right">
            {awaiting && (
              <>
                <button
                  type="button"
                  className="btn-small adm-btn-approve"
                  disabled={busy}
                  onClick={async () => {
                    await onApprove(deposit);
                    onClose();
                  }}
                >
                  Approve &amp; Credit
                </button>
                <button
                  type="button"
                  className="btn-small adm-btn-reject"
                  disabled={busy}
                  onClick={async () => {
                    await onReject(deposit);
                    onClose();
                  }}
                >
                  Reject
                </button>
              </>
            )}
            <button type="button" className="btn-small" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Login({ totpConfigured = true, onDone }) {
  const [code, setCode] = useState("");
  const [showRecovery, setShowRecovery] = useState(!totpConfigured);
  const [recoveryToken, setRecoveryToken] = useState("");
  const [error, setError] = useState("");
  const [retrySec, setRetrySec] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!totpConfigured) setShowRecovery(true);
  }, [totpConfigured]);

  useEffect(() => {
    if (retrySec <= 0) return undefined;
    const id = window.setInterval(() => {
      setRetrySec((cur) => (cur > 1 ? cur - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [retrySec]);

  const handleCodeChange = (raw) => {
    const digits = String(raw || "").replace(/\D+/g, "").slice(0, 6);
    setCode(digits);
    if (error) setError("");
  };

  const submitTotp = async (e) => {
    e.preventDefault();
    if (code.length !== 6 || busy || retrySec > 0) return;
    setBusy(true);
    setError("");
    try {
      await loginAdminWithTotp(code);
      onDone();
    } catch (err) {
      if (err.status === 429 && err.retryAfterSec) {
        setRetrySec(err.retryAfterSec);
      }
      setError(err.message || "Invalid authenticator code.");
    } finally {
      setBusy(false);
    }
  };

  const submitRecovery = async (e) => {
    e.preventDefault();
    if (!recoveryToken.trim() || busy || retrySec > 0) return;
    setBusy(true);
    setError("");
    try {
      await loginAdminWithRecoveryToken(recoveryToken.trim());
      setRecoveryToken("");
      onDone();
    } catch (err) {
      if (err.status === 429 && err.retryAfterSec) {
        setRetrySec(err.retryAfterSec);
      }
      setError(err.message || "Invalid recovery token.");
    } finally {
      setBusy(false);
    }
  };

  const retryLabel =
    retrySec > 0
      ? `Try again in ${Math.floor(retrySec / 60)}:${String(retrySec % 60).padStart(2, "0")}`
      : "";

  return (
    <div className="adm-login">
      <div className="adm-login-card" data-testid="admin-login-card">
        <div className="adm-login-brand">
          <BrandWordmark suffix="admin" />
        </div>

        <div className="adm-login-head">
          <h1>Admin sign in</h1>
          <p>Enter the 6-digit code from your authenticator app.</p>
        </div>

        <form onSubmit={submitTotp} className="adm-login-form">
          <label className="adm-login-label" htmlFor="admin-totp-code">
            Authenticator code
          </label>
          <input
            id="admin-totp-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            className="adm-totp-input"
            value={code}
            onChange={(e) => handleCodeChange(e.target.value)}
            onPaste={(e) => {
              e.preventDefault();
              handleCodeChange(e.clipboardData.getData("text"));
            }}
            disabled={busy || !totpConfigured}
            autoFocus={totpConfigured}
            data-testid="admin-totp-input"
          />

          {!totpConfigured && (
            <p className="adm-login-note">
              Authenticator login is not configured yet. Use your recovery token below.
            </p>
          )}

          {error && (
            <p className="adm-login-error" role="alert" data-testid="admin-login-error">
              {error}
              {retryLabel ? ` (${retryLabel})` : ""}
            </p>
          )}

          <button
            type="submit"
            className="adm-login-submit"
            disabled={busy || !totpConfigured || code.length !== 6 || retrySec > 0}
            data-testid="admin-totp-submit"
          >
            {busy && !showRecovery ? "Verifying…" : "Verify & Sign in"}
          </button>
        </form>

        <div className="adm-login-recovery">
          <button
            type="button"
            className="adm-login-recovery-toggle"
            onClick={() => {
              setShowRecovery((v) => !v);
              setError("");
            }}
            aria-expanded={showRecovery}
            data-testid="admin-recovery-toggle"
          >
            Lost authenticator? Use recovery token
          </button>

          {showRecovery && (
            <form onSubmit={submitRecovery} className="adm-login-recovery-form">
              <label className="adm-login-label" htmlFor="admin-recovery-token">
                Recovery token
              </label>
              <input
                id="admin-recovery-token"
                type="password"
                className="input"
                autoComplete="current-password"
                placeholder="Enter recovery token"
                value={recoveryToken}
                onChange={(e) => {
                  setRecoveryToken(e.target.value);
                  if (error) setError("");
                }}
                disabled={busy}
                data-testid="admin-recovery-input"
              />
              <button
                type="submit"
                className="adm-login-recovery-btn"
                disabled={busy || !recoveryToken.trim() || retrySec > 0}
                data-testid="admin-recovery-submit"
              >
                {busy ? "Verifying…" : "Sign in with recovery token"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

function AdminProductThumb({ product }) {
  const brand = brandFor(product);
  const src = product?.imageUrl ? String(product.imageUrl).trim() : brand?.image || null;
  const isLogo = !product?.imageUrl && Boolean(brand?.isBrandLogo);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  return (
    <span
      className={`adm-prod-thumb ${isLogo ? "is-logo" : ""}`}
      data-testid={`admin-prod-thumb-${product?.id}`}
    >
      {src && !broken ? (
        <img
          src={src}
          alt={product?.name || ""}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
        />
      ) : (
        <ImageIcon size={16} strokeWidth={1.8} className="adm-prod-thumb-placeholder" aria-hidden="true" />
      )}
    </span>
  );
}

function KpiStat({ label, value, sub, hot, wide, testId }) {
  return (
    <div className={`adm-kpi-cell ${hot ? "hot" : ""} ${wide ? "wide" : ""}`} data-testid={testId}>
      <span className="adm-kpi-label">{label}</span>
      <b className="adm-kpi-value">{value}</b>
      {sub ? <span className="adm-kpi-sub">{sub}</span> : null}
    </div>
  );
}

const NAV_GROUPS = [
  {
    title: "Operations",
    items: [
      { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
      { key: "deposits", label: "Deposits", icon: Wallet },
      { key: "orders", label: "Orders", icon: ShoppingCart },
      { key: "users", label: "Buyers", icon: Users }
    ]
  },
  {
    title: "Catalog & Suppliers",
    items: [
      { key: "products", label: "Products", icon: Package },
      { key: "storefront", label: "Storefront & Categories", icon: Boxes },
      { key: "cheaptools", label: "CheapTools Catalog", icon: Boxes },
      { key: "bulkepin", label: "Bulk Epin", icon: CreditCard },
      { key: "fazercards", label: "FazerCards", icon: CreditCard },
      { key: "gemini", label: "Gemini CDKs", icon: KeyRound }
    ]
  },
  {
    title: "Settings",
    items: [{ key: "settings", label: "Store Settings", icon: Landmark }]
  }
];

const PAGE_TITLES = {
  dashboard: "Dashboard",
  deposits: "Deposits",
  orders: "Orders",
  users: "Buyers",
  products: "Products",
  storefront: "Storefront & Categories",
  cheaptools: "CheapTools Catalog",
  bulkepin: "Bulk Epin",
  fazercards: "FazerCards",
  gemini: "Gemini CDKs",
  settings: "Store Settings"
};

function BuyerCell({ name, username, telegramId, fallback }) {
  return (
    <div className="adm-buyer">
      <span className="strong">{name || fallback || "Buyer"}</span>
      <span className="adm-buyer-handle">
        {username ? `@${username}` : "No @username"}
      </span>
      <span className="adm-buyer-id">
        ID: <code>{telegramId}</code>
      </span>
    </div>
  );
}

const TAG = { pending: "wait", approved: "good", rejected: "bad" };
const ORDER_TAG = {
  pending_approval: "wait",
  approved_failed: "bad",
  "Pending Fulfillment": "wait",
  Processing: "info",
  "Manual Review": "bad",
  Delivered: "good",
  Refunded: "bad"
};
const ORDER_LABEL = {
  pending_approval: "Pending Approval",
  approved_failed: "Approved · Failed"
};
const isOpenOrder = (status) =>
  status === "pending_approval" ||
  status === "approved_failed" ||
  status === "Pending Fulfillment" ||
  status === "Processing" ||
  status === "Manual Review";

const isHeldForSupplierBalance = (o) =>
  Boolean(
    o &&
      o.status === "Processing" &&
      (o.holdReason === "insufficient_supplier_balance" ||
        o.bulkepin?.status === "held_insufficient_balance" ||
        o.cheaptools?.status === "held_insufficient_balance")
  );

function AdminWorkspace() {
  const { confirm, ConfirmModal } = useConfirmDialog();
  const [authed, setAuthed] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [totpConfigured, setTotpConfigured] = useState(true);
  const [tab, setTab] = useState("dashboard");
  const [depositFilter, setDepositFilter] = useState("all");
  const [orderFilter, setOrderFilter] = useState("all");
  const [summary, setSummary] = useState(null);
  const [deposits, setDeposits] = useState([]);
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [categoriesList, setCategoriesList] = useState([]);
  const [storefrontFilters, setStorefrontFilters] = useState([]);
  const [productSearch, setProductSearch] = useState("");
  const [productCategoryFilter, setProductCategoryFilter] = useState("all");
  const [productSupplierFilter, setProductSupplierFilter] = useState("all");
  const [productStatusFilter, setProductStatusFilter] = useState("all"); // all | visible | hidden | oos | low
  const [productSort, setProductSort] = useState("default"); // default | name_asc | price_asc | price_desc | stock_asc | stock_desc
  const [exportSupplier, setExportSupplier] = useState("all");
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingOrdersPdf, setExportingOrdersPdf] = useState(false);
  const [exportingDepositsPdf, setExportingDepositsPdf] = useState(false);
  const [exportVisibility, setExportVisibility] = useState("live");
  const [expandedOffersIds, setExpandedOffersIds] = useState(() => new Set());
  const [pkgDrafts, setPkgDrafts] = useState({});
  const [savingPkgKey, setSavingPkgKey] = useState(null);
  const [pricingRates, setPricingRates] = useState({ cheaptools: 200, fazercards: 200 });
  const [selectedProductIds, setSelectedProductIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkCategoryTarget, setBulkCategoryTarget] = useState("");
  const [inlinePriceEdit, setInlinePriceEdit] = useState(null); // { id, value }
  const [inlineStockEdit, setInlineStockEdit] = useState(null); // { id, value }
  const [openRowMenuId, setOpenRowMenuId] = useState(null);
  const [deletingProductConfirm, setDeletingProductConfirm] = useState(null);
  const [supplierVisibility, setSupplierVisibility] = useState({
    hideCheapTools: false,
    hideFazerCards: false,
    updatedAt: null
  });
  const [automationSettings, setAutomationSettings] = useState({
    autoApproveDeposits: false,
    autoBuyOrders: false,
    maintenanceMode: false,
    fazercardsEnabled: false,
    fazercardsEnvLocked: false,
    updatedAt: null
  });
  const [savingAutomationKey, setSavingAutomationKey] = useState(null);
  const [stockSync, setStockSync] = useState({ lastSyncedAt: null, suppliers: {}, warnings: [] });
  const [syncingStock, setSyncingStock] = useState(false);
  const [togglingSupplier, setTogglingSupplier] = useState(false);
  const [users, setUsers] = useState([]);
  const [paymentAccounts, setPaymentAccounts] = useState({
    telebirr: { accountName: "", phoneNumber: "" },
    cbe: { accountName: "", accountNumber: "" },
    updatedAt: null
  });
  const [savingAccounts, setSavingAccounts] = useState(false);
  const [accountsFeedback, setAccountsFeedback] = useState(null);
  const [storageStatus, setStorageStatus] = useState(null);
  const [linksEtConfigured, setLinksEtConfigured] = useState(true);
  const [geminiAgentConfigured, setGeminiAgentConfigured] = useState(true);
  const [agentOpen, setAgentOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [editingProduct, setEditingProduct] = useState(undefined); // undefined = closed, null = new, object = edit
  const [savingProduct, setSavingProduct] = useState(false);
  const [removingAllProducts, setRemovingAllProducts] = useState(false);
  const [launchResetOpen, setLaunchResetOpen] = useState(false);
  const [launchResetInput, setLaunchResetInput] = useState("");
  const [launchResetBusy, setLaunchResetBusy] = useState(false);
  const [launchResetError, setLaunchResetError] = useState("");
  const [viewingProofDeposit, setViewingProofDeposit] = useState(null);
  const [navOpen, setNavOpen] = useState(false);

  // The admin dashboard is always dark; restore the storefront theme when leaving.
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.getAttribute("data-theme");
    root.setAttribute("data-theme", "dark");
    return () => {
      if (prev) root.setAttribute("data-theme", prev);
      else root.removeAttribute("data-theme");
    };
  }, []);
  const loadSeqRef = useRef(0);

  const flash = (text, isError = false) => {
    setMessage({ text, isError });
    window.clearTimeout(window.__admToast);
    window.__admToast = window.setTimeout(() => setMessage(null), 3500);
  };

  const signOut = useCallback(() => {
    loadSeqRef.current++;
    logoutAdmin().catch(() => {});
    setSummary(null);
    setDeposits([]);
    setOrders([]);
    setProducts([]);
    setUsers([]);
    setLastSyncedAt(null);
    setEditingProduct(undefined);
    setMessage(null);
    setAuthed(false);
  }, []);

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current;
    if (!silent) setLoading(true);
    try {
      const snap = await adminApi.snapshot();
      if (seq !== loadSeqRef.current) return;
      setSummary(snap.summary);
      setStorageStatus(snap.storageStatus || null);
      if (typeof snap.linksEtConfigured === "boolean") {
        setLinksEtConfigured(snap.linksEtConfigured);
      }
      if (typeof snap.geminiAgentConfigured === "boolean") {
        setGeminiAgentConfigured(snap.geminiAgentConfigured);
      }
      if (snap.paymentAccounts) {
        setPaymentAccounts({
          telebirr: {
            accountName: snap.paymentAccounts.telebirr?.accountName || "",
            phoneNumber: snap.paymentAccounts.telebirr?.phoneNumber || ""
          },
          cbe: {
            accountName: snap.paymentAccounts.cbe?.accountName || "",
            accountNumber: snap.paymentAccounts.cbe?.accountNumber || ""
          },
          updatedAt: snap.paymentAccounts.updatedAt || null
        });
      }
      setDeposits(snap.deposits || []);
      setOrders(snap.orders || []);
      setProducts(snap.products || []);
      setCategoriesList(snap.categoriesList || []);
      setStorefrontFilters(snap.storefrontFilters || []);
      if (snap.supplierVisibility) {
        setSupplierVisibility({
          hideCheapTools: Boolean(snap.supplierVisibility.hideCheapTools),
          hideFazerCards: Boolean(snap.supplierVisibility.hideFazerCards),
          updatedAt: snap.supplierVisibility.updatedAt || null
        });
      }
      if (snap.automationSettings) {
        setAutomationSettings({
          autoApproveDeposits: Boolean(snap.automationSettings.autoApproveDeposits),
          autoBuyOrders: Boolean(snap.automationSettings.autoBuyOrders),
          maintenanceMode: Boolean(snap.automationSettings.maintenanceMode),
          fazercardsEnabled: Boolean(snap.automationSettings.fazercardsEnabled),
          fazercardsEnvLocked: Boolean(snap.automationSettings.fazercardsEnvLocked),
          updatedAt: snap.automationSettings.updatedAt || null
        });
      }
      if (snap.stockSync) {
        setStockSync({
          lastSyncedAt: snap.stockSync.lastSyncedAt || null,
          suppliers: snap.stockSync.suppliers || {},
          warnings: Array.isArray(snap.stockSync.warnings) ? snap.stockSync.warnings : []
        });
      }
      if (snap.pricingRates) {
        setPricingRates({
          cheaptools: Number(snap.pricingRates.cheaptools) > 0 ? Number(snap.pricingRates.cheaptools) : 200,
          fazercards: Number(snap.pricingRates.fazercards) > 0 ? Number(snap.pricingRates.fazercards) : 200
        });
      }
      setUsers(snap.users || []);
      setLastSyncedAt(new Date());
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (err.status === 401) {
        signOut();
        return;
      }
      if (!silent) flash(err.message, true);
      throw err;
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false);
    }
  }, [signOut]);

  useEffect(() => {
    let active = true;
    checkAdminSession()
      .then((res) => {
        if (!active) return;
        setTotpConfigured(res?.totpConfigured !== false);
        setAuthed(Boolean(res?.authenticated));
      })
      .catch(() => {
        if (!active) return;
        setAuthed(false);
      })
      .finally(() => {
        if (active) setSessionChecked(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!authed) return undefined;
    const onShortcut = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "k") {
        e.preventDefault();
        setAgentOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [authed]);

  // Low-bandwidth tab-aware sync strategy (protects Upstash Redis free-tier bandwidth):
  // - Live Operations (Dashboard, Deposits, Orders): gentle 3-min background poll while visible
  // - Buyers (`users`), Catalog, Storefront, Settings & Supplier tabs: manual refresh only (0 = no interval)
  const adminSyncIntervalMs = useMemo(() => {
    if (["dashboard", "deposits", "orders"].includes(tab)) return 180_000;
    return 0;
  }, [tab]);

  const {
    isSyncing: autoSyncing,
    lastSyncedAt: autoSyncedAt,
    syncNow: triggerAdminSync,
    error: adminSyncError
  } = useAutoSync(
    ({ silent }) => load({ silent }),
    adminSyncIntervalMs,
    {
      enabled: authed,
      minFocusGapMs: 60_000,
      syncOnFocus: ["dashboard", "deposits", "orders"].includes(tab)
    }
  );

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const act = async (id, fn, okText) => {
    setBusyId(id);
    loadSeqRef.current++;
    try {
      await fn();
      loadSeqRef.current++;
      flash(okText);
      await load();
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message, true);
    } finally {
      setBusyId(null);
    }
  };

  const approve = async (d) => {
    const phase1Ok = Boolean(d.phase1Passed === true || d.verificationStatus === "phase1_passed");
    if (!phase1Ok) {
      const confirmed = await confirm({
        title: "Approve unverified deposit?",
        message:
          `Phase 1 (links.et) did NOT verify this receipt.\n\n` +
          `Buyer: ${d.userLabel} (ID: ${d.telegramId})\n` +
          `Amount: ${etb(d.amount)} · Method: ${d.method}\n` +
          `Ref: ${d.referenceId}\n\n` +
          `Have you manually verified this exact transfer in your ${d.method} statement and confirmed it has not been credited before?`,
        confirmLabel: "Approve & Credit",
        danger: true
      });
      if (!confirmed) return;
      act(
        d.id,
        () => adminApi.approveDeposit(d.id, { forceApproveUnverified: true }),
        "Unverified deposit manually confirmed & wallet credited."
      );
      return;
    }
    const ok = await confirm({
      title: "Approve deposit?",
      message: `Credit ${etb(d.amount)} to ${d.userLabel} (ID: ${d.telegramId})?\nRef: ${d.referenceId} (${d.method})`,
      confirmLabel: "Approve & Credit"
    });
    if (!ok) return;
    act(d.id, () => adminApi.approveDeposit(d.id), "Deposit approved, wallet credited.");
  };

  const reject = async (d) => {
    const ok = await confirm({
      title: "Reject deposit?",
      message: `Reject ${etb(d.amount)} from ${d.userLabel} (ID: ${d.telegramId})?`,
      confirmLabel: "Reject",
      danger: true
    });
    if (!ok) return;
    act(d.id, () => adminApi.rejectDeposit(d.id), "Deposit rejected.");
  };

  const handleToggleAutomation = async (field) => {
    const nextVal = !automationSettings[field];
    const prev = automationSettings;
    setSavingAutomationKey(field);
    setAutomationSettings((cur) => ({ ...cur, [field]: nextVal }));
    try {
      const res = await adminApi.updateSettings({ [field]: nextVal });
      if (res?.settings) {
        setAutomationSettings({
          autoApproveDeposits: Boolean(res.settings.autoApproveDeposits),
          autoBuyOrders: Boolean(res.settings.autoBuyOrders),
          maintenanceMode: Boolean(res.settings.maintenanceMode),
          fazercardsEnabled: Boolean(res.settings.fazercardsEnabled),
          fazercardsEnvLocked: Boolean(res.settings.fazercardsEnvLocked),
          updatedAt: res.settings.updatedAt || null
        });
      }
      if (field === "maintenanceMode") {
        flash(
          nextVal
            ? "Maintenance Mode enabled — new checkouts are paused."
            : "Store is LIVE — checkouts resumed."
        );
      } else if (field === "fazercardsEnabled") {
        flash(
          nextVal
            ? "FazerCards enabled — FazerCards products and auto-dispatch are ON."
            : "FazerCards shut down — FazerCards-only items hidden and dispatch disabled."
        );
      } else {
        const label = field === "autoApproveDeposits" ? "Auto-Deposit" : "Auto-Buy";
        flash(`${label} switched to ${nextVal ? "AUTO" : "MANUAL"}.`);
      }
    } catch (err) {
      setAutomationSettings(prev);
      if (err.status === 401) signOut();
      else flash(err.message || "Could not update store setting.", true);
    } finally {
      setSavingAutomationKey(null);
    }
  };

  const handleSyncApiStock = async (force = false) => {
    if (syncingStock) return;
    setSyncingStock(true);
    try {
      const res = await adminApi.syncStock({ force });
      const nextSync = {
        lastSyncedAt: res?.lastSyncedAt || new Date().toISOString(),
        suppliers: res?.suppliers || {},
        warnings: Array.isArray(res?.warnings) ? res.warnings : []
      };
      setStockSync(nextSync);
      if (Array.isArray(res?.products)) {
        setProducts(res.products);
      }
      if (nextSync.warnings.length > 0) {
        flash(
          `Stock sync finished with supplier warning (${nextSync.warnings[0].label || nextSync.warnings[0].supplier}) — showing last known stock.`,
          true
        );
      } else if (res?.cached) {
        flash(`Live API stock is up to date (cached · ${res.ttlRemainingSeconds || 60}s TTL).`);
      } else {
        flash(
          `API stock synced: ${res?.matchedCount ?? 0} linked item(s) checked, ${res?.updatedCount ?? 0} updated.`
        );
      }
      loadSeqRef.current++;
      await load();
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Could not sync API stock.", true);
    } finally {
      setSyncingStock(false);
    }
  };

  const handleAdjustUserBalance = async (buyer, payload) => {
    try {
      const res = await adminApi.adjustUserBalance(buyer.telegramId, payload);
      if (res?.user) {
        setUsers((prev) =>
          prev.map((u) => (String(u.telegramId) === String(buyer.telegramId) ? res.user : u))
        );
      }
      const verb = payload.type === "credit" ? "Credited" : "Debited";
      flash(`${verb} ${etb(payload.amount)} for ${buyer.displayName} → ${etb(res?.walletBalance ?? 0)}.`);
      loadSeqRef.current++;
      await load();
      return res;
    } catch (err) {
      if (err.status === 401) {
        signOut();
        return null;
      }
      throw err;
    }
  };

  const handleToggleUserBlock = async (buyer, isBlocked) => {
    try {
      const res = await adminApi.setUserStatus(buyer.telegramId, { isBlocked });
      if (res?.user) {
        setUsers((prev) =>
          prev.map((u) => (String(u.telegramId) === String(buyer.telegramId) ? res.user : u))
        );
      }
      flash(
        isBlocked
          ? `Blocked ${buyer.displayName} (ID: ${buyer.telegramId}).`
          : `Unblocked ${buyer.displayName} (ID: ${buyer.telegramId}).`
      );
      loadSeqRef.current++;
      await load();
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Could not update user status.", true);
    }
  };

  const retryAutoBuy = (o) => {
    act(
      o.id,
      async () => {
        const res = await adminApi.retryAutoBuyOrder(o.id);
        if (res.ok === false && res.error) {
          throw new Error(`Retry Auto-Buy failed: ${res.error}`);
        }
      },
      `Auto-Buy retried for ${o.id}.`
    );
  };

  const approveAndDispatch = async (o) => {
    const isCt = o.fulfillmentType === "auto_cheaptools" || Boolean(o.cheaptools?.variantId);
    const isBe = o.fulfillmentType === "auto_bulkepin" || Boolean(o.bulkepin?.productKey);
    const supplierLabel = isCt ? "CheapTools API" : isBe ? "Bulk E-Pin API" : null;
    const msg = supplierLabel
      ? `Approve & dispatch "${o.productName} – ${o.packageLabel}" to ${supplierLabel} for ${o.userLabel} (${etb(o.priceEtb)})?`
      : `Approve "${o.productName} – ${o.packageLabel}" for ${o.userLabel} (${etb(o.priceEtb)})?`;
    const ok = await confirm({
      title: "Approve & dispatch order?",
      message: msg,
      confirmLabel: "Approve & Dispatch"
    });
    if (!ok) return;
    act(
      o.id,
      async () => {
        const res = await adminApi.approveOrder(o.id);
        if (res.ok === false && res.error) {
          throw new Error(`Dispatch failed: ${res.error}`);
        }
      },
      isCt
        ? "Approved & dispatched to CheapTools!"
        : isBe
        ? "Approved & dispatched to Bulk E-Pin!"
        : "Order approved."
    );
  };

  const handleSavePaymentAccounts = async (e) => {
    e.preventDefault();
    setSavingAccounts(true);
    setAccountsFeedback(null);
    try {
      const res = await adminApi.savePaymentAccounts({
        telebirr: paymentAccounts.telebirr,
        cbe: paymentAccounts.cbe
      });
      if (res.paymentAccounts) {
        setPaymentAccounts(res.paymentAccounts);
      }
      setAccountsFeedback({
        ok: true,
        text: "Payment accounts saved. Wallet UI and links.et verification updated."
      });
    } catch (err) {
      if (err.status === 401) {
        signOut();
        return;
      }
      setAccountsFeedback({ ok: false, text: err.message || "Could not save payment accounts." });
    } finally {
      setSavingAccounts(false);
    }
  };

  const rejectAndRefund = (o) => {
    const reason = window.prompt(
      `Reject "${o.productName} – ${o.packageLabel}" and refund ${etb(o.priceEtb)} back to ${o.userLabel}'s wallet?\nOptional reason shown to buyer:`,
      ""
    );
    if (reason === null) return;
    act(o.id, () => adminApi.rejectOrder(o.id, reason), "Order rejected and full ETB refunded.");
  };

  const startProcessing = (o) => {
    const note = window.prompt(
      `Start processing "${o.productName} – ${o.packageLabel}" for ${o.userLabel} (ID: ${o.telegramId}).\nOptional progress note shown to the buyer:`,
      ""
    );
    if (note === null) return;
    act(o.id, () => adminApi.processOrder(o.id, note), "Order marked as processing.");
  };

  const fulfill = (o) => {
    const note = window.prompt(`Mark "${o.productName} – ${o.packageLabel}" for ${o.userLabel} (ID: ${o.telegramId}) as delivered.\nOptional note for the buyer:`, "");
    if (note === null) return;
    act(o.id, () => adminApi.fulfillOrder(o.id, note), "Order marked as delivered.");
  };

  const refund = (o) => {
    const note = window.prompt(`Refund ${etb(o.priceEtb)} to ${o.userLabel} (ID: ${o.telegramId}).\nReason (shown to the buyer):`, "");
    if (note === null) return;
    act(o.id, () => adminApi.refundOrder(o.id, note), "Order refunded to wallet.");
  };

  const refreshCheapToolsOrder = (o) => {
    const ctOrderId = o.cheaptoolsOrderId || o.cheaptools?.orderId;
    if (!ctOrderId) return;
    act(
      o.id,
      async () => {
        const res = await adminApi.cheaptoolsOrderStatus(ctOrderId, o.id);
        if (res?.birrDropOrder?.status === "Delivered") {
          setToast("Order delivered automatically via CheapTools!");
        } else {
          setToast("Checked CheapTools — still awaiting delivery.");
        }
      },
      null
    );
  };

  const syncFazerCardsOrder = (o) => {
    if (!o.fazercards?.orderId) return;
    act(
      o.id,
      () => adminApi.fazercardsSyncOrder(o.id),
      "Synced latest FazerCards order status."
    );
  };

  const fulfillViaFazerCards = async (o) => {
    const ok = await confirm({
      title: "Dispatch via FazerCards?",
      message: `Send "${o.productName} – ${o.packageLabel}" (${o.targetAccount}) to FazerCards API now?\nIf FazerCards rejects the order, ${etb(o.priceEtb)} will automatically be refunded to the buyer.`,
      confirmLabel: "Dispatch now"
    });
    if (!ok) {
      return;
    }
    act(
      o.id,
      async () => {
        const res = await adminApi.fazercardsFulfillOrder({ orderId: o.id });
        if (!res.ok && res.error) {
          throw new Error(res.refunded ? `${res.error} (Buyer refunded automatically)` : res.error);
        }
      },
      "Order submitted to FazerCards."
    );
  };

  const handleSaveProduct = async (payload, options = {}) => {
    setSavingProduct(true);
    loadSeqRef.current++;
    try {
      let savedProduct = null;
      if (editingProduct?.id) {
        const res = await adminApi.updateProduct(editingProduct.id, payload);
        savedProduct = res?.product || { id: editingProduct.id, name: payload.name };
      } else {
        const res = await adminApi.createProduct(payload);
        savedProduct = res?.product || null;
      }

      if (options?.announceToChannel && savedProduct?.id) {
        try {
          await adminApi.announceProduct(savedProduct.id);
          flash(
            editingProduct?.id
              ? `Updated "${payload.name}" and posted to Telegram Channel.`
              : `Created "${payload.name}" and posted to Telegram Channel.`
          );
        } catch (announceErr) {
          flash(
            `Saved "${payload.name}", but Telegram Channel post failed: ${announceErr.message || "Unknown error"}`,
            true
          );
        }
      } else {
        flash(editingProduct?.id ? `Updated "${payload.name}".` : `Created "${payload.name}".`);
      }

      setEditingProduct(undefined);
      loadSeqRef.current++;
      await load();
    } catch (err) {
      if (err.status === 401) {
        signOut();
        return;
      }
      throw err;
    } finally {
      setSavingProduct(false);
    }
  };

  const handleAnnounceProduct = async (product) => {
    if (!product?.id) return;
    setOpenRowMenuId(null);
    setBusyId(product.id);
    try {
      await adminApi.announceProduct(product.id);
      flash(`Posted "${product.name}" to Telegram Channel.`);
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Could not post to Telegram Channel.", true);
    } finally {
      setBusyId(null);
    }
  };

  useEffect(() => {
    if (!openRowMenuId) return undefined;
    const onDown = (e) => {
      if (!e.target.closest?.(".adm-row-menu-wrap")) {
        setOpenRowMenuId(null);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpenRowMenuId(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openRowMenuId]);

  const handleAdjustStock = async (product, delta) => {
    const current = Math.max(0, Math.floor(Number(product.availableStock ?? product.stock ?? 0) || 0));
    const nextStock = Math.max(0, current + delta);
    await handleCommitExactStock(product, nextStock);
  };

  const handleCommitExactStock = async (product, rawNextStock) => {
    const nextStock = Math.max(0, Math.floor(Number(rawNextStock)));
    if (!Number.isFinite(nextStock)) {
      flash("Enter a valid stock number (0 or greater).", true);
      return;
    }
    const prevProducts = products;
    setInlineStockEdit(null);
    setProducts((list) =>
      list.map((item) =>
        item.id === product.id
          ? { ...item, stock: nextStock, availableStock: nextStock, inStock: nextStock > 0 }
          : item
      )
    );
    setBusyId(product.id);
    try {
      const res = await adminApi.updateProduct(product.id, { stock: nextStock });
      if (res?.product) {
        setProducts((list) => list.map((item) => (item.id === product.id ? res.product : item)));
      }
      flash(`${product.name} stock set to ${nextStock.toLocaleString("en-US")}.`);
    } catch (err) {
      setProducts(prevProducts);
      if (err.status === 401) signOut();
      else flash(err.message || "Could not update stock.", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleCommitInlinePrice = async (product, rawPrice) => {
    const nextPrice = Math.round(Number(rawPrice));
    if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
      flash("Price must be greater than 0 ETB.", true);
      return;
    }
    const existingPkgs = Array.isArray(product.packages) ? product.packages : [];
    const targetIdx = Math.max(
      0,
      existingPkgs.findIndex((pkg) => pkg && pkg.active !== false)
    );
    const nextPackages = existingPkgs.map((pkg, idx) =>
      idx === targetIdx ? { ...pkg, priceEtb: nextPrice } : pkg
    );
    const prevProducts = products;
    setInlinePriceEdit(null);
    setProducts((list) =>
      list.map((item) => (item.id === product.id ? { ...item, packages: nextPackages } : item))
    );
    setBusyId(product.id);
    try {
      const res = await adminApi.updateProduct(product.id, { packages: nextPackages });
      if (res?.product) {
        setProducts((list) => list.map((item) => (item.id === product.id ? res.product : item)));
      }
      flash(`${product.name} price updated to ${nextPrice.toLocaleString("en-US")} ETB.`);
    } catch (err) {
      setProducts(prevProducts);
      if (err.status === 401) signOut();
      else flash(err.message || "Could not update price.", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteProduct = (product) => {
    setOpenRowMenuId(null);
    setDeletingProductConfirm(product);
  };

  const handleConfirmDeleteProduct = async () => {
    const target = deletingProductConfirm;
    if (!target) return;
    setDeletingProductConfirm(null);
    await act(target.id, () => adminApi.deleteProduct(target.id), `Deleted "${target.name}".`);
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      next.delete(target.id);
      return next;
    });
  };

  const handleToggleProductVisible = async (p) => {
    const nextVisible = p.visible === false;
    const prevProducts = products;
    setProducts((list) =>
      list.map((item) => (item.id === p.id ? { ...item, visible: nextVisible } : item))
    );
    setBusyId(p.id);
    try {
      const res = await adminApi.updateProduct(p.id, { visible: nextVisible });
      if (res?.product) {
        setProducts((list) => list.map((item) => (item.id === p.id ? res.product : item)));
      }
      flash(`${p.name} is now ${nextVisible ? "visible" : "hidden"} in store.`);
    } catch (err) {
      setProducts(prevProducts);
      if (err.status === 401) signOut();
      else flash(err.message || "Could not toggle visibility.", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleManualOos = async (p) => {
    const nextManualOos = !Boolean(p.manualOutOfStock);
    const prevProducts = products;
    setProducts((list) =>
      list.map((item) =>
        item.id === p.id
          ? {
              ...item,
              manualOutOfStock: nextManualOos,
              outOfStock: nextManualOos || Number(item.availableStock ?? item.stock ?? 0) <= 0,
              availableStock: nextManualOos ? 0 : Math.max(0, Number(item.stock ?? 0))
            }
          : item
      )
    );
    setBusyId(p.id);
    try {
      const res = await adminApi.updateProduct(p.id, { manualOutOfStock: nextManualOos });
      if (res?.product) {
        setProducts((list) => list.map((item) => (item.id === p.id ? res.product : item)));
      }
      flash(
        nextManualOos
          ? `"${p.name}" marked Out of Stock (Manual OOS).`
          : `"${p.name}" restored from Manual OOS.`
      );
    } catch (err) {
      setProducts(prevProducts);
      if (err.status === 401) signOut();
      else flash(err.message || "Could not update Manual OOS status.", true);
    } finally {
      setBusyId(null);
    }
  };

  const toggleSelectProduct = (id) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkProductsAction = async (action, category = "") => {
    const ids = [...selectedProductIds];
    if (!ids.length) return;
    if (action === "set_category" && !category) {
      flash("Choose a category first.", true);
      return;
    }
    setBulkBusy(true);
    try {
      const res = await adminApi.bulkProducts({
        ids,
        action,
        ...(action === "set_category" ? { category } : {})
      });
      if (Array.isArray(res?.products)) {
        setProducts(res.products);
      } else {
        await load();
      }
      setSelectedProductIds(new Set());
      setBulkCategoryTarget("");
      const count = res?.updatedCount ?? ids.length;
      if (action === "hide") flash(`Hidden ${count} selected product${count === 1 ? "" : "s"}.`);
      else if (action === "show") flash(`Shown ${count} selected product${count === 1 ? "" : "s"}.`);
      else if (action === "set_category") {
        flash(`Moved ${count} product${count === 1 ? "" : "s"} to "${category}".`);
      }
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Bulk action failed.", true);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExportSourcePricesPdf = async () => {
    setExportingPdf(true);
    try {
      const report = await adminApi.exportSourcePrices(exportSupplier, exportVisibility);
      const { filename, totalProducts, totalRows } = await downloadSourcePricesPdf(report);
      flash(`Exported ${filename} (${totalProducts} products · ${totalRows} rows).`);
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Failed to export Price List PDF.", true);
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportOrdersPdf = async () => {
    if (exportingOrdersPdf || shownOrders.length === 0) return;
    setExportingOrdersPdf(true);
    try {
      const labelMap = { all: "All Orders", active: "Active", delivered: "Delivered", refunded: "Refunded" };
      const { filename, count } = await downloadOrdersReportPdf({
        orders: shownOrders,
        filterLabel: labelMap[orderFilter] || orderFilter,
        exchangeRates: {
          cheaptools: pricingRates.cheaptools,
          fazercards: pricingRates.fazercards,
          bulkepin: pricingRates.fazercards || pricingRates.cheaptools || 200
        }
      });
      flash(`Exported ${filename} (${count} orders).`);
    } catch (err) {
      flash(err.message || "Failed to export Orders PDF.", true);
    } finally {
      setExportingOrdersPdf(false);
    }
  };

  const handleExportDepositsPdf = async () => {
    if (exportingDepositsPdf || shownDeposits.length === 0) return;
    setExportingDepositsPdf(true);
    try {
      const labelMap = { all: "All Deposits", pending: "Pending", approved: "Approved", rejected: "Rejected" };
      const { filename, count } = await downloadDepositsReportPdf({
        deposits: shownDeposits,
        filterLabel: labelMap[depositFilter] || depositFilter
      });
      flash(`Exported ${filename} (${count} deposits).`);
    } catch (err) {
      flash(err.message || "Failed to export Deposits PDF.", true);
    } finally {
      setExportingDepositsPdf(false);
    }
  };

  const toggleExpandedOffers = (productId) => {
    setExpandedOffersIds((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  };

  const getPkgDraft = (productId, pkg) => {
    const key = `${productId}::${pkg.id}`;
    const existing = pkgDrafts[key];
    if (existing) return existing;
    return {
      priceEtb: String(pkg.priceEtb ?? ""),
      wholesaleUsd:
        pkg.wholesaleUsd !== undefined && pkg.wholesaleUsd !== null && Number(pkg.wholesaleUsd) > 0
          ? String(pkg.wholesaleUsd)
          : pkg.baseCostUsd !== undefined && pkg.baseCostUsd !== null && Number(pkg.baseCostUsd) > 0
          ? String(pkg.baseCostUsd)
          : "",
      stock:
        pkg.stock !== undefined && pkg.stock !== null && pkg.stock !== ""
          ? String(pkg.stock)
          : ""
    };
  };

  const updatePkgDraft = (productId, pkg, field, value) => {
    const key = `${productId}::${pkg.id}`;
    setPkgDrafts((prev) => {
      const base = prev[key] || {
        priceEtb: String(pkg.priceEtb ?? ""),
        wholesaleUsd:
          pkg.wholesaleUsd !== undefined && pkg.wholesaleUsd !== null && Number(pkg.wholesaleUsd) > 0
            ? String(pkg.wholesaleUsd)
            : pkg.baseCostUsd !== undefined && pkg.baseCostUsd !== null && Number(pkg.baseCostUsd) > 0
            ? String(pkg.baseCostUsd)
            : "",
        stock:
          pkg.stock !== undefined && pkg.stock !== null && pkg.stock !== ""
            ? String(pkg.stock)
            : ""
      };
      return { ...prev, [key]: { ...base, [field]: value } };
    });
  };

  const handleSavePackageRow = async (product, pkg) => {
    const key = `${product.id}::${pkg.id}`;
    const draft = getPkgDraft(product.id, pkg);
    const nextPrice = Math.round(Number(draft.priceEtb));
    if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
      flash(`"${pkg.label}" price must be greater than 0 ETB.`, true);
      return;
    }
    const rawUsd = String(draft.wholesaleUsd ?? "").trim();
    const parsedUsd = rawUsd === "" ? null : Number(rawUsd);
    if (rawUsd !== "" && (!Number.isFinite(parsedUsd) || parsedUsd <= 0)) {
      flash(`"${pkg.label}" cost (USD) must be a positive number.`, true);
      return;
    }
    const rawStock = String(draft.stock ?? "").trim();
    const parsedStock = rawStock === "" ? null : Math.floor(Number(rawStock));
    if (rawStock !== "" && (!Number.isFinite(parsedStock) || parsedStock < 0)) {
      flash(`"${pkg.label}" stock must be 0 or greater.`, true);
      return;
    }

    const existingPkgs = Array.isArray(product.packages) ? product.packages : [];
    const nextPackages = existingPkgs.map((item) => {
      if (String(item.id) !== String(pkg.id)) return item;
      const updated = { ...item, priceEtb: nextPrice };
      if (parsedUsd !== null) {
        updated.wholesaleUsd = parsedUsd;
        updated.baseCostUsd = parsedUsd;
      }
      if (parsedStock !== null) {
        updated.stock = parsedStock;
        if (!updated.manualOutOfStock) {
          updated.inStock = parsedStock > 0;
        }
      }
      return updated;
    });

    const prevProducts = products;
    setSavingPkgKey(key);
    setProducts((list) =>
      list.map((item) => (item.id === product.id ? { ...item, packages: nextPackages } : item))
    );
    try {
      const res = await adminApi.updateProduct(product.id, { packages: nextPackages });
      if (res?.product) {
        setProducts((list) => list.map((item) => (item.id === product.id ? res.product : item)));
      }
      setPkgDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      flash(`Updated "${pkg.label}" to ${nextPrice.toLocaleString("en-US")} ETB.`);
    } catch (err) {
      setProducts(prevProducts);
      if (err.status === 401) signOut();
      else flash(err.message || `Could not update "${pkg.label}".`, true);
    } finally {
      setSavingPkgKey(null);
    }
  };

  const handleTogglePackageManualOos = async (product, pkg) => {
    const key = `${product.id}::${pkg.id}`;
    const nextManualOos = !(pkg.manualOutOfStock === true);
    const existingPkgs = Array.isArray(product.packages) ? product.packages : [];
    const nextPackages = existingPkgs.map((item) =>
      String(item.id) === String(pkg.id)
        ? {
            ...item,
            manualOutOfStock: nextManualOos,
            inStock: nextManualOos ? false : (item.stock === undefined || Number(item.stock) > 0)
          }
        : item
    );

    const prevProducts = products;
    setSavingPkgKey(key);
    setProducts((list) =>
      list.map((item) => (item.id === product.id ? { ...item, packages: nextPackages } : item))
    );
    try {
      const res = await adminApi.updateProduct(product.id, { packages: nextPackages });
      if (res?.product) {
        setProducts((list) => list.map((item) => (item.id === product.id ? res.product : item)));
      }
      flash(
        nextManualOos
          ? `"${pkg.label}" marked Out of Stock (Manual OOS).`
          : `"${pkg.label}" restored from Manual OOS.`
      );
    } catch (err) {
      setProducts(prevProducts);
      if (err.status === 401) signOut();
      else flash(err.message || `Could not toggle Manual OOS for "${pkg.label}".`, true);
    } finally {
      setSavingPkgKey(null);
    }
  };

  const supplierCounts = useMemo(() => {
    let cheaptools = 0;
    let fazercards = 0;
    for (const p of products) {
      if (p.visible === false) continue;
      if (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0) {
        cheaptools++;
      } else if (p.fulfillmentType === "auto_fazercards" || String(p.fazercardsCategoryId || "").trim()) {
        fazercards++;
      }
    }
    return { cheaptools, fazercards };
  }, [products]);

  const handleToggleSupplierVisibility = async (patch, confirmMsg = "") => {
    if (confirmMsg) {
      const ok = await confirm({
        title: "Confirm supplier change",
        message: confirmMsg,
        confirmLabel: "Continue"
      });
      if (!ok) return;
    }
    setTogglingSupplier(true);
    try {
      const res = await adminApi.setSupplierVisibility(patch);
      const next = res?.supplierVisibility || {
        hideCheapTools:
          typeof patch.cheaptools === "boolean" ? patch.cheaptools : supplierVisibility.hideCheapTools,
        hideFazerCards:
          typeof patch.fazercards === "boolean" ? patch.fazercards : supplierVisibility.hideFazerCards,
        updatedAt: new Date().toISOString()
      };
      setSupplierVisibility(next);
      setProducts((prev) =>
        prev.map((p) => {
          const isCt = p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0;
          const isFc = !isCt && (p.fulfillmentType === "auto_fazercards" || String(p.fazercardsCategoryId || "").trim());
          return {
            ...p,
            supplierHidden: (isCt && next.hideCheapTools) || (isFc && next.hideFazerCards)
          };
        })
      );
      if (patch.cheaptools !== undefined && patch.fazercards !== undefined) {
        flash(
          patch.cheaptools && patch.fazercards
            ? "Both CheapTools and FazerCards hidden from storefront. Manual / Gemini CDKs remain live."
            : "All suppliers restored on the storefront."
        );
      } else if (patch.cheaptools !== undefined) {
        flash(
          patch.cheaptools
            ? `CheapTools hidden from storefront (${supplierCounts.cheaptools} products paused).`
            : `CheapTools restored on storefront (${supplierCounts.cheaptools} products live).`
        );
      } else if (patch.fazercards !== undefined) {
        flash(
          patch.fazercards
            ? `FazerCards hidden from storefront (${supplierCounts.fazercards} products paused).`
            : `FazerCards restored on storefront (${supplierCounts.fazercards} products live).`
        );
      }
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Failed to update supplier visibility.", true);
    } finally {
      setTogglingSupplier(false);
    }
  };

  const handleFiltersUpdated = useCallback((nextFilters) => {
    if (Array.isArray(nextFilters)) {
      setStorefrontFilters(nextFilters);
      return;
    }
    adminApi
      .storefrontFilters()
      .then((res) => {
        if (Array.isArray(res?.storefrontFilters)) {
          setStorefrontFilters(res.storefrontFilters);
        }
      })
      .catch(() => { });
  }, []);

  const handleCategoriesUpdated = useCallback(
    (nextCategories, reloadProducts = false) => {
      if (Array.isArray(nextCategories)) {
        setCategoriesList(nextCategories);
      } else {
        adminApi
          .categories()
          .then((res) => {
            if (Array.isArray(res?.categories)) {
              setCategoriesList(res.categories);
            }
          })
          .catch(() => { });
      }
      if (reloadProducts) {
        load();
      }
    },
    [load]
  );

  const handleDuplicateProduct = (p) => {
    act(p.id, () => adminApi.duplicateProduct(p.id), `Duplicated ${p.name} (starts hidden).`);
  };

  const handleRemoveAllProducts = async () => {
    if (products.length === 0) return;
    const ok = await confirm({
      title: "Delete all products?",
      message: `This will permanently delete all ${products.length} products from the catalog. Existing order history is preserved.`,
      confirmLabel: "Delete all products",
      danger: true,
      requireText: "DELETE_ALL"
    });
    if (!ok) {
      return;
    }
    setRemovingAllProducts(true);
    try {
      const res = await adminApi.removeAllProducts("DELETE_ALL");
      setProducts([]);
      setSummary((prev) => (prev ? { ...prev, products: 0, outOfStock: 0 } : prev));
      flash(`Removed all ${res.removedCount ?? 0} products.`);
      loadSeqRef.current++;
      await load();
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message || "Could not remove all products.", true);
    } finally {
      setRemovingAllProducts(false);
    }
  };

  const openLaunchResetModal = () => {
    setLaunchResetInput("");
    setLaunchResetError("");
    setLaunchResetOpen(true);
  };

  const closeLaunchResetModal = () => {
    if (launchResetBusy) return;
    setLaunchResetOpen(false);
    setLaunchResetInput("");
    setLaunchResetError("");
  };

  const handleConfirmLaunchReset = async (e) => {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    if (launchResetBusy) return;
    if (launchResetInput !== "RESET") {
      setLaunchResetError('Type "RESET" in all caps to confirm.');
      return;
    }

    setLaunchResetBusy(true);
    setLaunchResetError("");
    try {
      const res = await adminApi.launchReset("RESET");
      const s = res?.summary || {};
      setLaunchResetOpen(false);
      setLaunchResetInput("");
      setOrders([]);
      setDeposits([]);
      setUsers((prev) => prev.map((u) => ({ ...u, walletBalance: 0 })));
      flash(
        `Launch reset complete: ${s.usersBalancesReset ?? 0} balance(s) reset to 0 ETB, ${
          s.ordersCleared ?? 0
        } order(s) and ${s.depositsCleared ?? 0} deposit(s) cleared. ${
          s.productsPreserved ?? products.length
        } products preserved.`
      );
      loadSeqRef.current++;
      await load();
    } catch (err) {
      if (err.status === 401) {
        setLaunchResetOpen(false);
        signOut();
      } else {
        setLaunchResetError(err.message || "Could not complete launch reset.");
      }
    } finally {
      setLaunchResetBusy(false);
    }
  };

  const depositCounts = useMemo(
    () => ({
      all: deposits.length,
      pending: deposits.filter((d) => isPendingDeposit(d.status)).length,
      approved: deposits.filter((d) => d.status === "approved").length,
      rejected: deposits.filter((d) => d.status === "rejected").length
    }),
    [deposits]
  );

  const orderCounts = useMemo(
    () => ({
      all: orders.length,
      active: orders.filter((o) => isOpenOrder(o.status)).length,
      delivered: orders.filter((o) => o.status === "Delivered").length,
      refunded: orders.filter((o) => o.status === "Refunded").length
    }),
    [orders]
  );

  const heldBalanceOrders = useMemo(
    () => orders.filter(isHeldForSupplierBalance),
    [orders]
  );

  const shownDeposits = useMemo(() => {
    const list =
      depositFilter === "all"
        ? deposits
        : depositFilter === "pending"
          ? deposits.filter((d) => isPendingDeposit(d.status))
          : deposits.filter((d) => d.status === depositFilter);
    return [...list].sort((a, b) => {
      if (depositFilter === "all") {
        const aHot = isPendingDeposit(a.status) ? 0 : 1;
        const bHot = isPendingDeposit(b.status) ? 0 : 1;
        if (aHot !== bHot) return aHot - bHot;
      }
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
  }, [deposits, depositFilter]);

  const shownOrders = useMemo(() => {
    const list =
      orderFilter === "all"
        ? orders
        : orderFilter === "active"
          ? orders.filter((o) => isOpenOrder(o.status))
          : orderFilter === "delivered"
            ? orders.filter((o) => o.status === "Delivered")
            : orders.filter((o) => o.status === "Refunded");
    return [...list].sort((a, b) => {
      if (orderFilter === "all") {
        const aHot = isOpenOrder(a.status) ? 0 : 1;
        const bHot = isOpenOrder(b.status) ? 0 : 1;
        if (aHot !== bHot) return aHot - bHot;
      }
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
  }, [orders, orderFilter]);

  const baseFilteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (productCategoryFilter !== "all") {
        if (productCategoryFilter === "Games & Passes") {
          if (!["Games & Passes", "Game Currencies", "Game Passes"].includes(p.category)) {
            return false;
          }
        } else if (p.category !== productCategoryFilter) {
          return false;
        }
      }
      if (productSupplierFilter !== "all") {
        const isBe =
          p.supplier === "bulkepin" ||
          p.fulfillmentType === "auto_bulkepin" ||
          Boolean(String(p.bulkepinProductKey || p.bulkepinCategoryId || "").trim());
        const isCt =
          !isBe &&
          (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0);
        const isFc =
          !isBe &&
          !isCt &&
          (p.fulfillmentType === "auto_fazercards" || Boolean(String(p.fazercardsCategoryId || "").trim()));
        const key = isBe ? "bulkepin" : isCt ? "cheaptools" : isFc ? "fazercards" : "manual";
        if (key !== productSupplierFilter) return false;
      }
      if (!q) return true;
      return (
        String(p.name || "").toLowerCase().includes(q) ||
        String(p.id || "").toLowerCase().includes(q) ||
        String(p.category || "").toLowerCase().includes(q)
      );
    });
  }, [products, productSearch, productCategoryFilter, productSupplierFilter]);

  const productStatusCounts = useMemo(() => {
    let visible = 0;
    let hidden = 0;
    let oos = 0;
    let low = 0;
    for (const p of baseFilteredProducts) {
      const stock = Math.max(0, Math.floor(Number(p.availableStock ?? p.stock ?? 0) || 0));
      const isOos = p.manualOutOfStock === true || stock <= 0;
      if (p.visible === false) hidden++;
      else visible++;
      if (isOos) oos++;
      else if (stock <= 10) low++;
    }
    return {
      all: baseFilteredProducts.length,
      visible,
      hidden,
      oos,
      low
    };
  }, [baseFilteredProducts]);

  const shownProducts = useMemo(() => {
    const list = baseFilteredProducts.filter((p) => {
      const stock = Math.max(0, Math.floor(Number(p.availableStock ?? p.stock ?? 0) || 0));
      const isOos = p.manualOutOfStock === true || stock <= 0;
      if (productStatusFilter === "visible") return p.visible !== false;
      if (productStatusFilter === "hidden") return p.visible === false;
      if (productStatusFilter === "oos") return isOos;
      if (productStatusFilter === "low") return !isOos && stock > 0 && stock <= 10;
      return true;
    });

    if (productSort === "default") return list;

    const getMinPrice = (p) =>
      p.packages?.length ? Math.min(...p.packages.map((pkg) => Number(pkg.priceEtb || 0))) : 0;
    const getStock = (p) => Math.max(0, Math.floor(Number(p.availableStock ?? p.stock ?? 0) || 0));

    return [...list].sort((a, b) => {
      if (productSort === "name_asc") return String(a.name || "").localeCompare(String(b.name || ""));
      if (productSort === "price_asc") return getMinPrice(a) - getMinPrice(b);
      if (productSort === "price_desc") return getMinPrice(b) - getMinPrice(a);
      if (productSort === "stock_asc") return getStock(a) - getStock(b);
      if (productSort === "stock_desc") return getStock(b) - getStock(a);
      return 0;
    });
  }, [baseFilteredProducts, productStatusFilter, productSort]);

  const allShownSelected =
    shownProducts.length > 0 && shownProducts.every((p) => selectedProductIds.has(p.id));

  const toggleSelectAllShown = () => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      if (allShownSelected) {
        for (const p of shownProducts) next.delete(p.id);
      } else {
        for (const p of shownProducts) next.add(p.id);
      }
      return next;
    });
  };

  const productFilterCategories = useMemo(() => {
    const set = new Set(categoriesList.map((c) => c.name));
    for (const p of products) {
      if (p.category) set.add(p.category);
    }
    return [...set];
  }, [categoriesList, products]);

  if (!sessionChecked) {
    return (
      <div className="adm-login">
        <div className="adm-login-card">
          <div className="adm-login-brand">
            <BrandWordmark suffix="admin" />
          </div>
          <p className="adm-login-note">Checking session…</p>
        </div>
      </div>
    );
  }
  if (!authed) return <Login totpConfigured={totpConfigured} onDone={() => setAuthed(true)} />;

  const navBadges = {
    deposits: summary?.pendingDeposits || 0,
    orders: summary?.pendingOrders || 0,
    products: summary?.outOfStock || 0
  };
  const navBadgeTitles = {
    deposits: `${navBadges.deposits} pending deposit${navBadges.deposits === 1 ? "" : "s"}`,
    orders: `${navBadges.orders} processing order${navBadges.orders === 1 ? "" : "s"}`,
    products: `${navBadges.products} out of stock`
  };
  const pageTitle = PAGE_TITLES[tab] || "Deposits";
  const activeProducts = summary
    ? typeof summary.activeProducts === "number"
      ? summary.activeProducts
      : Math.max(0, (summary.products || 0) - (summary.outOfStock || 0))
    : null;
  const activeProductsSub =
    summary &&
    typeof summary.visibleProducts === "number" &&
    typeof summary.hiddenProducts === "number"
      ? `${summary.visibleProducts.toLocaleString("en-US")} live · ${summary.hiddenProducts.toLocaleString("en-US")} hidden`
      : null;

  const goTab = (key) => {
    setTab(key);
    setNavOpen(false);
  };

  return (
    <div className={`adm adm-shell ${tab === "dashboard" || tab === "users" ? "adm-ops-mode" : ""}`}>
      <aside className={`adm-side ${navOpen ? "open" : ""}`} aria-label="Admin navigation">
        <div className="adm-side-brand">
          <BrandWordmark suffix="admin" />
          <span
            className={`adm-live-dot ${loading ? "syncing" : ""}`}
            title={lastSyncedAt ? `Synced ${lastSyncedAt.toLocaleTimeString()}` : "Connecting"}
            aria-label="Live"
          />
          <button
            type="button"
            className="adm-side-close"
            onClick={() => setNavOpen(false)}
            aria-label="Close menu"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="adm-nav">
          {NAV_GROUPS.map((group) => (
            <div className="adm-nav-group" key={group.title}>
              <span className="adm-nav-title">{group.title}</span>
              {group.items.map(({ key, label, icon: Icon }) => {
                const n = navBadges[key] || 0;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`adm-nav-item ${tab === key ? "on" : ""}`}
                    aria-current={tab === key ? "page" : undefined}
                    onClick={() => goTab(key)}
                    data-testid={`admin-nav-${key}`}
                  >
                    <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                    <span className="adm-nav-label">{label}</span>
                    {n > 0 && (
                      <span className="adm-nav-badge" title={navBadgeTitles[key]}>
                        {n}
                      </span>
                    )}
                    {key === "settings" && !linksEtConfigured && (
                      <span className="adm-nav-badge">!</span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="adm-side-foot">
          <a href="/" className="adm-side-link">
            <ArrowUpRight size={15} aria-hidden="true" />
            <span>Back to store</span>
          </a>
          <button type="button" className="adm-side-link" onClick={signOut} data-testid="admin-signout">
            <LogOut size={15} aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {navOpen && <div className="adm-side-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />}

      <main className="adm-main">
        <header className="adm-page-head">
          <div className="adm-page-title">
            <button
              type="button"
              className="adm-menu-btn"
              onClick={() => setNavOpen(true)}
              aria-label="Open menu"
            >
              <Menu size={18} />
            </button>
            {!isTelegramMiniApp() && (
              <a
                href="/"
                className="adm-back-btn"
                aria-label="Back to store"
                title="Back to store"
                data-testid="admin-header-back"
              >
                <ArrowLeft size={16} strokeWidth={2.2} aria-hidden="true" />
              </a>
            )}
            <h1>{pageTitle}</h1>
          </div>
          <div className="adm-page-actions">
            {tab === "products" && (
              <>
                <span className="ops-sync-ts" data-testid="products-last-synced">
                  Last synced: {formatRelativeSync(stockSync.lastSyncedAt)}
                </span>
                <button
                  type="button"
                  className="btn-small adm-icon-btn"
                  disabled={syncingStock}
                  onClick={() => handleSyncApiStock(false)}
                  data-testid="products-sync-stock-btn"
                >
                  <RefreshCw size={13} className={syncingStock ? "spin" : ""} aria-hidden="true" />
                  <span>{syncingStock ? "Syncing…" : "Sync API Stock"}</span>
                </button>
                <button type="button" className="btn-small adm-btn-primary" onClick={() => setEditingProduct(null)}>
                  + New product
                </button>
                <button
                  type="button"
                  className="btn-small adm-btn-reject"
                  disabled={removingAllProducts || products.length === 0}
                  onClick={handleRemoveAllProducts}
                  data-testid="products-remove-all-btn"
                  title={
                    products.length === 0
                      ? "No items yet"
                      : `Delete all ${products.length} products`
                  }
                >
                  <Trash2 size={13} />
                  <span>{removingAllProducts ? "Removing…" : "Remove All"}</span>
                </button>
              </>
            )}
            {adminSyncError ? (
              <span
                className="ops-autosync-pill warn"
                title={adminSyncError}
                data-testid="admin-sync-warning"
              >
                <span className="ops-autosync-dot" aria-hidden="true" />
                <span>Sync warning · retrying</span>
              </span>
            ) : (autoSyncedAt || lastSyncedAt) ? (
              <span className="ops-autosync-pill" data-testid="admin-autosync-status">
                <span className="ops-autosync-dot" aria-hidden="true" />
                <span>Auto-synced {formatAutoSyncAgo(autoSyncedAt || lastSyncedAt, nowTick)}</span>
              </span>
            ) : null}
            {tab !== "dashboard" && tab !== "users" && (
              <button
                type="button"
                className={`btn-small adm-agent-trigger ${agentOpen ? "on" : ""}`}
                onClick={() => setAgentOpen((prev) => !prev)}
                title="Open AI Ops Assistant (Ctrl+K)"
                data-testid="admin-agent-trigger"
              >
                <Bot size={13} aria-hidden="true" />
                <span>AI Assistant</span>
                <kbd className="adm-kbd">Ctrl+K</kbd>
              </button>
            )}
            <button
              type="button"
              className="btn-small adm-icon-btn"
              disabled={loading || autoSyncing}
              onClick={() => triggerAdminSync()}
              data-testid="admin-manual-sync-btn"
            >
              <RefreshCw size={13} className={loading || autoSyncing ? "spin" : ""} aria-hidden="true" />
              <span>{loading || autoSyncing ? "Syncing…" : "Sync"}</span>
            </button>
          </div>
        </header>

        {message && <div className={`toast ${message.isError ? "error" : ""}`}>{message.text}</div>}

        {storageStatus?.warning && (
          <div className="adm-gemini-alert warn" role="status" style={{ marginBottom: 14 }}>
            <div>
              <strong>Storage Notice:</strong> {storageStatus.warning}
            </div>
          </div>
        )}

        {/* Compact Flat Dark-Mode Automation Controls Bar (hidden on Dashboard & Buyers hubs to avoid clutter) */}
        {tab !== "dashboard" && tab !== "users" && (
        <section
          className="adm-auto-bar"
          aria-label="Automation controls"
          data-testid="admin-automation-bar"
        >
          <span className="adm-auto-title">Automation</span>
          <div className="adm-auto-toggles">
            <button
              type="button"
              role="switch"
              aria-checked={automationSettings.autoApproveDeposits}
              className={`adm-auto-item ${automationSettings.autoApproveDeposits ? "on" : ""}`}
              disabled={savingAutomationKey === "autoApproveDeposits"}
              onClick={() => handleToggleAutomation("autoApproveDeposits")}
              data-testid="toggle-auto-deposit"
            >
              <span className="adm-auto-label">Auto-Deposit (API Verify)</span>
              <span className="adm-auto-right">
                <span className={`adm-auto-pill ${automationSettings.autoApproveDeposits ? "auto" : "manual"}`}>
                  {automationSettings.autoApproveDeposits ? "AUTO" : "MANUAL"}
                </span>
                <span className={`adm-switch-track ${automationSettings.autoApproveDeposits ? "on" : ""}`} aria-hidden="true">
                  <span className="adm-switch-thumb" />
                </span>
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={automationSettings.autoBuyOrders}
              className={`adm-auto-item ${automationSettings.autoBuyOrders ? "on" : ""}`}
              disabled={savingAutomationKey === "autoBuyOrders"}
              onClick={() => handleToggleAutomation("autoBuyOrders")}
              data-testid="toggle-auto-buy"
            >
              <span className="adm-auto-label">Auto-Buy (Fulfillment)</span>
              <span className="adm-auto-right">
                <span className={`adm-auto-pill ${automationSettings.autoBuyOrders ? "auto" : "manual"}`}>
                  {automationSettings.autoBuyOrders ? "AUTO" : "MANUAL"}
                </span>
                <span className={`adm-switch-track ${automationSettings.autoBuyOrders ? "on" : ""}`} aria-hidden="true">
                  <span className="adm-switch-thumb" />
                </span>
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={automationSettings.fazercardsEnabled}
              className={`adm-auto-item ${automationSettings.fazercardsEnabled ? "on" : ""}`}
              disabled={
                savingAutomationKey === "fazercardsEnabled" ||
                automationSettings.fazercardsEnvLocked
              }
              onClick={() => handleToggleAutomation("fazercardsEnabled")}
              data-testid="toggle-fazercards-enabled"
              title={
                automationSettings.fazercardsEnvLocked
                  ? "Locked OFF via FAZERCARDS_ENABLED=false environment variable"
                  : "Shutdown toggle for FazerCards supplier"
              }
            >
              <span className="adm-auto-label">FazerCards (Shutdown)</span>
              <span className="adm-auto-right">
                <span
                  className={`adm-auto-pill ${
                    automationSettings.fazercardsEnabled ? "auto" : "manual"
                  }`}
                >
                  {automationSettings.fazercardsEnvLocked
                    ? "OFF (ENV)"
                    : automationSettings.fazercardsEnabled
                    ? "ON"
                    : "OFF"}
                </span>
                <span
                  className={`adm-switch-track ${
                    automationSettings.fazercardsEnabled ? "on" : ""
                  }`}
                  aria-hidden="true"
                >
                  <span className="adm-switch-thumb" />
                </span>
              </span>
            </button>
          </div>
        </section>
        )}

        {tab !== "dashboard" && tab !== "users" && (
        <section className="adm-kpi-strip" aria-label="Overview metrics">
          <KpiStat
            label="Pending Deposits"
            value={summary?.pendingDeposits ?? "–"}
            hot={summary?.pendingDeposits > 0}
          />
          <KpiStat
            label="Processing Orders"
            value={summary?.pendingOrders ?? "–"}
            hot={summary?.pendingOrders > 0}
          />
          <KpiStat
            label="Total Orders"
            value={summary ? orders.length.toLocaleString("en-US") : "–"}
          />
          <KpiStat
            label="Active Products"
            value={activeProducts ?? "–"}
            sub={activeProductsSub}
            testId="kpi-active-products"
          />
          <KpiStat
            label="Total Revenue ETB"
            value={summary ? Number(summary.totalSales || 0).toLocaleString("en-US") : "–"}
            wide
          />
        </section>
        )}

        {(tab === "deposits" || tab === "settings") && !linksEtConfigured && (
          <div className="adm-links-warn" role="alert" data-testid="admin-links-et-missing-warn">
            <strong>LINKS_ET_API_KEY is not set on this server.</strong>{" "}
            <span>
              Add <code>LINKS_ET_API_KEY</code> in Vercel → Project Settings → Environment Variables
              (Production &amp; Preview) and redeploy so Phase 1 receipt &amp; screenshot checks call{" "}
              <code>links.et</code> automatically.
            </span>
          </div>
        )}

        {tab === "settings" && (
          <section className="adm-pay-card" aria-label="Payment Accounts Settings" data-testid="admin-payment-accounts">
            <div className="adm-pay-head">
              <div>
                <h2>Payment Accounts</h2>
                <p>Receiving accounts shown on the Wallet page and enforced during links.et verification.</p>
              </div>
              {paymentAccounts.updatedAt && (
                <span className="adm-pay-updated">Updated {when(paymentAccounts.updatedAt)}</span>
              )}
            </div>

            <form className="adm-pay-form" onSubmit={handleSavePaymentAccounts}>
              <div className="adm-pay-grid">
                <div className="adm-pay-group">
                  <span className="adm-pay-group-title">Telebirr</span>
                  <label className="adm-pay-field">
                    <span>Account Holder Name</span>
                    <input
                      type="text"
                      value={paymentAccounts.telebirr.accountName}
                      onChange={(e) => {
                        setAccountsFeedback(null);
                        setPaymentAccounts((prev) => ({
                          ...prev,
                          telebirr: { ...prev.telebirr, accountName: e.target.value }
                        }));
                      }}
                      placeholder="e.g. BirrDrop Digital ET"
                      data-testid="admin-telebirr-name"
                    />
                  </label>
                  <label className="adm-pay-field">
                    <span>Phone Number</span>
                    <input
                      type="text"
                      className="mono"
                      value={paymentAccounts.telebirr.phoneNumber}
                      onChange={(e) => {
                        setAccountsFeedback(null);
                        setPaymentAccounts((prev) => ({
                          ...prev,
                          telebirr: { ...prev.telebirr, phoneNumber: e.target.value }
                        }));
                      }}
                      placeholder="09XXXXXXXX"
                      data-testid="admin-telebirr-phone"
                    />
                  </label>
                </div>

                <div className="adm-pay-group">
                  <span className="adm-pay-group-title">CBE (Commercial Bank of Ethiopia)</span>
                  <label className="adm-pay-field">
                    <span>Account Holder Name</span>
                    <input
                      type="text"
                      value={paymentAccounts.cbe.accountName}
                      onChange={(e) => {
                        setAccountsFeedback(null);
                        setPaymentAccounts((prev) => ({
                          ...prev,
                          cbe: { ...prev.cbe, accountName: e.target.value }
                        }));
                      }}
                      placeholder="e.g. BirrDrop Digital Trading"
                      data-testid="admin-cbe-name"
                    />
                  </label>
                  <label className="adm-pay-field">
                    <span>Account Number</span>
                    <input
                      type="text"
                      className="mono"
                      value={paymentAccounts.cbe.accountNumber}
                      onChange={(e) => {
                        setAccountsFeedback(null);
                        setPaymentAccounts((prev) => ({
                          ...prev,
                          cbe: { ...prev.cbe, accountNumber: e.target.value }
                        }));
                      }}
                      placeholder="1000XXXXXXXXX"
                      data-testid="admin-cbe-account"
                    />
                  </label>
                </div>
              </div>

              <div className="adm-pay-foot">
                <button
                  type="submit"
                  className="adm-pay-save-btn"
                  disabled={savingAccounts}
                  data-testid="admin-save-payment-accounts"
                >
                  {savingAccounts ? "Saving…" : "Save Payment Accounts"}
                </button>
                {accountsFeedback && (
                  <span
                    className={`adm-pay-feedback ${accountsFeedback.ok ? "ok" : "err"}`}
                    role={accountsFeedback.ok ? "status" : "alert"}
                    data-testid="admin-payment-accounts-feedback"
                  >
                    {accountsFeedback.text}
                  </span>
                )}
              </div>
            </form>
          </section>
        )}

        {tab === "settings" && (
          <section className="adm-danger-card" aria-label="Danger Zone" data-testid="admin-danger-zone">
            <div className="adm-danger-head">
              <div className="adm-danger-title-row">
                <ShieldAlert size={16} aria-hidden="true" />
                <h2>Danger Zone</h2>
              </div>
              <p>
                Irreversible pre-launch maintenance actions. Products, categories, pricing, and store
                settings stay completely untouched.
              </p>
            </div>

            <div className="adm-danger-row">
              <div className="adm-danger-copy">
                <strong>Reset Test Data for Launch</strong>
                <p>
                  Resets every user&rsquo;s wallet balance to <b>0 ETB</b> while keeping user accounts
                  and Telegram IDs intact, clears all test orders, deposit requests, and transaction
                  history arrays, and flushes the in-memory server cache immediately.
                </p>
                <div className="adm-danger-stats">
                  <span>{users.length} user(s) kept (balances → 0 ETB)</span>
                  <span>{orders.length} order(s) cleared</span>
                  <span>{deposits.length} deposit(s) cleared</span>
                  <span>{products.length} product(s) preserved</span>
                </div>
              </div>
              <button
                type="button"
                className="btn-small danger-solid adm-danger-btn"
                onClick={openLaunchResetModal}
                disabled={launchResetBusy}
                data-testid="admin-launch-reset-open-btn"
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Reset Test Data for Launch</span>
              </button>
            </div>
          </section>
        )}

        {tab === "deposits" && (
          <section className="adm-card">
            <div className="adm-card-head">
              <div className="adm-card-title">
                <h2>Deposit requests</h2>
                <span>{shownDeposits.length} shown</span>
              </div>
              <div className="adm-head-actions">
                <div className="adm-filters" role="group" aria-label="Deposit status filter">
                  {[
                    ["all", "All", depositCounts.all],
                    ["pending", "Pending", depositCounts.pending],
                    ["approved", "Approved", depositCounts.approved],
                    ["rejected", "Rejected", depositCounts.rejected]
                  ].map(([key, label, count]) => (
                    <button
                      key={key}
                      type="button"
                      className={`adm-pill ${depositFilter === key ? "on" : ""}`}
                      onClick={() => setDepositFilter(key)}
                    >
                      {label} <span>{count}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn-small adm-export-btn"
                  disabled={exportingDepositsPdf || shownDeposits.length === 0}
                  onClick={handleExportDepositsPdf}
                  data-testid="deposits-export-pdf-btn"
                >
                  {exportingDepositsPdf ? (
                    <Loader2 size={13} className="spin" aria-hidden="true" />
                  ) : (
                    <FileDown size={13} aria-hidden="true" />
                  )}
                  <span>{exportingDepositsPdf ? "Exporting…" : "Export PDF"}</span>
                </button>
              </div>
            </div>
            <div className="adm-table-wrap">
              {shownDeposits.length === 0 ? (
                <p className="adm-empty">
                  {depositFilter === "all" ? "No deposits yet." : `No ${depositFilter} deposits right now.`}
                </p>
              ) : (
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Buyer</th>
                      <th className="num">Amount</th>
                      <th>Method</th>
                      <th>Reference</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {shownDeposits.map((d) => {
                      const awaitingReview = isPendingDeposit(d.status);
                      const hasProof = Boolean(d.hasReceiptProof || d.receiptProof);
                      const isLegacyMissingShot =
                        !hasProof && /^SCREENSHOT-/i.test(String(d.referenceId || ""));
                      const p1 = getPhase1Meta(d);
                      const statusLabel =
                        d.status === "approved" && d.autoApproved
                          ? "Approved (Auto - API Verified)"
                          : d.status === "pending_review"
                          ? "Pending (Manual Review)"
                          : d.status;
                      return (
                        <tr key={d.id} className={awaitingReview ? "adm-row-hot" : ""}>
                          <td className="adm-cell-when">{when(d.createdAt)}</td>
                          <td>
                            <BuyerCell
                              name={d.buyerName}
                              username={d.buyerUsername}
                              telegramId={d.telegramId}
                              fallback={d.userLabel}
                            />
                          </td>
                          <td className="num strong">{etb(d.amount)}</td>
                          <td>{d.method}</td>
                          <td>
                            <div className="adm-ref-cell">
                              <code>{d.referenceId}</code>
                              {d.submittedReference &&
                                d.submittedReference !== d.referenceId &&
                                !/^https?:\/\//i.test(d.submittedReference) && (
                                  <span className="adm-sub">TX: {d.submittedReference}</span>
                                )}
                              {d.duplicateRef && <span className="adm-flag">Used more than once</span>}
                              {hasProof && (
                                <button
                                  type="button"
                                  className="adm-shot-btn"
                                  onClick={() => setViewingProofDeposit(d)}
                                  data-testid={`admin-view-screenshot-${d.id}`}
                                >
                                  {d.receiptProof?.thumbDataUrl ? (
                                    <img
                                      src={d.receiptProof.thumbDataUrl}
                                      alt=""
                                      className="adm-shot-thumb"
                                    />
                                  ) : (
                                    <ImageIcon size={13} aria-hidden="true" />
                                  )}
                                  <span>View Screenshot</span>
                                  <Eye size={12} aria-hidden="true" />
                                </button>
                              )}
                              {isLegacyMissingShot && (
                                <span className="adm-sub">No image saved (older upload)</span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="adm-status-cell">
                              <span className={`tag ${TAG[d.status] || "wait"}`}>{statusLabel}</span>
                              {awaitingReview && d.manualReviewReason && (
                                <span
                                  className="adm-p1-badge review"
                                  data-testid={`admin-manual-review-reason-${d.id}`}
                                >
                                  Needs Manual Review: {d.manualReviewReason}
                                </span>
                              )}
                              {p1.badge && !(awaitingReview && d.manualReviewReason) && (
                                <span
                                  className={`adm-p1-badge ${p1.tone}`}
                                  data-testid={`admin-phase1-badge-${d.id}`}
                                >
                                  {p1.badge}
                                </span>
                              )}
                              {p1.summary && (
                                <span className="adm-p1-summary" title={p1.summary}>
                                  {p1.summary}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="adm-actions">
                            {awaitingReview ? (
                              <>
                                <button type="button" className="btn-small adm-btn-approve" disabled={busyId === d.id} onClick={() => approve(d)}>
                                  Approve
                                </button>
                                <button type="button" className="btn-small adm-btn-reject" disabled={busyId === d.id} onClick={() => reject(d)}>
                                  Reject
                                </button>
                              </>
                            ) : (
                              <span className="adm-sub">
                                {d.approvedAt ? when(d.approvedAt) : d.rejectedAt ? when(d.rejectedAt) : "Done"}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {tab === "orders" && (
          <section className="adm-card">
            <div className="adm-card-head">
              <div className="adm-card-title">
                <h2>All orders</h2>
                <span>{shownOrders.length} shown</span>
              </div>
              <div className="adm-head-actions">
                <div className="adm-filters" role="group" aria-label="Order status filter">
                  {[
                    ["all", "All", orderCounts.all],
                    ["active", "Active", orderCounts.active],
                    ["delivered", "Delivered", orderCounts.delivered],
                    ["refunded", "Refunded", orderCounts.refunded]
                  ].map(([key, label, count]) => (
                    <button
                      key={key}
                      type="button"
                      className={`adm-pill ${orderFilter === key ? "on" : ""}`}
                      onClick={() => setOrderFilter(key)}
                    >
                      {label} <span>{count}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn-small adm-export-btn"
                  disabled={exportingOrdersPdf || shownOrders.length === 0}
                  onClick={handleExportOrdersPdf}
                  data-testid="orders-export-pdf-btn"
                >
                  {exportingOrdersPdf ? (
                    <Loader2 size={13} className="spin" aria-hidden="true" />
                  ) : (
                    <FileDown size={13} aria-hidden="true" />
                  )}
                  <span>{exportingOrdersPdf ? "Exporting…" : "Export PDF"}</span>
                </button>
              </div>
            </div>
            {heldBalanceOrders.length > 0 && (
              <div
                className="adm-hold-banner"
                role="alert"
                data-testid="orders-held-balance-alert"
              >
                <AlertTriangle size={15} aria-hidden="true" />
                <div>
                  <strong>
                    {heldBalanceOrders.length}{" "}
                    {heldBalanceOrders.length === 1 ? "order" : "orders"} waiting for supplier top-up.
                  </strong>{" "}
                  <span>
                    Buyer payment is held safely without refund. Top up your Bulk E-Pin or CheapTools
                    balance, then click <b>Approve &amp; Dispatch</b> or <b>Retry Auto-Buy</b>.
                  </span>
                </div>
              </div>
            )}
            <div className="adm-table-wrap">
              {shownOrders.length === 0 ? (
                <p className="adm-empty">
                  {orderFilter === "all" ? "No orders yet." : `No ${orderFilter} orders right now.`}
                </p>
              ) : (
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>When / ID</th>
                      <th>Buyer</th>
                      <th>Product</th>
                      <th>Deliver to</th>
                      <th className="num">Paid</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {shownOrders.map((o) => {
                      const open = isOpenOrder(o.status);
                      const isPendingApproval = o.status === "pending_approval";
                      const isApprovedFailed = o.status === "approved_failed";
                      const isHeldBalance = isHeldForSupplierBalance(o);
                      return (
                        <tr
                          key={o.id}
                          className={
                            isHeldBalance
                              ? "adm-row-held-balance"
                              : isPendingApproval
                                ? "adm-row-pending-approval"
                                : isApprovedFailed
                                  ? "adm-row-approved-failed"
                                  : open
                                    ? "adm-row-hot"
                                    : ""
                          }
                        >
                          <td className="adm-cell-when">
                            <div>{when(o.createdAt)}</div>
                            <code className="adm-sub">{o.id}</code>
                          </td>
                          <td>
                            <BuyerCell
                              name={o.buyerName}
                              username={o.buyerUsername}
                              telegramId={o.telegramId}
                              fallback={o.userLabel}
                            />
                          </td>
                          <td>
                            <span className="strong">{o.productName}</span>
                            <br />
                            <span className="adm-sub">{o.packageLabel}</span>
                          </td>
                          <td>
                            <code>{o.targetAccount}</code>
                            {o.verifiedNickname && (
                              <>
                                <br />
                                <span className="adm-sub">Verified: {o.verifiedNickname}</span>
                              </>
                            )}
                            {o.voucherCode && (
                              <>
                                <br />
                                <span className="adm-sub">{o.voucherCode}</span>
                              </>
                            )}
                            {o.gemini && (
                              <>
                                <br />
                                <span className="adm-sub">
                                  Gemini API: <strong>{o.gemini.status}</strong>
                                  {o.gemini.task_id ? ` · ${o.gemini.task_id}` : ""}
                                  {o.gemini.queue_position != null ? ` · Q#${o.gemini.queue_position}` : ""}
                                </span>
                              </>
                            )}
                            {o.cheaptools && (
                              <>
                                <br />
                                <span className="adm-sub">
                                  CheapTools: <strong>{o.cheaptools.status || "processing"}</strong>
                                  {o.cheaptools.orderId ? ` · ${o.cheaptools.orderId}` : ""}
                                  {o.cheaptools.variantId ? ` · v#${o.cheaptools.variantId}` : ""}
                                </span>
                                {(o.cheaptools.error || o.cheaptools.message) && (
                                  <>
                                    <br />
                                    <span className="adm-vendor-err">
                                      Supplier error: <code>{o.cheaptools.error || "failed"}</code>
                                      {o.cheaptools.message ? ` — ${o.cheaptools.message}` : ""}
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                            {o.bulkepin && (
                              <>
                                <br />
                                <span className="adm-sub">
                                  Bulk E-Pin:{" "}
                                  <strong>
                                    {o.bulkepin.status === "held_insufficient_balance"
                                      ? "waiting for top-up"
                                      : o.bulkepin.status || "processing"}
                                  </strong>
                                  {o.bulkepin.orderId ? ` · ${o.bulkepin.orderId}` : ""}
                                  {o.bulkepin.productKey
                                    ? ` · ${o.bulkepin.productKey}${o.bulkepin.offerId ? `/${o.bulkepin.offerId}` : ""}`
                                    : ""}
                                </span>
                                {o.bulkepin.error && (
                                  <>
                                    <br />
                                    <span className="adm-vendor-err">
                                      Supplier note: {o.bulkepin.error}
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                            {o.fazercards && (
                              <>
                                <br />
                                <span className="adm-sub">
                                  FazerCards: <strong>{o.fazercards.status || "processing"}</strong>
                                  {o.fazercards.orderId ? ` · ${o.fazercards.orderId}` : ""}
                                  {o.fazercards.categoryId
                                    ? ` · ${o.fazercards.categoryId}/${o.fazercards.cardId || ""}`
                                    : ""}
                                </span>
                                {o.fazercards.error && (
                                  <>
                                    <br />
                                    <span className="adm-vendor-err">
                                      FazerCards error: {o.fazercards.error}
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                            {o.note && (
                              <>
                                <br />
                                <span className="adm-sub">Note: {o.note}</span>
                              </>
                            )}
                          </td>
                          <td className="num">{etb(o.priceEtb)}</td>
                          <td>
                            <div className="adm-status-cell">
                              <span className={`tag ${ORDER_TAG[o.status] || "wait"}`}>
                                {o.status === "Delivered" && o.autoFulfilled
                                  ? "Delivered (Auto)"
                                  : ORDER_LABEL[o.status] || o.status}
                              </span>
                              {isHeldBalance ? (
                                <span
                                  className="adm-p1-badge held"
                                  data-testid={`held-balance-${o.id}`}
                                >
                                  Waiting for supplier top-up
                                </span>
                              ) : o.autoBuyFailed ? (
                                <span
                                  className="adm-p1-badge failed"
                                  data-testid={`autobuy-failed-${o.id}`}
                                >
                                  Auto-Buy Failed: {o.autoBuyError || "Supplier error"}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="adm-actions">
                            {open ? (
                              <>
                                {isHeldBalance && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-small adm-btn-approve ct-approve-btn"
                                      disabled={busyId === o.id}
                                      onClick={() => approveAndDispatch(o)}
                                      data-testid={`approve-held-${o.id}`}
                                    >
                                      Approve &amp; Dispatch
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-small adm-btn-approve"
                                      disabled={busyId === o.id}
                                      onClick={() => retryAutoBuy(o)}
                                      data-testid={`retry-autobuy-${o.id}`}
                                    >
                                      Retry Auto-Buy
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-small adm-btn-reject"
                                      disabled={busyId === o.id}
                                      onClick={() => rejectAndRefund(o)}
                                      data-testid={`refund-held-${o.id}`}
                                    >
                                      Refund / Cancel
                                    </button>
                                  </>
                                )}
                                {!isHeldBalance && o.autoBuyFailed && o.status === "Processing" && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-small adm-btn-approve"
                                      disabled={busyId === o.id}
                                      onClick={() => retryAutoBuy(o)}
                                      data-testid={`retry-autobuy-${o.id}`}
                                    >
                                      Retry Auto-Buy
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-small adm-btn-reject"
                                      disabled={busyId === o.id}
                                      onClick={() => rejectAndRefund(o)}
                                      data-testid={`refund-autobuy-${o.id}`}
                                    >
                                      Refund
                                    </button>
                                  </>
                                )}
                                {(isPendingApproval || isApprovedFailed) && (
                                  <button
                                    type="button"
                                    className="btn-small adm-btn-approve ct-approve-btn"
                                    disabled={busyId === o.id}
                                    onClick={() => approveAndDispatch(o)}
                                    data-testid={`approve-order-${o.id}`}
                                  >
                                    {isApprovedFailed ? "Retry Dispatch" : "Approve & Dispatch"}
                                  </button>
                                )}
                                {(isPendingApproval || isApprovedFailed) && (
                                  <button
                                    type="button"
                                    className="btn-small adm-btn-reject"
                                    disabled={busyId === o.id}
                                    onClick={() => rejectAndRefund(o)}
                                    data-testid={`reject-order-${o.id}`}
                                  >
                                    Reject &amp; Refund ETB
                                  </button>
                                )}
                                {o.fazercards?.orderId && o.status === "Processing" && (
                                  <button
                                    type="button"
                                    className="btn-small"
                                    disabled={busyId === o.id}
                                    onClick={() => syncFazerCardsOrder(o)}
                                  >
                                    Check FazerCards
                                  </button>
                                )}
                                {!o.fazercards?.orderId &&
                                  o.status === "Pending Fulfillment" &&
                                  products.some(
                                    (prod) =>
                                      prod.id === o.productId &&
                                      prod.fulfillmentType === "auto_fazercards" &&
                                      prod.fazercardsCategoryId
                                  ) && (
                                    <button
                                      type="button"
                                      className="btn-small solid"
                                      disabled={busyId === o.id}
                                      onClick={() => fulfillViaFazerCards(o)}
                                    >
                                      Send to FazerCards
                                    </button>
                                  )}
                                {(o.cheaptoolsOrderId || o.cheaptools?.orderId) &&
                                  (o.status === "Processing" ||
                                    (o.status === "Delivered" &&
                                      (!o.voucherCode || /^\s*[\[{]/.test(String(o.voucherCode))))) && (
                                  <button
                                    type="button"
                                    className="btn-small"
                                    disabled={busyId === o.id}
                                    onClick={() => refreshCheapToolsOrder(o)}
                                  >
                                    Check Status
                                  </button>
                                )}
                                {o.cheaptools?.variantId &&
                                  o.status === "Manual Review" && (
                                    <button
                                      type="button"
                                      className="btn-small solid"
                                      disabled={busyId === o.id}
                                      onClick={() => approveAndDispatch(o)}
                                    >
                                      Retry Dispatch
                                    </button>
                                  )}
                                {o.status === "Pending Fulfillment" && (
                                  <button
                                    type="button"
                                    className="btn-small"
                                    disabled={busyId === o.id}
                                    onClick={() => startProcessing(o)}
                                  >
                                    Start processing
                                  </button>
                                )}
                                {!isPendingApproval && (
                                  <button
                                    type="button"
                                    className="btn-small"
                                    disabled={busyId === o.id}
                                    onClick={() => fulfill(o)}
                                  >
                                    Mark delivered
                                  </button>
                                )}
                                {!isPendingApproval &&
                                  !isApprovedFailed &&
                                  !isHeldBalance &&
                                  !(o.autoBuyFailed && o.status === "Processing") && (
                                  <button
                                    type="button"
                                    className="btn-small danger"
                                    disabled={busyId === o.id}
                                    onClick={() => refund(o)}
                                  >
                                    Refund
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                <span className="adm-sub">
                                  {o.fulfilledAt ? when(o.fulfilledAt) : o.refundedAt ? when(o.refundedAt) : "Done"}
                                </span>
                                {o.status !== "Refunded" &&
                                  !o.walletRefunded &&
                                  !o.voucherCode &&
                                  Boolean(o.cheaptools?.error || o.fazercards?.error) && (
                                    <button
                                      type="button"
                                      className="btn-small danger"
                                      disabled={busyId === o.id}
                                      onClick={() => refund(o)}
                                    >
                                      Refund
                                    </button>
                                  )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {tab === "products" && (
          <>
            <section
              className={`adm-killswitch-bar ${
                supplierVisibility.hideCheapTools || supplierVisibility.hideFazerCards ? "alert" : ""
              }`}
              aria-label="Supplier Kill Switch"
              data-testid="admin-supplier-killswitch"
            >
              <div className="adm-ks-head">
                <div className="adm-ks-title">
                  <ShieldAlert size={14} aria-hidden="true" />
                  <strong>Supplier Kill Switch</strong>
                  <span
                    className={`adm-ks-status ${
                      supplierVisibility.hideCheapTools || supplierVisibility.hideFazerCards
                        ? "paused"
                        : "live"
                    }`}
                  >
                    {supplierVisibility.hideCheapTools && supplierVisibility.hideFazerCards
                      ? "Both Suppliers Hidden"
                      : supplierVisibility.hideCheapTools
                      ? "CheapTools Hidden"
                      : supplierVisibility.hideFazerCards
                      ? "FazerCards Hidden"
                      : "All Suppliers Live"}
                  </span>
                </div>
                <span className="adm-ks-hint">
                  Hides supplier products from the storefront &amp; blocks stale checkout without modifying records. Manual &amp; Gemini CDKs always stay live.
                </span>
              </div>

              <div className="adm-ks-controls">
                <button
                  type="button"
                  className={`adm-ks-btn ${supplierVisibility.hideCheapTools ? "hidden-on" : "live"}`}
                  disabled={togglingSupplier}
                  onClick={() =>
                    handleToggleSupplierVisibility({
                      cheaptools: !supplierVisibility.hideCheapTools
                    })
                  }
                  data-testid="ks-toggle-cheaptools"
                >
                  <span
                    className={`adm-ks-dot ${supplierVisibility.hideCheapTools ? "off" : "on"}`}
                    aria-hidden="true"
                  />
                  {supplierVisibility.hideCheapTools ? (
                    <span>CheapTools Hidden ({supplierCounts.cheaptools}) — Click to Restore</span>
                  ) : (
                    <span>Hide CheapTools ({supplierCounts.cheaptools})</span>
                  )}
                </button>

                <button
                  type="button"
                  className={`adm-ks-btn ${supplierVisibility.hideFazerCards ? "hidden-on" : "live"}`}
                  disabled={togglingSupplier}
                  onClick={() =>
                    handleToggleSupplierVisibility({
                      fazercards: !supplierVisibility.hideFazerCards
                    })
                  }
                  data-testid="ks-toggle-fazercards"
                >
                  <span
                    className={`adm-ks-dot ${supplierVisibility.hideFazerCards ? "off" : "on"}`}
                    aria-hidden="true"
                  />
                  {supplierVisibility.hideFazerCards ? (
                    <span>FazerCards Hidden ({supplierCounts.fazercards}) — Click to Restore</span>
                  ) : (
                    <span>Hide FazerCards ({supplierCounts.fazercards})</span>
                  )}
                </button>

                {supplierVisibility.hideCheapTools && supplierVisibility.hideFazerCards ? (
                  <button
                    type="button"
                    className="adm-ks-btn restore-all"
                    disabled={togglingSupplier}
                    onClick={() =>
                      handleToggleSupplierVisibility({ cheaptools: false, fazercards: false })
                    }
                    data-testid="ks-restore-both"
                  >
                    <Power size={12} aria-hidden="true" />
                    <span>Restore Both Suppliers</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="adm-ks-btn danger"
                    disabled={togglingSupplier}
                    onClick={() =>
                      handleToggleSupplierVisibility(
                        { cheaptools: true, fazercards: true },
                        `Hide BOTH CheapTools (${supplierCounts.cheaptools}) and FazerCards (${supplierCounts.fazercards}) from the storefront? Buyers won't see or be able to buy them until you restore. Manual & Gemini CDK products stay live.`
                      )
                    }
                    data-testid="ks-hide-both"
                  >
                    <EyeOff size={12} aria-hidden="true" />
                    <span>Hide Both Suppliers</span>
                  </button>
                )}
              </div>
            </section>

            <section className="adm-card adm-products-card">
            {stockSync.warnings.length > 0 && (() => {
              const be503 = [];
              const others = [];
              for (const w of stockSync.warnings) {
                const sup = String(w?.supplier || w?.label || "").toLowerCase();
                const msg = String(w?.message || "");
                if (sup.includes("bulk") && /503|temporarily unavailable/i.test(msg)) {
                  be503.push(msg);
                } else {
                  others.push(`${w.label || w.supplier}: ${msg}`);
                }
              }
              const parts = [];
              if (be503.length === 1 && /temporarily unavailable/i.test(be503[0])) {
                parts.push(be503[0]);
              } else if (be503.length > 0) {
                parts.push(
                  `Bulk Epin API temporarily unavailable (HTTP 503) — showing last known stock for ${be503.length} product${
                    be503.length === 1 ? "" : "s"
                  }`
                );
              }
              parts.push(...others);
              const bannerText = parts.join(" · ");
              const needsSuffix = !/last known stock/i.test(bannerText);
              return (
                <div className="ops-sync-warn" style={{ marginBottom: 12 }} role="status" data-testid="products-sync-warning">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    {bannerText}
                    {needsSuffix ? " Showing last known stock." : ""}
                  </span>
                </div>
              );
            })()}
            <div className="adm-prod-sticky-head">
              <div className="adm-card-head">
                <div className="adm-card-title">
                  <h2>Catalog</h2>
                  <span>
                    {shownProducts.length}
                    {shownProducts.length !== products.length ? ` of ${products.length}` : ""} products
                    {summary?.outOfStock > 0 ? ` · ${summary.outOfStock} out of stock` : ""}
                  </span>
                </div>
                <div className="adm-table-tools">
                  <div className="adm-search-box">
                    <Search size={13} aria-hidden="true" />
                    <input
                      type="search"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Search products…"
                      aria-label="Search products"
                      data-testid="admin-products-search"
                    />
                  </div>
                  <select
                    className="adm-cat-select"
                    value={productCategoryFilter}
                    onChange={(e) => setProductCategoryFilter(e.target.value)}
                    aria-label="Filter products by category"
                    data-testid="admin-products-cat-filter"
                  >
                    <option value="all">All categories</option>
                    {productFilterCategories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    className="adm-cat-select"
                    value={productSupplierFilter}
                    onChange={(e) => setProductSupplierFilter(e.target.value)}
                    aria-label="Filter products by supplier"
                    data-testid="admin-products-supplier-filter"
                  >
                    <option value="all">All suppliers</option>
                    <option value="bulkepin">Bulk Epin</option>
                    <option value="cheaptools">CheapTools</option>
                    <option value="fazercards">FazerCards</option>
                    <option value="manual">Manual / Gemini</option>
                  </select>
                  <div className="adm-export-group" data-testid="admin-source-prices-export">
                    <select
                      className="adm-export-select"
                      value={exportVisibility}
                      onChange={(e) => setExportVisibility(e.target.value)}
                      disabled={exportingPdf}
                      aria-label="Export product visibility filter"
                      data-testid="admin-export-visibility-select"
                    >
                      <option value="live">Live Products Only</option>
                      <option value="all">All Products</option>
                    </select>
                    <select
                      className="adm-export-select"
                      value={exportSupplier}
                      onChange={(e) => setExportSupplier(e.target.value)}
                      disabled={exportingPdf}
                      aria-label="Export supplier filter"
                      data-testid="admin-export-supplier-select"
                    >
                      <option value="all">All Suppliers</option>
                      <option value="bulkepin">Bulk Epin Only</option>
                      <option value="cheaptools">CheapTools Only</option>
                      <option value="fazercards">FazerCards Only</option>
                      <option value="manual">Manual / Gemini</option>
                    </select>
                    <button
                      type="button"
                      className="btn-small adm-export-btn"
                      disabled={exportingPdf || products.length === 0}
                      onClick={handleExportSourcePricesPdf}
                      data-testid="admin-export-pdf-btn"
                    >
                      {exportingPdf ? (
                        <Loader2 size={13} className="spin" aria-hidden="true" />
                      ) : (
                        <FileDown size={13} aria-hidden="true" />
                      )}
                      <span>{exportingPdf ? "Exporting…" : "Export Price List (PDF)"}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="adm-prod-filterbar" data-testid="admin-products-status-bar">
                <div className="adm-status-pills" role="tablist" aria-label="Filter by product status">
                  {[
                    { key: "all", label: "All", count: productStatusCounts.all },
                    { key: "visible", label: "Visible", count: productStatusCounts.visible },
                    { key: "hidden", label: "Hidden", count: productStatusCounts.hidden },
                    { key: "oos", label: "Out of Stock", count: productStatusCounts.oos },
                    { key: "low", label: "Low Stock (≤ 10)", count: productStatusCounts.low }
                  ].map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      role="tab"
                      aria-selected={productStatusFilter === pill.key}
                      className={`adm-status-pill ${productStatusFilter === pill.key ? "on" : ""}`}
                      onClick={() => setProductStatusFilter(pill.key)}
                      data-testid={`admin-prod-status-${pill.key}`}
                    >
                      <span>{pill.label}</span>
                      <span className="adm-status-pill-count">{pill.count}</span>
                    </button>
                  ))}
                </div>

                <div className="adm-sort-wrap">
                  <label className="adm-sort-label" htmlFor="adm-prod-sort">
                    Sort
                  </label>
                  <select
                    id="adm-prod-sort"
                    className="adm-cat-select"
                    value={productSort}
                    onChange={(e) => setProductSort(e.target.value)}
                    data-testid="admin-products-sort"
                  >
                    <option value="default">Default Order</option>
                    <option value="name_asc">Name (A–Z)</option>
                    <option value="price_asc">Price (Low → High)</option>
                    <option value="price_desc">Price (High → Low)</option>
                    <option value="stock_asc">Stock (Low → High)</option>
                    <option value="stock_desc">Stock (High → Low)</option>
                  </select>
                </div>
              </div>

              {selectedProductIds.size > 0 && (
                <div className="adm-bulk-bar" role="region" aria-label="Bulk actions" data-testid="admin-products-bulk-bar">
                  <span className="adm-bulk-count">
                    <strong>{selectedProductIds.size}</strong> selected
                  </span>
                  <div className="adm-bulk-actions">
                    <button
                      type="button"
                      className="btn-small"
                      disabled={bulkBusy}
                      onClick={() => handleBulkProductsAction("hide")}
                      data-testid="bulk-hide-btn"
                    >
                      <EyeOff size={12} aria-hidden="true" />
                      <span>Hide Selected</span>
                    </button>
                    <button
                      type="button"
                      className="btn-small"
                      disabled={bulkBusy}
                      onClick={() => handleBulkProductsAction("show")}
                      data-testid="bulk-show-btn"
                    >
                      <Eye size={12} aria-hidden="true" />
                      <span>Show Selected</span>
                    </button>
                    <div className="adm-bulk-cat">
                      <select
                        className="adm-cat-select"
                        value={bulkCategoryTarget}
                        disabled={bulkBusy}
                        onChange={(e) => setBulkCategoryTarget(e.target.value)}
                        aria-label="Move selected to category"
                        data-testid="bulk-category-select"
                      >
                        <option value="">Change Category…</option>
                        {productFilterCategories.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn-small adm-btn-primary"
                        disabled={bulkBusy || !bulkCategoryTarget}
                        onClick={() => handleBulkProductsAction("set_category", bulkCategoryTarget)}
                        data-testid="bulk-category-apply"
                      >
                        Apply
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn-small adm-bulk-clear"
                      disabled={bulkBusy}
                      onClick={() => setSelectedProductIds(new Set())}
                      data-testid="bulk-clear-btn"
                    >
                      Clear Selection
                    </button>
                  </div>
                </div>
              )}
            </div>
            {shownProducts.length === 0 ? (
              <div className="adm-table-wrap">
                <p className="adm-empty" data-testid="products-empty-state">
                  {products.length === 0
                    ? "No items yet. Click “+ New product” to add one."
                    : "No products match your search or filters."}
                </p>
              </div>
            ) : (
              <>
                {/* Mobile stacked product cards (< 768px) */}
                <div className="adm-products-mobile-list" data-testid="admin-products-mobile-list">
                  <div className="adm-mobile-select-bar">
                    <label className="adm-mobile-select-all">
                      <input
                        type="checkbox"
                        checked={allShownSelected}
                        onChange={toggleSelectAllShown}
                        aria-label="Select all filtered products"
                      />
                      <span>Select all ({shownProducts.length})</span>
                    </label>
                  </div>
                  {shownProducts.map((p) => {
                    const pkgs = Array.isArray(p?.packages) ? p.packages.filter(Boolean) : [];
                    const activePkg =
                      pkgs.find((pkg) => pkg && pkg.active !== false) || pkgs[0] || null;
                    const minPrice = pkgs.length
                      ? Math.min(...pkgs.map((pkg) => Number(pkg.priceEtb || 0)))
                      : 0;
                    const primaryPrice = activePkg ? Number(activePkg.priceEtb || 0) : minPrice;
                    const isManualOos = p.manualOutOfStock === true;
                    const stockCount = isManualOos
                      ? 0
                      : Math.max(0, Math.floor(Number(p.availableStock ?? p.stock ?? 0) || 0));
                    const isVisible = p.visible !== false;
                    const isCt =
                      p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0;
                    const isFc =
                      !isCt &&
                      (p.fulfillmentType === "auto_fazercards" ||
                        String(p.fazercardsCategoryId || "").trim());
                    const isBe =
                      !isCt &&
                      !isFc &&
                      (p.supplier === "bulkepin" || p.fulfillmentType === "auto_bulkepin");
                    const isSupplierHidden = Boolean(
                      p.supplierHidden ||
                        (isCt && supplierVisibility.hideCheapTools) ||
                        (isFc && supplierVisibility.hideFazerCards)
                    );
                    const isSelected = selectedProductIds.has(p.id);
                    const isEditingPrice = inlinePriceEdit?.id === p.id;

                    const rawUsd = Number(activePkg?.wholesaleUsd ?? p.wholesaleUsd);
                    const hasWholesale = Number.isFinite(rawUsd) && rawUsd > 0;
                    const fxRate = isCt ? pricingRates.cheaptools : pricingRates.fazercards;
                    const costEtb = hasWholesale ? rawUsd * fxRate : null;
                    const marginPct =
                      costEtb && costEtb > 0
                        ? Math.round(((primaryPrice - costEtb) / costEtb) * 100)
                        : null;
                    const formattedUsd = hasWholesale
                      ? rawUsd < 1
                        ? `$${rawUsd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`
                        : `$${rawUsd.toFixed(2)}`
                      : null;

                    return (
                      <article
                        key={p.id}
                        className={`adm-prod-card ${!isVisible || isSupplierHidden ? "muted" : ""} ${
                          isSelected ? "selected" : ""
                        }`}
                        data-testid={`admin-prod-card-${p.id}`}
                      >
                        <div className="adm-prod-card-top">
                          <input
                            type="checkbox"
                            className="adm-prod-card-check"
                            checked={isSelected}
                            onChange={() => toggleSelectProduct(p.id)}
                            aria-label={`Select ${p.name}`}
                          />
                          <AdminProductThumb product={p} />
                          <div className="adm-prod-card-title-wrap">
                            <span className="adm-prod-card-name">
                              {p.name}
                              {p.featured && <span className="adm-mini-badge">Featured</span>}
                              {isManualOos && (
                                <span className="adm-manual-oos-badge" data-testid={`prod-manual-oos-badge-${p.id}`}>
                                  Manual OOS
                                </span>
                              )}
                            </span>
                            <span className="adm-sub">
                              {p.deliveryType || "Digital"} · {pkgs.length}{" "}
                              {pkgs.length === 1 ? "option" : "options"}
                              {isCt ? ` · CheapTools v#${p.cheaptoolsVariantId}` : ""}
                              {isBe ? " · Bulk E-Pin" : ""}
                            </span>
                          </div>
                          <button
                            type="button"
                            className={`adm-vis-toggle ${isVisible ? "on" : "off"}`}
                            disabled={busyId === p.id}
                            onClick={() => handleToggleProductVisible(p)}
                          >
                            {isVisible ? "Visible" : "Hidden"}
                          </button>
                        </div>

                        <div className="adm-prod-card-mid">
                          <span className="adm-prod-card-cat">{p.category}</span>
                          <div className="adm-prod-card-price">
                            {isEditingPrice ? (
                              <div className="adm-inline-edit">
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  autoFocus
                                  className="adm-inline-input"
                                  value={inlinePriceEdit.value}
                                  onChange={(e) =>
                                    setInlinePriceEdit({ id: p.id, value: e.target.value })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      handleCommitInlinePrice(p, inlinePriceEdit.value);
                                    } else if (e.key === "Escape") {
                                      setInlinePriceEdit(null);
                                    }
                                  }}
                                  aria-label={`Edit ETB price for ${p.name}`}
                                />
                                <button
                                  type="button"
                                  className="btn-tiny adm-inline-save"
                                  onClick={() => handleCommitInlinePrice(p, inlinePriceEdit.value)}
                                  title="Save price"
                                >
                                  <Check size={11} />
                                </button>
                                <button
                                  type="button"
                                  className="btn-tiny"
                                  onClick={() => setInlinePriceEdit(null)}
                                  title="Cancel"
                                >
                                  <X size={11} />
                                </button>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="adm-price-trigger"
                                  disabled={busyId === p.id}
                                  onClick={() =>
                                    setInlinePriceEdit({ id: p.id, value: String(primaryPrice) })
                                  }
                                >
                                  <span className="strong">
                                    {pkgs.length > 1 ? `from ${etb(minPrice)}` : etb(primaryPrice)}
                                  </span>
                                  <Pencil size={11} className="adm-price-pencil" aria-hidden="true" />
                                </button>
                                {hasWholesale && (
                                  <span
                                    className={`adm-cost-ref ${
                                      marginPct !== null && marginPct < 0 ? "neg" : ""
                                    }`}
                                  >
                                    Cost {formattedUsd}
                                    {marginPct !== null
                                      ? ` · ${marginPct >= 0 ? "+" : ""}${marginPct}%`
                                      : ""}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        <div className="adm-prod-card-foot">
                          <div className="adm-prod-card-stock">
                            {isManualOos ? (
                              <span className="ops-stock-tag oos">Out of Stock (Manual)</span>
                            ) : stockCount === 0 ? (
                              <span className="ops-stock-tag oos">0 left (OOS)</span>
                            ) : (
                              <span className={`ops-stock-tag ${stockCount <= 3 ? "low" : "ok"}`}>
                                {stockCount.toLocaleString("en-US")} left
                              </span>
                            )}
                            {(isCt || isFc || isBe) && <span className="ops-api-tag">API</span>}
                          </div>
                          <div className="adm-prod-card-actions">
                            {pkgs.length > 1 && (
                              <button
                                type="button"
                                className={`adm-offers-btn ${expandedOffersIds.has(p.id) ? "on" : ""}`}
                                onClick={() => toggleExpandedOffers(p.id)}
                                aria-expanded={expandedOffersIds.has(p.id)}
                                data-testid={`prod-offers-mobile-${p.id}`}
                              >
                                <span>Offers ({pkgs.length})</span>
                                {expandedOffersIds.has(p.id) ? (
                                  <ChevronUp size={12} aria-hidden="true" />
                                ) : (
                                  <ChevronDown size={12} aria-hidden="true" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              className={`adm-oos-toggle ${isManualOos ? "on" : ""}`}
                              disabled={busyId === p.id}
                              onClick={() => handleToggleManualOos(p)}
                              data-testid={`prod-manual-oos-mobile-${p.id}`}
                            >
                              {isManualOos ? "Manual OOS" : "Mark OOS"}
                            </button>
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busyId === p.id}
                              onClick={() => setEditingProduct(p)}
                            >
                              Edit
                            </button>
                            <div className="adm-row-menu-wrap">
                              <button
                                type="button"
                                className="btn-small adm-more-btn"
                                disabled={busyId === p.id}
                                aria-label={`More actions for ${p.name}`}
                                aria-expanded={openRowMenuId === p.id}
                                onClick={() =>
                                  setOpenRowMenuId((prev) => (prev === p.id ? null : p.id))
                                }
                              >
                                <MoreHorizontal size={14} aria-hidden="true" />
                              </button>
                              {openRowMenuId === p.id && (
                                <div className="adm-row-menu" role="menu">
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="adm-row-menu-item"
                                    onClick={() => handleAnnounceProduct(p)}
                                  >
                                    <Send size={12} aria-hidden="true" />
                                    <span>Post to Channel</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="adm-row-menu-item"
                                    onClick={() => {
                                      setOpenRowMenuId(null);
                                      handleDuplicateProduct(p);
                                    }}
                                  >
                                    <Copy size={12} aria-hidden="true" />
                                    <span>Duplicate</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="adm-row-menu-item danger"
                                    onClick={() => handleDeleteProduct(p)}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                    <span>Delete…</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {pkgs.length > 1 && expandedOffersIds.has(p.id) && (
                          <div className="adm-offers-sublist" data-testid={`prod-offers-list-mobile-${p.id}`}>
                            {pkgs.map((pkg) => {
                              const pKey = `${p.id}::${pkg.id}`;
                              const draft = getPkgDraft(p.id, pkg);
                              const pkgManualOos = pkg.manualOutOfStock === true;
                              const isSavingThis = savingPkgKey === pKey;
                              return (
                                <div key={pkg.id} className={`adm-offer-item ${pkgManualOos ? "oos" : ""}`}>
                                  <div className="adm-offer-item-head">
                                    <span className="adm-offer-item-name">
                                      {pkg.label}
                                      {pkgManualOos && <span className="adm-manual-oos-badge">Manual OOS</span>}
                                    </span>
                                    <button
                                      type="button"
                                      className={`adm-oos-toggle ${pkgManualOos ? "on" : ""}`}
                                      disabled={isSavingThis}
                                      onClick={() => handleTogglePackageManualOos(p, pkg)}
                                    >
                                      {pkgManualOos ? "Manual OOS" : "Mark OOS"}
                                    </button>
                                  </div>
                                  <div className="adm-offer-item-inputs">
                                    <label className="adm-offer-field">
                                      <span>Price (ETB)</span>
                                      <input
                                        type="number"
                                        min="1"
                                        step="1"
                                        className="adm-inline-input"
                                        value={draft.priceEtb}
                                        onChange={(e) => updatePkgDraft(p.id, pkg, "priceEtb", e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") {
                                            e.preventDefault();
                                            handleSavePackageRow(p, pkg);
                                          }
                                        }}
                                      />
                                    </label>
                                    <label className="adm-offer-field">
                                      <span>Cost (USD)</span>
                                      <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        className="adm-inline-input"
                                        value={draft.wholesaleUsd}
                                        onChange={(e) => updatePkgDraft(p.id, pkg, "wholesaleUsd", e.target.value)}
                                      />
                                    </label>
                                    <label className="adm-offer-field">
                                      <span>Stock</span>
                                      <input
                                        type="number"
                                        min="0"
                                        step="1"
                                        className="adm-inline-input sm"
                                        value={draft.stock}
                                        onChange={(e) => updatePkgDraft(p.id, pkg, "stock", e.target.value)}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      className="btn-tiny adm-inline-save adm-offer-save-btn"
                                      disabled={isSavingThis}
                                      onClick={() => handleSavePackageRow(p, pkg)}
                                    >
                                      {isSavingThis ? "…" : "Save"}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>

                {/* Desktop & tablet table (>= 768px and Desktop site mode) */}
                <div className="adm-table-wrap adm-products-desktop-wrap">
                  <table className="adm-table adm-products-table">
                    <thead>
                      <tr>
                        <th className="adm-check-col">
                          <input
                            type="checkbox"
                            checked={allShownSelected}
                            onChange={toggleSelectAllShown}
                            aria-label="Select all filtered products"
                            data-testid="admin-prod-select-all"
                          />
                        </th>
                        <th className="adm-col-product">Product</th>
                        <th>Category</th>
                        <th className="num">Price</th>
                        <th>Stock</th>
                        <th>Visibility</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {shownProducts.map((p) => {
                        const pkgs = Array.isArray(p?.packages) ? p.packages.filter(Boolean) : [];
                        const activePkg =
                          pkgs.find((pkg) => pkg && pkg.active !== false) || pkgs[0] || null;
                        const minPrice = pkgs.length
                          ? Math.min(...pkgs.map((pkg) => Number(pkg.priceEtb || 0)))
                          : 0;
                        const primaryPrice = activePkg ? Number(activePkg.priceEtb || 0) : minPrice;
                        const isManualOos = p.manualOutOfStock === true;
                        const stockCount = isManualOos
                          ? 0
                          : Math.max(0, Math.floor(Number(p.availableStock ?? p.stock ?? 0) || 0));
                        const isVisible = p.visible !== false;
                        const isCt =
                          p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0;
                        const isFc =
                          !isCt &&
                          (p.fulfillmentType === "auto_fazercards" ||
                            String(p.fazercardsCategoryId || "").trim());
                        const isSupplierHidden = Boolean(
                          p.supplierHidden ||
                            (isCt && supplierVisibility.hideCheapTools) ||
                            (isFc && supplierVisibility.hideFazerCards)
                        );
                        const isSelected = selectedProductIds.has(p.id);
                        const isEditingPrice = inlinePriceEdit?.id === p.id;
                        const isEditingStock = inlineStockEdit?.id === p.id;

                        const rawUsd = Number(activePkg?.wholesaleUsd ?? p.wholesaleUsd);
                        const hasWholesale = Number.isFinite(rawUsd) && rawUsd > 0;
                        const fxRate = isCt ? pricingRates.cheaptools : pricingRates.fazercards;
                        const costEtb = hasWholesale ? rawUsd * fxRate : null;
                        const marginPct =
                          costEtb && costEtb > 0
                            ? Math.round(((primaryPrice - costEtb) / costEtb) * 100)
                            : null;
                        const formattedUsd = hasWholesale
                          ? rawUsd < 1
                            ? `$${rawUsd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`
                            : `$${rawUsd.toFixed(2)}`
                          : null;

                        return (
                          <Fragment key={p.id}>
                          <tr
                            className={`${!isVisible || isSupplierHidden ? "adm-row-muted" : ""} ${
                              isSelected ? "adm-row-selected" : ""
                            }`}
                          >
                            <td className="adm-check-col">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelectProduct(p.id)}
                                aria-label={`Select ${p.name}`}
                                data-testid={`prod-select-${p.id}`}
                              />
                            </td>
                            <td className="adm-col-product">
                              <div className="adm-prod-cell">
                                <AdminProductThumb product={p} />
                                <div className="adm-prod-meta">
                                  <span className="strong adm-prod-name">
                                    {p.name}
                                    {p.featured && <span className="adm-mini-badge">Featured</span>}
                                    {isManualOos && (
                                      <span className="adm-manual-oos-badge">Manual OOS</span>
                                    )}
                                  </span>
                                  <span className="adm-sub">
                                    {p.deliveryType || "Digital"} · {pkgs.length}{" "}
                                    {pkgs.length === 1 ? "option" : "options"}
                                    {p.cheaptoolsVariantId ? ` · CheapTools v#${p.cheaptoolsVariantId}` : ""}
                                    {p.fulfillmentType === "auto_fazercards" && p.fazercardsCategoryId
                                      ? ` · FazerCards (${p.fazercardsCategoryId})`
                                      : ""}
                                  </span>
                                </div>
                              </div>
                            </td>
                          <td>{p.category}</td>
                          <td className="num">
                            {isEditingPrice ? (
                              <div className="adm-inline-edit" data-testid={`inline-price-box-${p.id}`}>
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  autoFocus
                                  className="adm-inline-input"
                                  value={inlinePriceEdit.value}
                                  onChange={(e) =>
                                    setInlinePriceEdit({ id: p.id, value: e.target.value })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      handleCommitInlinePrice(p, inlinePriceEdit.value);
                                    } else if (e.key === "Escape") {
                                      setInlinePriceEdit(null);
                                    }
                                  }}
                                  aria-label={`Edit ETB price for ${p.name}`}
                                />
                                <button
                                  type="button"
                                  className="btn-tiny adm-inline-save"
                                  onClick={() => handleCommitInlinePrice(p, inlinePriceEdit.value)}
                                  title="Save price (Enter)"
                                >
                                  <Check size={11} />
                                </button>
                                <button
                                  type="button"
                                  className="btn-tiny"
                                  onClick={() => setInlinePriceEdit(null)}
                                  title="Cancel (Esc)"
                                >
                                  <X size={11} />
                                </button>
                              </div>
                            ) : (
                              <div className="adm-price-cell">
                                <button
                                  type="button"
                                  className="adm-price-trigger"
                                  disabled={busyId === p.id}
                                  onClick={() =>
                                    setInlinePriceEdit({ id: p.id, value: String(primaryPrice) })
                                  }
                                  title="Click to quick-edit retail ETB price"
                                  data-testid={`prod-price-${p.id}`}
                                >
                                  <span className="strong">
                                    {pkgs.length > 1 ? `from ${etb(minPrice)}` : etb(primaryPrice)}
                                  </span>
                                  <Pencil size={11} className="adm-price-pencil" aria-hidden="true" />
                                </button>
                                {hasWholesale && (
                                  <span
                                    className={`adm-cost-ref ${
                                      marginPct !== null && marginPct < 0 ? "neg" : ""
                                    }`}
                                    data-testid={`prod-cost-${p.id}`}
                                  >
                                    Cost {formattedUsd}
                                    {marginPct !== null
                                      ? ` · ${marginPct >= 0 ? "+" : ""}${marginPct}%`
                                      : ""}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="adm-stock-cell">
                              {isCt || isFc ? (
                                <div className="adm-api-stock-readout" data-testid={`prod-stock-${p.id}`}>
                                  {stockCount === 0 ? (
                                    <span className="ops-stock-tag oos">0 left (Out of Stock)</span>
                                  ) : (
                                    <span
                                      className={`ops-stock-tag ${
                                        stockCount <= 3 ? "low" : "ok"
                                      }`}
                                    >
                                      {stockCount.toLocaleString("en-US")} left
                                    </span>
                                  )}
                                  <span className="ops-api-tag">API</span>
                                  {((isCt && stockSync.suppliers?.cheaptools?.status === "error") ||
                                    (isFc && stockSync.suppliers?.fazercards?.status === "error")) && (
                                    <span
                                      className="ops-stale-warn"
                                      title="Supplier API failed on last sync — displaying last known stock"
                                    >
                                      <AlertTriangle size={11} aria-hidden="true" />
                                      <span>Last known</span>
                                    </span>
                                  )}
                                </div>
                              ) : isEditingStock ? (
                                <div className="adm-inline-edit" data-testid={`inline-stock-box-${p.id}`}>
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    autoFocus
                                    className="adm-inline-input sm"
                                    value={inlineStockEdit.value}
                                    onChange={(e) =>
                                      setInlineStockEdit({ id: p.id, value: e.target.value })
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        handleCommitExactStock(p, inlineStockEdit.value);
                                      } else if (e.key === "Escape") {
                                        setInlineStockEdit(null);
                                      }
                                    }}
                                    aria-label={`Set exact stock for ${p.name}`}
                                  />
                                  <button
                                    type="button"
                                    className="btn-tiny adm-inline-save"
                                    onClick={() => handleCommitExactStock(p, inlineStockEdit.value)}
                                    title="Save stock (Enter)"
                                  >
                                    <Check size={11} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-tiny"
                                    onClick={() => setInlineStockEdit(null)}
                                    title="Cancel (Esc)"
                                  >
                                    <X size={11} />
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className={`tag adm-stock-trigger ${
                                      stockCount === 0 ? "bad" : stockCount <= 10 ? "wait" : "good"
                                    }`}
                                    disabled={busyId === p.id}
                                    onClick={() =>
                                      setInlineStockEdit({ id: p.id, value: String(stockCount) })
                                    }
                                    title="Click to type an exact stock quantity"
                                    data-testid={`prod-stock-${p.id}`}
                                  >
                                    {stockCount === 0
                                      ? "0 left (Out of Stock)"
                                      : `${stockCount.toLocaleString("en-US")} left`}
                                  </button>
                                  <div className="adm-stock-step">
                                    <button
                                      type="button"
                                      className="btn-tiny"
                                      disabled={busyId === p.id || stockCount <= 0}
                                      onClick={() => handleAdjustStock(p, -1)}
                                      aria-label={`Decrease stock for ${p.name}`}
                                    >
                                      −
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-tiny"
                                      disabled={busyId === p.id}
                                      onClick={() => handleAdjustStock(p, 1)}
                                      aria-label={`Increase stock for ${p.name}`}
                                    >
                                      +
                                    </button>
                                  </div>
                                </>
                              )}
                              <button
                                type="button"
                                className={`adm-oos-toggle ${isManualOos ? "on" : ""}`}
                                disabled={busyId === p.id}
                                onClick={() => handleToggleManualOos(p)}
                                title={
                                  isManualOos
                                    ? "Click to clear Manual OOS and restore live stock"
                                    : "Force Out of Stock on storefront (preserved across supplier syncs)"
                                }
                                data-testid={`prod-manual-oos-${p.id}`}
                              >
                                {isManualOos ? "Manual OOS" : "Mark OOS"}
                              </button>
                            </div>
                          </td>
                          <td>
                            <div className="adm-vis-cell">
                              <button
                                type="button"
                                className={`adm-vis-toggle ${isVisible ? "on" : "off"}`}
                                disabled={busyId === p.id}
                                onClick={() => handleToggleProductVisible(p)}
                                title="Click to toggle visibility in storefront"
                                data-testid={`prod-vis-${p.id}`}
                              >
                                {isVisible ? "Visible" : "Hidden"}
                              </button>
                              {isSupplierHidden && (
                                <span
                                  className="adm-sup-hidden-badge"
                                  title="Hidden on storefront by Supplier Kill Switch"
                                  data-testid={`prod-sup-hidden-${p.id}`}
                                >
                                  Supplier Hidden
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="adm-actions">
                            {pkgs.length > 1 && (
                              <button
                                type="button"
                                className={`adm-offers-btn ${expandedOffersIds.has(p.id) ? "on" : ""}`}
                                onClick={() => toggleExpandedOffers(p.id)}
                                aria-expanded={expandedOffersIds.has(p.id)}
                                data-testid={`prod-offers-${p.id}`}
                              >
                                <span>Offers ({pkgs.length})</span>
                                {expandedOffersIds.has(p.id) ? (
                                  <ChevronUp size={12} aria-hidden="true" />
                                ) : (
                                  <ChevronDown size={12} aria-hidden="true" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busyId === p.id}
                              onClick={() => setEditingProduct(p)}
                            >
                              Edit
                            </button>
                            <div className="adm-row-menu-wrap">
                              <button
                                type="button"
                                className="btn-small adm-more-btn"
                                disabled={busyId === p.id}
                                aria-label={`More actions for ${p.name}`}
                                aria-expanded={openRowMenuId === p.id}
                                onClick={() =>
                                  setOpenRowMenuId((prev) => (prev === p.id ? null : p.id))
                                }
                                data-testid={`prod-more-${p.id}`}
                              >
                                <MoreHorizontal size={14} aria-hidden="true" />
                              </button>
                              {openRowMenuId === p.id && (
                                <div className="adm-row-menu" role="menu">
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="adm-row-menu-item"
                                    onClick={() => handleAnnounceProduct(p)}
                                    data-testid={`prod-announce-${p.id}`}
                                  >
                                    <Send size={12} aria-hidden="true" />
                                    <span>Post to Channel</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="adm-row-menu-item"
                                    onClick={() => {
                                      setOpenRowMenuId(null);
                                      handleDuplicateProduct(p);
                                    }}
                                  >
                                    <Copy size={12} aria-hidden="true" />
                                    <span>Duplicate</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="adm-row-menu-item danger"
                                    onClick={() => handleDeleteProduct(p)}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                    <span>Delete…</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                        {pkgs.length > 1 && expandedOffersIds.has(p.id) && (
                          <tr className="adm-offers-row" data-testid={`prod-offers-row-${p.id}`}>
                            <td colSpan={7}>
                              <div className="adm-offers-panel">
                                <div className="adm-offers-panel-head">
                                  <strong>{p.name} — Individual Offers ({pkgs.length})</strong>
                                  <span className="adm-sub">Edit any tier independently and save</span>
                                </div>
                                <div className="adm-offers-grid">
                                  {pkgs.map((pkg) => {
                                    const pKey = `${p.id}::${pkg.id}`;
                                    const draft = getPkgDraft(p.id, pkg);
                                    const pkgManualOos = pkg.manualOutOfStock === true;
                                    const isSavingThis = savingPkgKey === pKey;
                                    return (
                                      <div
                                        key={pkg.id}
                                        className={`adm-offer-item desktop ${pkgManualOos ? "oos" : ""}`}
                                        data-testid={`prod-offer-item-${pkg.id}`}
                                      >
                                        <span className="adm-offer-item-name">
                                          {pkg.label}
                                          {pkgManualOos && (
                                            <span className="adm-manual-oos-badge">Manual OOS</span>
                                          )}
                                        </span>
                                        <div className="adm-offer-item-inputs desktop">
                                          <label className="adm-offer-field">
                                            <span>Price (ETB)</span>
                                            <input
                                              type="number"
                                              min="1"
                                              step="1"
                                              className="adm-inline-input"
                                              value={draft.priceEtb}
                                              onChange={(e) =>
                                                updatePkgDraft(p.id, pkg, "priceEtb", e.target.value)
                                              }
                                              onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                  e.preventDefault();
                                                  handleSavePackageRow(p, pkg);
                                                }
                                              }}
                                            />
                                          </label>
                                          <label className="adm-offer-field">
                                            <span>Cost (USD)</span>
                                            <input
                                              type="number"
                                              min="0"
                                              step="0.01"
                                              className="adm-inline-input"
                                              value={draft.wholesaleUsd}
                                              onChange={(e) =>
                                                updatePkgDraft(p.id, pkg, "wholesaleUsd", e.target.value)
                                              }
                                            />
                                          </label>
                                          <label className="adm-offer-field">
                                            <span>Stock</span>
                                            <input
                                              type="number"
                                              min="0"
                                              step="1"
                                              className="adm-inline-input sm"
                                              value={draft.stock}
                                              onChange={(e) =>
                                                updatePkgDraft(p.id, pkg, "stock", e.target.value)
                                              }
                                            />
                                          </label>
                                          <button
                                            type="button"
                                            className={`adm-oos-toggle ${pkgManualOos ? "on" : ""}`}
                                            disabled={isSavingThis}
                                            onClick={() => handleTogglePackageManualOos(p, pkg)}
                                          >
                                            {pkgManualOos ? "Manual OOS" : "Mark OOS"}
                                          </button>
                                          <button
                                            type="button"
                                            className="btn-tiny adm-inline-save adm-offer-save-btn"
                                            disabled={isSavingThis}
                                            onClick={() => handleSavePackageRow(p, pkg)}
                                          >
                                            {isSavingThis ? "Saving…" : "Save"}
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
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
              </>
            )}
          </section>
          </>
        )}

        {tab === "dashboard" && (
          <DashboardHub
            deposits={deposits}
            orders={orders}
            users={users}
            products={products}
            busyId={busyId}
            maintenanceMode={Boolean(automationSettings.maintenanceMode)}
            savingMaintenance={savingAutomationKey === "maintenanceMode"}
            stockSync={stockSync}
            syncingStock={syncingStock}
            onSyncStock={handleSyncApiStock}
            onToggleMaintenance={() => handleToggleAutomation("maintenanceMode")}
            onJumpPendingDeposits={() => {
              setDepositFilter("pending");
              goTab("deposits");
            }}
            onJumpProcessingOrders={() => {
              setOrderFilter("active");
              goTab("orders");
            }}
            onJumpOrders={() => {
              setOrderFilter("all");
              goTab("orders");
            }}
            onJumpUsers={() => goTab("users")}
            onApproveDeposit={approve}
            onRejectDeposit={reject}
            onViewProof={(d) => setViewingProofDeposit(d)}
            onApproveOrder={approveAndDispatch}
            onRetryAutoBuy={retryAutoBuy}
            onRejectOrder={rejectAndRefund}
            onFulfillOrder={fulfill}
            onRefundOrder={refund}
            onOpenLaunchReset={openLaunchResetModal}
          />
        )}

        {tab === "storefront" && (
          <div className="adm-dashboard-stack" data-testid="admin-storefront-view">
            <StorefrontFiltersPanel
              filters={storefrontFilters}
              categories={categoriesList}
              products={products}
              onChanged={handleFiltersUpdated}
              onNotify={flash}
              onUnauthorized={signOut}
            />
            <CategoriesPanel
              categories={categoriesList}
              products={products}
              onCategoriesChanged={handleCategoriesUpdated}
              onFlash={flash}
              onUnauthorized={signOut}
            />
          </div>
        )}

        {tab === "cheaptools" && (
          <CheapToolsCatalogPanel
            products={products}
            supplierHidden={supplierVisibility.hideCheapTools}
            supplierProductCount={supplierCounts.cheaptools}
            togglingSupplier={togglingSupplier}
            onToggleSupplierHidden={() =>
              handleToggleSupplierVisibility({
                cheaptools: !supplierVisibility.hideCheapTools
              })
            }
            onImportProduct={(draft) => setEditingProduct(draft)}
            onEditLinkedProduct={(prod) => setEditingProduct(prod)}
            onBulkImported={load}
            onFlash={flash}
            onUnauthorized={signOut}
          />
        )}

        {tab === "bulkepin" && (
          <BulkEpinPanel
            products={products}
            categoriesList={categoriesList}
            fazercardsEnabled={automationSettings.fazercardsEnabled}
            fazercardsEnvLocked={automationSettings.fazercardsEnvLocked}
            savingFazerCardsToggle={savingAutomationKey === "fazercardsEnabled"}
            onToggleFazerCards={() => handleToggleAutomation("fazercardsEnabled")}
            onEditLinkedProduct={(product) => setEditingProduct(product)}
            onProductsChanged={load}
            onFlash={flash}
            onUnauthorized={signOut}
          />
        )}

        {tab === "fazercards" && (
          <Suspense
            fallback={
              <div style={{ padding: 32, textAlign: "center", color: "#93a3b0" }}>
                Loading FazerCards…
              </div>
            }
          >
            <FazerCardsPanel
              products={products}
              supplierHidden={supplierVisibility.hideFazerCards}
              supplierProductCount={supplierCounts.fazercards}
              togglingSupplier={togglingSupplier}
              onToggleSupplierHidden={() =>
                handleToggleSupplierVisibility({
                  fazercards: !supplierVisibility.hideFazerCards
                })
              }
              onImportProduct={(draft) => setEditingProduct(draft)}
              onProductsChanged={load}
              onFlash={flash}
              onUnauthorized={signOut}
            />
          </Suspense>
        )}

        {tab === "gemini" && (
          <GeminiCdkPanel
            onFlash={flash}
            onUnauthorized={signOut}
            onOrdersSynced={load}
          />
        )}

        {tab === "users" && (
          <BuyersHub
            users={users}
            orders={orders}
            deposits={deposits}
            onAdjustBalance={handleAdjustUserBalance}
            onToggleBlock={handleToggleUserBlock}
            onViewProof={(d) => setViewingProofDeposit(d)}
          />
        )}

        {deletingProductConfirm && (
          <div
            className="scrim adm-scrim"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm product deletion"
            onClick={() => setDeletingProductConfirm(null)}
          >
            <div className="sheet adm-confirm-modal" onClick={(e) => e.stopPropagation()}>
              <div className="sheet-head">
                <div className="sheet-title">
                  <h2>Delete product?</h2>
                  <p>
                    This permanently removes <strong>{deletingProductConfirm.name}</strong> from your catalog. To temporarily remove it from the storefront without losing history, hide it instead.
                  </p>
                </div>
                <button
                  type="button"
                  className="close"
                  onClick={() => setDeletingProductConfirm(null)}
                  aria-label="Close"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="adm-confirm-actions">
                <button
                  type="button"
                  className="btn-small"
                  onClick={() => setDeletingProductConfirm(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-small adm-btn-primary"
                  onClick={handleConfirmDeleteProduct}
                  data-testid="confirm-delete-product-btn"
                >
                  Delete permanently
                </button>
              </div>
            </div>
          </div>
        )}

        {launchResetOpen && (
          <div
            className="backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm launch test data reset"
            onClick={closeLaunchResetModal}
            data-testid="admin-launch-reset-modal"
          >
            <form
              className="sheet adm-confirm-modal adm-reset-modal"
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleConfirmLaunchReset}
            >
              <div className="sheet-head">
                <div className="sheet-title">
                  <div className="adm-danger-title-row">
                    <ShieldAlert size={16} aria-hidden="true" />
                    <h2>Reset Test Data for Launch</h2>
                  </div>
                  <p>
                    This permanently clears all test financial records in Upstash Redis and resets
                    every buyer wallet balance to <strong>0 ETB</strong>.
                  </p>
                </div>
                <button
                  type="button"
                  className="close"
                  onClick={closeLaunchResetModal}
                  disabled={launchResetBusy}
                  aria-label="Close"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="adm-reset-summary">
                <div>
                  <strong>Will be reset / cleared:</strong>
                  <ul>
                    <li>All {users.length} user wallet balances → 0 ETB (accounts &amp; IDs kept)</li>
                    <li>All {orders.length} order(s) and fulfillment/redemption records</li>
                    <li>All {deposits.length} deposit request(s) and transaction history arrays</li>
                  </ul>
                </div>
                <div>
                  <strong>Kept untouched:</strong>
                  <ul>
                    <li>All {products.length} product(s), packages, and ETB pricing</li>
                    <li>Categories, storefront filters, payment accounts, and store settings</li>
                  </ul>
                </div>
              </div>

              <label className="adm-reset-field">
                <span>
                  Type <code>RESET</code> to confirm:
                </span>
                <input
                  type="text"
                  className="input mono adm-reset-input"
                  value={launchResetInput}
                  onChange={(e) => {
                    setLaunchResetInput(e.target.value);
                    if (launchResetError) setLaunchResetError("");
                  }}
                  placeholder="RESET"
                  autoComplete="off"
                  autoFocus
                  disabled={launchResetBusy}
                  data-testid="admin-launch-reset-input"
                />
              </label>

              {launchResetError && (
                <div className="adm-reset-error" role="alert" data-testid="admin-launch-reset-error">
                  {launchResetError}
                </div>
              )}

              <div className="adm-confirm-actions">
                <button
                  type="button"
                  className="btn-small"
                  onClick={closeLaunchResetModal}
                  disabled={launchResetBusy}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-small danger-solid"
                  disabled={launchResetBusy || launchResetInput !== "RESET"}
                  data-testid="admin-launch-reset-confirm-btn"
                >
                  {launchResetBusy ? "Resetting…" : "Reset Test Data for Launch"}
                </button>
              </div>
            </form>
          </div>
        )}

        {editingProduct !== undefined && (
          <AdminErrorBoundary
            title="Could not open product editor"
            resetKey={editingProduct?.id || "new"}
            onReset={() => setEditingProduct(undefined)}
          >
            <ProductEditorModal
              product={editingProduct}
              categories={categoriesList}
              saving={savingProduct}
              onClose={() => setEditingProduct(undefined)}
              onSave={handleSaveProduct}
            />
          </AdminErrorBoundary>
        )}

        {viewingProofDeposit && (
          <ReceiptLightboxModal
            deposit={viewingProofDeposit}
            busy={busyId === viewingProofDeposit.id}
            onClose={() => setViewingProofDeposit(null)}
            onApprove={approve}
            onReject={reject}
          />
        )}

        <AdminAgentDrawer
          open={agentOpen}
          configured={geminiAgentConfigured}
          onClose={() => setAgentOpen(false)}
          onActionApplied={load}
          onNotify={flash}
        />
        {ConfirmModal}
      </main>
    </div>
  );
}

export default function Admin() {
  return (
    <AdminErrorBoundary title="Admin panel error">
      <AdminWorkspace />
    </AdminErrorBoundary>
  );
}
