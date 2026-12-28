/**
 * Round an ETB price UP to a clean, customer-friendly integer tier so BirrDrop
 * never loses margin on exchange-rate fluctuations:
 *   - Under 500 ETB:       round up to nearest 10 ETB  (e.g., 181 -> 190, 342 -> 350)
 *   - 500 to 2,999 ETB:    round up to nearest 50 ETB  (e.g., 612 -> 650, 1230 -> 1250)
 *   - 3,000 ETB and above: round up to nearest 100 ETB (e.g., 4520 -> 4600, 7840 -> 7900)
 */
export function roundToNiceEtb(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // Eliminate binary floating-point noise (e.g., 1.1 * 200 = 220.00000000000003)
  const clean = Math.round(n * 1e6) / 1e6;
  if (clean < 500) {
    return Math.ceil(clean / 10) * 10;
  }
  if (clean < 3000) {
    return Math.ceil(clean / 50) * 50;
  }
  return Math.ceil(clean / 100) * 100;
}

/**
 * Convert a wholesale USD price to a clean rounded ETB retail price using the
 * configured exchange rate (default 200 ETB/USD) and markup (percent or flat ETB).
 */
export function calculateNiceEtbPrice(
  usdPrice,
  { rate = 200, markupMode = "percent", markupValue = 25 } = {}
) {
  const usd = Number(usdPrice);
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  const effectiveRate = Number(rate) > 0 ? Number(rate) : 200;
  const effectiveMarkup =
    Number.isFinite(Number(markupValue)) && Number(markupValue) >= 0 ? Number(markupValue) : 0;
  const rawEtb =
    markupMode === "flat"
      ? usd * effectiveRate + effectiveMarkup
      : usd * effectiveRate * (1 + effectiveMarkup / 100);
  return roundToNiceEtb(rawEtb);
}

