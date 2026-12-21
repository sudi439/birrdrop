import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  Bell,
  Check,
  ChevronDown,
  Clock,
  Globe,
  Info,
  KeyRound,
  Loader2,
  Moon,
  PackageCheck,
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

function getPackageStock(pkg, fallbackStock) {
  if (
    pkg &&
    pkg.stock !== undefined &&
    pkg.stock !== null &&
    pkg.stock !== "" &&
    Number.isFinite(Number(pkg.stock))
  ) {
    return Math.max(0, Math.floor(Number(pkg.stock)));
  }
  return Math.max(0, Math.floor(Number(fallbackStock) || 0));
}

function isPackageOutOfStock(pkg, productOutOfStock, fallbackStock = 0) {
  if (productOutOfStock) return true;
  if (!pkg) return true;
  if (pkg.active === false || pkg.inStock === false) return true;
  if (getPackageStock(pkg, fallbackStock) <= 0) return true;
  return /^out\s+of\s+stock$/i.test(String(pkg.tag || "").trim());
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
  const stock = Math.max(
    0,
    Math.floor(Number(product.availableStock ?? product.stock ?? 0) || 0)
  );
  const productOutOfStock = stock <= 0 || product.inStock === false || product.supplierInStock === false;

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

  const pickInitialPkgId = useCallback(
    (list, prefId) => {
      const pref = list.find(
        (p) => String(p.id) === String(prefId) && !isPackageOutOfStock(p, productOutOfStock, stock)
      );
      if (pref) return pref.id;
      const firstAvail = list.find((p) => !isPackageOutOfStock(p, productOutOfStock, stock));
      return (firstAvail || list[0])?.id ?? "";
    },
    [productOutOfStock, stock]
  );

  const [selectedPkgId, setSelectedPkgId] = useState(() =>
    pickInitialPkgId(orderedPackages, initialPackageId)
  );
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
    howItWorks: true,
    about: false,
    notes: false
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

  const brand = useMemo(() => brandFor(product), [product]);
  const details = useMemo(() => getProductDetails(product), [product]);

  useEffect(() => {
    setSelectedPkgId(pickInitialPkgId(orderedPackages, initialPackageId));
    setBannerFailed(false);
    setImgFailed(false);
    setLocalError("");
    if (focusReviews) {
      window.setTimeout(() => {
        reviewsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 120);
    } else {
      window.scrollTo({ top: 0 });
    }
  }, [product, initialPackageId, focusReviews, orderedPackages, pickInitialPkgId]);

  useEffect(() => {
    recordProductView(product.id).catch(() => {});
  }, [product.id]);

  const selectedPkg =
    orderedPackages.find((pkg) => String(pkg.id) === String(selectedPkgId)) ||
    orderedPackages[0];
  const outOfStock = isPackageOutOfStock(selectedPkg, productOutOfStock, stock);
  const lowStock = !productOutOfStock && stock > 0 && stock <= 5;
  const needsId =
    !isSdkRedeemProduct && Boolean(product.requiresId ?? product.inputType !== "none");
  const priceEtb = selectedPkg?.priceEtb || 0;
  const insufficient = selectedPkg ? walletBalance < priceEtb : false;
  const isVerified =
    isSdkRedeemProduct ||
    !needsId ||
    Boolean(verifiedAccount && verifiedAccount.accountId === targetAccount.trim());
  const isDark = theme === "dark";
  const totalAlerts = activeOrdersCount + pendingDepositsCount;

  const stockLabel = productOutOfStock
    ? "Out of Stock"
    : `${stock.toLocaleString("en-US")} left`;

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

  const shortInputLabel = product.inputType === "email" ? "Email" : "Player ID";

  const stickyBtnLabel = outOfStock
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

  const stickyDisabled = outOfStock || submitting || (needsId && verifying);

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
          <span>Back</span>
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
            <strong>Account activity</strong>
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
        {/* 2. Product Hero + Core 3-Item Spec Strip */}
        <section className="pdp-hero" aria-label="Product overview">
          <div className="pdp-image-stage">
            {(() => {
              const usingBanner = Boolean(brand.bannerImage && !bannerFailed);
              const isCenteredLogo = !usingBanner && Boolean(brand.isBrandLogo);
              const heroSrc = usingBanner
                ? brand.bannerImage
                : brand.image || brand.squareImage;
              return (
                <div
                  className={`pdp-image-box ${isCenteredLogo ? "pdp-image-box-logo" : ""}`}
                  style={{ "--brand-bg": isCenteredLogo ? "#FFFFFF" : brand.bg }}
                  data-testid="pdp-hero-banner"
                >
                  {heroSrc && !imgFailed ? (
                    <img
                      src={heroSrc}
                      alt={product.name}
                      className={`pdp-image ${
                        isCenteredLogo
                          ? "pdp-image-logo"
                          : usingBanner
                          ? "pdp-image-banner"
                          : "pdp-image-fallback"
                      }`}
                      onError={() => {
                        if (usingBanner) {
                          setBannerFailed(true);
                        } else {
                          setImgFailed(true);
                        }
                      }}
                    />
                  ) : (
                    <span className="pdp-image-mark" style={{ background: brand.bg, color: brand.fg }}>
                      {brand.mark}
                    </span>
                  )}
                  {isCenteredLogo && brand.badge && (
                    <span className="brand-pill pdp-logo-pill">{brand.badge}</span>
                  )}
                  {!isCenteredLogo && <span className="pdp-image-fade" aria-hidden="true" />}
                  {productOutOfStock && <span className="oos-stamp">Out of Stock</span>}
                </div>
              );
            })()}
          </div>

          <div className="pdp-meta-head">
            <span className="pdp-cat-badge">{product.category}</span>
            <span
              className={`pdp-stat stock ${
                productOutOfStock ? "out" : lowStock ? "low" : "in"
              }`}
              data-testid="pdp-stock-badge"
            >
              <i className="pdp-stock-dot" aria-hidden="true" />
              {stockLabel}
            </span>
          </div>

          <h1 className="pdp-title">{product.name}</h1>

          {details.reviewCount > 0 && details.rating !== null && (
            <div className="pdp-rating-row">
              <Stars value={details.rating} size={13} />
              <strong>{details.rating.toFixed(1)}</strong>
              <span className="pdp-muted">
                ({details.reviewCount} verified {details.reviewCount === 1 ? "review" : "reviews"})
              </span>
            </div>
          )}

          {/* Compact 3-Item Flat Spec Strip */}
          <div className="pdp-spec-strip" data-testid="pdp-spec-strip" aria-label="Product specifications">
            <div className="pdp-spec-cell">
              <span className="pdp-spec-label">
                <PackageCheck size={12} strokeWidth={2.2} aria-hidden="true" />
                Delivery
              </span>
              <strong className="pdp-spec-val">{details.deliveryTypeLabel}</strong>
            </div>
            <div className="pdp-spec-cell">
              <span className="pdp-spec-label">
                <Globe size={12} strokeWidth={2.2} aria-hidden="true" />
                Region
              </span>
              <strong className="pdp-spec-val">{details.region}</strong>
            </div>
            <div className="pdp-spec-cell">
              <span className="pdp-spec-label">
                <Clock size={12} strokeWidth={2.2} aria-hidden="true" />
                Speed
              </span>
              <strong className="pdp-spec-val">{details.deliveryTime}</strong>
            </div>
          </div>

          <div className="pdp-price-bar">
            <div className="pdp-price-main">
              <strong className="pdp-price">{formatEtb(priceEtb)}</strong>
              {selectedPkg && (
                <span className="pdp-selected-pill">
                  {selectedPkg.label}
                  {selectedPkg.tag && !/^standard$/i.test(selectedPkg.tag) ? ` · ${selectedPkg.tag}` : ""}
                </span>
              )}
            </div>
            <button type="button" className="pdp-wallet-chip" onClick={onOpenWallet}>
              <span>Wallet</span>
              <b>{formatEtb(walletBalance)}</b>
            </button>
          </div>
        </section>

        {/* 3. Package Selector & Smart Requirement Input */}
        <form className="pdp-card" onSubmit={handleCheckout} id="pdp-buy-form">
          {productOutOfStock && (
            <p className="note warn">
              <strong>Out of Stock.</strong> This item is currently unavailable — check back soon.
            </p>
          )}

          <div className="pdp-section-head">
            <h2>Select package</h2>
            <span className="pdp-section-meta">
              {orderedPackages.length} {orderedPackages.length === 1 ? "option" : "options"}
            </span>
          </div>

          <div className="packages" role="radiogroup" aria-label="Packages">
            {orderedPackages.map((pkg) => {
              const pkgStock = getPackageStock(pkg, stock);
              const pkgOos = isPackageOutOfStock(pkg, productOutOfStock, stock);
              const on = !pkgOos && String(pkg.id) === String(selectedPkg?.id);
              return (
                <button
                  key={pkg.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-selected={on ? "true" : "false"}
                  disabled={pkgOos}
                  className={`package ${on ? "on" : ""} ${pkgOos ? "is-oos" : ""}`}
                  onClick={() => {
                    if (pkgOos) return;
                    setSelectedPkgId(pkg.id);
                    setLocalError("");
                  }}
                >
                  <span className="radio" aria-hidden="true" />
                  <span className="package-main">
                    <span className="package-name">{pkg.label}</span>
                    <span className="pdp-pkg-meta-row">
                      {pkgOos ? (
                        <span className="pdp-pkg-badge oos">Out of Stock</span>
                      ) : (
                        <>
                          {pkg.tag && !/^standard$/i.test(pkg.tag) && (
                            <span className="pdp-pkg-badge">{pkg.tag}</span>
                          )}
                          <span
                            className={`pdp-pkg-stock ${pkgStock <= 5 ? "low" : ""}`}
                            data-testid={`pdp-pkg-stock-${pkg.id}`}
                          >
                            {pkgStock.toLocaleString("en-US")} left
                          </span>
                        </>
                      )}
                    </span>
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
                <strong>Redeem via /redeem after checkout</strong>
              </div>
              <p>
                No password or 2FA code needed here. After checkout and approval, your activation code and <code>/redeem</code> link appear in your <strong>Orders</strong> tab.
              </p>
            </div>
          ) : !needsId ? (
            <div className="pdp-code-note" data-testid="pdp-code-note">
              <Info size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Code appears in your Orders tab right after checkout.</span>
            </div>
          ) : (
            <div className="field pdp-id-field">
              <label className="label" htmlFor="pdp-target-account">
                {product.inputLabel || (product.inputType === "email" ? "Account Email" : "Player ID (UID)")}
              </label>
              <div className="id-row">
                <input
                  ref={idInputRef}
                  id="pdp-target-account"
                  type={product.inputType === "email" ? "email" : "text"}
                  className="input"
                  disabled={outOfStock}
                  placeholder={
                    product.inputPlaceholder ||
                    (product.inputType === "email" ? "you@example.com" : "e.g. 5123456789")
                  }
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
              <p className="pdp-input-hint" data-testid="pdp-input-hint">
                {details.inputHint}
              </p>

              {verifying && (
                <div className="verify-status loading" role="status">
                  <Loader2 size={14} className="spin" />
                  <span>Verifying account…</span>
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

        {/* 4. Collapsible How It Works, About, & Important Notes */}
        <section className="pdp-accordions" aria-label="Product information">
          <div className={`pdp-acc ${openSections.howItWorks ? "open" : ""}`}>
            <button
              type="button"
              className="pdp-acc-head"
              aria-expanded={openSections.howItWorks}
              onClick={() => toggleSection("howItWorks")}
              data-testid="pdp-acc-how"
            >
              <span>How It Works</span>
              <ChevronDown size={17} className="pdp-acc-chev" aria-hidden="true" />
            </button>
            {openSections.howItWorks && (
              <div className="pdp-acc-body">
                <ol className="pdp-step-list" data-testid="pdp-how-steps">
                  {details.steps.map((step, idx) => (
                    <li key={idx}>{renderTextWithLinks(step)}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>

          <div className={`pdp-acc ${openSections.about ? "open" : ""}`}>
            <button
              type="button"
              className="pdp-acc-head"
              aria-expanded={openSections.about}
              onClick={() => toggleSection("about")}
              data-testid="pdp-acc-about"
            >
              <span>Product Details</span>
              <ChevronDown size={17} className="pdp-acc-chev" aria-hidden="true" />
            </button>
            {openSections.about && (
              <div className="pdp-acc-body">
                <FormattedDescription text={details.overview} productName={product.name} />
              </div>
            )}
          </div>

          <div className={`pdp-acc ${openSections.notes ? "open" : ""}`}>
            <button
              type="button"
              className="pdp-acc-head"
              aria-expanded={openSections.notes}
              onClick={() => toggleSection("notes")}
              data-testid="pdp-acc-notes"
            >
              <span>Important Notes &amp; Refund Policy</span>
              <ChevronDown size={17} className="pdp-acc-chev" aria-hidden="true" />
            </button>
            {openSections.notes && (
              <div className="pdp-acc-body">
                <ul className="pdp-bullets" data-testid="pdp-important-notes">
                  {details.importantNotes.map((note, idx) => (
                    <li key={idx}>{renderTextWithLinks(note)}</li>
                  ))}
                  <li>
                    <strong>Warranty:</strong> {details.warranty}. For order issues, contact BirrDrop Support on Telegram with your Order ID.
                  </li>
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* 5. Real Verified Reviews Only */}
        {details.reviews.length > 0 && (
          <section className="pdp-reviews" ref={reviewsRef} aria-label="Customer reviews">
            <div className="pdp-reviews-head">
              <div>
                <h2>Verified Buyer Reviews</h2>
                <p className="pdp-reviews-note">Only verified BirrDrop buyers can leave reviews.</p>
              </div>
              <div className="pdp-score-box">
                <strong className="pdp-score-num">{details.rating.toFixed(1)}</strong>
                <Stars value={details.rating} size={12} />
                <span>{details.reviewCount} verified</span>
              </div>
            </div>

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
          </section>
        )}
      </div>

      {/* 6. Sticky Bottom Action Bar pinned above BottomNav */}
      <div className="pdp-sticky-bar" role="region" aria-label="Purchase summary">
        <div className="pdp-sticky-price">
          <span>Total</span>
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
