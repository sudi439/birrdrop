import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  Bell,
  Check,
  ChevronDown,
  Eye,
  KeyRound,
  Loader2,
  Moon,
  ShieldCheck,
  ShoppingBag,
  Star,
  Sun
} from "lucide-react";
import { lookupAccount, recordProductView } from "../utils/api.js";
import { brandFor } from "../utils/brand.js";
import { getProductDetails, parseDescriptionBlocks } from "../utils/productDetails.js";
import { formatEtb } from "../utils/telegram.js";
import BrandWordmark from "./BrandWordmark.jsx";

function isReadyForAutoLookup(product, value) {
  const v = value.trim();
  if (!v) return false;
  if (product.inputType === "email") {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  }
  if (product.fazercardsExtraFieldKey) {
    return /^\d{5,15}\s*\([^)]+\)\s*$/.test(v) || /^\d{5,15}\s*[/|,]\s*\S+/.test(v);
  }
  const isGameUid =
    product.category === "Game Currencies" || /uid|player\s*id/i.test(product.inputLabel || "");
  if (isGameUid) {
    return /^\d{6,15}$/.test(v.replace(/-/g, ""));
  }
  return v.length >= 3;
}

function renderTextWithLinks(text) {
  const parts = String(text || "").split(/(https?:\/\/[^\s)]+)/gi);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      const cleanHref = part.replace(/[.,;!?]+$/, "");
      const trailing = part.slice(cleanHref.length);
      return (
        <span key={idx}>
          <a
            href={cleanHref}
            target="_blank"
            rel="noopener noreferrer"
            className="pdp-inline-link"
          >
            {cleanHref}
          </a>
          {trailing}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function FormattedDescription({ text, productName }) {
  const { blocks } = useMemo(
    () => parseDescriptionBlocks(text, productName),
    [text, productName]
  );

  if (!blocks.length) return null;

  return (
    <div className="pdp-desc" data-testid="pdp-formatted-desc">
      {blocks.map((block, idx) => {
        if (block.type === "heading") {
          return (
            <h3
              key={idx}
              className={`pdp-desc-heading ${block.warn ? "warn" : ""}`}
            >
              {block.text}
            </h3>
          );
        }
        if (block.type === "bullets") {
          return (
            <ul key={idx} className="pdp-desc-bullets">
              {block.items.map((item, j) => (
                <li key={j}>{renderTextWithLinks(item)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === "steps") {
          return (
            <ol key={idx} className="pdp-desc-steps">
              {block.items.map((item, j) => (
                <li key={j}>{renderTextWithLinks(item)}</li>
              ))}
            </ol>
          );
        }
        if (block.type === "kv") {
          return (
            <dl key={idx} className="pdp-desc-kv">
              {block.pairs.map((pair, j) => (
                <div key={j}>
                  <dt>{pair.label}</dt>
                  <dd>{renderTextWithLinks(pair.value)}</dd>
                </div>
              ))}
            </dl>
          );
        }
        if (block.type === "callout") {
          return (
            <p key={idx} className="pdp-desc-callout">
              {renderTextWithLinks(block.text)}
            </p>
          );
        }
        return (
          <p key={idx} className="pdp-desc-para">
            {renderTextWithLinks(block.text)}
          </p>
        );
      })}
    </div>
  );
}

function Stars({ value = 5, size = 13 }) {
  const filled = Math.round(value);
  return (
    <span className="pdp-stars" aria-label={`${value.toFixed(1)} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          size={size}
          className={n <= filled ? "pdp-star on" : "pdp-star"}
          fill={n <= filled ? "currentColor" : "none"}
          strokeWidth={2}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

export default function ProductDetailPage({
  product,
  initialPackageId,
  focusReviews = false,
  walletBalance,
  submitting,
  theme,
  onToggleTheme,
  activeOrdersCount = 0,
  pendingDepositsCount = 0,
  onBack,
  onBuy,
  onOpenWallet,
  onOpenOrders
}) {
  const [selectedPkgId, setSelectedPkgId] = useState(() => {
    const list = product.packages || [];
    const match = list.find((p) => String(p.id) === String(initialPackageId));
    return (match || list[0])?.id ?? "";
  });
  const [targetAccount, setTargetAccount] = useState("");
  const [localError, setLocalError] = useState("");
  const [bannerFailed, setBannerFailed] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [verifiedAccount, setVerifiedAccount] = useState(null);
  const [verifyError, setVerifyError] = useState("");
  const lookupSeqRef = useRef(0);
  const idInputRef = useRef(null);
  const reviewsRef = useRef(null);

  const [openSections, setOpenSections] = useState({
    about: true,
    delivery: false,
    refund: false
  });
  const [notifOpen, setNotifOpen] = useState(false);

  // SDK activation products (e.g. Gemini Pro 3 Months, CheapTools CDK items):
  // never ask for Google password/2FA on the product page; buyer redeems via /redeem after approval.
  const isSdkRedeemProduct = Boolean(
    product.productType === "gemini-3m" ||
      product.id === "gemini-pro-3m" ||
      product.inputType === "gemini_account" ||
      /\b(sdk|cdk)\b/i.test(`${product.name || ""} ${product.description || ""}`)
  );
  const [liveViews, setLiveViews] = useState(() => Number(product.stats?.views ?? 0));

  const brand = useMemo(() => brandFor(product), [product]);
  const details = useMemo(() => getProductDetails(product), [product]);
  const parsedDesc = useMemo(
    () => parseDescriptionBlocks(details.overview, product.name),
    [details.overview, product.name]
  );

  useEffect(() => {
    const list = product.packages || [];
    const match = list.find((p) => String(p.id) === String(initialPackageId));
    setSelectedPkgId((match || list[0])?.id ?? "");
    setBannerFailed(false);
    setImgFailed(false);
    setLocalError("");
    setLiveViews(Number(product.stats?.views ?? 0));
    if (focusReviews) {
      window.setTimeout(() => {
        reviewsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 120);
    } else {
      window.scrollTo({ top: 0 });
    }
  }, [product, initialPackageId, focusReviews]);

  useEffect(() => {
    let cancelled = false;
    recordProductView(product.id)
      .then((res) => {
        if (!cancelled && typeof res.views === "number") {
          setLiveViews(res.views);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [product.id]);

  const orderedPackages = useMemo(() => {
    const list = [...(product.packages || [])].sort(
      (a, b) => Number(a.priceEtb || 0) - Number(b.priceEtb || 0)
    );
    if (!initialPackageId) return list;
    const idx = list.findIndex((p) => String(p.id) === String(initialPackageId));
    if (idx <= 0) return list;
    const [picked] = list.splice(idx, 1);
    return [picked, ...list];
  }, [product, initialPackageId]);

  const selectedPkg =
    orderedPackages.find((pkg) => String(pkg.id) === String(selectedPkgId)) ||
    orderedPackages[0];
  const stock = Number(product.stock ?? 0);
  const outOfStock = stock <= 0 || product.supplierInStock === false;
  const lowStock = !outOfStock && stock > 0 && stock <= 5;
  const needsId = !isSdkRedeemProduct && Boolean(product.requiresId ?? product.inputType !== "none");
  const isInstant = product.deliveryType === "Instant Code";
  const priceEtb = selectedPkg?.priceEtb || 0;
  const insufficient = selectedPkg ? walletBalance < priceEtb : false;
  const isVerified =
    isSdkRedeemProduct ||
    !needsId ||
    Boolean(verifiedAccount && verifiedAccount.accountId === targetAccount.trim());
  const isDark = theme === "dark";
  const totalAlerts = activeOrdersCount + pendingDepositsCount;

  const runLookup = useCallback(
    async (value) => {
      const clean = value.trim();
      if (!clean) {
        setVerifiedAccount(null);
        setVerifyError(`Please enter your ${product.inputLabel || "Account ID"}.`);
        return null;
      }

      const seq = ++lookupSeqRef.current;
      setVerifying(true);
      setVerifyError("");
      setVerifiedAccount(null);

      try {
        const res = await lookupAccount(product.id, clean);
        if (seq !== lookupSeqRef.current) return null;
        setVerifiedAccount(res.account);
        return res.account;
      } catch (err) {
        if (seq !== lookupSeqRef.current) return null;
        setVerifiedAccount(null);
        setVerifyError(err.message);
        return null;
      } finally {
        if (seq === lookupSeqRef.current) setVerifying(false);
      }
    },
    [product.id, product.inputLabel]
  );

  // Automatically verify once the buyer pauses typing a valid-looking ID.
  useEffect(() => {
    if (!needsId || outOfStock) return undefined;
    const clean = targetAccount.trim();
    if (!clean) {
      lookupSeqRef.current++;
      setVerifying(false);
      setVerifiedAccount(null);
      setVerifyError("");
      return undefined;
    }
    if (!isReadyForAutoLookup(product, clean)) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      runLookup(clean);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [needsId, outOfStock, product, targetAccount, runLookup]);

  const toggleSection = (key) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCheckout = async (e) => {
    if (e) e.preventDefault();
    setLocalError("");

    if (!selectedPkg || outOfStock) return;

    if (needsId && !targetAccount.trim()) {
      setLocalError(`Please enter your ${product.inputLabel || "Account ID"} first.`);
      idInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      idInputRef.current?.focus();
      return;
    }

    if (needsId && !isVerified) {
      idInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      const verified = await runLookup(targetAccount);
      if (!verified) return;
      return;
    }

    if (insufficient) {
      onOpenWallet();
      return;
    }

    try {
      await onBuy({
        productId: product.id,
        packageId: selectedPkg.id,
        targetAccount: needsId ? targetAccount.trim() : "",
        verifiedNickname: needsId ? verifiedAccount?.nickname || "" : ""
      });
    } catch (err) {
      setLocalError(err.message);
    }
  };

  const shortInputLabel =
    product.inputType === "email" ? "Email" : "Player ID";

  const stickyBtnLabel =
    outOfStock
      ? "Out of Stock"
      : submitting
      ? "Placing order…"
      : needsId && verifying
      ? "Verifying…"
      : needsId && !isVerified
      ? `Verify ${shortInputLabel} to buy`
      : insufficient
      ? "Top up wallet"
      : `Buy now — ${formatEtb(priceEtb)}`;

  const stickyDisabled =
    outOfStock ||
    submitting ||
    (needsId && verifying);

  return (
    <div className="pdp-page" data-testid="product-detail-page">
      {/* 1. Dedicated Full-Page Header & Navigation */}
      <header className="pdp-top">
        <button
          type="button"
          className="pdp-back"
          onClick={onBack}
          data-testid="pdp-back-btn"
        >
          <ArrowLeft size={16} strokeWidth={2.4} aria-hidden="true" />
          <span>Back to store</span>
        </button>

        <BrandWordmark />

        <div className="pdp-top-actions">
          <button
            type="button"
            className={`icon-btn sm ${notifOpen ? "on" : ""}`}
            onClick={() => setNotifOpen((v) => !v)}
            aria-label="Notifications"
            aria-expanded={notifOpen}
          >
            <Bell size={16} strokeWidth={2.2} />
            {totalAlerts > 0 && <span className="pdp-icon-dot" aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="icon-btn sm"
            onClick={onOpenOrders}
            aria-label="Open orders"
          >
            <ShoppingBag size={16} strokeWidth={2.2} />
            {activeOrdersCount > 0 && <span className="pdp-icon-dot" aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="icon-btn sm"
            onClick={onToggleTheme}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            data-testid="pdp-theme-toggle"
          >
            {isDark ? <Sun size={16} strokeWidth={2.2} /> : <Moon size={16} strokeWidth={2.2} />}
          </button>
        </div>
      </header>

      {notifOpen && (
        <div className="pdp-notif" role="status">
          <div className="pdp-notif-text">
            <strong>Live account activity</strong>
            <span>
              {activeOrdersCount > 0
                ? `${activeOrdersCount} active order${activeOrdersCount === 1 ? "" : "s"} in progress`
                : "No orders in progress"}
              {" · "}
              {pendingDepositsCount > 0
                ? `${pendingDepositsCount} deposit${pendingDepositsCount === 1 ? "" : "s"} checking`
                : `Wallet: ${formatEtb(walletBalance)}`}
            </span>
          </div>
          <button
            type="button"
            className="btn-small"
            onClick={() => {
              setNotifOpen(false);
              onOpenOrders();
            }}
          >
            Orders
          </button>
        </div>
      )}

      <div className="pdp-body">
        {/* 2. Product Hero Section (Wide 16:9 Banner + Above-the-Fold Meta) */}
        <section className="pdp-hero" aria-label="Product overview">
          <div className="pdp-image-stage">
            <div
              className="pdp-image-box"
              style={{ "--brand-bg": brand.bg }}
              data-testid="pdp-hero-banner"
            >
              {(() => {
                const usingBanner = Boolean(brand.bannerImage && !bannerFailed);
                const heroSrc = usingBanner
                  ? brand.bannerImage
                  : brand.image || brand.squareImage;
                if (heroSrc && !imgFailed) {
                  return (
                    <img
                      src={heroSrc}
                      alt={product.name}
                      className={`pdp-image ${usingBanner ? "pdp-image-banner" : "pdp-image-fallback"}`}
                      onError={() => {
                        if (usingBanner) {
                          setBannerFailed(true);
                        } else {
                          setImgFailed(true);
                        }
                      }}
                    />
                  );
                }
                return (
                  <span className="pdp-image-mark" style={{ background: brand.bg, color: brand.fg }}>
                    {brand.mark}
                  </span>
                );
              })()}
              <span className="pdp-image-fade" aria-hidden="true" />
              {outOfStock && <span className="oos-stamp">Out of Stock</span>}
            </div>
          </div>

          <div className="pdp-meta-head">
            <span className="pdp-cat-badge">{product.category}</span>
            <span className="pdp-seller">
              <ShieldCheck size={13} strokeWidth={2.3} aria-hidden="true" />
              Sold by BirrDrop
            </span>
          </div>

          <h1 className="pdp-title">{product.name}</h1>

          <div className="pdp-rating-row">
            {details.reviewCount > 0 && details.rating !== null ? (
              <>
                <Stars value={details.rating} size={14} />
                <strong>{details.rating.toFixed(1)}</strong>
                <span className="pdp-muted">
                  ({details.reviewCount} {details.reviewCount === 1 ? "review" : "reviews"})
                </span>
              </>
            ) : (
              <>
                <Stars value={0} size={14} />
                <span className="pdp-muted">New · 0 verified reviews</span>
              </>
            )}
          </div>

          <div className="pdp-stats" aria-label="Product stats">
            <span className="pdp-stat">
              <Eye size={13} strokeWidth={2.2} aria-hidden="true" />
              {details.useRealStats ? liveViews : details.views} views
            </span>
            <span className="pdp-stat">
              <ShoppingBag size={13} strokeWidth={2.2} aria-hidden="true" />
              {details.sold} sold
            </span>
            <span
              className={`pdp-stat stock ${
                outOfStock ? "out" : lowStock ? "low" : "in"
              }`}
              data-testid="pdp-stock-badge"
            >
              <i className="pdp-stock-dot" aria-hidden="true" />
              {outOfStock ? "Out of Stock" : `In Stock (${stock})`}
            </span>
          </div>

          <div className="pdp-price-bar">
            <div className="pdp-price-main">
              <strong className="pdp-price">{formatEtb(priceEtb)}</strong>
              {selectedPkg && (
                <span className="pdp-selected-pill">
                  {selectedPkg.label}
                  {selectedPkg.tag ? ` · ${selectedPkg.tag}` : ""}
                </span>
              )}
            </div>
            <button type="button" className="pdp-wallet-chip" onClick={onOpenWallet}>
              <span>Wallet:</span>
              <b>{formatEtb(walletBalance)}</b>
            </button>
          </div>
        </section>

        {/* 3. Package / Tier Selection & Account Verification */}
        <form className="pdp-card" onSubmit={handleCheckout} id="pdp-buy-form">
          {outOfStock && (
            <p className="note warn">
              <strong>Out of Stock.</strong> This item is currently unavailable—check back soon.
            </p>
          )}

          <div className="pdp-section-head">
            <h2>Choose package</h2>
            <span className="pdp-section-meta">
              {selectedPkg ? (
                <>
                  <strong className="pdp-active-label">{selectedPkg.label}</strong>
                  {" · "}
                </>
              ) : null}
              {product.packages.length} {product.packages.length === 1 ? "option" : "options"}
            </span>
          </div>

          <div className="packages" role="radiogroup" aria-label="Packages">
            {orderedPackages.map((pkg) => {
              const on = String(pkg.id) === String(selectedPkg?.id);
              return (
                <button
                  key={pkg.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-selected={on ? "true" : "false"}
                  disabled={outOfStock}
                  className={`package ${on ? "on" : ""}`}
                  onClick={() => {
                    setSelectedPkgId(pkg.id);
                    setLocalError("");
                  }}
                >
                  <span className="radio" aria-hidden="true" />
                  <span className="package-main">
                    <span className="package-name">{pkg.label}</span>
                    {pkg.tag && <span className="pdp-pkg-badge">{pkg.tag}</span>}
                  </span>
                  <span className="package-price">{formatEtb(pkg.priceEtb)}</span>
                </button>
              );
            })}
          </div>

          {isSdkRedeemProduct ? (
            <div className="pdp-sdk-callout" data-testid="pdp-sdk-callout">
              <div className="pdp-sdk-callout-head">
                <KeyRound size={15} aria-hidden="true" />
                <strong>Redeem cleanly after checkout</strong>
              </div>
              <p>
                No Google password or 2FA code needed here. Place your order with your ETB wallet — once approved, your unique <strong>SDK Activation Code</strong> and secure <code>/redeem</code> portal link will unlock in your <strong>Orders</strong> tab.
              </p>
            </div>
          ) : !needsId ? (
            <p className="note ok pdp-instant-note">
              <strong>Fast digital delivery.</strong> Once approved, your redeem code appears right inside your Orders tab.
            </p>
          ) : (
            <div className="field pdp-id-field">
              <label className="label" htmlFor="pdp-target-account">
                {product.inputLabel || "Player / Account ID"}
              </label>
              <div className="id-row">
                <input
                  ref={idInputRef}
                  id="pdp-target-account"
                  type={product.inputType === "email" ? "email" : "text"}
                  className="input"
                  disabled={outOfStock}
                  placeholder={product.inputPlaceholder || "Enter your ID"}
                  value={targetAccount}
                  onChange={(e) => {
                    setTargetAccount(e.target.value);
                    setVerifiedAccount(null);
                    setVerifyError("");
                    setLocalError("");
                  }}
                />
                <button
                  type="button"
                  className="btn-small pdp-verify-btn"
                  disabled={outOfStock || verifying || !targetAccount.trim()}
                  onClick={() => runLookup(targetAccount)}
                >
                  {verifying ? "Checking…" : "Verify"}
                </button>
              </div>

              {verifying && (
                <div className="verify-status loading" role="status">
                  <Loader2 size={14} className="spin" />
                  <span>Looking up account nickname…</span>
                </div>
              )}

              {!verifying && verifiedAccount && (
                <div className="verify-box" role="status" data-testid="verified-account">
                  <span className="verify-check" aria-hidden="true">
                    <Check size={13} />
                  </span>
                  <div className="verify-info">
                    <span className="verify-kicker">Account verified</span>
                    <strong className="verify-nick">{verifiedAccount.nickname}</strong>
                    <span className="verify-sub">
                      {verifiedAccount.provider}
                      {verifiedAccount.region ? ` · ${verifiedAccount.region}` : ""}
                    </span>
                  </div>
                </div>
              )}

              {!verifying && verifyError && <p className="note warn verify-err">{verifyError}</p>}
            </div>
          )}

          {!outOfStock && insufficient && (
            <div className="note warn split pdp-low-bal">
              <span>Need {formatEtb(priceEtb - walletBalance)} more in your wallet</span>
              <button type="button" className="btn-small" onClick={onOpenWallet}>
                + Top up
              </button>
            </div>
          )}

          {localError && <p className="note warn">{localError}</p>}
        </form>

        {/* 4. Collapsible Accordion Sections */}
        <section className="pdp-accordions" aria-label="Product information">
          <div className={`pdp-acc ${openSections.about ? "open" : ""}`}>
            <button
              type="button"
              className="pdp-acc-head"
              aria-expanded={openSections.about}
              onClick={() => toggleSection("about")}
            >
              <span>About this product</span>
              <ChevronDown size={17} className="pdp-acc-chev" aria-hidden="true" />
            </button>
            {openSections.about && (
              <div className="pdp-acc-body">
                <FormattedDescription text={details.overview} productName={product.name} />

                <ul className="pdp-spec-list">
                  {details.specs.map((spec) => (
                    <li key={spec.label}>
                      <span>{spec.label}</span>
                      <strong>{spec.value}</strong>
                    </li>
                  ))}
                </ul>

                {!parsedDesc.hasSteps && details.steps?.length > 0 && (
                  <>
                    <h3 className="pdp-subhead">How to activate / redeem</h3>
                    <ol className="pdp-step-list">
                      {details.steps.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ol>
                  </>
                )}
              </div>
            )}
          </div>

          <div className={`pdp-acc ${openSections.delivery ? "open" : ""}`}>
            <button
              type="button"
              className="pdp-acc-head"
              aria-expanded={openSections.delivery}
              onClick={() => toggleSection("delivery")}
            >
              <span>Delivery</span>
              <ChevronDown size={17} className="pdp-acc-chev" aria-hidden="true" />
            </button>
            {openSections.delivery && (
              <div className="pdp-acc-body">
                <ul className="pdp-bullets">
                  <li>
                    <strong>
                      {isSdkRedeemProduct
                        ? "SDK code & secure redemption portal:"
                        : isInstant
                        ? "Verified digital delivery:"
                        : "Fast verified fulfillment:"}
                    </strong>{" "}
                    {isSdkRedeemProduct
                      ? "After your order is approved, your unique SDK Activation Code unlocks in your Orders tab with a one-tap link to our secure /redeem portal."
                      : isInstant
                      ? "Once approved, your digital gift card or game pass code appears directly inside your Orders tab."
                      : "Once you verify your Player ID or email and your order is approved, your top-up or activation completes within minutes."}
                  </li>
                  <li>
                    <strong>Live order tracking:</strong> Follow every stage (<em>Order placed → Payment received → Delivered</em>) directly in the <strong>Orders</strong> tab.
                  </li>
                  <li>
                    <strong>{isSdkRedeemProduct ? "Zero-retention security:" : "Safe & password-free:"}</strong>{" "}
                    {isSdkRedeemProduct
                      ? "Account details submitted on /redeem are encrypted in transit and permanently deleted the moment activation finishes or fails."
                      : "BirrDrop never asks for your game or bank password. Only your verified Player ID or account email is needed."}
                  </li>
                </ul>
              </div>
            )}
          </div>

          <div className={`pdp-acc ${openSections.refund ? "open" : ""}`}>
            <button
              type="button"
              className="pdp-acc-head"
              aria-expanded={openSections.refund}
              onClick={() => toggleSection("refund")}
            >
              <span>Refund policy</span>
              <ChevronDown size={17} className="pdp-acc-chev" aria-hidden="true" />
            </button>
            {openSections.refund && (
              <div className="pdp-acc-body">
                <ul className="pdp-bullets">
                  <li>
                    <strong>Digital goods terms:</strong> Once an instant redeem code is revealed or a UID top-up has been successfully credited, the order is final and non-refundable.
                  </li>
                  <li>
                    <strong>Failed or cancelled fulfillment:</strong> If BirrDrop cannot fulfill a pending order, 100% of your ETB payment is automatically refunded straight back to your BirrDrop wallet.
                  </li>
                  <li>
                    <strong>Warranty &amp; replacements:</strong> Covered by our <strong>{details.warranty}</strong>. If a delivered key or subscription stops working within the warranty window, message Support on Telegram with your Order ID for a fast replacement.
                  </li>
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* 5. Customer Reviews Section */}
        <section className="pdp-reviews" ref={reviewsRef} aria-label="Customer reviews">
          <div className="pdp-reviews-head">
            <div>
              <h2>Reviews</h2>
              <p className="pdp-reviews-note">Only verified BirrDrop buyers can leave reviews.</p>
            </div>
            <div className="pdp-score-box">
              <strong className="pdp-score-num">
                {details.reviewCount > 0 && details.rating !== null ? details.rating.toFixed(1) : "—"}
              </strong>
              <Stars value={details.reviewCount > 0 && details.rating !== null ? details.rating : 0} size={12} />
              <span>{details.reviewCount} verified</span>
            </div>
          </div>

          {details.reviews.length === 0 ? (
            <div className="pdp-review-empty">
              No verified reviews yet. Complete an order to share the first verified buyer review.
            </div>
          ) : (
            <ul className="pdp-review-list">
              {details.reviews.map((rev) => (
                <li key={rev.id} className="pdp-review-card">
                  <div className="pdp-review-top">
                    <div className="pdp-reviewer">
                      <span className="pdp-rev-avatar" aria-hidden="true">
                        {rev.author.slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <strong>{rev.author}</strong>
                        <span className="pdp-verified-tag">
                          <BadgeCheck size={12} strokeWidth={2.4} aria-hidden="true" />
                          Verified purchase
                        </span>
                      </div>
                    </div>
                    <span className="pdp-rev-date">{rev.date}</span>
                  </div>

                  <div className="pdp-rev-stars">
                    <Stars value={rev.rating} size={12} />
                  </div>

                  <p className="pdp-rev-comment">{rev.comment}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 6. Sticky Bottom Action Bar pinned above BottomNav */}
      <div className="pdp-sticky-bar" role="region" aria-label="Purchase summary">
        <div className="pdp-sticky-price">
          <span>Total price</span>
          <strong data-testid="pdp-total-price">{formatEtb(priceEtb)}</strong>
        </div>

        <button
          type="button"
          className={`pdp-sticky-btn ${outOfStock ? "out out-red" : ""}`}
          disabled={stickyDisabled}
          onClick={handleCheckout}
          data-testid="pdp-buy-btn"
        >
          {stickyBtnLabel}
        </button>
      </div>
    </div>
  );
}
