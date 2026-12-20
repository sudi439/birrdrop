export const DEFAULT_GEMINI_CDK_REDEEM_URL = "https://redeem.serviceactivation.id/";

const IGNORED_EXTENSIONS_RE = /\.(?:png|jpe?g|webp|svg|gif|ico|bmp|avif|tiff?|mp4|webm|mp3|wav|woff2?)$/i;

const IGNORED_HOSTS = new Set([
  "birrdrop.vercel.app",
  "birrdrop.com",
  "www.birrdrop.com",
  "birrdrop.app",
  "www.birrdrop.app",
  "localhost",
  "127.0.0.1",
  "cheaptools.shop",
  "www.cheaptools.shop",
  "fazercards.com",
  "www.fazercards.com",
  "reseller.fazercards.com",
  "t.me",
  "telegram.me",
  "telegram.org"
]);

const SUPPLIER_URL_KEYS_EXPLICIT = [
  "redeem_url",
  "redeemUrl",
  "redemption_url",
  "redemptionUrl",
  "activation_url",
  "activationUrl",
  "portal_url",
  "portalUrl",
  "claim_url",
  "claimUrl"
];

const SUPPLIER_URL_KEYS_GENERIC = ["url", "link", "website"];

const NON_REDEEM_PATH_RE = /\/(?:docs?|documentation|help|faq|support|privacy|terms|tos|status|blog)(?:\/|$)/i;
const REDEEM_PATH_HINT_RE = /(?:redeem|activate|activation|portal|claim|topup|voucher|code|gift)/i;

/**
 * Strip common trailing punctuation from a URL extracted out of free text.
 */
