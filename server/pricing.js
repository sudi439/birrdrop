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
 * Single Source of Truth for customer-facing ETB selling price resolution.
 * Shared across storefront GET /api/products, PDP rendering, and PDF price-list export.
 * Never reads raw supplier wholesale/cost fields.
 */
export function resolveCustomerSellingPrice(product, pkg = null) {
  const pkgSale = parsePositiveEtb(pkg?.salePriceEtb ?? pkg?.salePrice);
  const pkgBase = parsePositiveEtb(pkg?.priceEtb);
  const pkgCompare = parsePositiveEtb(pkg?.compareAtPriceEtb ?? pkg?.compareAtPrice);

  const prodSale = parsePositiveEtb(product?.salePriceEtb ?? product?.salePrice);
  const prodBase = parsePositiveEtb(product?.priceEtb);
  const prodCompare = parsePositiveEtb(product?.compareAtPriceEtb ?? product?.compareAtPrice);

  const baseEtb = pkgBase ?? prodBase ?? 0;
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
    formattedPriceEtb: formatCustomerEtb(priceEtb)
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
