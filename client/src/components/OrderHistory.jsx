import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Globe,
  HelpCircle,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X
} from "lucide-react";
import { brandFor } from "../utils/brand.js";
import { formatOrderDisplayName } from "../utils/cardFormat.js";
import { parseDeliveredCredentials } from "../utils/credentials.js";
import { DEFAULT_GEMINI_CDK_REDEEM_URL, detectAutoRedeemUrl } from "../utils/productDetails.js";
import { copyText, formatEtb } from "../utils/telegram.js";
import { openSupportChat } from "./SupportFab.jsx";
import { AuthButtons } from "./AuthButtons.jsx";
import { OrderListSkeleton } from "./Skeletons.jsx";

function isGeminiCdkOrder(order, matchedProduct = null) {
  if (!order) return false;
  if (matchedProduct?.productType === "gemini-3m" || order.productType === "gemini-3m") return true;
  if (matchedProduct?.id === "gemini-pro-3m" || order.productId === "gemini-pro-3m") return true;
  const text = `${matchedProduct?.name || ""} ${order.productName || ""} ${order.packageLabel || ""}`;
  return /\b(?:cdk|sdk)\b.*\bgemini\b|\bgemini\b.*\b(?:cdk|sdk)\b|\bgemini[- ]?(?:ai[- ]?)?pro[- ]?3\s*m/i.test(
    text
  );
}

function resolveEffectiveRedeemUrl(order, matchedProduct = null) {
  const fromProduct =
    matchedProduct &&
    typeof matchedProduct.redeemUrl === "string" &&
    /^https:\/\//i.test(matchedProduct.redeemUrl.trim())
      ? matchedProduct.redeemUrl.trim()
      : null;
  if (fromProduct) return fromProduct;

  if (order && typeof order.redeemUrl === "string" && /^https:\/\//i.test(order.redeemUrl.trim())) {
    return order.redeemUrl.trim();
  }
  // If the server explicitly resolved redeemUrl to null (e.g., direct UID top-up), respect it
  if (order && Object.prototype.hasOwnProperty.call(order, "redeemUrl") && order.redeemUrl === null) {
    return null;
  }

  if (isGeminiCdkOrder(order, matchedProduct)) return DEFAULT_GEMINI_CDK_REDEEM_URL;
  return detectAutoRedeemUrl(matchedProduct);
}

function extractRedeemDomain(url) {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return String(url).replace(/^https?:\/\//i, "").split("/")[0];
  }
}

function openRedeemWebsite(url) {
  if (!url || !/^https:\/\//i.test(url)) return;
  if (typeof window !== "undefined" && typeof window.Telegram?.WebApp?.openLink === "function") {
    window.Telegram.WebApp.openLink(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

const isOpenStatus = (status) =>
  status === "pending_approval" ||
  status === "approved_failed" ||
  status === "Pending Fulfillment" ||
  status === "Processing" ||
  status === "Manual Review";

const STATUS_META = {
  pending_approval: { label: "Pending Approval", tone: "wait" },
  approved_failed: { label: "Processing", tone: "wait" },
  "Pending Fulfillment": { label: "Processing", tone: "wait" },
  Processing: { label: "Processing", tone: "info" },
  "Manual Review": { label: "Processing", tone: "wait" },
  Delivered: { label: "Delivered", tone: "good" },
  Refunded: { label: "Refunded", tone: "bad" }
};

function getOrderStatusMeta(order) {
  if (!order) return { label: "Processing", tone: "wait" };
  if (
    order.status === "Processing" &&
    String(order.bulkepin?.status || "").toLowerCase() === "submitted"
  ) {
    return { label: "Submitted", tone: "info" };
  }
  return STATUS_META[order.status] || { label: order.status, tone: "wait" };
}

const GEMINI_STATUS_LABELS = {
  submitting: { label: "Submitting", tone: "wait" },
  submission_outcome_unknown: { label: "Confirming…", tone: "wait" },
  rate_limited: { label: "Retrying…", tone: "wait" },
  pending: { label: "Pending", tone: "wait" },
  queued: { label: "In Queue", tone: "info" },
  processing: { label: "Activating", tone: "info" },
  running: { label: "Activating", tone: "info" },
  success: { label: "Activated", tone: "good" },
  failed: { label: "Failed · Refunded", tone: "bad" },
  cancelled: { label: "Cancelled · Refunded", tone: "bad" }
};

function shortTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function fullTimestamp(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return String(iso);
  }
}

function shortOrderDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric"
    });
  } catch {
    return String(iso);
  }
}

function shortOrderId(id) {
  const s = String(id || "").trim();
  if (!s) return "—";
  const m = s.match(/^([A-Z]+)-\d{6,}(\d{4})-([A-Za-z0-9]+)$/i);
  if (m) return `${m[1]}-…${m[2]}-${m[3]}`;
  if (s.length > 16) return `${s.slice(0, 4)}…${s.slice(-7)}`;
  return s;
}

function formatEta(g) {
  if (!g) return null;
  const min = g.eta_min_minutes;
  const max = g.eta_max_minutes;
  if (min !== null && min !== undefined && max !== null && max !== undefined) {
    return min === max ? `~${min} min` : `${min}–${max} min`;
  }
  if (min !== null && min !== undefined) return `~${min} min`;
  if (max !== null && max !== undefined) return `up to ${max} min`;
  return null;
}