function parsePositiveEtb(val) {
  if (val === null || val === undefined || val === "" || typeof val === "boolean") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

/**
 * Resolve the active supplier exchange rate & markup config for a supplier-linked product.
 * Returns null for manual / non-supplier products.
 */
export function getSupplierPricingConfig(product, db = null) {
  if (!product || !db) return null;
  const isBulkEpin =
    product.supplier === "bulkepin" ||
    product.fulfillmentType === "auto_bulkepin" ||
    Boolean(String(product.bulkepinProductKey || product.bulkepinCategoryId || "").trim());
  const isCheapTools =
    !isBulkEpin &&
    (product.fulfillmentType === "auto_cheaptools" || Number(product.cheaptoolsVariantId) > 0);
  const isFazerCards =
    !isBulkEpin &&
    !isCheapTools &&
    (product.fulfillmentType === "auto_fazercards" ||
      Boolean(String(product.fazercardsCategoryId || "").trim()));

  if (!isBulkEpin && !isCheapTools && !isFazerCards) return null;

  const raw = isBulkEpin
    ? db.bulkepinConfig || db.fazercardsConfig || db.cheaptoolsConfig || {}
    : isCheapTools
    ? db.cheaptoolsConfig || db.fazercardsConfig || {}
    : db.fazercardsConfig || db.cheaptoolsConfig || {};
  const fallback = isCheapTools ? db.fazercardsConfig || {} : db.cheaptoolsConfig || db.fazercardsConfig || {};

  const rateNum = Number(raw.exchangeRateEtb ?? raw.rate ?? fallback.exchangeRateEtb ?? 200);
  const rate = Number.isFinite(rateNum) && rateNum > 0 && rateNum <= 10000 ? rateNum : 200;
  const markupMode =
    raw.markupMode === "flat"
      ? "flat"
      : raw.markupMode === undefined && fallback.markupMode === "flat"
      ? "flat"
      : "percent";
  const rawMarkup =
    raw.markupValue ?? raw.marginPct ?? raw.profitMarginPct ?? fallback.markupValue ?? fallback.profitMarginPct ?? 25;
  const markupValue = Number.isFinite(Number(rawMarkup)) && Number(rawMarkup) >= 0 ? Number(rawMarkup) : 25;

  return { rate, markupMode, markupValue };
}

/**
 * Dynamically compute the live ETB selling price for an unlocked supplier-linked product/package
 * from its synced `baseCostUsd` / `wholesaleUsd`, active exchange rate, and configured markup.
 * Returns null when the item is manual, has `manualPriceLock: true`, or has no positive USD cost.
 */
export function resolveDynamicSupplierEtbPrice(product, pkg = null, db = null) {
  if (!product || !db) return null;
  if (product.manualPriceLock === true || pkg?.manualPriceLock === true) return null;
  const cfg = getSupplierPricingConfig(product, db);
  if (!cfg) return null;

  const usdRaw =
    pkg?.baseCostUsd ??
    pkg?.wholesaleUsd ??
    (pkg ? null : product.baseCostUsd ?? product.wholesaleUsd) ??
    product.baseCostUsd ??
    product.wholesaleUsd;
  const usd = Number(usdRaw);
  if (!Number.isFinite(usd) || usd <= 0) return null;

  const dynamicEtb = calculateNiceEtbPrice(usd, cfg);
  return dynamicEtb > 0 ? dynamicEtb : null;
}

/**
 * Single Source of Truth for customer-facing ETB selling price resolution.
 * Shared across storefront GET /api/products, PDP rendering, checkout, and PDF price-list export.
 * When `db` is provided, unlocked supplier items dynamically compute ETB from `baseCostUsd` + active rate/markup.
 */
export function resolveCustomerSellingPrice(product, pkg = null, db = null) {
  const dynamicEtb = db ? resolveDynamicSupplierEtbPrice(product, pkg, db) : null;
  const pkgSale = parsePositiveEtb(pkg?.salePriceEtb ?? pkg?.salePrice);
  const pkgBase = parsePositiveEtb(pkg?.priceEtb);
  const pkgCompare = parsePositiveEtb(pkg?.compareAtPriceEtb ?? pkg?.compareAtPrice);

  const prodSale = parsePositiveEtb(product?.salePriceEtb ?? product?.salePrice);
  const prodBase = parsePositiveEtb(product?.priceEtb);
  const prodCompare = parsePositiveEtb(product?.compareAtPriceEtb ?? product?.compareAtPrice);

  const baseEtb = dynamicEtb ?? pkgBase ?? prodBase ?? 0;
  const explicitSale = pkg ? pkgSale : prodSale;
  const explicitCompare = pkg ? pkgCompare : prodCompare;

  let priceEtb = baseEtb;
  let compareAtPriceEtb = null;

  if (explicitSale !== null && (baseEtb <= 0 || explicitSale < baseEtb)) {
    priceEtb = explicitSale;
    compareAtPriceEtb = explicitCompare && explicitCompare > priceEtb ? explicitCompare : baseEtb > priceEtb ? baseEtb : null;
  } else if (explicitCompare !== null && explicitCompare > priceEtb && priceEtb > 0) {
    compareAtPriceEtb = explicitCompare;
  }

  return {
    priceEtb,
    compareAtPriceEtb,
    isOnSale: Boolean(compareAtPriceEtb && compareAtPriceEtb > priceEtb),
    isDynamicSupplierPrice: dynamicEtb !== null && !explicitSale,
    formattedPriceEtb: formatCustomerEtb(priceEtb)
  };
}

/**
 * Non-mutating helper that decorates a product and its packages with live dynamically computed
 * ETB prices for unlocked supplier items so Admin, Storefront, and PDF stay 100% consistent.
 */
export function applyDynamicSupplierPricing(product, db = null) {
  if (!product || typeof product !== "object" || !db) return product;
  const packages = Array.isArray(product.packages)
    ? product.packages.map((pkg) => {
        if (!pkg || typeof pkg !== "object") return pkg;
        const resolved = resolveCustomerSellingPrice(product, pkg, db);
        return {
          ...pkg,
          priceEtb: resolved.priceEtb,
          ...(resolved.compareAtPriceEtb ? { compareAtPriceEtb: resolved.compareAtPriceEtb } : {})
        };
      })
    : product.packages;

  const firstPkg = Array.isArray(packages) && packages.length > 0 ? packages[0] : null;
  const prodResolved = resolveCustomerSellingPrice(product, firstPkg, db);
  return {
    ...product,
    ...(product.priceEtb !== undefined || firstPkg ? { priceEtb: prodResolved.priceEtb } : {}),
    ...(prodResolved.compareAtPriceEtb ? { compareAtPriceEtb: prodResolved.compareAtPriceEtb } : {}),
    packages
  };
}

/**
 * Plain ASCII customer ETB formatter shared between storefront product page and PDF export.
 */
export function formatCustomerEtb(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return "0 ETB";
  const rounded = Math.round(n * 100) / 100;
  return `${rounded.toLocaleString("en-US")} ETB`;
}