function stripTrailingUrlPunctuation(raw) {
  let s = String(raw || "").trim();
  while (s.length > 8 && /[.,;:!?'"`>\]}]+$/.test(s)) {
    s = s.replace(/[.,;:!?'"`>\]}]+$/, "");
  }
  // Trim unmatched closing parentheses like "(https://example.com)"
  while (s.endsWith(")")) {
    const opens = (s.match(/\(/g) || []).length;
    const closes = (s.match(/\)/g) || []).length;
    if (closes > opens) {
      s = s.slice(0, -1);
    } else {
      break;
    }
  }
  return s;
}

/**
 * Validate an explicit Admin-provided redeemUrl (strict https://).
 */
export function validateSafeRedeemUrl(rawVal) {
  if (rawVal === undefined) return { unchanged: true };
  const raw = rawVal === null ? "" : String(rawVal).trim();
  if (!raw) return { value: null };
  if (raw.length > 500) {
    return { error: "Redemption Website URL is too long (max 500 characters)." };
  }
  if (!/^https:\/\//i.test(raw)) {
    return { error: "Redemption Website URL must start with https://" };
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || !parsed.hostname) {
      return { error: "Enter a valid https:// Redemption Website URL." };
    }
    return { value: parsed.href };
  } catch {
    return { error: "Enter a valid https:// Redemption Website URL." };
  }
}

/**
 * Check if a candidate https:// URL is a valid external redemption website URL
 * (ignores non-https, image/asset files, BirrDrop's own domains, supplier catalog hosts, and Telegram links).
 */
export function normalizeAutoRedeemUrl(rawVal) {
  if (typeof rawVal !== "string") return null;
  const cleaned = stripTrailingUrlPunctuation(rawVal);
  if (!cleaned || cleaned.length > 500 || !/^https:\/\//i.test(cleaned)) return null;

  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" || !parsed.hostname || !parsed.hostname.includes(".")) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    IGNORED_HOSTS.has(host) ||
    host.endsWith(".birrdrop.app") ||
    host.endsWith(".birrdrop.com") ||
    host.endsWith(".birrdrop.vercel.app")
  ) {
    return null;
  }

  const pathname = parsed.pathname || "";
  if (IGNORED_EXTENSIONS_RE.test(pathname)) {
    return null;
  }

  return parsed.href;
}

export function isGeminiCdkOrderOrProduct(order = null, product = null) {
  if (product?.productType === "gemini-3m" || order?.productType === "gemini-3m") return true;
  if (product?.id === "gemini-pro-3m" || order?.productId === "gemini-pro-3m") return true;
  if (product?.inputType === "gemini_account") return true;
  const text = `${product?.name || ""} ${order?.productName || ""} ${order?.packageLabel || ""}`;
  return /\b(?:cdk|sdk)\b.*\bgemini\b|\bgemini\b.*\b(?:cdk|sdk)\b|\bgemini[- ]?(?:ai[- ]?)?pro[- ]?3\s*m/i.test(
    text
  );
}

export function isDirectUidTopUp(order = null, product = null) {
  const mode = String(product?.deliveryMode || "").trim().toLowerCase();
  if (mode === "uid_topup") return true;
  if (mode === "redeem_code" || mode === "subscription" || mode === "manual") return false;

  if (product?.fazercardsKind === "topup" || order?.fazercards?.kind === "topup") return true;
  if (product?.fazercardsKind === "gift_card" || order?.fazercards?.kind === "gift_card") {
    return false;
  }

  const deliveryType = String(product?.deliveryType || order?.deliveryType || "").toLowerCase();
  if (/uid\s*top-?up|direct\s*top-?up|\btop-?up\b/.test(deliveryType)) {
    return true;
  }

  if (product?.requiresId && product?.inputType === "uid") return true;
  return false;
}

/**
 * Inspect supplier product or order payloads for explicit redemption/activation URL fields.
 * Handles nested objects and arrays safely (bounded depth).
 */
export function extractSupplierRedeemUrl(source, { allowGenericKeys = true, _depth = 0 } = {}) {
  if (!source || _depth > 4) return null;

  if (typeof source === "string") {
    return null;
  }

  if (Array.isArray(source)) {
    for (const item of source) {
      const hit = extractSupplierRedeemUrl(item, { allowGenericKeys, _depth: _depth + 1 });
      if (hit) return hit;
    }
    return null;
  }

  if (typeof source !== "object") return null;

  // 1. Check explicit redemption/activation URL keys first
  for (const key of SUPPLIER_URL_KEYS_EXPLICIT) {
    if (typeof source[key] === "string") {
      const valid = normalizeAutoRedeemUrl(source[key]);
      if (valid) return valid;
    }
  }

  // 2. Check generic url/link keys (skip image/avatar/icon keys)
  if (allowGenericKeys) {
    for (const key of SUPPLIER_URL_KEYS_GENERIC) {
      if (typeof source[key] === "string") {
        const valid = normalizeAutoRedeemUrl(source[key]);
        if (valid) return valid;
      }
    }
  }

  // 3. Recurse into common nested supplier payload containers
  const nestedKeys = [
    "data",
    "order",
    "payload",
    "deliveries",
    "delivery",
    "delivered_credentials",
    "credentials",
    "rawResponse",
    "metadata",
    "meta",
    "redemption",
    "item",
    "items"
  ];
  for (const key of nestedKeys) {
    if (source[key] && typeof source[key] === "object") {
      const hit = extractSupplierRedeemUrl(source[key], {
        allowGenericKeys,
        _depth: _depth + 1
      });
      if (hit) return hit;
    }
  }

  return null;
}

/**
 * Scan one or more text blocks (description, instructions, howItWorks, fulfillment notes)
 * for valid external https:// redemption URLs.
 */
export function extractRedeemUrlFromTexts(texts = []) {
  const candidates = [];
  const seen = new Set();
  const urlRe = /https:\/\/[^\s<>"'`\u200B-\u200F\uFEFF]+/gi;

  const pushText = (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      for (const item of val) pushText(item);
      return;
    }
    if (typeof val !== "string") return;
    let match;
    urlRe.lastIndex = 0;
    while ((match = urlRe.exec(val)) !== null) {
      const normalized = normalizeAutoRedeemUrl(match[0]);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        candidates.push(normalized);
      }
    }
  };

  for (const t of texts) {
    pushText(t);
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // Prefer URLs whose host or path explicitly signals redemption/activation/portal
  const explicitHit = candidates.find((u) => {
    try {
      const parsed = new URL(u);
      return (
        REDEEM_PATH_HINT_RE.test(parsed.hostname + parsed.pathname) &&
        !NON_REDEEM_PATH_RE.test(parsed.pathname)
      );
    } catch {
      return false;
    }
  });
  if (explicitHit) return explicitHit;

  // Next, prefer primary app/portal URLs over /docs, /help, /faq links
  const nonDocsHit = candidates.find((u) => {
    try {
      const parsed = new URL(u);
      return !NON_REDEEM_PATH_RE.test(parsed.pathname);
    } catch {
      return true;
    }
  });
  return nonDocsHit || candidates[0];
}

/**
 * Auto-detect a redemption URL for a product (Tiers 2–4, skipping Tier 1 manual override).
 * Used by the Admin Product Editor to show what URL is auto-detected when `redeemUrl` is blank.
 */
export function detectAutoRedeemUrlForProduct(product = null) {
  if (!product || typeof product !== "object") return null;

  // Tier 2: Gemini CDK Default
  if (isGeminiCdkOrderOrProduct(null, product)) {
    return DEFAULT_GEMINI_CDK_REDEEM_URL;
  }

  // Tier 3: Supplier API payload URL stored on product
  const supplierUrl =
    normalizeAutoRedeemUrl(product.supplierRedeemUrl) ||
    extractSupplierRedeemUrl(product, { allowGenericKeys: false });
  if (supplierUrl) return supplierUrl;

  // Direct UID top-ups do not use external website redemption
  if (isDirectUidTopUp(null, product)) {
    return null;
  }

  // Tier 4: Product description / instructions / howItWorks extraction
  return extractRedeemUrlFromTexts([
    product.instructions,
    product.howItWorks,
    product.description,
    product.importantNotes
  ]);
}

/**
 * Resolve the effective redemption website URL for an order & product using strict 4-tier priority:
 * 1. Manual Admin Override (product.redeemUrl or order.redeemUrl)
 * 2. Gemini CDK Default (https://redeem.serviceactivation.id/)
 * 3. Supplier API / Order Payload (redeem_url, activation_url, portal_url, url, link)
 * 4. Product Description / Instructions / Order Fulfillment Notes extraction
 *
 * Direct UID top-ups with no manual override and no explicit supplier URL return null.
 */
export function resolveRedeemUrl(order = null, product = null) {
  // Tier 1: Manual Admin Override (product.redeemUrl first so live Admin edits apply immediately)
  const productOverride =
    product && typeof product.redeemUrl === "string"
      ? validateSafeRedeemUrl(product.redeemUrl).value || null
      : null;
  if (productOverride) return productOverride;

  const orderOverride =
    order && typeof order.redeemUrl === "string"
      ? validateSafeRedeemUrl(order.redeemUrl).value || null
      : null;
  if (orderOverride) return orderOverride;

  // Tier 2: Gemini CDK Default
  if (isGeminiCdkOrderOrProduct(order, product)) {
    return DEFAULT_GEMINI_CDK_REDEEM_URL;
  }

  // Tier 3: Supplier API / Order Payload
  const directUid = isDirectUidTopUp(order, product);
  const supplierUrl =
    normalizeAutoRedeemUrl(order?.supplierRedeemUrl) ||
    normalizeAutoRedeemUrl(order?.cheaptools?.redeemUrl) ||
    normalizeAutoRedeemUrl(order?.fazercards?.redeemUrl) ||
    extractSupplierRedeemUrl(order?.cheaptools, { allowGenericKeys: !directUid }) ||
    extractSupplierRedeemUrl(order?.fazercards, { allowGenericKeys: !directUid }) ||
    normalizeAutoRedeemUrl(product?.supplierRedeemUrl) ||
    extractSupplierRedeemUrl(product, { allowGenericKeys: false });
  if (supplierUrl) return supplierUrl;

  // Direct UID top-ups do NOT require website redemption
  if (directUid) {
    return null;
  }

  // Tier 4: Order fulfillment text + Product description / instructions extraction
  return extractRedeemUrlFromTexts([
    order?.instructions,
    order?.cheaptools?.message,
    order?.note,
    order?.voucherCode,
    order?.cheaptools?.deliveredCode,
    product?.instructions,
    product?.howItWorks,
    product?.description,
    product?.importantNotes
  ]);
}