function getYeneSteps(order) {
  const status = order.status;
  if (status === "Refunded") {
    return {
      progressPct: 100,
      isRefunded: true,
      steps: [
        { key: "placed", label: "Order placed", state: "done", time: shortTime(order.createdAt) },
        { key: "paid", label: "Payment received", state: "done", time: shortTime(order.createdAt) },
        { key: "delivered", label: "Refunded", state: "bad", time: shortTime(order.refundedAt) }
      ]
    };
  }
  if (status === "Delivered") {
    return {
      progressPct: 100,
      isRefunded: false,
      steps: [
        { key: "placed", label: "Order placed", state: "done", time: shortTime(order.createdAt) },
        { key: "paid", label: "Payment received", state: "done", time: shortTime(order.processingAt || order.createdAt) },
        { key: "delivered", label: "Delivered", state: "done", time: shortTime(order.fulfilledAt || order.createdAt) }
      ]
    };
  }
  if (status === "pending_approval") {
    return {
      progressPct: 50,
      isRefunded: false,
      steps: [
        { key: "placed", label: "Order placed", state: "done", time: shortTime(order.createdAt) },
        { key: "paid", label: "Payment received", state: "active", time: shortTime(order.createdAt) },
        { key: "delivered", label: "Delivered", state: "pending", time: "" }
      ]
    };
  }
  return {
    progressPct: 68,
    isRefunded: false,
    steps: [
      { key: "placed", label: "Order placed", state: "done", time: shortTime(order.createdAt) },
      { key: "paid", label: "Payment received", state: "done", time: shortTime(order.processingAt || order.createdAt) },
      { key: "delivered", label: "Delivered", state: "active", time: "" }
    ]
  };
}

