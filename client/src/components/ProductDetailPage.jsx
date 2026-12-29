import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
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
import {
  buildCanonicalTargetAccount,
  buildUidCompositeKey,
  getGameUidConfig,
  sanitizeZoneId,
  validateUidInputs
} from "../utils/gameUidConfig.js";
import { getProductDetails, parseDescriptionBlocks } from "../utils/productDetails.js";
import { formatEtb } from "../utils/telegram.js";
import { resolveCustomerSellingPrice } from "../utils/pricing.js";
import BrandWordmark from "./BrandWordmark.jsx";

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

export default function ProductDetailPage({
  product,
  group = null,
  initialPackageId = null,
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
    const basePackages = Array.isArray(baseProduct?.packages) ? baseProduct.packages : [];
    return [...basePackages]
      .filter((k) => k && k.active !== false)
      .map((pkg) => {
        const oos = isPackageOutOfStock(pkg, pOos, pStock);
        const formatted = formatGroupedOptionLabel(baseProduct, pkg, groupInfo.title);
        const resolvedPrice = resolveCustomerSellingPrice(baseProduct, pkg);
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
          priceEtb: resolvedPrice.priceEtb,
          compareAtPriceEtb: resolvedPrice.compareAtPriceEtb,
          isOnSale: resolvedPrice.isOnSale,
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
  const [zoneId, setZoneId] = useState("");
  const [server, setServer] = useState("Europe");
  const [dynamicFields, setDynamicFields] = useState({});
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
  const buyInFlightRef = useRef(false);

  const [openSections, setOpenSections] = useState({
    howItWorks: true,
    about: true,
    notes: false
  });
  const [notifOpen, setNotifOpen] = useState(false);

  const selectedOption =
    orderedOptions.find((o) => o.optionKey === selectedOptKey) || orderedOptions[0] || null;
  const activeProduct = selectedOption?.sourceProduct || baseProduct;
  const activePackages = Array.isArray(activeProduct?.packages) ? activeProduct.packages : [];
  const selectedPkg = selectedOption?.sourcePkg || activePackages[0] || null;

  const allOptionsOutOfStock = orderedOptions.every((o) => o.outOfStock);
  const totalAvailableStock = group
    ? Number(group.totalStock || 0)
    : Math.max(
        0,
        Math.floor(Number(activeProduct?.availableStock ?? activeProduct?.stock ?? 0) || 0)
      );
  const showHeroStockBadge =
    allOptionsOutOfStock || (totalAvailableStock > 0 && totalAvailableStock <= 10);
  const outOfStock = !selectedOption || Boolean(selectedOption.outOfStock);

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
  const uidConfig = useMemo(() => getGameUidConfig(activeProduct), [activeProduct]);

  const groupIdentityKey = group?.groupKey || baseProduct?.id || "";

  const bulkEpinFields = useMemo(() => {
    const isBulkEpinItem = Boolean(
      activeProduct?.supplier === "bulkepin" ||
        activeProduct?.fulfillmentType === "auto_bulkepin" ||
        selectedPkg?.supplier === "bulkepin" ||
        selectedPkg?.bulkepinOfferId
    );
    if (!isBulkEpinItem) return [];
    const raw =
      Array.isArray(selectedPkg?.requiredFields) && selectedPkg.requiredFields.length > 0
        ? selectedPkg.requiredFields
        : Array.isArray(activeProduct?.requiredFields)
        ? activeProduct.requiredFields
        : [];
    return raw.filter((f) => f && typeof f === "object" && String(f.key || "").trim());
  }, [activeProduct, selectedPkg]);

  const hasBulkEpinDynamicFields = bulkEpinFields.length > 0;
  const isBulkEpinTopupLookup = useMemo(() => {
    if (!hasBulkEpinDynamicFields) return false;
    const beKind = String(activeProduct?.bulkepinKind || "").toLowerCase();
    if (beKind && beKind !== "topups") return false;
    return bulkEpinFields.some((f) =>
      /^(?:player_id|user_id|uid|account_id|character_id|game_id|id)$/i.test(String(f.key || ""))
    );
  }, [hasBulkEpinDynamicFields, activeProduct?.bulkepinKind, bulkEpinFields]);

  const bulkEpinLookupKeys = useMemo(() => {
    if (!isBulkEpinTopupLookup) return null;
    const primary =
      bulkEpinFields.find((f) =>
        /^(?:player_id|user_id|uid|account_id|character_id|game_id|id)$/i.test(String(f.key || ""))
      ) || bulkEpinFields[0];
    const zone = bulkEpinFields.find((f) => /^(?:zone_id|server_id)$/i.test(String(f.key || "")));
    const srv = bulkEpinFields.find((f) => /^server$/i.test(String(f.key || "")));
    return {
      primaryKey: primary?.key || "",
      zoneKey: zone?.key || "",
      zoneRequired: Boolean(zone && zone.required !== false),
      serverKey: srv?.key || "",
      serverRequired: Boolean(srv && srv.required !== false)
    };
  }, [isBulkEpinTopupLookup, bulkEpinFields]);

  const runBulkEpinLookup = useCallback(
    async (fieldsSnapshot = dynamicFields) => {
      if (!activeProduct?.id || !bulkEpinLookupKeys?.primaryKey) return null;
      const safeFields =
        fieldsSnapshot && typeof fieldsSnapshot === "object" && !Array.isArray(fieldsSnapshot)
          ? fieldsSnapshot
          : {};
      const uid = String(safeFields[bulkEpinLookupKeys.primaryKey] ?? "").trim();
      const zId = bulkEpinLookupKeys.zoneKey
        ? String(safeFields[bulkEpinLookupKeys.zoneKey] ?? "").trim()
        : "";
      const srv = bulkEpinLookupKeys.serverKey
        ? String(safeFields[bulkEpinLookupKeys.serverKey] ?? "").trim()
        : "";

      if (uid.length < 5) return null;
      if (bulkEpinLookupKeys.zoneRequired && !zId) return null;
      if (bulkEpinLookupKeys.serverRequired && !srv) return null;

      const compositeKey = `${activeProduct.id}::be::${uid}::${zId}::${srv}`;
      const seq = ++lookupSeqRef.current;
      setVerifying(true);
      setVerifyError("");
      setVerifiedAccount(null);

      try {
        const res = await lookupAccount(activeProduct.id, {
          accountId: zId ? `${uid} (${zId})` : uid,
          userId: uid,
          zoneId: zId || undefined,
          server: srv || undefined,
          fields: fieldsSnapshot
        });
        if (seq !== lookupSeqRef.current) return null;
        const acct = res?.account || {};
        const nick = res?.nickname || acct.nickname || null;
        const reg = res?.region || acct.region || null;
        const nextAccount = {
          ...acct,
          accountId: acct.accountId || uid,
          nickname: nick,
          region: reg,
          formatOnly: !nick || Boolean(acct.formatOnly),
          compositeKey
        };
        setVerifiedAccount(nextAccount);
        return nextAccount;
      } catch (err) {
        if (seq !== lookupSeqRef.current) return null;
        if (err?.status === 404 || /not\s+found|invalid/i.test(String(err?.message || ""))) {
          setVerifyError(err.message || "Player not found. Double-check your ID.");
        } else {
          // Non-blocking fallback on timeout / transient lookup error
          setVerifyError("");
        }
        setVerifiedAccount(null);
        return null;
      } finally {
        if (seq === lookupSeqRef.current) setVerifying(false);
      }
    },
    [activeProduct?.id, bulkEpinLookupKeys, dynamicFields]
  );

  useEffect(() => {
    if (!isBulkEpinTopupLookup || !bulkEpinLookupKeys?.primaryKey || outOfStock) return;
    const uid = String(dynamicFields[bulkEpinLookupKeys.primaryKey] || "").trim();
    const zId = bulkEpinLookupKeys.zoneKey
      ? String(dynamicFields[bulkEpinLookupKeys.zoneKey] || "").trim()
      : "";
    const srv = bulkEpinLookupKeys.serverKey
      ? String(dynamicFields[bulkEpinLookupKeys.serverKey] || "").trim()
      : "";

    if (
      uid.length < 5 ||
      (bulkEpinLookupKeys.zoneRequired && !zId) ||
      (bulkEpinLookupKeys.serverRequired && !srv)
    ) {
      return;
    }

    const timer = setTimeout(() => {
      runBulkEpinLookup(dynamicFields);
    }, 550);
    return () => clearTimeout(timer);
  }, [isBulkEpinTopupLookup, bulkEpinLookupKeys, dynamicFields, outOfStock, runBulkEpinLookup]);

  useEffect(() => {
    setSelectedOptKey(pickInitialOptionKey(orderedOptions, initialPackageId, product?.id));
    setTargetAccount("");
    setZoneId("");
    setServer("Europe");
    setDynamicFields({});
    setBannerFailed(false);
    setImgFailed(false);
    setLocalError("");
    window.scrollTo({ top: 0 });
  }, [groupIdentityKey, initialPackageId]);

  useEffect(() => {
    if (!hasBulkEpinDynamicFields) return;
    setDynamicFields((prev) => {
      const next = { ...prev };
      for (const rf of bulkEpinFields) {
        if (rf.type === "select" && Array.isArray(rf.options) && rf.options.length > 0 && !next[rf.key]) {
          next[rf.key] = rf.options[0].value;
        }
      }
      return next;
    });
  }, [hasBulkEpinDynamicFields, bulkEpinFields]);

  // When switching between member SKUs inside a grouped card, clear stale verification
  useEffect(() => {
    lookupSeqRef.current++;
    setVerifying(false);
    setVerifiedAccount(null);
    setVerifyError("");
  }, [activeProduct?.id]);

  useEffect(() => {
    if (activeProduct?.id) {
      recordProductView(activeProduct.id).catch(() => { });
    }
  }, [activeProduct?.id]);

  const needsId =
    !isSdkRedeemProduct &&
    (hasBulkEpinDynamicFields ||
      Boolean(activeProduct?.requiresId ?? activeProduct?.inputType !== "none"));
  const requiresLiveLookup =
    !hasBulkEpinDynamicFields && needsId && uidConfig.supportsLiveLookup !== false;
  const dynamicFieldsCheck = useMemo(() => {
    if (!hasBulkEpinDynamicFields) return { ok: true, values: {} };
    const values = {};
    for (const rf of bulkEpinFields) {
      const val = String(dynamicFields[rf.key] ?? "").trim();
      if (rf.required !== false && !val) {
        return { ok: false, error: `${rf.label || rf.key} is required.`, values };
      }
      if (val) values[rf.key] = val;
    }
    return { ok: true, values };
  }, [hasBulkEpinDynamicFields, bulkEpinFields, dynamicFields]);
  const localIdCheck = useMemo(
    () =>
      hasBulkEpinDynamicFields
        ? dynamicFieldsCheck
        : needsId
        ? validateUidInputs(uidConfig, targetAccount, zoneId, server)
        : { ok: true },
    [hasBulkEpinDynamicFields, dynamicFieldsCheck, needsId, uidConfig, targetAccount, zoneId, server]
  );
  const priceEtb = selectedOption?.priceEtb || selectedPkg?.priceEtb || 0;
  const insufficient = selectedPkg ? walletBalance < priceEtb : false;
  const currentCompositeKey = buildUidCompositeKey(uidConfig, targetAccount, zoneId, server);
  const isVerified =
    isSdkRedeemProduct ||
    !needsId ||
    (hasBulkEpinDynamicFields && dynamicFieldsCheck.ok) ||
    (!requiresLiveLookup && localIdCheck.ok) ||
    Boolean(verifiedAccount && verifiedAccount.compositeKey === currentCompositeKey);
  const isDark = theme === "dark";
  const totalAlerts = activeOrdersCount + pendingDepositsCount;

  const invalidateVerification = useCallback(() => {
    lookupSeqRef.current++;
    setVerifying(false);
    setVerifiedAccount(null);
    setVerifyError("");
    setLocalError("");
  }, []);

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
    async (rawUid = targetAccount, rawZone = zoneId, rawSrv = server) => {
      const check = validateUidInputs(uidConfig, rawUid, rawZone, rawSrv);
      if (!check.ok) {
        setVerifiedAccount(null);
        setVerifyError(check.error);
        return null;
      }

      const canonicalAccountId = buildCanonicalTargetAccount(
        uidConfig,
        check.uid,
        check.zone,
        check.server
      );
      const compositeKey = buildUidCompositeKey(uidConfig, check.uid, check.zone, check.server);

      const seq = ++lookupSeqRef.current;
      setVerifying(true);
      setVerifyError("");
      setVerifiedAccount(null);

      try {
        const res = await lookupAccount(activeProduct.id, {
          accountId: canonicalAccountId,
          userId: check.uid,
          zoneId: check.zone || undefined,
          server: check.server || undefined,
          region: selectedOption?.region || activeProduct?.region || undefined
        });
        if (seq !== lookupSeqRef.current) return null;
        const nextAccount = { ...res.account, compositeKey };
        setVerifiedAccount(nextAccount);
        return nextAccount;
      } catch (err) {
        if (seq !== lookupSeqRef.current) return null;
        if (uidConfig.allowFormatFallback && !/not\s+found/i.test(String(err?.message || ""))) {
          const fallbackAccount = {
            accountId: canonicalAccountId,
            userId: check.uid,
            nickname: null,
            formatOnly: true,
            note: "ID format valid — double-check before buying",
            compositeKey
          };
          setVerifiedAccount(fallbackAccount);
          setVerifyError("");
          return fallbackAccount;
        }
        setVerifiedAccount(null);
        setVerifyError(err.message);
        return null;
      } finally {
        if (seq === lookupSeqRef.current) setVerifying(false);
      }
    },
    [
      activeProduct?.id,
      activeProduct?.region,
      selectedOption?.region,
      uidConfig,
      targetAccount,
      zoneId,
      server
    ]
  );

  // Explicit lookup only: never auto-verify while typing, pasting, or blurring.
  // Pressing Enter inside an ID input triggers Verify explicitly when format is valid.
  const handleIdKeyDown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!requiresLiveLookup || outOfStock || verifying) return;
    if (localIdCheck.ok) {
      runLookup(targetAccount, zoneId, server);
    } else if (localIdCheck.error) {
      setVerifyError(localIdCheck.error);
    }
  };

  const toggleSection = (key) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCheckout = async (e) => {
    if (e) e.preventDefault();
    if (submitting || buyInFlightRef.current) return;
    setLocalError("");

    if (!selectedPkg || !activeProduct || outOfStock) return;

    if (needsId) {
      if (hasBulkEpinDynamicFields) {
        if (!dynamicFieldsCheck.ok) {
          setLocalError(dynamicFieldsCheck.error || "Please complete all required fields.");
          focusPlayerIdField();
          return;
        }
      } else {
        const check = validateUidInputs(uidConfig, targetAccount, zoneId, server);
        if (!check.ok) {
          setLocalError(check.error);
          focusPlayerIdField();
          return;
        }
        if (requiresLiveLookup && !isVerified) {
          focusPlayerIdField();
          const verified = await runLookup(targetAccount, zoneId, server);
          if (!verified) return;
          return;
        }
      }
    }

    if (insufficient) {
      onOpenWallet();
      return;
    }

    if (hasBulkEpinDynamicFields) {
      const cleanFieldsObj = dynamicFieldsCheck.values || {};
      const summaryTarget = Object.values(cleanFieldsObj).join(" · ");
      buyInFlightRef.current = true;
      try {
        await onBuy({
          productId: activeProduct.id,
          packageId: selectedPkg.id,
          targetAccount: summaryTarget,
          fields: cleanFieldsObj,
          verifiedNickname:
            verifiedAccount && !verifiedAccount.formatOnly
              ? verifiedAccount.nickname || ""
              : ""
        });
      } catch (err) {
        setLocalError(err.message);
      } finally {
        buyInFlightRef.current = false;
      }
      return;
    }

    const cleanUid = localIdCheck.uid || targetAccount.trim();
    const cleanZone = uidConfig.mode === "uid_zone" ? sanitizeZoneId(zoneId) : "";
    const cleanServer = uidConfig.mode === "uid_server" ? String(server || "").trim() : "";
    const canonicalTarget = needsId
      ? buildCanonicalTargetAccount(uidConfig, cleanUid, cleanZone, cleanServer)
      : "";

    buyInFlightRef.current = true;
    try {
      await onBuy({
        productId: activeProduct.id,
        packageId: selectedPkg.id,
        targetAccount: canonicalTarget,
        userId: needsId ? cleanUid : "",
        zoneId: cleanZone || undefined,
        server: cleanServer || undefined,
        verifiedNickname: needsId ? verifiedAccount?.nickname || "" : ""
      });
    } catch (err) {
      setLocalError(err.message);
    } finally {
      buyInFlightRef.current = false;
    }
  };

  const shortInputLabel =
    (hasBulkEpinDynamicFields && bulkEpinFields[0]?.label) ||
    uidConfig.shortLabel ||
    "Player ID";

  const stickyBtnLabel = outOfStock
    ? "Out of Stock"
    : submitting
      ? "Placing order…"
      : requiresLiveLookup && verifying
        ? "Verifying…"
        : needsId && !isVerified
          ? requiresLiveLookup
            ? `Verify ${shortInputLabel} to buy`
            : `Enter ${shortInputLabel} to buy`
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
                      width={800}
                      height={450}
                      loading="eager"
                      fetchPriority="high"
                      decoding="async"
                      className={`pdp-image ${isCenteredLogo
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
          ) : hasBulkEpinDynamicFields ? (
            <div
              ref={idFieldRef}
              className={`field pdp-id-field ${idPulse ? "pdp-id-focus" : ""}`}
              data-testid="pdp-bulkepin-fields"
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              {bulkEpinFields.map((rf, idx) => {
                const inputId = `pdp-be-field-${rf.key}`;
                const val = dynamicFields[rf.key] ?? "";
                const isPrimaryLookupInput =
                  isBulkEpinTopupLookup && bulkEpinLookupKeys?.primaryKey === rf.key;
                return (
                  <div key={rf.key} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <label className="label" htmlFor={inputId}>
                      {rf.label || rf.key}
                      {rf.required !== false ? " *" : ""}
                    </label>
                    {rf.type === "select" && Array.isArray(rf.options) && rf.options.length > 0 ? (
                      <select
                        id={inputId}
                        className="input uid-select"
                        disabled={outOfStock}
                        required={rf.required !== false}
                        value={val}
                        onChange={(e) => {
                          setDynamicFields((prev) => ({ ...prev, [rf.key]: e.target.value }));
                          invalidateVerification();
                        }}
                        data-testid={`pdp-field-${rf.key}`}
                      >
                        {rf.options.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : isPrimaryLookupInput ? (
                      <div className="id-row">
                        <input
                          ref={idx === 0 ? idInputRef : undefined}
                          id={inputId}
                          type={rf.type === "email" ? "email" : "text"}
                          inputMode={rf.type === "number" || rf.type === "numeric" ? "numeric" : "text"}
                          className="input"
                          disabled={outOfStock}
                          required={rf.required !== false}
                          placeholder={rf.placeholder || `Enter ${rf.label || rf.key}`}
                          value={val}
                          onChange={(e) => {
                            setDynamicFields((prev) => ({ ...prev, [rf.key]: e.target.value }));
                            invalidateVerification();
                          }}
                          data-testid={`pdp-field-${rf.key}`}
                        />
                        <button
                          type="button"
                          className={`btn-small pdp-verify-btn ${!verifying && verifiedAccount && !verifiedAccount.formatOnly ? "is-verified" : ""}`}
                          disabled={outOfStock || verifying || String(val).trim().length < 5}
                          aria-busy={verifying ? "true" : undefined}
                          onClick={() => runBulkEpinLookup(dynamicFields)}
                          data-testid="pdp-be-verify-btn"
                        >
                          {verifying ? (
                            <>
                              <Loader2 size={12} className="spin" aria-hidden="true" />
                              <span>Checking UID…</span>
                            </>
                          ) : verifiedAccount && !verifiedAccount.formatOnly ? (
                            <>
                              <Check size={12} aria-hidden="true" />
                              <span>Verified</span>
                            </>
                          ) : (
                            "Verify"
                          )}
                        </button>
                      </div>
                    ) : (
                      <input
                        ref={idx === 0 ? idInputRef : undefined}
                        id={inputId}
                        type={rf.type === "email" ? "email" : "text"}
                        inputMode={rf.type === "number" || rf.type === "numeric" ? "numeric" : "text"}
                        className="input"
                        disabled={outOfStock}
                        required={rf.required !== false}
                        placeholder={rf.placeholder || `Enter ${rf.label || rf.key}`}
                        value={val}
                        onChange={(e) => {
                          setDynamicFields((prev) => ({ ...prev, [rf.key]: e.target.value }));
                          invalidateVerification();
                        }}
                        data-testid={`pdp-field-${rf.key}`}
                      />
                    )}
                  </div>
                );
              })}

              {isBulkEpinTopupLookup && verifying && (
                <div className="verify-status loading" role="status">
                  <Loader2 size={14} className="spin" />
                  <span>Verifying player ID…</span>
                </div>
              )}

              {isBulkEpinTopupLookup && !verifying && verifiedAccount && !verifiedAccount.formatOnly && verifiedAccount.nickname && (
                <div className="verify-box" role="status" data-testid="verified-account">
                  <span className="verify-check" aria-hidden="true">
                    <Check size={13} />
                  </span>
                  <div className="verify-info">
                    <strong className="verify-nick">
                      Verified: {verifiedAccount.nickname}
                    </strong>
                    <span className="verify-sub">
                      {verifiedAccount.accountId}
                      {verifiedAccount.region ? ` · ${verifiedAccount.region}` : ""}
                    </span>
                  </div>
                </div>
              )}

              {isBulkEpinTopupLookup && !verifying && verifyError && (
                <p className="note warn verify-err" data-testid="pdp-verify-error">
                  {verifyError}
                </p>
              )}
            </div>
          ) : (
            <div
              ref={idFieldRef}
              className={`field pdp-id-field ${idPulse ? "pdp-id-focus" : ""}`}
              data-testid="pdp-uid-section"
            >
              {uidConfig.mode === "uid_zone" ? (
                <>
                  <div className="uid-split-labels">
                    <label className="label" htmlFor="pdp-target-account">
                      {uidConfig.primaryLabel}
                    </label>
                    <label className="label" htmlFor="pdp-zone-id">
                      {uidConfig.zoneLabel}
                    </label>
                  </div>
                  <div className="uid-split-row uid-split-zone">
                    <input
                      ref={idInputRef}
                      id="pdp-target-account"
                      type="text"
                      inputMode="numeric"
                      className="input"
                      disabled={outOfStock}
                      placeholder={uidConfig.primaryPlaceholder}
                      value={targetAccount}
                      onChange={(e) => {
                        setTargetAccount(e.target.value);
                        invalidateVerification();
                      }}
                      onKeyDown={handleIdKeyDown}
                      data-testid="pdp-uid-input"
                    />
                    <input
                      id="pdp-zone-id"
                      type="text"
                      inputMode="numeric"
                      className="input"
                      disabled={outOfStock}
                      placeholder={uidConfig.zonePlaceholder}
                      value={zoneId}
                      onChange={(e) => {
                        setZoneId(sanitizeZoneId(e.target.value));
                        invalidateVerification();
                      }}
                      onKeyDown={handleIdKeyDown}
                      data-testid="pdp-zone-input"
                    />
                    <button
                      type="button"
                      className={`btn-small pdp-verify-btn ${!verifying && verifiedAccount && !verifiedAccount.formatOnly ? "is-verified" : ""}`}
                      disabled={outOfStock || verifying || !localIdCheck.ok}
                      aria-busy={verifying ? "true" : undefined}
                      onClick={() => runLookup(targetAccount, zoneId, server)}
                      data-testid="pdp-verify-btn"
                    >
                      {verifying ? (
                        <>
                          <Loader2 size={12} className="spin" aria-hidden="true" />
                          <span>Checking UID…</span>
                        </>
                      ) : verifiedAccount && !verifiedAccount.formatOnly ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          <span>Verified</span>
                        </>
                      ) : (
                        "Verify"
                      )}
                    </button>
                  </div>
                </>
              ) : uidConfig.mode === "uid_server" ? (
                <>
                  <div className="uid-split-labels uid-split-labels-server">
                    <label className="label" htmlFor="pdp-target-account">
                      {uidConfig.primaryLabel}
                    </label>
                    <label className="label" htmlFor="pdp-server-select">
                      {uidConfig.serverLabel}
                    </label>
                  </div>
                  <div className="uid-split-row uid-split-server">
                    <input
                      ref={idInputRef}
                      id="pdp-target-account"
                      type="text"
                      inputMode="numeric"
                      className="input"
                      disabled={outOfStock}
                      placeholder={uidConfig.primaryPlaceholder}
                      value={targetAccount}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setTargetAccount(nextVal);
                        if (uidConfig.autoDetectServer) {
                          const detected = uidConfig.autoDetectServer(nextVal);
                          if (detected) setServer(detected);
                        }
                        invalidateVerification();
                      }}
                      onKeyDown={handleIdKeyDown}
                      data-testid="pdp-uid-input"
                    />
                    <select
                      id="pdp-server-select"
                      className="input uid-select"
                      disabled={outOfStock}
                      value={server}
                      onChange={(e) => {
                        setServer(e.target.value);
                        invalidateVerification();
                      }}
                      data-testid="pdp-server-select"
                    >
                      {(uidConfig.servers || []).map((srv) => (
                        <option key={srv} value={srv}>
                          {srv}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`btn-small pdp-verify-btn ${!verifying && verifiedAccount && !verifiedAccount.formatOnly ? "is-verified" : ""}`}
                      disabled={outOfStock || verifying || !localIdCheck.ok}
                      aria-busy={verifying ? "true" : undefined}
                      onClick={() => runLookup(targetAccount, zoneId, server)}
                      data-testid="pdp-verify-btn"
                    >
                      {verifying ? (
                        <>
                          <Loader2 size={12} className="spin" aria-hidden="true" />
                          <span>Checking UID…</span>
                        </>
                      ) : verifiedAccount && !verifiedAccount.formatOnly ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          <span>Verified</span>
                        </>
                      ) : (
                        "Verify"
                      )}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <label className="label" htmlFor="pdp-target-account">
                    {uidConfig.primaryLabel}
                  </label>
                  <div className="id-row">
                    <input
                      ref={idInputRef}
                      id="pdp-target-account"
                      type={uidConfig.mode === "email" ? "email" : "text"}
                      inputMode={uidConfig.numericOnly ? "numeric" : "text"}
                      className="input"
                      disabled={outOfStock}
                      placeholder={uidConfig.primaryPlaceholder}
                      value={targetAccount}
                      onChange={(e) => {
                        setTargetAccount(e.target.value);
                        invalidateVerification();
                      }}
                      onKeyDown={handleIdKeyDown}
                      data-testid="pdp-uid-input"
                    />
                    {requiresLiveLookup && (
                      <button
                        type="button"
                        className={`btn-small pdp-verify-btn ${!verifying && verifiedAccount && !verifiedAccount.formatOnly ? "is-verified" : ""}`}
                        disabled={outOfStock || verifying || !localIdCheck.ok}
                        aria-busy={verifying ? "true" : undefined}
                        onClick={() => runLookup(targetAccount, zoneId, server)}
                        data-testid="pdp-verify-btn"
                      >
                        {verifying ? (
                          <>
                            <Loader2 size={12} className="spin" aria-hidden="true" />
                            <span>Checking UID…</span>
                          </>
                        ) : verifiedAccount && !verifiedAccount.formatOnly ? (
                          <>
                            <Check size={12} aria-hidden="true" />
                            <span>Verified</span>
                          </>
                        ) : (
                          "Verify"
                        )}
                      </button>
                    )}
                  </div>
                </>
              )}

              <p className="pdp-input-hint" data-testid="pdp-input-hint">
                {uidConfig.helperText || details.inputHint}
              </p>

              {!requiresLiveLookup && localIdCheck.ok && targetAccount.trim() && (
                <div className="verify-box format-only" role="status" data-testid="verified-account">
                  <span className="verify-check" aria-hidden="true">
                    <Check size={13} />
                  </span>
                  <div className="verify-info">
                    <strong className="verify-nick">
                      {shortInputLabel} ready — double-check before buying
                    </strong>
                    <span className="verify-sub">{localIdCheck.uid || targetAccount.trim()}</span>
                  </div>
                </div>
              )}

              {verifying && (
                <div className="verify-status loading" role="status">
                  <Loader2 size={14} className="spin" />
                  <span>Verifying account…</span>
                </div>
              )}

              {!verifying && verifiedAccount && (
                <div
                  className={`verify-box ${verifiedAccount.formatOnly ? "format-only" : ""}`}
                  role="status"
                  data-testid="verified-account"
                >
                  <span className="verify-check" aria-hidden="true">
                    <Check size={13} />
                  </span>
                  <div className="verify-info">
                    {!verifiedAccount.formatOnly && verifiedAccount.nickname ? (
                      <>
                        <strong className="verify-nick">
                          Verified: {verifiedAccount.nickname}
                        </strong>
                        <span className="verify-sub">
                          {verifiedAccount.accountId}
                          {verifiedAccount.region ? ` · ${verifiedAccount.region}` : ""}
                        </span>
                      </>
                    ) : (
                      <>
                        <strong className="verify-nick">
                          {verifiedAccount.note || "ID format valid — double-check before buying"}
                        </strong>
                        <span className="verify-sub">
                          {verifiedAccount.accountId}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {!verifying && verifyError && (
                <p className="note warn verify-err" data-testid="pdp-verify-error">
                  {verifyError}
                </p>
              )}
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

          {/* Desktop-only inline Buy Now footer inside right sticky column (hidden < 1024px) */}
          <div className="pdp-desktop-cta" role="region" aria-label="Desktop purchase summary">
            <div className="pdp-sticky-price">
              <span>Total</span>
              <strong>{formatEtb(priceEtb)}</strong>
            </div>
            <button
              type="submit"
              className={`pdp-sticky-btn ${outOfStock ? "out out-red" : ""}`}
              disabled={stickyDisabled}
              aria-busy={submitting || (needsId && verifying) ? "true" : undefined}
            >
              {(submitting || (requiresLiveLookup && verifying)) && (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              )}
              <span>{stickyBtnLabel}</span>
            </button>
          </div>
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
          aria-busy={submitting || (needsId && verifying) ? "true" : undefined}
          onClick={handleCheckout}
          data-testid="pdp-buy-btn"
        >
          {(submitting || (requiresLiveLookup && verifying)) && (
            <Loader2 size={14} className="spin" aria-hidden="true" />
          )}
          <span>{stickyBtnLabel}</span>
        </button>
      </div>
    </div>
  );
}
