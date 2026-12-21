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
import { normalizeDisplayTitle } from "../utils/cardFormat.js";
import {
  classifyProductGroup,
  formatGroupedOptionLabel,
  groupPdpOptions,
  STOREFRONT_CATEGORIES
} from "../utils/catalogGroups.js";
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
  group = null,
  initialPackageId = null,
  focusReviews = false,
  walletBalance,
  submitting,
  theme,
  onToggleTheme,
  activeOrdersCount = 0,
  pendingDepositsCount = 0,
  hideBackButton = false,
  onBack,
  onBuy,
  onOpenWallet,
  onOpenOrders
}) {
  const baseProduct = group?.representativeProduct || product;
  const groupInfo = useMemo(
    () =>
      group
        ? { categoryId: group.categoryId, title: group.title }
        : classifyProductGroup(baseProduct),
    [group, baseProduct]
  );

  const categoryLabel = useMemo(() => {
    const found = STOREFRONT_CATEGORIES.find((c) => c.id === groupInfo.categoryId);
    return found ? found.label : baseProduct?.category || "Digital";
  }, [groupInfo.categoryId, baseProduct]);

  const orderedOptions = useMemo(() => {
    if (group && Array.isArray(group.options) && group.options.length > 0) {
      return group.options;
    }
    const pStock = Math.max(
      0,
      Math.floor(Number(baseProduct?.availableStock ?? baseProduct?.stock ?? 0) || 0)
    );
    const pOos =
      pStock <= 0 || baseProduct?.inStock === false || baseProduct?.supplierInStock === false;
    return [...(baseProduct?.packages || [])]
      .filter((k) => k && k.active !== false)
      .map((pkg) => {
        const oos = isPackageOutOfStock(pkg, pOos, pStock);
        const formatted = formatGroupedOptionLabel(baseProduct, pkg, groupInfo.title);
        return {
          optionKey: `${baseProduct.id}::${pkg.id}`,
          productId: baseProduct.id,
          packageId: pkg.id,
          sourceProduct: baseProduct,
          sourcePkg: pkg,
          label: formatted.label,
          primary: formatted.primary,
          delivery: formatted.delivery,
          region: formatted.region,
          metaLabel: formatted.metaLabel,
          priceEtb: Number(pkg.priceEtb || 0),
          stock: oos ? 0 : getPackageStock(pkg, pStock),
          outOfStock: oos
        };
      })
      .sort((a, b) => {
        if (a.outOfStock !== b.outOfStock) return a.outOfStock ? 1 : -1;
        return a.priceEtb - b.priceEtb;
      });
  }, [group, baseProduct, groupInfo.title]);

  const optionSections = useMemo(
    () => groupPdpOptions(orderedOptions, groupInfo),
    [orderedOptions, groupInfo]
  );

  const pickInitialOptionKey = useCallback((list, prefPkgId, prefProdId) => {
    if (prefPkgId) {
      const exact = list.find(
        (o) =>
          String(o.packageId) === String(prefPkgId) &&
          (!prefProdId || String(o.productId) === String(prefProdId)) &&
          !o.outOfStock
      );
      if (exact) return exact.optionKey;
    }
    const firstAvail = list.find((o) => !o.outOfStock);
    return (firstAvail || list[0])?.optionKey ?? "";
  }, []);

  const [selectedOptKey, setSelectedOptKey] = useState(() =>
    pickInitialOptionKey(orderedOptions, initialPackageId, product?.id)
  );
  const [targetAccount, setTargetAccount] = useState("");
  const [localError, setLocalError] = useState("");
  const [bannerFailed, setBannerFailed] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [verifiedAccount, setVerifiedAccount] = useState(null);
  const [verifyError, setVerifyError] = useState("");
  const [idPulse, setIdPulse] = useState(false);
  const lookupSeqRef = useRef(0);
  const idFieldRef = useRef(null);
  const idInputRef = useRef(null);
  const reviewsRef = useRef(null);

  const [openSections, setOpenSections] = useState({
    howItWorks: true,
    about: false,
    notes: false
  });
  const [notifOpen, setNotifOpen] = useState(false);

  const selectedOption =
    orderedOptions.find((o) => o.optionKey === selectedOptKey) || orderedOptions[0] || null;
  const activeProduct = selectedOption?.sourceProduct || baseProduct;
  const selectedPkg = selectedOption?.sourcePkg || activeProduct?.packages?.[0] || null;

  const isSdkRedeemProduct = Boolean(
    activeProduct?.productType === "gemini-3m" ||
      activeProduct?.id === "gemini-pro-3m" ||
      activeProduct?.inputType === "gemini_account" ||
      /\b(sdk|cdk)\b/i.test(`${activeProduct?.name || ""} ${activeProduct?.description || ""}`)
  );

  const brand = useMemo(
    () => brandFor(group?.representativeProduct || activeProduct),
    [group, activeProduct]
  );
  const details = useMemo(() => getProductDetails(activeProduct), [activeProduct]);

  const groupIdentityKey = group?.groupKey || baseProduct?.id || "";

  useEffect(() => {
    setSelectedOptKey(pickInitialOptionKey(orderedOptions, initialPackageId, product?.id));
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
  }, [groupIdentityKey, initialPackageId, focusReviews]);

  // When switching between member SKUs inside a grouped card, clear stale verification
  useEffect(() => {
    lookupSeqRef.current++;
    setVerifying(false);
    setVerifiedAccount(null);
    setVerifyError("");
  }, [activeProduct?.id]);

  useEffect(() => {
    if (activeProduct?.id) {
      recordProductView(activeProduct.id).catch(() => {});
    }
  }, [activeProduct?.id]);

  const allOptionsOutOfStock = orderedOptions.every((o) => o.outOfStock);
  const totalAvailableStock = group
    ? group.totalStock
    : Math.max(
        0,
        Math.floor(Number(activeProduct?.availableStock ?? activeProduct?.stock ?? 0) || 0)
      );
  const showHeroStockBadge =
    allOptionsOutOfStock || (totalAvailableStock > 0 && totalAvailableStock <= 10);

  const outOfStock = !selectedOption || selectedOption.outOfStock;
  const needsId =
    !isSdkRedeemProduct &&
    Boolean(activeProduct?.requiresId ?? activeProduct?.inputType !== "none");
  const priceEtb = selectedOption?.priceEtb || selectedPkg?.priceEtb || 0;
  const insufficient = selectedPkg ? walletBalance < priceEtb : false;
  const isVerified =
    isSdkRedeemProduct ||
    !needsId ||
    Boolean(verifiedAccount && verifiedAccount.accountId === targetAccount.trim());
  const isDark = theme === "dark";
  const totalAlerts = activeOrdersCount + pendingDepositsCount;

  const focusPlayerIdField = useCallback(() => {
    const targetEl = idFieldRef.current || idInputRef.current;
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setIdPulse(true);
    window.setTimeout(() => {
      if (idInputRef.current) {
        try {
          idInputRef.current.focus({ preventScroll: true });
        } catch {
          idInputRef.current.focus();
        }
      }
    }, 240);
    window.setTimeout(() => setIdPulse(false), 1400);
  }, []);

  const runLookup = useCallback(
    async (value) => {
      const clean = value.trim();
      if (!clean) {
        setVerifiedAccount(null);
        setVerifyError(`Please enter your ${activeProduct?.inputLabel || "Account ID"}.`);
        return null;
      }

      const seq = ++lookupSeqRef.current;
      setVerifying(true);
      setVerifyError("");
      setVerifiedAccount(null);

      try {
        const res = await lookupAccount(activeProduct.id, clean);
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
    [activeProduct?.id, activeProduct?.inputLabel]
  );

  // Automatically verify once the buyer pauses typing a valid-looking ID.
  useEffect(() => {
    if (!needsId || outOfStock || !activeProduct) return undefined;
    const clean = targetAccount.trim();
    if (!clean) {
      lookupSeqRef.current++;
      setVerifying(false);
      setVerifiedAccount(null);
      setVerifyError("");
      return undefined;
    }
    if (!isReadyForAutoLookup(activeProduct, clean)) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      runLookup(clean);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [needsId, outOfStock, activeProduct, targetAccount, runLookup]);

  const toggleSection = (key) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCheckout = async (e) => {
    if (e) e.preventDefault();
    setLocalError("");

    if (!selectedPkg || !activeProduct || outOfStock) return;

    if (needsId && !targetAccount.trim()) {
      setLocalError(`Please enter your ${activeProduct.inputLabel || "Player ID"} first.`);
      focusPlayerIdField();
      return;
    }

    if (needsId && !isVerified) {
      focusPlayerIdField();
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
        productId: activeProduct.id,
        packageId: selectedPkg.id,
        targetAccount: needsId ? targetAccount.trim() : "",
        verifiedNickname: needsId ? verifiedAccount?.nickname || "" : ""
      });
    } catch (err) {
      setLocalError(err.message);
    }
  };

  const shortInputLabel = activeProduct?.inputType === "email" ? "Email" : "Player ID";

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
  const displayTitle = group?.title || normalizeDisplayTitle(activeProduct?.name || "");

  return (
    <div className="pdp-page" data-testid="product-detail-page">
      {/* 1. Dedicated Full-Page Header & Navigation */}
      <header className={`pdp-top ${hideBackButton ? "no-back" : ""}`}>
        {!hideBackButton && (
          <button
            type="button"
            className="pdp-back"
            onClick={onBack}
            data-testid="pdp-back-btn"
          >
            <ArrowLeft size={16} strokeWidth={2.4} aria-hidden="true" />
            <span>Back</span>
          </button>
        )}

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
                  style={{ "--brand-bg": brand.bg }}
                  data-testid="pdp-hero-banner"
                >
                  {heroSrc && !imgFailed ? (
                    <img
                      src={heroSrc}
                      alt={displayTitle}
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
                  {!isCenteredLogo && <span className="pdp-image-fade" aria-hidden="true" />}
                  {allOptionsOutOfStock && <span className="oos-stamp">Out of Stock</span>}
                </div>
              );
            })()}
          </div>

          <div className="pdp-meta-head">
            <span className="pdp-cat-badge">{categoryLabel}</span>
            {showHeroStockBadge && (
              <span
                className={`pdp-stat stock ${allOptionsOutOfStock ? "out" : "low"}`}
                data-testid="pdp-stock-badge"
              >
                <i className="pdp-stock-dot" aria-hidden="true" />
                {allOptionsOutOfStock
                  ? "Out of Stock"
                  : `${totalAvailableStock.toLocaleString("en-US")} left`}
              </span>
            )}
          </div>

          <h1 className="pdp-title">{displayTitle}</h1>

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
              <strong className="pdp-spec-val">
                {selectedOption?.delivery || details.deliveryTypeLabel}
              </strong>
            </div>
            <div className="pdp-spec-cell">
              <span className="pdp-spec-label">
                <Globe size={12} strokeWidth={2.2} aria-hidden="true" />
                Region
              </span>
              <strong className="pdp-spec-val">
                {selectedOption?.region || details.region}
              </strong>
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
              {selectedOption && (
                <span className="pdp-selected-pill">{selectedOption.label}</span>
              )}
            </div>
            <button type="button" className="pdp-wallet-chip" onClick={onOpenWallet}>
              <span>Wallet</span>
              <b>{formatEtb(walletBalance)}</b>
            </button>
          </div>
        </section>

        {/* 3. Option Selector & Smart Requirement Input */}
        <form className="pdp-card" onSubmit={handleCheckout} id="pdp-buy-form">
          {allOptionsOutOfStock && (
            <p className="note warn">
              <strong>Out of Stock.</strong> All options for this service are currently unavailable — check back soon.
            </p>
          )}

          <div className="pdp-section-head">
            <h2>Select option</h2>
            <span className="pdp-section-meta">
              {orderedOptions.length} {orderedOptions.length === 1 ? "option" : "options"}
            </span>
          </div>

          <div className="pdp-opt-sections" role="radiogroup" aria-label="Options">
            {optionSections.map((section) => (
              <div key={section.key} className="pdp-opt-group">
                {section.title && (
                  <div
                    className="pdp-opt-group-head"
                    data-testid={`pdp-opt-group-${section.key}`}
                  >
                    {section.title}
                  </div>
                )}
                <div className="packages">
                  {section.options.map((opt) => {
                    const on = !opt.outOfStock && opt.optionKey === selectedOption?.optionKey;
                    const showOptLowStock = !opt.outOfStock && opt.stock > 0 && opt.stock <= 10;
                    const subText =
                      opt.metaLabel || [opt.delivery, opt.region].filter(Boolean).join(" · ");
                    return (
                      <button
                        key={opt.optionKey}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        data-selected={on ? "true" : "false"}
                        disabled={opt.outOfStock}
                        className={`package ${on ? "on" : ""} ${opt.outOfStock ? "is-oos" : ""}`}
                        onClick={() => {
                          if (opt.outOfStock) return;
                          setSelectedOptKey(opt.optionKey);
                          setLocalError("");
                        }}
                        data-testid={`pdp-opt-${opt.packageId}`}
                      >
                        <span className="radio" aria-hidden="true" />
                        <span className="package-main">
                          <span className="package-name">{opt.primary || opt.label}</span>
                          {(subText || opt.outOfStock || showOptLowStock) && (
                            <span className="pdp-pkg-meta-row">
                              {subText && <span className="package-sub">{subText}</span>}
                              {opt.outOfStock ? (
                                <span className="pdp-pkg-badge oos">Out of Stock</span>
                              ) : showOptLowStock ? (
                                <span
                                  className="pdp-pkg-stock low"
                                  data-testid={`pdp-pkg-stock-${opt.packageId}`}
                                >
                                  {opt.stock.toLocaleString("en-US")} left
                                </span>
                              ) : null}
                            </span>
                          )}
                        </span>
                        <span className="package-price">{formatEtb(opt.priceEtb)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {isSdkRedeemProduct ? (
            <div className="pdp-sdk-callout" data-testid="pdp-sdk-callout">
              <div className="pdp-sdk-callout-head">
                <KeyRound size={15} aria-hidden="true" />
                <strong>Redeem via /redeem after checkout</strong>
              </div>
              <p>
                No password or 2FA code needed here. Delivered to your <strong>Orders</strong> tab after quick admin approval (usually 5–15 mins).
              </p>
            </div>
          ) : !needsId ? (
            <div className="pdp-code-note" data-testid="pdp-code-note">
              <Info size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Delivered to your Orders tab after quick admin approval (usually 5–15 mins).</span>
            </div>
          ) : (
            <div
              ref={idFieldRef}
              className={`field pdp-id-field ${idPulse ? "pdp-id-focus" : ""}`}
            >
              <label className="label" htmlFor="pdp-target-account">
                {activeProduct?.inputLabel ||
                  (activeProduct?.inputType === "email" ? "Account Email" : "Player ID (UID)")}
              </label>
              <div className="id-row">
                <input
                  ref={idInputRef}
                  id="pdp-target-account"
                  type={activeProduct?.inputType === "email" ? "email" : "text"}
                  className="input"
                  disabled={outOfStock}
                  placeholder={
                    activeProduct?.inputPlaceholder ||
                    (activeProduct?.inputType === "email" ? "you@example.com" : "e.g. 5123456789")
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
                <FormattedDescription text={details.overview} productName={activeProduct?.name} />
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