function sanitizeCustomerNote(rawNote) {
  if (!rawNote || typeof rawNote !== "string") return "";
  let s = rawNote.trim();
  if (!s) return "";
  if (/auto-?buy\s+failed|dispatch\s+failed|supplier\s+(?:issue|error|api)/i.test(s)) {
    return "Unable to complete automatically — our team is reviewing your order.";
  }
  if (
    /order\s+placed\s+with\s+supplier|dispatched\s+to\s+cheaptools|order\s+sent\s+to\s+fazercards|submitting\s+order\s+to\s+(?:cheaptools|fazercards)/i.test(
      s
    )
  ) {
    return "Order confirmed — preparing your digital item.";
  }
  return s
    .replace(/\bvia\s+CheapTools\s*\(Sandbox\)/gi, "by BirrDrop")
    .replace(/\bvia\s+CheapTools\b/gi, "by BirrDrop")
    .replace(/\bvia\s+FazerCards\b/gi, "by BirrDrop")
    .replace(/\bvia\s+supplier\b/gi, "by BirrDrop")
    .replace(/\b(?:CheapTools|FazerCards)\b/gi, "BirrDrop")
    .replace(/\b(?:CT|SBX|FC)-[A-Z0-9-]{4,}\b/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function getTrackingCaption(order) {
  if (order.gemini) {
    const gs = order.gemini.status;
    if (gs === "pending") {
      return "Queued for automated Gemini Pro activation. You can still cancel while status is pending.";
    }
    if (gs === "queued" || gs === "processing" || gs === "running") {
      return "Automated activation is currently running on your Google account.";
    }
    if (gs === "success") {
      return "Gemini Pro 3 Months is active on your Google account. Credentials have been permanently deleted.";
    }
    if (gs === "failed") {
      return order.gemini.error_message || `Activation failed — ${formatEtb(order.priceEtb)} was refunded to your wallet.`;
    }
    if (gs === "cancelled") {
      return `Activation cancelled — ${formatEtb(order.priceEtb)} was refunded to your wallet.`;
    }
  }
  if (order.status === "pending_approval") {
    return "Your ETB payment is held safely and awaiting quick admin approval before dispatch.";
  }
  if (order.status === "Manual Review" || order.status === "approved_failed") {
    return "Payment received — our fulfillment team is completing your delivery shortly.";
  }
  if (order.status === "Processing") {
    return order.canRefreshStatus || order.cheaptools?.orderId
      ? "Preparing your digital item — status updates automatically or tap Refresh Status."
      : "Your top-up or digital item is actively being processed now.";
  }
  if (order.status === "Delivered") {
    if (isOrderSdkRedeem(order)) {
      return "Your SDK Activation Code is ready! Reveal your digital item below and open the redemption portal.";
    }
    return getOrderDigitalCode(order)
      ? "Your digital code is delivered! Tap Show my items below to reveal and copy it."
      : "Delivered directly to your verified account.";
  }
  if (order.status === "Refunded") {
    return `Order cancelled — ${formatEtb(order.priceEtb)} was returned to your BirrDrop wallet.`;
  }
  return "";
}

function isRawSupplierJson(value) {
  if (typeof value !== "string") return false;
  const s = value.trim();
  if (!((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]")))) {
    return false;
  }
  try {
    const parsed = JSON.parse(s);
    const metaKeys = [
      "item_id",
      "delivered_code",
      "delivery_payload",
      "order_id",
      "public_id",
      "variant_id",
      "product_id",
      "status"
    ];
    const isMeta = (obj) =>
      obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      Object.keys(obj).some((k) => metaKeys.includes(k));
    if (Array.isArray(parsed)) {
      return parsed.length === 0 || parsed.some(isMeta);
    }
    return isMeta(parsed);
  } catch {
    return false;
  }
}

function getOrderDigitalCode(order) {
  if (!order || order.status !== "Delivered") return "";
  const bulkepinCodesStr = Array.isArray(order.bulkepin?.codes)
    ? order.bulkepin.codes
        .map((c) => (typeof c === "string" ? c : c?.code || c?.pin || ""))
        .filter(Boolean)
        .join("\n")
    : "";
  const candidates = [
    order.sdkCode,
    order.voucherCode,
    order.deliveredCode,
    bulkepinCodesStr,
    order.cheaptools?.deliveredCode
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim();
    if (!clean) continue;
    if (isRawSupplierJson(clean)) continue;
    return clean;
  }
  return "";
}

function isOrderSdkRedeem(order) {
  if (!order) return false;
  if (order.redemptionRequired || order.sdkCode) return true;
  const hay = `${order.productId || ""} ${order.productName || ""} ${order.packageLabel || ""}`.toLowerCase();
  return (
    hay.includes("gemini-pro-3m") ||
    hay.includes("gemini pro") ||
    /\b(sdk|cdk)\b/i.test(hay)
  );
}

function getHowToUseBullets(order, isSdk, hasCredentials = false) {
  if (hasCredentials) {
    return [
      `Plan included: ${order.packageLabel || order.productName}.`,
      "Use the one-tap Copy buttons above to paste your login email and password cleanly.",
      "Do not change the account password or profile settings on shared plans so your warranty stays valid.",
      "Keep your Order ID handy if you ever need BirrDrop Telegram support."
    ];
  }
  if (isSdk) {
    return [
      `Plan included: ${order.packageLabel || order.productName} (1 verified digital activation).`,
      "Tap the Copy button above to copy your unique SDK Activation Code.",
      "Tap Open redemption portal ↗ — your SDK code will pre-fill automatically.",
      "Enter your Google Email, Password, and 2FA Authenticator Key (or 2 Backup Codes) on the portal and submit.",
      "Track live activation progress on /redeem. All submitted credentials are permanently deleted once activation finishes."
    ];
  }
  if (order.deliveryType === "UID Top-Up" || order.isUidTopUp || order.fazercards) {
    return [
      `Top-up package: ${order.packageLabel || order.productName}.`,
      order.targetAccount
        ? `Credited to Player ID: ${order.targetAccount}${order.verifiedNickname ? ` (${order.verifiedNickname})` : ""}.`
        : "Credited directly to your verified game account.",
      "Restart your game client if the new balance doesn't appear immediately.",
      "Keep your Order ID handy if you ever need BirrDrop Telegram support."
    ];
  }
  return [
    `Item included: ${order.packageLabel || order.productName}.`,
    "Tap Copy above to copy your private digital key or credentials safely.",
    "Open the official store/app redeem screen and paste your code exactly as shown.",
    "Never share your digital code with anyone else — codes are single-use."
  ];
}

function OrderThumb({ order, matchedProduct }) {
  const [failed, setFailed] = useState(false);
  const brand = useMemo(
    () =>
      brandFor(
        matchedProduct || {
          id: order.productId || "",
          name: order.productName || "",
          category: order.category || ""
        }
      ),
    [matchedProduct, order.productId, order.productName, order.category]
  );
  const src = brand.squareImage || brand.image;
  return (
    <div
      className={`od-thumb ${brand.isBrandLogo ? "od-thumb-logo" : ""}`}
      style={{ "--brand-bg": brand.bg, background: brand.isBrandLogo ? brand.bg : undefined }}
    >
      {src && !failed ? (
        <img src={src} alt={order.productName} onError={() => setFailed(true)} />
      ) : (
        <span className="od-thumb-mark" style={{ background: brand.bg, color: brand.fg }}>
          {brand.mark}
        </span>
      )}
    </div>
  );
}

export default function OrderHistory({
  orders,
  products = [],
  loading = false,
  selectedOrderId: controlledOrderId = undefined,
  onSelectOrderId = null,
  hideBackButton = false,
  onViewProduct = null,
  onRefresh,
  refreshing = false,
  onCancelGeminiOrder = null,
  cancellingOrderId = null,
  onRefreshSupplierOrder = null,
  refreshingSupplierOrderId = null,
  isSignedIn = true,
  providers = {},
  authBusy = false,
  onGoogleCredential = null,
  onSignIn = null,
  onBrowseStore = null
}) {
  const [internalOrderId, setInternalOrderId] = useState(null);
  const selectedOrderId =
    controlledOrderId !== undefined ? controlledOrderId : internalOrderId;
  const setSelectedOrderId = (nextId) => {
    if (onSelectOrderId) onSelectOrderId(nextId);
    else setInternalOrderId(nextId);
  };
  const [revealedIds, setRevealedIds] = useState(() => new Set());
  const [hiddenPasswordIds, setHiddenPasswordIds] = useState(() => new Set());
  const [copiedKey, setCopiedKey] = useState(null);
  const [filter, setFilter] = useState("all");

  const productById = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      if (p?.id) map.set(p.id, p);
    }
    return map;
  }, [products]);

  const copyValue = async (key, text) => {
    if (!text) return;
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    }
  };

  const togglePasswordHidden = (orderId) => {
    setHiddenPasswordIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const toggleReveal = (orderId) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const counts = useMemo(
    () => ({
      all: orders.length,
      active: orders.filter((o) => isOpenStatus(o.status)).length,
      delivered: orders.filter((o) => o.status === "Delivered").length,
      refunded: orders.filter((o) => o.status === "Refunded").length
    }),
    [orders]
  );

  const visibleOrders = useMemo(() => {
    return orders.filter((o) => {
      if (filter === "active" && !isOpenStatus(o.status)) return false;
      if (filter === "delivered" && o.status !== "Delivered") return false;
      if (filter === "refunded" && o.status !== "Refunded") return false;
      return true;
    });
  }, [orders, filter]);

  const activeOrder = useMemo(
    () => (selectedOrderId ? orders.find((o) => o.id === selectedOrderId) || null : null),
    [orders, selectedOrderId]
  );

  // =========================================================================
  // YeneShop-Style Structured Order Details View
  // =========================================================================
  if (activeOrder) {
    const meta = getOrderStatusMeta(activeOrder);
    const tracker = getYeneSteps(activeOrder);
    const caption = getTrackingCaption(activeOrder);
    const digitalCode = getOrderDigitalCode(activeOrder);
    const isDelivered = activeOrder.status === "Delivered";
    const parsedCredentials = isDelivered ? parseDeliveredCredentials(activeOrder) : null;
    const isUidTopUp =
      activeOrder.deliveryType === "UID Top-Up" ||
      Boolean(activeOrder.isUidTopUp) ||
      Boolean(activeOrder.fazercards);
    const hasValidDigitalCode = Boolean(parsedCredentials || digitalCode);
    const isAwaitingDigitalItem =
      !isUidTopUp &&
      activeOrder.status !== "Refunded" &&
      (isOpenStatus(activeOrder.status) || (isDelivered && !hasValidDigitalCode));
    const isPasswordHidden = hiddenPasswordIds.has(activeOrder.id);
    const isSdk = isOrderSdkRedeem(activeOrder);
    const isRevealed = revealedIds.has(activeOrder.id);
    const matchedProduct = productById.get(activeOrder.productId) || null;
    const externalRedeemUrl =
      isDelivered && (hasValidDigitalCode || isUidTopUp)
        ? resolveEffectiveRedeemUrl(activeOrder, matchedProduct)
        : null;
    const externalRedeemDomain = extractRedeemDomain(externalRedeemUrl);
    const redeemHref = digitalCode
      ? `/redeem?code=${encodeURIComponent(digitalCode)}`
      : "/redeem";
    const howToBullets = getHowToUseBullets(activeOrder, isSdk, Boolean(parsedCredentials));
    const supportText = encodeURIComponent(
      `Hi BirrDrop Support, I need help with order ${activeOrder.id} (${activeOrder.productName}).`
    );
    const supportHref = `https://t.me/Sudywork?text=${supportText}`;
    const copiedCode = copiedKey === `code:${activeOrder.id}`;
    const copiedId = copiedKey === `id:${activeOrder.id}`;
    const displayProductName =
      formatOrderDisplayName(activeOrder.productName) || activeOrder.productName;
    const rawPkgDisplay = formatOrderDisplayName(activeOrder.packageLabel);
    const displayPkgLabel =
      rawPkgDisplay && rawPkgDisplay.toLowerCase() !== displayProductName.toLowerCase()
        ? rawPkgDisplay
        : activeOrder.deliveryType && !/instant/i.test(activeOrder.deliveryType)
        ? activeOrder.deliveryType
        : "Digital item";

    return (
      <div className="od-wrap" data-testid="order-details-view">
        {(!hideBackButton || onRefresh) && (
          <div className={`od-nav ${hideBackButton ? "end" : ""}`}>
            {!hideBackButton && (
              <button
                type="button"
                className="od-back-btn"
                onClick={() => setSelectedOrderId(null)}
                data-testid="order-details-back"
              >
                <ArrowLeft size={15} strokeWidth={2.4} aria-hidden="true" />
                <span>All orders</span>
              </button>
            )}

            {onRefresh && (
              <button
                type="button"
                className="btn-small track-refresh"
                disabled={refreshing}
                onClick={onRefresh}
              >
                <RefreshCw size={13} className={refreshing ? "spin" : ""} />
                <span>{refreshing ? "Syncing" : "Refresh"}</span>
              </button>
            )}
          </div>
        )}

        {/* 1. Status Tracker Header Card */}
        <section className="od-card od-status-card" data-testid="od-status-tracker">
          <div className="od-status-top">
            <div>
              <span className="od-kicker">Order status</span>
              <h2 className="od-status-heading">{meta.label}</h2>
            </div>
            <span className={`tag ${meta.tone} od-status-pill`} data-testid="od-status-pill">
              {meta.label}
            </span>
          </div>

          <div className="od-progress-wrap" aria-label="Order progress">
            <div className="od-progress-rail">
              <div
                className={`od-progress-fill ${tracker.isRefunded ? "bad" : ""}`}
                style={{ width: `${tracker.progressPct}%` }}
              />
            </div>
            <ol className="od-steps">
              {tracker.steps.map((step) => (
                <li key={step.key} className={`od-step ${step.state}`}>
                  <span className="od-step-dot" aria-hidden="true">
                    {step.state === "done" ? (
                      <Check size={11} strokeWidth={2.8} />
                    ) : step.state === "bad" ? (
                      <X size={11} strokeWidth={2.8} />
                    ) : (
                      <Clock size={11} strokeWidth={2.4} />
                    )}
                  </span>
                  <span className="od-step-label">{step.label}</span>
                  <span className="od-step-time">{step.time || "—"}</span>
                </li>
              ))}
            </ol>
          </div>

          {caption && <p className="od-caption">{caption}</p>}

          {activeOrder.note && !(activeOrder.gemini && activeOrder.gemini.status === "failed") && (
            <p className="order-note od-admin-note">
              <strong>Update:</strong> {sanitizeCustomerNote(activeOrder.note)}
            </p>
          )}

          {/* Legacy / Direct Gemini Live Queue Status */}
          {activeOrder.gemini && (
            <div className="gemini-live-box" data-testid={`gemini-order-${activeOrder.id}`}>
              <div className="gemini-live-head">
                <span className="gemini-live-title">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>
                    {activeOrder.gemini.simulated
                      ? "Gemini Queue (Simulation)"
                      : "Gemini Automated Queue"}
                  </span>
                </span>
                <span
                  className={`tag ${
                    (GEMINI_STATUS_LABELS[activeOrder.gemini.status] || { tone: "wait" }).tone
                  }`}
                >
                  {(GEMINI_STATUS_LABELS[activeOrder.gemini.status] || { label: activeOrder.gemini.status }).label}
                </span>
              </div>

              {(activeOrder.gemini.queue_position != null || formatEta(activeOrder.gemini)) && (
                <div className="gemini-live-metrics">
                  {activeOrder.gemini.queue_position != null && (
                    <div className="gemini-metric">
                      <span>Queue position</span>
                      <strong>
                        #{activeOrder.gemini.queue_position}
                        {activeOrder.gemini.queue_total ? ` of ${activeOrder.gemini.queue_total}` : ""}
                      </strong>
                    </div>
                  )}
                  {formatEta(activeOrder.gemini) && (
                    <div className="gemini-metric">
                      <span>Estimated wait</span>
                      <strong>{formatEta(activeOrder.gemini)}</strong>
                    </div>
                  )}
                </div>
              )}

              {activeOrder.gemini.status === "failed" && activeOrder.gemini.error_message && (
                <div className="gemini-err-banner" role="alert">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>{activeOrder.gemini.error_message}</span>
                </div>
              )}

              {activeOrder.gemini.status === "pending" && onCancelGeminiOrder && (
                <div className="gemini-cancel-row">
                  <button
                    type="button"
                    className="gemini-cancel-btn"
                    disabled={cancellingOrderId === activeOrder.id}
                    onClick={() => onCancelGeminiOrder(activeOrder.id)}
                  >
                    {cancellingOrderId === activeOrder.id ? (
                      <>
                        <Loader2 size={13} className="spin" aria-hidden="true" />
                        <span>Cancelling…</span>
                      </>
                    ) : (
                      <span>Cancel Order</span>
                    )}
                  </button>
                  <small>Full ETB refund while status is pending</small>
                </div>
              )}
            </div>
          )}

          {/* Pending automated delivery status refresh (no supplier IDs exposed) */}
          {(activeOrder.canRefreshStatus || activeOrder.cheaptools?.orderId) &&
            activeOrder.status === "Processing" &&
            onRefreshSupplierOrder && (
              <div className="gemini-live-box" data-testid={`order-pending-refresh-${activeOrder.id}`}>
                <div className="gemini-live-head">
                  <span className="gemini-live-title">
                    <Clock size={13} aria-hidden="true" />
                    <span>Automated Delivery</span>
                  </span>
                  <button
                    type="button"
                    className="btn-small"
                    disabled={refreshingSupplierOrderId === activeOrder.id}
                    onClick={() => onRefreshSupplierOrder(activeOrder)}
                    data-testid="order-refresh-status-btn"
                  >
                    <RefreshCw
                      size={12}
                      className={refreshingSupplierOrderId === activeOrder.id ? "spin" : ""}
                    />
                    <span>
                      {refreshingSupplierOrderId === activeOrder.id ? "Checking…" : "Refresh Status"}
                    </span>
                  </button>
                </div>
              </div>
            )}
        </section>

        {/* 2. Product Summary Card */}
        <section className="od-card od-prod-card" data-testid="od-product-summary">
          <div className="od-prod-row">
            <OrderThumb order={activeOrder} matchedProduct={matchedProduct} />
            <div className="od-prod-info">
              <div className="od-prod-badges">
                <span className="od-seller-badge">
                  <ShieldCheck size={12} strokeWidth={2.4} aria-hidden="true" />
                  Sold by BirrDrop
                </span>
                <span className="od-qty-pill">Qty: 1</span>
              </div>
              <h3 className="od-prod-title">{displayProductName}</h3>
              <p className="od-prod-sub">{displayPkgLabel}</p>
              {activeOrder.targetAccount &&
                activeOrder.targetAccount !== "Instant Code" &&
                activeOrder.targetAccount !== "Instant Digital Delivery" &&
                activeOrder.targetAccount !== "Redeem via /redeem" && (
                  <p className="od-prod-target">
                    Account: <strong>{activeOrder.targetAccount}</strong>
                    {activeOrder.verifiedNickname ? ` (${activeOrder.verifiedNickname})` : ""}
                  </p>
                )}
            </div>
          </div>

          <div className="od-prod-actions">
            <button
              type="button"
              className="od-action-btn"
              disabled={!onViewProduct || !matchedProduct}
              onClick={() =>
                matchedProduct && onViewProduct?.(matchedProduct, activeOrder.packageId)
              }
              data-testid="od-view-product-btn"
            >
              <span>View product</span>
            </button>
          </div>
        </section>

        {/* 3. "Your digital item" — flat dark preparing card while Processing or when no valid code exists yet */}
        {isAwaitingDigitalItem && (
          <section className="od-card od-digital-card" data-testid="od-digital-preparing-card">
            <div className="od-digital-head">
              <div>
                <div className="od-digital-title-row">
                  <h3>Your digital item</h3>
                </div>
              </div>
            </div>
            <div className="od-pending-lock" data-testid="od-preparing-status">
              <Clock size={15} aria-hidden="true" />
              <div>
                <strong>Preparing your digital item</strong>
                <p>
                  Preparing your digital item — your code/credentials will appear here automatically
                  once ready.
                </p>
              </div>
            </div>
          </section>
        )}

        {/* 3b. "Your digital item" Collapsible Privacy Card — only show once Delivered with valid code/credentials or UID top-up */}
        {isDelivered && (hasValidDigitalCode || isUidTopUp) && (
          <section className="od-card od-digital-card" data-testid="od-digital-item-card">
            <div className="od-digital-head">
              <div>
                <div className="od-digital-title-row">
                  <h3>Your digital item</h3>
                  <span className="od-item-count">1 Item</span>
                </div>
                <p className="od-digital-sub">Keep your codes and download details private.</p>
              </div>
              <button
                type="button"
                className={`od-reveal-btn ${isRevealed ? "open" : ""}`}
                onClick={() => toggleReveal(activeOrder.id)}
                aria-expanded={isRevealed}
                data-testid="od-toggle-digital-btn"
              >
                {isRevealed ? (
                  <>
                    <EyeOff size={14} aria-hidden="true" />
                    <span>Hide my items</span>
                  </>
                ) : (
                  <>
                    <Eye size={14} aria-hidden="true" />
                    <span>Show my items</span>
                  </>
                )}
              </button>
            </div>

            {!isRevealed ? (
              <div className="od-masked-preview" data-testid="od-digital-masked">
                <Lock size={14} aria-hidden="true" />
                <span>
                  Hidden for privacy · Tap “Show my items” to reveal your code and activation steps.
                </span>
              </div>
            ) : (
              <div className="od-digital-body" data-testid="od-digital-revealed">
              {activeOrder.status === "Refunded" ? (
                <p className="note warn">
                  This order was refunded ({formatEtb(activeOrder.priceEtb)} returned to wallet).
                </p>
              ) : activeOrder.status !== "Delivered" && !digitalCode && !parsedCredentials ? (
                <div className="od-pending-lock">
                  <Clock size={15} aria-hidden="true" />
                  <div>
                    <strong>Awaiting approval &amp; fulfillment</strong>
                    <p>
                      Once approved by BirrDrop, your {isSdk ? "SDK Activation Code & redemption link" : "digital code"} will unlock right here automatically.
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {parsedCredentials ? (
                    <div className="od-cred-card" data-testid="od-credentials-card">
                      <div className="od-cred-head">
                        <span className="od-code-label">
                          <KeyRound size={12} aria-hidden="true" />
                          <span>Account Credentials</span>
                        </span>
                      </div>

                      <div className="od-cred-rows">
                        {/* Email / Login Row */}
                        <div className="od-cred-row" data-testid="od-cred-row-email">
                          <div className="od-cred-field">
                            <span className="od-cred-label">{parsedCredentials.emailLabel}</span>
                            <code className="od-cred-value" data-testid="od-cred-email">
                              {parsedCredentials.email}
                            </code>
                          </div>
                          <div className="od-cred-row-actions">
                            <button
                              type="button"
                              className={`od-cred-copy-btn ${
                                copiedKey === `cred-email:${activeOrder.id}` ? "copied" : ""
                              }`}
                              onClick={() =>
                                copyValue(`cred-email:${activeOrder.id}`, parsedCredentials.email)
                              }
                              data-testid="od-cred-copy-email"
                            >
                              {copiedKey === `cred-email:${activeOrder.id}` ? (
                                <>
                                  <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy size={12} aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Password Row */}
                        <div className="od-cred-row" data-testid="od-cred-row-password">
                          <div className="od-cred-field">
                            <span className="od-cred-label">PASSWORD</span>
                            <code
                              className={`od-cred-value ${isPasswordHidden ? "masked" : ""}`}
                              data-testid="od-cred-password"
                            >
                              {isPasswordHidden ? "••••••••••••" : parsedCredentials.password}
                            </code>
                          </div>
                          <div className="od-cred-row-actions">
                            <button
                              type="button"
                              className="od-cred-icon-btn"
                              onClick={() => togglePasswordHidden(activeOrder.id)}
                              aria-label={isPasswordHidden ? "Show password" : "Hide password"}
                              title={isPasswordHidden ? "Show password" : "Hide password"}
                              data-testid="od-cred-toggle-password"
                            >
                              {isPasswordHidden ? (
                                <Eye size={13} aria-hidden="true" />
                              ) : (
                                <EyeOff size={13} aria-hidden="true" />
                              )}
                            </button>
                            <button
                              type="button"
                              className={`od-cred-copy-btn ${
                                copiedKey === `cred-pass:${activeOrder.id}` ? "copied" : ""
                              }`}
                              onClick={() =>
                                copyValue(`cred-pass:${activeOrder.id}`, parsedCredentials.password)
                              }
                              data-testid="od-cred-copy-password"
                            >
                              {copiedKey === `cred-pass:${activeOrder.id}` ? (
                                <>
                                  <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy size={12} aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Optional Profile Row */}
                        {parsedCredentials.profile && (
                          <div className="od-cred-row" data-testid="od-cred-row-profile">
                            <div className="od-cred-field">
                              <span className="od-cred-label">PROFILE</span>
                              <code className="od-cred-value" data-testid="od-cred-profile">
                                {parsedCredentials.profile}
                              </code>
                            </div>
                            <div className="od-cred-row-actions">
                              <button
                                type="button"
                                className={`od-cred-copy-btn ${
                                  copiedKey === `cred-profile:${activeOrder.id}` ? "copied" : ""
                                }`}
                                onClick={() =>
                                  copyValue(
                                    `cred-profile:${activeOrder.id}`,
                                    parsedCredentials.profile
                                  )
                                }
                                data-testid="od-cred-copy-profile"
                              >
                                {copiedKey === `cred-profile:${activeOrder.id}` ? (
                                  <>
                                    <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy size={12} aria-hidden="true" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Optional PIN Row */}
                        {parsedCredentials.pin && (
                          <div className="od-cred-row" data-testid="od-cred-row-pin">
                            <div className="od-cred-field">
                              <span className="od-cred-label">PIN</span>
                              <code className="od-cred-value" data-testid="od-cred-pin">
                                {parsedCredentials.pin}
                              </code>
                            </div>
                            <div className="od-cred-row-actions">
                              <button
                                type="button"
                                className={`od-cred-copy-btn ${
                                  copiedKey === `cred-pin:${activeOrder.id}` ? "copied" : ""
                                }`}
                                onClick={() =>
                                  copyValue(`cred-pin:${activeOrder.id}`, parsedCredentials.pin)
                                }
                                data-testid="od-cred-copy-pin"
                              >
                                {copiedKey === `cred-pin:${activeOrder.id}` ? (
                                  <>
                                    <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy size={12} aria-hidden="true" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Optional 2FA / OTP Row */}
                        {parsedCredentials.twoFactor && (
                          <div className="od-cred-row" data-testid="od-cred-row-2fa">
                            <div className="od-cred-field">
                              <span className="od-cred-label">2FA / CODE</span>
                              <code className="od-cred-value" data-testid="od-cred-2fa">
                                {parsedCredentials.twoFactor}
                              </code>
                            </div>
                            <div className="od-cred-row-actions">
                              <button
                                type="button"
                                className={`od-cred-copy-btn ${
                                  copiedKey === `cred-2fa:${activeOrder.id}` ? "copied" : ""
                                }`}
                                onClick={() =>
                                  copyValue(
                                    `cred-2fa:${activeOrder.id}`,
                                    parsedCredentials.twoFactor
                                  )
                                }
                                data-testid="od-cred-copy-2fa"
                              >
                                {copiedKey === `cred-2fa:${activeOrder.id}` ? (
                                  <>
                                    <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy size={12} aria-hidden="true" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Optional Note Row */}
                        {parsedCredentials.note && (
                          <div className="od-cred-row od-cred-row-note" data-testid="od-cred-row-note">
                            <div className="od-cred-field">
                              <span className="od-cred-label">NOTE</span>
                              <p className="od-cred-note" data-testid="od-cred-note">
                                {parsedCredentials.note}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="od-code-actions od-cred-actions">
                        <button
                          type="button"
                          className="od-copy-action-btn"
                          onClick={() =>
                            copyValue(`cred-all:${activeOrder.id}`, parsedCredentials.copyAllText)
                          }
                          data-testid="od-cred-copy-all"
                        >
                          {copiedKey === `cred-all:${activeOrder.id}` ? (
                            <Check size={13} />
                          ) : (
                            <Copy size={13} />
                          )}
                          <span>
                            {copiedKey === `cred-all:${activeOrder.id}` ? "Copied All" : "Copy All"}
                          </span>
                        </button>

                        {externalRedeemUrl && (
                          <button
                            type="button"
                            className="od-redeem-web-btn"
                            onClick={() => openRedeemWebsite(externalRedeemUrl)}
                            data-testid="od-redeem-website-btn"
                          >
                            <span>Open Website</span>
                            <ArrowUpRight size={14} strokeWidth={2.4} aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      {externalRedeemUrl && (
                        <div className="od-redeem-meta">
                          <span className="od-redeem-domain" data-testid="od-redeem-domain">
                            <Globe size={11} strokeWidth={2.2} aria-hidden="true" />
                            <span>{externalRedeemDomain}</span>
                          </span>
                        </div>
                      )}
                    </div>
                  ) : digitalCode ? (
                    <div className="od-code-block">
                      <span className="od-code-label">
                        <KeyRound size={12} aria-hidden="true" />
                        <span>{isSdk ? "Activation Code / CDK" : "Digital Key / Code"}</span>
                      </span>
                      <div className="od-code-value-box">
                        <code data-testid="od-revealed-code">{digitalCode}</code>
                      </div>
                      <div className="od-code-actions">
                        <button
                          type="button"
                          className={`od-copy-action-btn ${externalRedeemUrl ? "" : "primary"}`}
                          onClick={() => copyValue(`code:${activeOrder.id}`, digitalCode)}
                          data-testid="od-copy-code-btn"
                        >
                          {copiedCode ? <Check size={13} /> : <Copy size={13} />}
                          <span>{copiedCode ? "Copied" : "Copy Code"}</span>
                        </button>

                        {externalRedeemUrl && (
                          <button
                            type="button"
                            className="od-redeem-web-btn"
                            onClick={() => openRedeemWebsite(externalRedeemUrl)}
                            data-testid="od-redeem-website-btn"
                          >
                            <span>Redeem on Website</span>
                            <ArrowUpRight size={14} strokeWidth={2.4} aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      {externalRedeemUrl && (
                        <div className="od-redeem-meta">
                          <span className="od-redeem-domain" data-testid="od-redeem-domain">
                            <Globe size={11} strokeWidth={2.2} aria-hidden="true" />
                            <span>{externalRedeemDomain}</span>
                          </span>
                          <p className="od-redeem-hint" data-testid="od-redeem-hint">
                            Copy your code above, then tap Redeem on Website to activate.
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="note ok">
                        Delivered directly to{" "}
                        <strong>
                          {activeOrder.targetAccount}
                          {activeOrder.verifiedNickname ? ` (${activeOrder.verifiedNickname})` : ""}
                        </strong>
                        . No manual code needed.
                      </p>
                      {externalRedeemUrl && (
                        <div className="od-redeem-standalone">
                          <button
                            type="button"
                            className="od-redeem-web-btn full"
                            onClick={() => openRedeemWebsite(externalRedeemUrl)}
                            data-testid="od-redeem-website-btn"
                          >
                            <span>Redeem on Website</span>
                            <ArrowUpRight size={14} strokeWidth={2.4} aria-hidden="true" />
                          </button>
                          <span className="od-redeem-domain" data-testid="od-redeem-domain">
                            <Globe size={11} strokeWidth={2.2} aria-hidden="true" />
                            <span>{externalRedeemDomain}</span>
                          </span>
                        </div>
                      )}
                    </>
                  )}

                  {isSdk && !externalRedeemUrl && (
                    <a
                      href={redeemHref}
                      className="od-redeem-cta"
                      data-testid="od-open-redeem-portal"
                    >
                      <span>Open redemption portal</span>
                      <ArrowUpRight size={16} strokeWidth={2.4} aria-hidden="true" />
                    </a>
                  )}

                  {activeOrder.redemption?.status && (
                    <div className="od-redeem-status-chip">
                      <span>Redemption status:</span>
                      <strong>{activeOrder.redemption.status}</strong>
                    </div>
                  )}

                  <div className="od-howto" data-testid="od-how-to-use">
                    <h4>How to use it</h4>
                    <ul>
                      {howToBullets.map((line, idx) => (
                        <li key={idx}>{line}</li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
        )}

        {/* 4. Order Summary Footer Card */}
        <section className="od-card od-summary-card" data-testid="od-order-summary">
          <h3 className="od-summary-title">Order summary</h3>
          <dl className="od-summary-rows">
            <div>
              <dt>Order ID</dt>
              <dd>
                <button
                  type="button"
                  className="order-id-btn"
                  onClick={() => copyValue(`id:${activeOrder.id}`, activeOrder.id)}
                  title="Copy Order ID"
                >
                  <span>{copiedId ? "Copied" : activeOrder.id}</span>
                  <Copy size={11} />
                </button>
              </dd>
            </div>
            <div>
              <dt>Placed on</dt>
              <dd>{fullTimestamp(activeOrder.createdAt)}</dd>
            </div>
            <div>
              <dt>Quantity</dt>
              <dd>1</dd>
            </div>
            <div>
              <dt>Order type</dt>
              <dd>Digital purchase</dd>
            </div>
            <div className="od-summary-total">
              <dt>Order total</dt>
              <dd>{formatEtb(activeOrder.priceEtb)}</dd>
            </div>
          </dl>

          <a
            href={supportHref}
            target="_blank"
            rel="noopener noreferrer"
            className="od-help-link"
            title={`Get help with order ${activeOrder.id}`}
            data-testid="od-help-link"
            aria-label={`Get help with order ${activeOrder.id} (${supportText})`}
            onClick={(e) => {
              e.preventDefault();
              openSupportChat(activeOrder.id);
            }}
          >
            <HelpCircle size={15} aria-hidden="true" />
            <span>Get help with this order →</span>
          </a>
        </section>
      </div>
    );
  }

  // =========================================================================
  // Clean Order List View (Tap any order to open YeneShop Order Details)
  // =========================================================================
  const filterPills = [
    { key: "all", label: "All", count: counts.all },
    { key: "active", label: "Processing", count: counts.active },
    { key: "delivered", label: "Delivered", count: counts.delivered },
    { key: "refunded", label: "Refunded", count: counts.refunded }
  ];
  const activeFilterLabel =
    filterPills.find((p) => p.key === filter)?.label.toLowerCase() || "";

  return (
    <div className="orders-wrap">
      <div className="order-filters" role="tablist" aria-label="Filter orders">
        {filterPills.map((pill) => (
          <button
            key={pill.key}
            type="button"
            role="tab"
            aria-selected={filter === pill.key}
            className={`order-filter-pill ${filter === pill.key ? "on" : ""}`}
            onClick={() => setFilter(pill.key)}
            data-testid={`orders-filter-${pill.key}`}
          >
            <span>{pill.label}</span>
            {isSignedIn && (
              <span className="order-filter-count-desktop">({pill.count})</span>
            )}
          </button>
        ))}
      </div>

      {loading && isSignedIn && !orders.length ? (
        <OrderListSkeleton count={3} />
      ) : !orders.length ? (
        <>
          <div className="od-empty-state od-empty-state--mobile" data-testid="orders-empty-state">
            <span className="od-empty-icon" aria-hidden="true">
              <Package size={22} strokeWidth={1.8} />
            </span>
            <strong>No orders yet</strong>
            <p>Your top-ups, game passes, and digital items will appear here.</p>
          </div>
          {!isSignedIn ? (
            <div
              className="od-empty-state od-empty-state--desktop"
              data-testid="desktop-orders-signin-gate"
            >
              <span className="od-empty-icon" aria-hidden="true">
                <Lock size={20} strokeWidth={1.9} />
              </span>
              <strong>Sign in to view your orders</strong>
              <p>Sign in to track live top-ups, redeem codes, and view receipts.</p>
              <div className="od-empty-auth-wrap">
                <AuthButtons
                  providers={providers}
                  nextPath="/?tab=orders"
                  onGoogleCredential={onGoogleCredential}
                  busy={authBusy}
                />
              </div>
            </div>
          ) : (
            <div
              className="od-empty-state od-empty-state--desktop"
              data-testid="desktop-orders-empty-signedin"
            >
              <span className="od-empty-icon" aria-hidden="true">
                <Package size={20} strokeWidth={1.9} />
              </span>
              <strong>No orders yet</strong>
              <p>Your top-ups, game passes, and digital items will appear here.</p>
              <button
                type="button"
                className="od-empty-cta-desktop"
                onClick={() => onBrowseStore?.()}
                data-testid="desktop-orders-browse-btn"
              >
                <span>Browse Store</span>
                <ArrowRight size={14} strokeWidth={2.3} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      ) : visibleOrders.length === 0 ? (
        <div className="od-empty-state" data-testid="orders-empty-filtered">
          <span className="od-empty-icon" aria-hidden="true">
            <Package size={22} strokeWidth={1.8} />
          </span>
          <strong>No {activeFilterLabel} orders</strong>
          <p>Try switching to another status filter to view your purchases.</p>
          <button
            type="button"
            className="od-empty-reset"
            onClick={() => setFilter("all")}
          >
            View all orders
          </button>
        </div>
      ) : (
        <ul className="od-list" aria-label="Order history">
          {visibleOrders.map((order) => {
            const meta = getOrderStatusMeta(order);
            const matchedProduct = productById.get(order.productId) || null;
            const hasDigitalItem =
              Boolean(getOrderDigitalCode(order) || parseDeliveredCredentials(order)) &&
              order.status === "Delivered";
            const statusKey =
              order.status === "Delivered"
                ? "delivered"
                : order.status === "Refunded"
                ? "refunded"
                : "processing";
            const actionLabel = hasDigitalItem ? "View item" : "View details";

            return (
              <li key={order.id}>
                <article
                  className={`od-list-card ${isOpenStatus(order.status) ? "live" : ""}`}
                  onClick={() => setSelectedOrderId(order.id)}
                  data-testid={`order-list-item-${order.id}`}
                >
                  <div className="od-list-top">
                    <span className={`od-card-status ${statusKey}`}>
                      <span className="od-status-dot" aria-hidden="true" />
                      {meta.label}
                    </span>
                    <span className="od-list-date">{shortOrderDate(order.createdAt)}</span>
                  </div>

                  <div className="od-list-main">
                    <OrderThumb order={order} matchedProduct={matchedProduct} />
                    <div className="od-list-info">
                      <h3>{formatOrderDisplayName(order.productName) || order.productName}</h3>
                      <p>
                        {(() => {
                          const cleanTitle =
                            formatOrderDisplayName(order.productName) || order.productName;
                          const cleanPkg = formatOrderDisplayName(order.packageLabel);
                          return cleanPkg && cleanPkg.toLowerCase() !== cleanTitle.toLowerCase()
                            ? cleanPkg
                            : "Digital item";
                        })()}
                        <span className="od-list-qty"> · Qty {order.quantity || 1}</span>
                      </p>
                    </div>
                    <strong className="od-list-price">{formatEtb(order.priceEtb)}</strong>
                  </div>

                  <div className="od-list-foot">
                    <span className="od-list-id" title={order.id}>
                      {shortOrderId(order.id)}
                    </span>
                    <button
                      type="button"
                      className="od-view-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedOrderId(order.id);
                      }}
                    >
                      <span>{actionLabel}</span>
                      <ChevronRight size={13} strokeWidth={2.6} aria-hidden="true" />
                    </button>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
