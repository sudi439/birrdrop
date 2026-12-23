function parsePositiveEtb(val) {
  if (val === null || val === undefined || val === "" || typeof val === "boolean") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

/**
 * Plain ASCII ETB money formatter shared across storefront product pages and PDF price-list export.
 */
export function formatCustomerEtb(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return "0 ETB";
  const rounded = Math.round(n * 100) / 100;
  return `${rounded.toLocaleString("en-US")} ETB`;
}

/**
 * Single Source of Truth for customer-facing ETB selling price resolution.
 * Mirrors server/pricing.js exactly — never reads raw supplier wholesale/cost fields.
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
    compareAtPriceEtb =
      explicitCompare && explicitCompare > priceEtb
        ? explicitCompare
        : baseEtb > priceEtb
        ? baseEtb
        : null;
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
