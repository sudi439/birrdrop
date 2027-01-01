import crypto from "crypto";
import { metric } from "@vercel/functions";
import { loadCatalogOnly, loadDb, mutateCatalog, mutateDb, withRedisLock } from "./db.js";
import { enqueueJob, sendTelegramMessageDirect } from "./queue.js";
import { evaluateRegionCompatibility } from "./regionFilter.js";
import { extractSupplierRedeemUrl } from "./redeemUrl.js";
import { restoreProductStockOnRefund, syncOutOfStockTimestamps } from "./stock.js";
import { calculateNiceEtbPrice } from "./pricing.js";
import { getCanonicalCategoryNameForProduct } from "./storefrontCategories.js";
import {
  buildOrderDeliveredHtml,
  lookupProductForOrder,
  notifyOrderCompleted
} from "./telegramNotify.js";
import {
  FULFILLMENT_STATES,
  HOLD_REASONS,
  isInsufficientSupplierBalanceError,
  runIdempotentOrderDispatch
} from "./orderDispatch.js";

const DEFAULT_CHEAPTOOLS_BASE = "https://www.cheaptools.shop/api/v1";

export const getCheapToolsBaseUrl = () =>
  String(process.env.CHEAPTOOLS_BASE_URL || DEFAULT_CHEAPTOOLS_BASE).replace(/\/+$/, "");

export const getCheapToolsApiKey = () => String(process.env.CHEAPTOOLS_API_KEY || "").trim();

export const isCheapToolsSandbox = (override = null) => {
  if (typeof override === "boolean") return override;
  return /^(1|true|yes)$/i.test(String(process.env.CHEAPTOOLS_SANDBOX || "").trim());
};

function buildEndpointUrl(endpointPath, sandbox = false) {
  const base = getCheapToolsBaseUrl();
  const cleanPath = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
  if (sandbox && !/\/sandbox(?:\/|$)/i.test(base) && !/^\/sandbox(?:\/|$)/i.test(cleanPath)) {
    return `${base}/sandbox${cleanPath}`;
  }
  return `${base}${cleanPath}`;
}

const PENDING_ITEM_STATUSES = new Set([
  "pending",
  "processing",
  "queued",
  "paid",
  "waiting",
  "awaiting_delivery",
  "in_progress"
]);

const SUPPLIER_META_KEYS = [
  "item_id",
  "delivered_code",
  "delivery_payload",
  "order_id",
  "public_id",
  "variant_id",
  "product_id",
  "status"
];

export function isRawSupplierJson(value) {
  if (typeof value !== "string") return false;
  const s = value.trim();
  if (!((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]")))) {
    return false;
  }
  try {
    const parsed = JSON.parse(s);
    const checkObj = (obj) => {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
      const keys = Object.keys(obj);
      return keys.some((k) => SUPPLIER_META_KEYS.includes(k));
    };
    if (Array.isArray(parsed)) {
      return parsed.length === 0 || parsed.some((entry) => checkObj(entry));
    }
    return checkObj(parsed);
  } catch {
    return false;
  }
}

function formatStructuredCredentials(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  const pick = (keys) => {
    for (const k of keys) {
      const val = obj[k];
      if (typeof val === "string" && val.trim()) return val.trim();
      if (typeof val === "number" && Number.isFinite(val)) return String(val);
    }
    return "";
  };
  const email = pick(["email", "login", "username", "account"]);
  const password = pick(["password", "pass", "pwd"]);
  if (!email || !password) return "";
  const lines = [`Email: ${email}`, `Password: ${password}`];
  const profile = pick(["profile", "profile_name", "slot"]);
  const pin = pick(["pin", "profile_pin", "lock_pin"]);
  const twoFactor = pick(["two_factor", "twoFactor", "2fa", "otp", "totp", "auth_key"]);
  const note = pick(["note", "notes", "instructions"]);
  if (profile) lines.push(`Profile: ${profile}`);
  if (pin) lines.push(`PIN: ${pin}`);
  if (twoFactor) lines.push(`2FA: ${twoFactor}`);
  if (note) lines.push(`Note: ${note}`);
  return lines.join("\n");
}

function extractSingleDeliveryCode(entry) {
  if (!entry) return "";
  if (typeof entry === "string") {
    const clean = entry.trim();
    if (!clean) return "";
    if (isRawSupplierJson(clean)) {
      try {
        return extractDeliveriesCode(JSON.parse(clean));
      } catch {
        return "";
      }
    }
    return clean;
  }
  if (typeof entry !== "object" || Array.isArray(entry)) {
    return "";
  }

  // If this delivery item is explicitly pending/processing, never treat it as delivered
  const itemStatus = String(entry.status || "").trim().toLowerCase();
  if (itemStatus && PENDING_ITEM_STATUSES.has(itemStatus)) {
    return "";
  }

  const candidateFields = [
    entry.delivered_code,
    entry.delivered_credentials,
    entry.delivery_payload,
    entry.credentials,
    entry.credential,
    entry.code,
    entry.key,
    entry.license_key,
    entry.activation_code,
    entry.voucher_code,
    entry.pin,
    entry.value
  ];

  for (const field of candidateFields) {
    if (field === null || field === undefined) continue;
    if (typeof field === "string") {
      const clean = field.trim();
      if (!clean) continue;
      if (isRawSupplierJson(clean)) {
        const nested = extractSingleDeliveryCode(clean);
        if (nested) return nested;
        continue;
      }
      return clean;
    }
    if (typeof field === "object") {
      const nested = extractDeliveriesCode(field);
      if (nested) return nested;
    }
  }

  // Support structured account credentials objects ({ email, password, ... })
  const formattedCreds = formatStructuredCredentials(entry);
  if (formattedCreds) return formattedCreds;

  // NEVER JSON.stringify a raw supplier metadata object into the customer code box
  return "";
}

export function extractDeliveriesCode(deliveries) {
  if (!deliveries) return "";
  if (typeof deliveries === "string") {
    return extractSingleDeliveryCode(deliveries);
  }
  if (Array.isArray(deliveries)) {
    return deliveries
      .map((item) => extractSingleDeliveryCode(item))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof deliveries === "object") {
    return extractSingleDeliveryCode(deliveries);
  }
  return "";
}

export async function callCheapToolsApi(
  endpointPath,
  {
    method = "GET",
    headers = {},
    body = undefined,
    timeoutMs = 15000,
    requireAuth = true,
    sandboxOverride = null
  } = {}
) {
  const apiKey = getCheapToolsApiKey();
  const sandbox = isCheapToolsSandbox(sandboxOverride);

  if (requireAuth && !apiKey) {
    return {
      ok: false,
      status: 503,
      sandbox,
      data: {
        success: false,
        error: "cheaptools_not_configured",
        message: "CHEAPTOOLS_API_KEY is not configured on the server."
      },
      timeout: false
    };
  }

  const url = buildEndpointUrl(endpointPath, sandbox);
  const reqHeaders = {
    Accept: "application/json",
    "User-Agent": "BirrDrop-Reseller/1.0",
    ...(apiKey ? { "X-API-Key": apiKey } : {}),
    ...(sandbox ? { "X-Sandbox": "true" } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...headers
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, sandbox, data, timeout: false };
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    return {
      ok: false,
      status: 504,
      sandbox,
      data: {
        success: false,
        error: isAbort ? "supplier_timeout" : "supplier_network_error",
        message: isAbort
          ? "CheapTools API request timed out."
          : err?.message || "Network error contacting CheapTools."
      },
      timeout: true
    };
  } finally {
    clearTimeout(timer);
  }
}

function cleanTitle(raw) {
  return String(raw || "")
    .replace(/[\u200B-\u200F\u2060-\u206F\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, num) => String.fromCodePoint(parseInt(num, 10)));
}

export function sanitizeSupplierDescription(raw) {
  if (!raw || typeof raw !== "string") return "";
  let text = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "");
  text = decodeHtmlEntities(text)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n");

  // Sanitize out upstream supplier names/domains
  text = text
    .replace(/https?:\/\/(?:www\.|reseller\.)?(?:cheaptools\.shop|fazercards\.com)[^\s)"]*/gi, "")
    .replace(/\bvia\s+(?:CheapTools|FazerCards)\b/gi, "by BirrDrop")
    .replace(/\b(?:CheapTools|FazerCards)\b/gi, "BirrDrop");

  // Fix missing spaces after sentence-ending punctuation (e.g. "purchase.Under" -> "purchase. Under")
  // while leaving URLs, domains (2fa.live), emails, and decimals untouched.
  text = text
    .split("\n")
    .map((line) =>
      line
        .split(/(\s+)/)
        .map((tok) => {
          if (!tok || /^\s+$/.test(tok)) return tok;
          if (/^https?:\/\//i.test(tok) || tok.includes("@") || /\.[a-z]{2,4}(?:\/|$)/i.test(tok)) {
            return tok;
          }
          return tok.replace(/([a-z0-9])([.!?])([A-Z])/g, "$1$2 $3");
        })
        .join("")
        .replace(/[ \t]{2,}/g, " ")
        .trimEnd()
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
}

export function isTruncatedDescription(text, productName = "") {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return true;
  const withoutWarranty = clean.replace(/\n\s*[•\-*]\s*Warranty:[^\n]*$/i, "").trim();
  if (!withoutWarranty) return true;
  if (/—\s*instant automated digital delivery\b/i.test(withoutWarranty)) return true;
  const normName = String(productName || "").trim().toLowerCase();
  if (normName) {
    const lowerDesc = withoutWarranty.toLowerCase();
    if (lowerDesc === normName) return true;
    const baseName = normName.split(/\s+[—–-]\s+/)[0].trim();
    if (baseName.length >= 3 && lowerDesc === baseName) return true;
  }
  if (/(?:\.{3}|…)\s*$/.test(withoutWarranty)) return true;
  // Also catch any mid-sentence truncation ending a line with "..." or "…"
  return withoutWarranty.split("\n").some((line) => /[A-Za-z0-9](?:\.{3}|…)\s*$/.test(line.trim()));
}

/**
 * Extract the inner HTML of a <div class="..."> block with balanced nested <div> matching
 * so nested <div> tags inside a supplier description never truncate the extracted text early.
 */
function extractDivInnerHtmlByClass(html, classNames = []) {
  const source = String(html || "");
  for (const cls of classNames) {
    const openRe = new RegExp(`<div[^>]*class="[^"]*${cls}[^"]*"[^>]*>`, "i");
    const openMatch = openRe.exec(source);
    if (!openMatch) continue;
    const contentStart = openMatch.index + openMatch[0].length;
    const tagRe = /<\/?div\b[^>]*>/gi;
    tagRe.lastIndex = contentStart;
    let depth = 1;
    let m;
    while ((m = tagRe.exec(source)) !== null) {
      if (m[0].startsWith("</")) {
        depth--;
        if (depth === 0) {
          return source.slice(contentStart, m.index);
        }
      } else if (!/\/>$/.test(m[0])) {
        depth++;
      }
    }
  }
  return null;
}

/**
 * Fetch the full, untruncated product overview text from the CheapTools product page
 * (since CheapTools' `/api/v1/products` list endpoint only returns a 90-char truncated `subtitle`).
 */
export async function fetchCheapToolsFullDescription(
  slug,
  { timeoutMs = 15000, retries = 1 } = {}
) {
  const cleanSlug = String(slug || "").trim();
  if (!cleanSlug) return null;

  const baseOrigin = getCheapToolsBaseUrl().replace(/\/api\/v\d+.*$/i, "");
  const url = `${baseOrigin}/products/${encodeURIComponent(cleanSlug)}`;
  const attempts = Math.max(1, 1 + Math.max(0, Math.floor(Number(retries) || 0)));

  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "User-Agent": "BirrDrop-Reseller/1.0"
        },
        signal: controller.signal
      });
      if (res.status >= 500 && attempt + 1 < attempts) {
        continue;
      }
      if (!res.ok) return null;
      const html = await res.text();
      const innerHtml = extractDivInnerHtmlByClass(html, [
        "pdp-overview-text",
        "product-description"
      ]);
      if (!innerHtml) return null;

      const cleaned = sanitizeSupplierDescription(innerHtml);
      return cleaned || null;
    } catch {
      if (attempt + 1 < attempts) continue;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function appendCheapToolsWarrantyLine(text, hasWarranty, warrantyDurationDays) {
  const base = String(text || "").trim();
  const days = Number.isFinite(Number(warrantyDurationDays))
    ? Math.max(0, Math.floor(Number(warrantyDurationDays)))
    : 0;
  if (!hasWarranty || days <= 0 || /warranty/i.test(base)) {
    return sanitizeSupplierDescription(base);
  }
  return sanitizeSupplierDescription(
    base ? `${base}\n• Warranty: ${days} days included` : `• Warranty: ${days} days included`
  );
}

function isEmptyOrTitleOnlyDescription(text, productName = "") {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return true;
  const withoutWarranty = clean.replace(/\n\s*[•\-*]\s*Warranty:[^\n]*$/i, "").trim();
  if (!withoutWarranty) return true;
  const normName = String(productName || "").trim().toLowerCase();
  if (!normName) return false;
  const lower = withoutWarranty.toLowerCase();
  if (lower === normName) return true;
  const baseName = normName.split(/\s+[—–-]\s+/)[0].trim();
  return baseName.length >= 3 && lower === baseName;
}

/**
 * Resolve the full, untruncated CheapTools description for any variant/product/slug.
 * Looks up missing slugs via the CheapTools catalog, scrapes the full product overview page,
 * sanitizes upstream branding/HTML, appends warranty details if missing, and falls back cleanly.
 */
export async function resolveFullCheapToolsDescription(
  {
    id = null,
    slug = "",
    variantId = null,
    productId = null,
    title = "",
    fallbackDescription = "",
    hasWarranty = null,
    warrantyDurationDays = null,
    timeoutMs = 15000,
    retries = 1
  } = {},
  deps = {}
) {
  const fetchCatalog =
    typeof deps.fetchCatalog === "function" ? deps.fetchCatalog : fetchCheapToolsCatalog;
  const fetchFull =
    typeof deps.fetchFullDescription === "function"
      ? deps.fetchFullDescription
      : fetchCheapToolsFullDescription;

  const rawId = String(id ?? "").trim();
  const idIsNumeric = /^\d+$/.test(rawId);
  const numericId = idIsNumeric ? Number(rawId) : null;

  let cleanSlug = String(slug || (!idIsNumeric ? rawId : "")).trim();
  const parsedVariant = Number(variantId);
  let effectiveVariantId =
    Number.isFinite(parsedVariant) && parsedVariant > 0
      ? Math.floor(parsedVariant)
      : numericId && numericId > 0
      ? numericId
      : null;
  const parsedProduct = Number(productId);
  let effectiveProductId =
    Number.isFinite(parsedProduct) && parsedProduct > 0 ? Math.floor(parsedProduct) : null;
  let effectiveTitle = String(title || "").trim();
  let effectiveHasWarranty = typeof hasWarranty === "boolean" ? hasWarranty : false;
  let effectiveWarrantyDays = Number.isFinite(Number(warrantyDurationDays))
    ? Math.max(0, Math.floor(Number(warrantyDurationDays)))
    : 0;
  let catalogFallbackDesc = "";

  const needsCatalogLookup =
    !cleanSlug ||
    !effectiveTitle ||
    hasWarranty === null ||
    warrantyDurationDays === null ||
    !String(fallbackDescription || "").trim();

  if (needsCatalogLookup && (cleanSlug || effectiveVariantId || effectiveProductId)) {
    try {
      const catRes = await fetchCatalog();
      const items = Array.isArray(catRes?.body?.products) ? catRes.body.products : [];
      const matched =
        (effectiveVariantId
          ? items.find((item) => Number(item?.variant_id) === effectiveVariantId)
          : null) ||
        (effectiveProductId
          ? items.find((item) => Number(item?.productId) === effectiveProductId)
          : null) ||
        (numericId
          ? items.find((item) => Number(item?.productId) === numericId)
          : null) ||
        (cleanSlug
          ? items.find(
              (item) => String(item?.slug || "").trim().toLowerCase() === cleanSlug.toLowerCase()
            )
          : null) ||
        null;

      if (matched) {
        if (!cleanSlug && matched.slug) cleanSlug = String(matched.slug).trim();
        if (!effectiveVariantId && Number(matched.variant_id) > 0) {
          effectiveVariantId = Math.floor(Number(matched.variant_id));
        }
        if (!effectiveProductId && Number(matched.productId) > 0) {
          effectiveProductId = Math.floor(Number(matched.productId));
        }
        if (!effectiveTitle && matched.title) effectiveTitle = String(matched.title).trim();
        if (hasWarranty === null) effectiveHasWarranty = Boolean(matched.has_warranty);
        if (warrantyDurationDays === null && Number.isFinite(Number(matched.warranty_duration_days))) {
          effectiveWarrantyDays = Math.max(0, Math.floor(Number(matched.warranty_duration_days)));
        }
        if (matched.description) catalogFallbackDesc = String(matched.description).trim();
      }
    } catch {
      // Non-fatal: continue with whatever slug/fallback metadata was already provided.
    }
  }

  if (cleanSlug) {
    let fullDesc = null;
    try {
      fullDesc = await fetchFull(cleanSlug, { timeoutMs, retries });
    } catch {
      fullDesc = null;
    }
    const cleanedFull = sanitizeSupplierDescription(fullDesc || "");
    if (cleanedFull && !isEmptyOrTitleOnlyDescription(cleanedFull, effectiveTitle)) {
      const finalDescription = appendCheapToolsWarrantyLine(
        cleanedFull,
        effectiveHasWarranty,
        effectiveWarrantyDays
      );
      return {
        ok: true,
        status: 200,
        source: "product_page",
        slug: cleanSlug,
        variantId: effectiveVariantId,
        productId: effectiveProductId,
        title: effectiveTitle || null,
        description: finalDescription,
        truncated: isTruncatedDescription(finalDescription, effectiveTitle)
      };
    }
  }

  const rawFallback = String(fallbackDescription || catalogFallbackDesc || "").trim();
  const sanitizedFallback = sanitizeSupplierDescription(rawFallback);

  if (sanitizedFallback && !isEmptyOrTitleOnlyDescription(sanitizedFallback, effectiveTitle)) {
    const finalFallback = appendCheapToolsWarrantyLine(
      sanitizedFallback,
      effectiveHasWarranty,
      effectiveWarrantyDays
    );
    return {
      ok: true,
      status: 200,
      source: "catalog_fallback",
      slug: cleanSlug || null,
      variantId: effectiveVariantId,
      productId: effectiveProductId,
      title: effectiveTitle || null,
      description: finalFallback,
      truncated: isTruncatedDescription(finalFallback, effectiveTitle)
    };
  }

  if (effectiveTitle) {
    const generated = appendCheapToolsWarrantyLine(
      `${effectiveTitle} — instant automated digital delivery straight to your BirrDrop Orders tab.`,
      effectiveHasWarranty,
      effectiveWarrantyDays
    );
    return {
      ok: true,
      status: 200,
      source: "generated_fallback",
      slug: cleanSlug || null,
      variantId: effectiveVariantId,
      productId: effectiveProductId,
      title: effectiveTitle,
      description: generated,
      truncated: false
    };
  }

  return {
    ok: false,
    status: 404,
    error: "CheapTools product details not found.",
    source: "none",
    slug: cleanSlug || null,
    variantId: effectiveVariantId,
    productId: effectiveProductId,
    title: null,
    description: "",
    truncated: true
  };
}

export function flattenCheapToolsProducts(rawProducts = []) {
  const flat = [];
  for (const prod of rawProducts) {
    if (!prod || typeof prod !== "object") continue;
    const productId = Number(prod.id ?? prod.product_id);
    const productName = cleanTitle(prod.name ?? prod.title ?? `Product #${productId}`);
    const slug = String(prod.slug || "").trim();
    const rawCategory = prod.category ? String(prod.category).trim() : null;
    const subtitle = prod.subtitle ? sanitizeSupplierDescription(String(prod.subtitle)) : "";
    const extraParts = [
      prod.description,
      prod.instructions,
      prod.format ? `Format: ${prod.format}` : "",
      prod.notes
    ]
      .map((part) => sanitizeSupplierDescription(String(part || "")))
      .filter(Boolean);
    const description = extraParts.length > 0 ? extraParts.join("\n\n") : subtitle;
    const deliveryType = String(prod.delivery_type || "supplier_api").trim();
    const hasWarranty = Boolean(prod.has_warranty);
    const warrantyDurationDays = Number.isFinite(Number(prod.warranty_duration_days))
      ? Math.max(0, Math.floor(Number(prod.warranty_duration_days)))
      : 0;
    const rawRegion = prod.region ?? prod.country ?? prod.region_code ?? "";

    const variants = Array.isArray(prod.variants) && prod.variants.length > 0
      ? prod.variants
      : [
          {
            id: prod.variant_id ?? productId,
            name: "Standard Access",
            duration_type: prod.duration_type || null,
            price_usd: prod.price_usd ?? prod.price ?? 0,
            in_stock: prod.in_stock ?? true,
            available_count: prod.available_count ?? prod.stock ?? 0
          }
        ];

    for (const v of variants) {
      const variantId = Number(v.id ?? v.variant_id);
      if (!Number.isFinite(variantId) || variantId <= 0) continue;
      const variantName = cleanTitle(v.name || "Standard Access");
      const showVariantSuffix =
        variants.length > 1 ||
        (variantName && !/^standard(\s+access)?$/i.test(variantName));
      const title = showVariantSuffix ? `${productName} — ${variantName}` : productName;
      const priceUsd = Number(v.price_usd ?? v.price ?? 0);
      const availableCountRaw = v.available_count ?? v.stock ?? 0;
      const availableCount = Number.isFinite(Number(availableCountRaw))
        ? Math.max(0, Math.floor(Number(availableCountRaw)))
        : 0;
      const inStock =
        typeof v.in_stock === "boolean"
          ? v.in_stock && availableCount > 0
          : availableCount > 0;

      const regionCheck = evaluateRegionCompatibility({
        name: title,
        category_id: slug,
        region: v.region ?? rawRegion,
        description
      });
      const supplierRedeemUrl =
        extractSupplierRedeemUrl(v) || extractSupplierRedeemUrl(prod) || null;

      flat.push({
        productId: Number.isFinite(productId) ? productId : variantId,
        variant_id: variantId,
        variantId,
        title,
        productName,
        variantName,
        slug,
        category: rawCategory,
        subtitle,
        description,
        supplierRedeemUrl,
        delivery_type: deliveryType,
        duration_type: v.duration_type ? String(v.duration_type) : null,
        price_usd: Number.isFinite(priceUsd) ? priceUsd : 0,
        price: Number.isFinite(priceUsd) ? priceUsd : 0,
        currency: "USD",
        in_stock: inStock,
        inStock,
        available_count: availableCount,
        stock: availableCount,
        has_warranty: hasWarranty,
        warranty_duration_days: warrantyDurationDays,
        region: regionCheck.region,
        ethiopiaCompatible: regionCheck.allowed,
        regionBlockedReason: regionCheck.reason
      });
    }
  }
  return flat;
}

export async function fetchCheapToolsBalance({ sandboxOverride = null } = {}) {
  const startedAt = performance.now();
  const sandbox = isCheapToolsSandbox(sandboxOverride);
  const res = await callCheapToolsApi("/balance", {
    method: "GET",
    timeoutMs: 10000,
    requireAuth: true,
    sandboxOverride: sandbox
  });
  metric("cheaptools.duration_ms", performance.now() - startedAt);

  if (!res.ok || res.data?.success === false) {
    return {
      ok: false,
      status: res.status || 502,
      sandbox,
      wallet_balance_usd: 0,
      currency: "USD",
      error: res.data?.error || res.data?.message || "Failed to fetch CheapTools balance."
    };
  }

  const root = res.data?.data && typeof res.data.data === "object" ? res.data.data : res.data || {};
  const balNum = Number(root.wallet_balance_usd ?? root.balance_usd ?? root.balance ?? 0);
  const remoteSandbox = Boolean(
    sandbox || root.sandbox === true || String(root.mode || "").toLowerCase() === "sandbox"
  );
  return {
    ok: true,
    status: 200,
    sandbox: remoteSandbox,
    mode: remoteSandbox ? "sandbox" : "live",
    keyName: root.name ? String(root.name) : null,
    wallet_balance_usd: Number.isFinite(balNum) ? balNum : 0,
    currency: String(root.currency || "USD"),
    raw: root
  };
}

export async function fetchCheapToolsCatalog({ sandboxOverride = null } = {}) {
  const startedAt = performance.now();
  const hasKey = Boolean(getCheapToolsApiKey());
  // Automatically fall back to public /api/v1/sandbox/products when CHEAPTOOLS_API_KEY is unset
  const useSandbox = isCheapToolsSandbox(sandboxOverride) || !hasKey;
  const sandboxFallback = !hasKey && !isCheapToolsSandbox(sandboxOverride);

  const [productsRes, balanceRes] = await Promise.all([
    callCheapToolsApi("/products", {
      method: "GET",
      timeoutMs: 12000,
      requireAuth: false,
      sandboxOverride: useSandbox
    }),
    hasKey
      ? fetchCheapToolsBalance({ sandboxOverride: useSandbox })
      : Promise.resolve({
          ok: false,
          status: 200,
          sandbox: useSandbox,
          wallet_balance_usd: 0,
          currency: "USD",
          error: null
        })
  ]);

  metric("cheaptools.duration_ms", performance.now() - startedAt);

  if (!productsRes.ok || productsRes.data?.success === false) {
    metric("cheaptools.catalog_fetched", 1, { outcome: "error" });
    return {
      status: productsRes.status || 502,
      body: {
        ok: false,
        configured: hasKey,
        sandbox: useSandbox,
        sandboxFallback,
        webhookSecretConfigured: Boolean(String(process.env.CHEAPTOOLS_WEBHOOK_SECRET || "").trim()),
        wallet_balance_usd: balanceRes.ok ? balanceRes.wallet_balance_usd : 0,
        balance: balanceRes.ok ? balanceRes.wallet_balance_usd : 0,
        currency: "USD",
        products: [],
        filteredOutCount: 0,
        error:
          productsRes.data?.message ||
          productsRes.data?.error ||
          "Failed to load CheapTools catalog."
      }
    };
  }

  const rawList = Array.isArray(productsRes.data?.data)
    ? productsRes.data.data
    : Array.isArray(productsRes.data?.products)
    ? productsRes.data.products
    : Array.isArray(productsRes.data)
    ? productsRes.data
    : [];

  const flattened = flattenCheapToolsProducts(rawList);
  const products = flattened.filter((item) => item.ethiopiaCompatible !== false);
  const filteredOutCount = flattened.length - products.length;
  if (filteredOutCount > 0) {
    metric("catalog.regional_filtered", filteredOutCount, { vendor: "cheaptools" });
  }

  metric("cheaptools.catalog_fetched", 1, { outcome: "success" });

  const effectiveSandbox = Boolean(useSandbox || balanceRes.sandbox);

  return {
    status: 200,
    body: {
      ok: true,
      configured: hasKey,
      sandbox: effectiveSandbox,
      mode: effectiveSandbox ? "sandbox" : "live",
      keyName: balanceRes.keyName || null,
      sandboxFallback,
      webhookSecretConfigured: Boolean(String(process.env.CHEAPTOOLS_WEBHOOK_SECRET || "").trim()),
      wallet_balance_usd: balanceRes.ok ? balanceRes.wallet_balance_usd : 0,
      balance: balanceRes.ok ? balanceRes.wallet_balance_usd : 0,
      balanceError: hasKey && !balanceRes.ok ? balanceRes.error : null,
      currency: balanceRes.currency || "USD",
      products,
      filteredOutCount
    }
  };
}

export async function placeCheapToolsPurchase({
  birrDropOrderId,
  variantId,
  quantity = 1,
  customerEmail = "",
  sandboxScenario = null,
  sandboxOverride = null
}) {
  const startedAt = performance.now();
  const sandbox = isCheapToolsSandbox(sandboxOverride);
  const isProdEnv =
    process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
  if (isProdEnv && (sandbox || isCheapToolsSandbox(null))) {
    return {
      ok: false,
      status: 503,
      sandbox: false,
      sandboxBlocked: true,
      data: {
        success: false,
        error: "sandbox_blocked_in_production",
        message: "CheapTools sandbox mode is blocked for live production orders."
      }
    };
  }

  const cleanRef = String(birrDropOrderId || "").trim();
  const vId = Number(variantId);
  const qty = Math.max(1, Math.floor(Number(quantity || 1)));

  if (!cleanRef) {
    return {
      ok: false,
      status: 400,
      sandbox,
      data: { success: false, error: "invalid_reference", message: "birrDropOrderId reference is required." }
    };
  }
  if (!Number.isFinite(vId) || vId <= 0) {
    return {
      ok: false,
      status: 400,
      sandbox,
      data: { success: false, error: "invalid_variant_id", message: "variant_id must be a positive number." }
    };
  }

  const email =
    customerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(customerEmail).trim())
      ? String(customerEmail).trim()
      : "orders@birrdrop.app";

  const body = {
    variant_id: vId,
    quantity: qty,
    customer_email: email,
    payment_method: "balance",
    reference: cleanRef,
    ...(sandboxScenario ? { sandbox_scenario: String(sandboxScenario).trim() } : {})
  };

  const res = await callCheapToolsApi("/purchase", {
    method: "POST",
    headers: {
      "X-Idempotency-Key": cleanRef
    },
    body,
    timeoutMs: 18000,
    requireAuth: true,
    sandboxOverride: sandbox
  });

  metric("cheaptools.duration_ms", performance.now() - startedAt);
  metric("cheaptools.order_purchased", 1, {
    outcome: res.ok ? "success" : `http_${res.status || 502}`,
    sandbox: String(sandbox)
  });
  return res;
}

export async function getCheapToolsOrder(
  publicId,
  { sandboxOverride = null, timeoutMs = 12000 } = {}
) {
  const startedAt = performance.now();
  const cleanId = String(publicId || "").trim();
  const sandbox = isCheapToolsSandbox(sandboxOverride);
  if (!cleanId) {
    return {
      ok: false,
      status: 400,
      sandbox,
      data: { success: false, error: "missing_order_id", message: "CheapTools publicId / order_id is required." }
    };
  }
  const res = await callCheapToolsApi(`/orders/${encodeURIComponent(cleanId)}`, {
    method: "GET",
    timeoutMs,
    requireAuth: true,
    sandboxOverride: sandbox
  });
  metric("cheaptools.duration_ms", performance.now() - startedAt);
  return res;
}

function normalizeCheapToolsErrorCode(status, rawError = "", rawMessage = "") {
  const combined = `${rawError} ${rawMessage}`.toLowerCase();
  if (status === 401 || /unauth|api.?key|invalid token/i.test(combined)) return "auth_failed";
  if (status === 402 || /insufficient|balance/i.test(combined)) return "insufficient_balance";
  if (status === 422 || /validation|invalid/i.test(combined)) return "validation_error";
  if (status === 400 || /out.?of.?stock|stock/i.test(combined)) return "out_of_stock";
  return rawError ? String(rawError).trim() : `http_${status || 502}`;
}

export function interpretCheapToolsResponse(apiRes) {
  const raw = apiRes?.data || {};
  const payload = raw.data && typeof raw.data === "object" ? raw.data : raw;
  const orderId =
    String(payload.order_id ?? payload.public_id ?? payload.id ?? "").trim() || null;
  const rawStatus = String(payload.status ?? raw.status ?? "").trim().toLowerCase();
  const deliveries = Array.isArray(payload.deliveries)
    ? payload.deliveries
    : Array.isArray(raw.deliveries)
    ? raw.deliveries
    : Array.isArray(payload.items)
    ? payload.items
    : [];
  const deliveredCode =
    extractDeliveriesCode(
      deliveries.length
        ? deliveries
        : payload.delivered_credentials ??
            payload.delivered_code ??
            payload.delivery_payload ??
            payload.credentials ??
            null
    ) || null;
  const supplierRedeemUrl =
    extractSupplierRedeemUrl(deliveries) ||
    extractSupplierRedeemUrl(payload) ||
    extractSupplierRedeemUrl(raw) ||
    null;
  const isSandboxOrder = Boolean(
    apiRes.sandbox ||
      payload.sandbox === true ||
      raw.sandbox === true ||
      String(payload.mode || "").toLowerCase() === "sandbox" ||
      (orderId && orderId.startsWith("SBX-"))
  );

  const succeeded = Boolean(apiRes.ok && raw.success !== false);
  const rawCostUsd = Number(
    payload.total ?? payload.cost_usd ?? payload.price_usd ?? raw.total ?? 0
  );
  const costUsd = Number.isFinite(rawCostUsd) && rawCostUsd > 0 ? rawCostUsd : null;

  const hasPendingItem = deliveries.some(
    (item) =>
      item &&
      typeof item === "object" &&
      (PENDING_ITEM_STATUSES.has(String(item.status || "").trim().toLowerCase()) ||
        (Object.prototype.hasOwnProperty.call(item, "delivered_code") &&
          (item.delivered_code === null || String(item.delivered_code).trim() === "") &&
          !extractSingleDeliveryCode(item)))
  );
  const isStatusPending = PENDING_ITEM_STATUSES.has(rawStatus);
  const isExplicitFailure = [
    "failed",
    "cancelled",
    "canceled",
    "rejected",
    "error",
    "refunded"
  ].includes(rawStatus);

  // Only mark delivered when actual non-empty credentials/code exist AND neither the order nor any item is pending
  const isFulfilled =
    succeeded &&
    !isExplicitFailure &&
    !isStatusPending &&
    !hasPendingItem &&
    Boolean(deliveredCode);

  const rawResponse = {
    httpStatus: apiRes.status || 200,
    success: raw.success ?? apiRes.ok,
    mode: payload.mode || (isSandboxOrder ? "sandbox" : "live"),
    status: rawStatus || null,
    orderId,
    costUsd,
    redeemUrl: supplierRedeemUrl,
    message: raw.message || payload.message || null,
    error: raw.error || payload.error || null,
    receivedAt: new Date().toISOString()
  };

  if (isFulfilled) {
    return {
      outcome: "delivered",
      orderId,
      supplierStatus: rawStatus || "completed",
      deliveredCode,
      redeemUrl: supplierRedeemUrl,
      deliveries,
      costUsd,
      sandbox: isSandboxOrder,
      rawResponse,
      error: null,
      message: null,
      httpStatus: apiRes.status || 200
    };
  }

  if (succeeded && !isExplicitFailure && (isStatusPending || hasPendingItem || !deliveredCode)) {
    return {
      outcome: "pending",
      orderId,
      supplierStatus: rawStatus || (hasPendingItem ? "pending" : "processing"),
      deliveredCode: null,
      redeemUrl: supplierRedeemUrl,
      deliveries: [],
      costUsd,
      sandbox: isSandboxOrder,
      rawResponse,
      error: null,
      message: null,
      httpStatus: apiRes.status || 200
    };
  }

  // Normalize 400 (out_of_stock), 401 (auth_failed), 402 (insufficient_balance), 422 (validation_error), 5xx
  const rawErr = String(raw.error || payload.error || "").trim();
  const rawMsg = String(raw.message || payload.message || rawErr || "").trim();
  const normalizedCode = normalizeCheapToolsErrorCode(apiRes.status, rawErr, rawMsg);
  const httpStatus = Number(apiRes.status || 0);

  // Explicit pre-creation insufficient supplier balance -> HOLD order (no auto-refund, release claim for manual top-up retry)
  const isInsufficientBalanceHold =
    !orderId &&
    !apiRes.sandboxBlocked &&
    httpStatus > 0 &&
    httpStatus < 500 &&
    httpStatus !== 429 &&
    httpStatus !== 401 &&
    (normalizedCode === "insufficient_balance" ||
      isInsufficientSupplierBalanceError({
        status: httpStatus,
        code: normalizedCode,
        error: rawErr,
        message: rawMsg,
        supplierOrderId: orderId
      }));

  if (isInsufficientBalanceHold) {
    return {
      outcome: "held",
      holdReason: HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE,
      explicitTerminalFailure: false,
      preCreationRejected: true,
      transient: false,
      orderId: null,
      supplierStatus: "held_insufficient_balance",
      deliveredCode: null,
      deliveries: [],
      costUsd,
      sandbox: isSandboxOrder,
      rawResponse,
      error: "insufficient_balance",
      message: rawMsg || "Insufficient supplier balance",
      httpStatus: httpStatus || 402
    };
  }

  const isTransientOrNonTerminal =
    Boolean(apiRes.sandboxBlocked) ||
    !httpStatus ||
    httpStatus >= 500 ||
    httpStatus === 429 ||
    httpStatus === 401 ||
    httpStatus === 402 ||
    (!isExplicitFailure && Boolean(orderId));

  if (isTransientOrNonTerminal && !isExplicitFailure) {
    return {
      outcome: "pending",
      explicitTerminalFailure: false,
      transient: true,
      orderId,
      supplierStatus: rawStatus || "processing",
      deliveredCode: null,
      deliveries: [],
      costUsd,
      sandbox: isSandboxOrder,
      rawResponse,
      error: normalizedCode,
      message: rawMsg || `Transient CheapTools response (${normalizedCode}, HTTP ${httpStatus || 503}) — awaiting confirmation.`,
      httpStatus: httpStatus || 503
    };
  }

  const isDeterministicReject =
    isExplicitFailure || ([400, 404, 422].includes(httpStatus) && !orderId);

  return {
    outcome: isDeterministicReject ? "manual_review" : "pending",
    explicitTerminalFailure: isDeterministicReject,
    transient: !isDeterministicReject,
    orderId,
    supplierStatus: isDeterministicReject ? (rawStatus || "failed") : (rawStatus || "processing"),
    deliveredCode: null,
    deliveries: [],
    costUsd,
    sandbox: isSandboxOrder,
    rawResponse,
    error: normalizedCode,
    message: rawMsg || `CheapTools returned ${normalizedCode} (HTTP ${httpStatus || 502}).`,
    httpStatus: httpStatus || 502
  };
}

export function applyCheapToolsResultToOrder(
  order,
  interpreted,
  { db = null, failureStatus = "Manual Review", autoBuyMode = false } = {}
) {
  const nowIso = new Date().toISOString();
  order.fulfillmentType = "auto_cheaptools";
  const resolvedOrderId =
    interpreted.orderId || order.cheaptoolsOrderId || order.cheaptools?.orderId || null;
  if (resolvedOrderId) {
    order.cheaptoolsOrderId = resolvedOrderId;
  }
  const resolvedCostUsd =
    interpreted.costUsd ??
    order.cheaptools?.costUsd ??
    (Number.isFinite(Number(order.wholesaleUsd)) && Number(order.wholesaleUsd) > 0
      ? Number(order.wholesaleUsd)
      : null);
  if (resolvedCostUsd !== null) {
    order.wholesaleUsd = resolvedCostUsd;
  }

  const resolvedSupplierRedeemUrl =
    interpreted.redeemUrl || order.cheaptools?.redeemUrl || order.supplierRedeemUrl || null;
  if (resolvedSupplierRedeemUrl) {
    order.supplierRedeemUrl = resolvedSupplierRedeemUrl;
  }

  const cleanDeliveredCode =
    interpreted.outcome === "delivered" &&
    typeof interpreted.deliveredCode === "string" &&
    interpreted.deliveredCode.trim() &&
    !isRawSupplierJson(interpreted.deliveredCode)
      ? interpreted.deliveredCode.trim()
      : null;

  const effectiveOutcome =
    interpreted.outcome === "delivered" && !cleanDeliveredCode ? "pending" : interpreted.outcome;

  const existingValidCode =
    typeof order.cheaptools?.deliveredCode === "string" &&
    order.cheaptools.deliveredCode.trim() &&
    !isRawSupplierJson(order.cheaptools.deliveredCode)
      ? order.cheaptools.deliveredCode.trim()
      : null;

  order.cheaptools = {
    ...(order.cheaptools || {}),
    orderId: resolvedOrderId,
    costUsd: resolvedCostUsd,
    redeemUrl: resolvedSupplierRedeemUrl,
    status:
      effectiveOutcome === "delivered"
        ? "completed"
        : effectiveOutcome === "held"
        ? "held_insufficient_balance"
        : effectiveOutcome === "pending"
        ? interpreted.supplierStatus === "pending"
          ? "pending"
          : "processing"
        : "failed",
    sandbox: Boolean(interpreted.sandbox || order.cheaptools?.sandbox),
    deliveredCode: cleanDeliveredCode || (effectiveOutcome === "pending" || effectiveOutcome === "held" ? null : existingValidCode),
    error: interpreted.error || null,
    message: interpreted.message || null,
    httpStatus: interpreted.httpStatus || null,
    rawResponse: interpreted.rawResponse || order.cheaptools?.rawResponse || null,
    dispatchedAt: order.cheaptools?.dispatchedAt || nowIso,
    lastPolledAt: nowIso,
    updatedAt: nowIso
  };

  if (
    effectiveOutcome === "held" ||
    interpreted.holdReason === HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE
  ) {
    order.status = "Processing";
    order.fulfillmentState = FULFILLMENT_STATES.PENDING;
    order.holdReason = HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE;
    order.dispatchFailedPreCreation = true;
    order.processingAt = order.processingAt || nowIso;
    order.autoBuyFailed = true;
    order.autoBuyError = "Insufficient supplier balance";
    if (isRawSupplierJson(order.voucherCode)) order.voucherCode = null;
    if (isRawSupplierJson(order.sdkCode)) order.sdkCode = null;
    order.note = "Order confirmed — preparing your digital item.";
    return {
      refunded: false,
      held: true,
      holdReason: HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE,
      walletBalance: null
    };
  }

  if (effectiveOutcome === "delivered" && cleanDeliveredCode) {
    order.status = "Delivered";
    order.fulfillmentState = FULFILLMENT_STATES.COMPLETED;
    order.holdReason = null;
    order.dispatchFailedPreCreation = false;
    order.fulfilledAt = order.fulfilledAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) {
      order.autoFulfilled = true;
    }
    order.voucherCode = cleanDeliveredCode;
    if (
      order.redemptionRequired ||
      /\b(cdk|sdk|gemini\s*(?:ai\s*)?pro|google\s+ai\s+pro)\b/i.test(order.productName || "")
    ) {
      order.sdkCode = cleanDeliveredCode;
      order.redemptionRequired = true;
    }
    order.note = "Delivered automatically by BirrDrop.";
    return;
  }

  if (effectiveOutcome === "pending") {
    order.status = "Processing";
    order.fulfillmentState = FULFILLMENT_STATES.PROCESSING;
    order.holdReason = null;
    order.dispatchFailedPreCreation = false;
    order.processingAt = order.processingAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) {
      order.autoFulfilled = true;
    }
    // Never populate voucherCode/sdkCode while pending; scrub any legacy raw supplier JSON
    if (isRawSupplierJson(order.voucherCode)) order.voucherCode = null;
    if (isRawSupplierJson(order.sdkCode)) order.sdkCode = null;
    order.note = "Order confirmed — preparing your digital item.";
    return;
  }

  // Explicit terminal supplier rejection in autoBuyMode -> idempotent single-credit wallet refund
  const reasonText = interpreted.message || interpreted.error || "Supplier API error";
  const isPreCreationReject = Boolean(
    interpreted.explicitTerminalFailure === true &&
      [400, 404, 422].includes(Number(interpreted.httpStatus || 0)) &&
      !resolvedOrderId
  );
  order.fulfillmentState =
    interpreted.explicitTerminalFailure === true
      ? FULFILLMENT_STATES.FAILED
      : FULFILLMENT_STATES.PROCESSING;
  order.holdReason = null;
  order.dispatchFailedPreCreation = isPreCreationReject;
  if (autoBuyMode && interpreted.explicitTerminalFailure === true) {
    order.autoBuyFailed = true;
    order.autoBuyError = String(reasonText).slice(0, 220);

    let refundedNow = false;
    let walletBalance = null;
    if (db) {
      const user = (db.users || []).find((u) => String(u.telegramId) === String(order.telegramId));
      const canRefund =
        !order.walletRefunded &&
        !order.refundedAt &&
        !order.refundTxId &&
        order.status !== "Refunded" &&
        order.status !== "Delivered";
      if (canRefund) {
        if (user) {
          const prevBal = Number.isFinite(Number(user.walletBalance)) ? Number(user.walletBalance) : 0;
          const refundAmount = Number(order.priceEtb || 0);
          const nextBal = Number((prevBal + refundAmount).toFixed(2));
          const refundTxId = `REF-${Date.now()}-${crypto.randomInt(100, 999)}`;
          user.walletBalance = nextBal;
          walletBalance = nextBal;
          order.walletRefunded = true;
          order.refundedAt = nowIso;
          order.refundTxId = refundTxId;
          if (!Array.isArray(user.transactions)) user.transactions = [];
          user.transactions.unshift({
            id: refundTxId,
            type: "credit",
            amount: refundAmount,
            previousBalance: prevBal,
            newBalance: nextBal,
            note: `Order ${order.id} auto-refunded: ${String(reasonText).slice(0, 200)}`,
            source: "order_refund",
            orderId: order.id,
            createdAt: nowIso
          });
          refundedNow = true;
        }
        const product = (db.products || []).find((p) => p.id === order.productId);
        if (product) {
          restoreProductStockOnRefund(product, order.packageId, db);
        }
      } else {
        walletBalance = user ? user.walletBalance : null;
      }
    }

    if (order.status !== "Delivered") {
      order.status = "Refunded";
      order.refundedAt = order.refundedAt || nowIso;
      order.note = `Unable to complete automatically — ${Number(
        order.priceEtb || 0
      ).toLocaleString("en-US")} ETB has been refunded to your BirrDrop wallet.`;
    }
    return { refunded: refundedNow, walletBalance };
  }

  order.status = autoBuyMode ? "Processing" : failureStatus;
  order.note = autoBuyMode
    ? "Order confirmed — awaiting supplier confirmation."
    : "Unable to complete automatically — our team is reviewing your order.";
  return { refunded: false, walletBalance: null };
}

export async function executeCheapToolsFulfillmentForOrder(
  birrDropOrderId,
  variantId,
  {
    quantity = 1,
    customerEmail = "",
    sandboxScenario = null,
    sandboxOverride = null,
    failureStatus = "Manual Review",
    autoBuyMode = false,
    telegramId = null,
    allowRetryAfterPreCreationFailure = false,
    onBeforeDispatch = null,
    dispatchDeps = {}
  } = {}
) {
  const isProdEnv =
    process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
  const effectiveSandboxOverride = autoBuyMode && isProdEnv ? false : sandboxOverride;

  const effectivePlacePurchase = dispatchDeps.placeCheapToolsPurchase || placeCheapToolsPurchase;
  const effectiveMutateDb = dispatchDeps.mutateDb || mutateDb;
  const effectiveLoadDb = dispatchDeps.loadDb || loadDb;
  const effectiveWithRedisLock = dispatchDeps.withRedisLock || withRedisLock;

  const coordinated = await runIdempotentOrderDispatch({
    orderId: birrDropOrderId,
    vendor: "cheaptools",
    allowRetryAfterPreCreationFailure,
    deps: dispatchDeps,
    onBeforeDispatch: (db, order, nowIso) => {
      order.fulfillmentType = "auto_cheaptools";
      order.holdReason = null;
      order.autoBuyFailed = false;
      order.autoBuyError = null;
      order.cheaptools = {
        ...(order.cheaptools || {}),
        variantId: Number(variantId) || order.cheaptools?.variantId || null,
        quantity: Number(quantity) || 1,
        status: "dispatching",
        dispatchedAt: nowIso,
        updatedAt: nowIso
      };
      if (typeof onBeforeDispatch === "function") {
        return onBeforeDispatch(db, order, nowIso);
      }
      return null;
    },
    dispatchFn: async () => {
      const apiRes = await effectivePlacePurchase({
        birrDropOrderId,
        variantId,
        quantity,
        customerEmail,
        sandboxScenario: autoBuyMode && isProdEnv ? null : sandboxScenario,
        sandboxOverride: effectiveSandboxOverride
      });
      const interpreted = interpretCheapToolsResponse(apiRes);
      return { apiRes, interpreted };
    },
    finalizeFn: async ({ apiRes, interpreted }, { order: preTransitionOrder } = {}) => {
      const applyUpdate = () =>
        effectiveMutateDb((db) => {
          let target = db.orders.find((o) => o.id === birrDropOrderId);
          if (!target) {
            if (!preTransitionOrder) {
              return { save: false, order: null, walletBalance: null, refunded: false, held: false };
            }
            target = structuredClone(preTransitionOrder);
            db.orders.unshift(target);
            console.error(
              `[order-dispatch] RECOVERED_MISSING_ORDER orderId=${birrDropOrderId} vendor=cheaptools supplierOrderId=${interpreted?.orderId || "none"}`
            );
          }
          const outcome = applyCheapToolsResultToOrder(target, interpreted, {
            db,
            failureStatus,
            autoBuyMode
          });
          const user = db.users.find((u) => String(u.telegramId) === String(target.telegramId));
          return {
            save: true,
            order: target,
            refunded: Boolean(outcome?.refunded),
            held: Boolean(outcome?.held),
            walletBalance: user ? user.walletBalance : outcome?.walletBalance ?? null
          };
        });

      let finalized;
      if (autoBuyMode && interpreted.outcome === "manual_review" && interpreted.explicitTerminalFailure === true) {
        let targetTgId = telegramId ? String(telegramId) : "";
        if (!targetTgId) {
          const snap = await effectiveLoadDb({ bypassCache: true }).catch(() => null);
          const found = snap?.orders?.find((o) => o.id === birrDropOrderId);
          if (found) targetTgId = String(found.telegramId || "");
        }
        if (targetTgId) {
          const lockRes = await effectiveWithRedisLock(`birrdrop:lock:wallet:${targetTgId}`, 15, applyUpdate);
          finalized = lockRes.locked ? lockRes.value : await applyUpdate();
        } else {
          finalized = await applyUpdate();
        }
      } else {
        finalized = await applyUpdate();
      }

      const resolvedSupplierOrderId = interpreted.orderId || interpreted.supplierOrderId || null;
      const preCreationRejected = Boolean(
        !resolvedSupplierOrderId &&
          (interpreted.preCreationRejected === true ||
            interpreted.holdReason === HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE ||
            (interpreted.explicitTerminalFailure === true &&
              [400, 404, 422].includes(Number(apiRes?.status || 0))))
      );

      return {
        order: finalized.order,
        walletBalance: finalized.walletBalance,
        refunded: Boolean(finalized.refunded),
        held: Boolean(finalized.held),
        interpreted,
        upstreamStatus: apiRes.status,
        supplierOrderId: resolvedSupplierOrderId,
        preCreationRejected
      };
    }
  });

  if (coordinated.blocked) {
    return {
      order: coordinated.order || null,
      walletBalance: coordinated.walletBalance ?? null,
      refunded: false,
      blocked: true,
      alreadyDispatched: Boolean(coordinated.alreadyDispatched),
      unavailable: Boolean(coordinated.unavailable),
      status: coordinated.status || 409,
      code: coordinated.code || "DISPATCH_BLOCKED",
      error: coordinated.error,
      interpreted: {
        outcome: "pending",
        supplierOrderId: coordinated.order?.cheaptoolsOrderId || coordinated.order?.cheaptools?.orderId || null,
        message: coordinated.error
      },
      upstreamStatus: coordinated.status || 409
    };
  }

  return {
    order: coordinated.order,
    walletBalance: coordinated.walletBalance,
    refunded: Boolean(coordinated.refunded),
    held: Boolean(coordinated.held || coordinated.interpreted?.outcome === "held"),
    claimReleased: Boolean(coordinated.claimReleased),
    interpreted: coordinated.interpreted,
    upstreamStatus: coordinated.upstreamStatus
  };
}

async function notifyTelegramOrderDelivered(order, product = null) {
  if (!order || order.status !== "Delivered") return;
  if (globalThis.__BIRRDROP_SKIP_TG_NOTIFY__) return;
  try {
    const resolvedProduct = await lookupProductForOrder(order, product);
    const res = await notifyOrderCompleted({ order, product: resolvedProduct });
    if (res?.ok || res?.status === "duplicate" || res?.status === "unreachable" || res?.status === "no_telegram" || res?.status === "not_configured") {
      return;
    }
    // Transient error / rate limit -> enqueue retry via QStash with HTML-escaped Product Details
    const chatId = String(order.telegramId || "").trim();
    if (!/^-?\d{5,}$/.test(chatId)) return;
    const { html } = buildOrderDeliveredHtml({ order, product: resolvedProduct });
    const safeOrderKey = String(order.id || "ord").replace(/[^a-zA-Z0-9_-]/g, "-");
    await enqueueJob(
      "notify-telegram",
      {
        chatId,
        text: html,
        parseMode: "HTML",
        disableWebPagePreview: true,
        orderId: order.id,
        kind: "delivered"
      },
      {
        deduplicationId: `bd-tg-delivered-${safeOrderKey}`,
        retries: 3
      }
    ).catch(() => {});
  } catch (err) {
    console.warn("[cheaptools] Buyer Telegram delivered notification failed:", err?.message || err);
  }
}

export async function syncBirrDropOrderWithCheapTools(
  publicId,
  explicitOrderId = null,
  { timeoutMs = 12000 } = {}
) {
  const statusRes = await getCheapToolsOrder(publicId, { timeoutMs });
  const interpreted = interpretCheapToolsResponse(statusRes);

  let updatedOrder = null;
  let updatedProduct = null;
  let newlyDelivered = false;
  if (statusRes.ok || interpreted.outcome === "pending" || interpreted.outcome === "delivered") {
    const dbRes = await mutateDb((db) => {
      const target =
        (explicitOrderId ? db.orders.find((o) => o.id === explicitOrderId) : null) ||
        db.orders.find(
          (o) =>
            (o.cheaptoolsOrderId && String(o.cheaptoolsOrderId) === String(publicId)) ||
            (o.cheaptools?.orderId && String(o.cheaptools.orderId) === String(publicId))
        );
      if (!target) return { save: false, order: null, product: null, newlyDelivered: false };
      const wasDelivered = target.status === "Delivered" && Boolean(target.voucherCode) && !isRawSupplierJson(target.voucherCode);
      if (interpreted.outcome === "delivered" || interpreted.outcome === "pending") {
        applyCheapToolsResultToOrder(target, interpreted);
        const nowDelivered = target.status === "Delivered" && Boolean(target.voucherCode);
        const product =
          (db.products || []).find((p) => p && String(p.id) === String(target.productId)) || null;
        return { save: true, order: target, product, newlyDelivered: !wasDelivered && nowDelivered };
      }
      return { save: false, order: target, product: null, newlyDelivered: false };
    });
    updatedOrder = dbRes.order;
    updatedProduct = dbRes.product || null;
    newlyDelivered = Boolean(dbRes.newlyDelivered);
  }

  if (newlyDelivered && updatedOrder) {
    notifyTelegramOrderDelivered(updatedOrder, updatedProduct).catch(() => {});
  }

  return {
    httpStatus: statusRes.status,
    upstream: statusRes.data,
    interpreted,
    birrDropOrder: updatedOrder,
    newlyDelivered
  };
}

/**
 * Opportunistic background sync for Processing orders that have a CheapTools order ID.
 * Throttled per order (`minIntervalMs`) so buyer/admin polling never hammers CheapTools.
 */
export async function syncPendingCheapToolsOrders({
  telegramId = null,
  maxOrders = 3,
  minIntervalMs = 30_000
} = {}) {
  if (!getCheapToolsApiKey()) return { checked: 0, delivered: 0 };
  const db = await loadDb();
  const now = Date.now();
  const candidates = (db.orders || []).filter((o) => {
    if (!o) return false;
    const isNeedsSync =
      o.status === "Processing" ||
      (o.status === "Delivered" && (!o.voucherCode || isRawSupplierJson(o.voucherCode)));
    if (!isNeedsSync) return false;
    if (telegramId !== null && String(o.telegramId) !== String(telegramId)) return false;
    const ctId = o.cheaptoolsOrderId || o.cheaptools?.orderId;
    if (!ctId) return false;
    const lastPolled = o.cheaptools?.lastPolledAt ? new Date(o.cheaptools.lastPolledAt).getTime() : 0;
    if (Number.isFinite(lastPolled) && now - lastPolled < minIntervalMs) return false;
    return true;
  });

  let checked = 0;
  let delivered = 0;
  for (const ord of candidates.slice(0, maxOrders)) {
    const publicId = ord.cheaptoolsOrderId || ord.cheaptools?.orderId;
    if (!publicId) continue;
    checked++;
    try {
      const res = await syncBirrDropOrderWithCheapTools(publicId, ord.id, { timeoutMs: 4500 });
      if (res.newlyDelivered) delivered++;
    } catch {
      // Ignore transient poll errors
    }
  }
  return { checked, delivered };
}

const cheapToolsOrderPollInFlight = new Map();
const cheapToolsOrderLastPolled = new Map();

/**
 * Check live CheapTools status for a single Processing BirrDrop order with
 * per-order cooldown and in-flight coalescing so rapid buyer polls never spam CheapTools.
 */
export async function syncSingleCheapToolsOrder(
  birrDropOrderId,
  { cooldownMs = 5000, timeoutMs = 5000 } = {}
) {
  const cleanOrderId = String(birrDropOrderId || "").trim();
  if (!cleanOrderId || !getCheapToolsApiKey()) {
    return { checked: false, updated: false, order: null };
  }

  if (cheapToolsOrderPollInFlight.has(cleanOrderId)) {
    return cheapToolsOrderPollInFlight.get(cleanOrderId);
  }

  const run = (async () => {
    const db = await loadDb({ bypassCache: true });
    const existing = (db.orders || []).find((o) => String(o.id) === cleanOrderId);
    if (!existing) return { checked: false, updated: false, order: null };
    const needsSync =
      existing.status === "Processing" ||
      (existing.status === "Delivered" &&
        (!existing.voucherCode || isRawSupplierJson(existing.voucherCode)));
    if (!needsSync) {
      return { checked: false, updated: false, order: existing };
    }

    const publicId = String(existing.cheaptoolsOrderId || existing.cheaptools?.orderId || "").trim();
    if (!publicId) {
      return { checked: false, updated: false, order: existing };
    }

    const now = Date.now();
    const memLast = cheapToolsOrderLastPolled.get(cleanOrderId) || 0;
    const dbLast = existing.cheaptools?.lastPolledAt
      ? new Date(existing.cheaptools.lastPolledAt).getTime()
      : 0;
    const lastPolled = Math.max(memLast, Number.isFinite(dbLast) ? dbLast : 0);
    if (cooldownMs > 0 && now - lastPolled < cooldownMs) {
      return { checked: false, updated: false, throttled: true, order: existing };
    }

    cheapToolsOrderLastPolled.set(cleanOrderId, now);
    const res = await syncBirrDropOrderWithCheapTools(publicId, cleanOrderId, { timeoutMs }).catch(
      () => null
    );
    return {
      checked: true,
      updated: Boolean(res?.newlyDelivered),
      outcome: res?.interpreted?.outcome || "pending",
      order: res?.birrDropOrder || existing
    };
  })();

  cheapToolsOrderPollInFlight.set(cleanOrderId, run);
  try {
    return await run;
  } finally {
    cheapToolsOrderPollInFlight.delete(cleanOrderId);
  }
}

export function verifyCheapToolsWebhookSignature(rawBody, signatureHeader, secret) {
  const cleanSecret = String(secret || "").trim();
  if (!cleanSecret) return { verified: false, enforced: true, missingSecret: true };
  const sig = String(signatureHeader || "").trim().toLowerCase();
  if (!sig) return { verified: false, enforced: true, missingSignature: true };

  const hex = crypto
    .createHmac("sha256", cleanSecret)
    .update(rawBody, "utf8")
    .digest("hex")
    .toLowerCase();
  for (const exp of [`sha256=${hex}`, hex]) {
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(exp, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { verified: true, enforced: true };
    }
  }
  return { verified: false, enforced: true };
}

/**
 * Inbound CheapTools webhook listener: POST /api/webhooks/cheaptools
 * Handles `order.fulfilled` (`order_id`, `reference`, `delivered_credentials`, `timestamp`)
 * with HMAC verification (when CHEAPTOOLS_WEBHOOK_SECRET is configured) and idempotency checks.
 */
export async function handleCheapToolsWebhook(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const startedAt = performance.now();
  const secret = String(process.env.CHEAPTOOLS_WEBHOOK_SECRET || "").trim();
  const rawBody =
    typeof req.rawBody === "string"
      ? req.rawBody
      : typeof req.body === "string"
      ? req.body
      : JSON.stringify(req.body || {});
  const signature =
    req.headers?.["x-webhook-signature"] ||
    req.headers?.["x-cheaptools-signature"] ||
    req.headers?.["x-signature"] ||
    "";

  const sigCheck = verifyCheapToolsWebhookSignature(rawBody, signature, secret);
  if (!sigCheck.verified) {
    console.warn("[cheaptools-webhook] rejected 401:", {
      reason: sigCheck.missingSecret
        ? "missing_secret_env"
        : sigCheck.missingSignature
        ? "missing_signature_header"
        : "signature_mismatch",
      hasSecretEnv: Boolean(secret),
      signatureHeaderPresent: Boolean(signature),
      eventHeader: String(req.headers?.["x-webhook-event"] || ""),
      bodyBytes: Buffer.byteLength(rawBody, "utf8")
    });
    metric("cheaptools.webhook_received", 1, { outcome: "unauthorized", event: "invalid_signature" });
    metric("cheaptools.duration_ms", performance.now() - startedAt);
    return res.status(401).json({ ok: false, error: "Invalid CheapTools webhook signature." });
  }

  let payload = req.body;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON webhook payload." });
    }
  }
  payload = payload && typeof payload === "object" ? payload : {};

  const event = String(
    payload.event || req.headers?.["x-webhook-event"] || "order.fulfilled"
  ).trim();
  const data = payload.data && typeof payload.data === "object" ? payload.data : payload;

  if (event === "webhook.test") {
    metric("cheaptools.webhook_received", 1, { outcome: "ignored", event });
    return res.status(200).json({ ok: true, received: "webhook.test" });
  }

  const supplierOrderId = String(data.order_id ?? payload.order_id ?? "").trim();
  const reference = String(data.reference ?? payload.reference ?? "").trim();
  const timestamp = String(data.timestamp ?? payload.timestamp ?? "").trim();
  const eventId =
    String(
      payload.event_id ??
        req.headers?.["x-webhook-event-id"] ??
        (supplierOrderId || reference ? `${event}:${supplierOrderId || reference}:${timestamp || "v1"}` : "")
    ).trim() || null;

  if (!supplierOrderId && !reference) {
    metric("cheaptools.webhook_received", 1, { outcome: "ignored", event });
    return res.status(400).json({ ok: false, error: "Missing order_id or reference in webhook payload." });
  }

  let deliveredCode =
    extractDeliveriesCode(
      data.delivered_credentials ??
        payload.delivered_credentials ??
        data.deliveries ??
        payload.deliveries ??
        null
    ) || null;
  let webhookRedeemUrl =
    extractSupplierRedeemUrl(data) || extractSupplierRedeemUrl(payload) || null;

  const rawStatus = String(data.status ?? payload.status ?? "").trim().toLowerCase();
  const normalizedEvent = event.toLowerCase();
  const isSuccessEvent =
    ["order.fulfilled", "order.completed", "order.delivered", "order.success"].includes(
      normalizedEvent
    ) || ["delivered", "completed", "success", "succeeded", "fulfilled"].includes(rawStatus);

  if (isSuccessEvent && (!deliveredCode || !webhookRedeemUrl) && supplierOrderId && getCheapToolsApiKey()) {
    const fullRes = await getCheapToolsOrder(supplierOrderId).catch(() => null);
    if (fullRes?.ok) {
      const fullInterpreted = interpretCheapToolsResponse(fullRes);
      if (!deliveredCode && fullInterpreted.deliveredCode) {
        deliveredCode = fullInterpreted.deliveredCode;
      }
      if (!webhookRedeemUrl && fullInterpreted.redeemUrl) {
        webhookRedeemUrl = fullInterpreted.redeemUrl;
      }
    }
  }

  const updated = await mutateDb((db) => {
    const order = db.orders.find(
      (o) =>
        (supplierOrderId && o.cheaptools?.orderId && String(o.cheaptools.orderId) === supplierOrderId) ||
        (reference && String(o.id) === reference)
    );
    if (!order) return { save: false, found: false };

    const seen = Array.isArray(order.cheaptools?.processedEventIds)
      ? order.cheaptools.processedEventIds
      : [];
    if (eventId && seen.includes(eventId)) {
      return { save: false, found: true, duplicate: true, order };
    }

    const rawStatus = String(data.status ?? payload.status ?? "").trim().toLowerCase();
    const normalizedEvent = event.toLowerCase();
    const isSuccessEvent =
      ["order.fulfilled", "order.completed", "order.delivered", "order.success"].includes(
        normalizedEvent
      ) || ["delivered", "completed", "success", "succeeded", "fulfilled"].includes(rawStatus);

    if (isSuccessEvent) {
      const wasDelivered =
        order.status === "Delivered" &&
        Boolean(order.voucherCode) &&
        !isRawSupplierJson(order.voucherCode);

      // Idempotency: if already delivered with the same credential, record eventId without overwriting timestamps
      if (wasDelivered && (!deliveredCode || order.voucherCode === deliveredCode)) {
        order.cheaptools = {
          ...(order.cheaptools || {}),
          orderId: supplierOrderId || order.cheaptools?.orderId || null,
          processedEventIds: eventId ? [...seen.slice(-19), eventId] : seen
        };
        return { save: true, found: true, duplicate: true, outcome: "delivered", newlyDelivered: false, order };
      }

      // Only mark Delivered if actual non-empty credentials/code exist
      const hasValidCode = Boolean(deliveredCode && !isRawSupplierJson(deliveredCode));
      applyCheapToolsResultToOrder(order, {
        outcome: hasValidCode ? "delivered" : "pending",
        orderId: supplierOrderId || order.cheaptools?.orderId || null,
        supplierStatus: hasValidCode ? "fulfilled" : "pending",
        deliveredCode: hasValidCode ? deliveredCode : null,
        redeemUrl: webhookRedeemUrl,
        deliveries: [],
        sandbox: Boolean(supplierOrderId && supplierOrderId.startsWith("SBX-")),
        error: null,
        message: null,
        httpStatus: 200
      });
      if (eventId && hasValidCode) {
        order.cheaptools.processedEventIds = [...seen.slice(-19), eventId];
      }
      const product =
        (db.products || []).find((p) => p && String(p.id) === String(order.productId)) || null;
      return {
        save: true,
        found: true,
        duplicate: false,
        outcome: hasValidCode ? "delivered" : "pending",
        newlyDelivered: !wasDelivered && hasValidCode,
        order,
        product
      };
    }

    return { save: false, found: true, outcome: "ignored", newlyDelivered: false, order };
  });

  if (updated.newlyDelivered && updated.order) {
    notifyTelegramOrderDelivered(updated.order, updated.product || null).catch(() => {});
  }

  metric("cheaptools.duration_ms", performance.now() - startedAt);
  metric("cheaptools.webhook_received", 1, {
    outcome: !updated.found ? "ignored" : updated.duplicate ? "duplicate" : updated.outcome || "ignored",
    event
  });

  if (!updated.found) {
    return res.status(200).json({ ok: true, matched: false, message: "No matching BirrDrop order found." });
  }

  return res.status(200).json({
    ok: true,
    matched: true,
    duplicate: Boolean(updated.duplicate),
    orderId: updated.order.id,
    status: updated.order.status,
    voucherCodePresent: Boolean(updated.order.voucherCode)
  });
}

function slugifyProduct(value) {
  return (
    cleanTitle(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 38) || "cheaptools-item"
  );
}

function normalizePricingConfig(raw = {}, fallback = {}) {
  const rateNum = Number(raw.exchangeRateEtb ?? raw.rate ?? fallback.exchangeRateEtb ?? 200);
  const exchangeRateEtb = Number.isFinite(rateNum) && rateNum > 0 && rateNum <= 10000 ? Number(rateNum.toFixed(2)) : 200;
  const markupMode = raw.markupMode === "flat" ? "flat" : fallback.markupMode === "flat" && raw.markupMode === undefined ? "flat" : "percent";
  const rawVal = raw.markupValue ?? raw.marginPct ?? fallback.markupValue ?? fallback.profitMarginPct ?? 25;
  const valNum = Number(rawVal);
  const markupValue = Number.isFinite(valNum) && valNum >= 0 && valNum <= 100000 ? Number(valNum.toFixed(2)) : 25;
  return { exchangeRateEtb, markupMode, markupValue };
}

function suggestEtbPrice(usdPrice, rate = 200, marginPct = 25, markupMode = "percent") {
  const n = Number(usdPrice);
  if (!Number.isFinite(n) || n <= 0) return 250;
  return calculateNiceEtbPrice(n, {
    rate,
    markupMode: markupMode === "flat" ? "flat" : "percent",
    markupValue: marginPct
  });
}

/**
 * Build lookup maps for matching imported CheapTools products strictly by stable supplier IDs / SKU / slug
 * (never by title string so minor supplier renames keep the product linked).
 */
export function buildCheapToolsLookupMaps(liveProducts = []) {
  const byVariant = new Map();
  const byProductId = new Map();
  const bySlug = new Map();

  for (const item of liveProducts || []) {
    if (!item) continue;
    const vid = Number(item.variant_id ?? item.variantId);
    if (Number.isFinite(vid) && vid > 0) {
      byVariant.set(vid, item);
    }
    const pid = Number(item.productId ?? item.product_id);
    if (Number.isFinite(pid) && pid > 0) {
      if (!byProductId.has(pid)) byProductId.set(pid, []);
      byProductId.get(pid).push(item);
    }
    const slug = String(item.slug || "").trim().toLowerCase();
    if (slug) {
      if (!bySlug.has(slug)) bySlug.set(slug, []);
      bySlug.get(slug).push(item);
    }
  }

  return { byVariant, byProductId, bySlug };
}

/**
 * Match a stored BirrDrop product to a live CheapTools item strictly by stable supplier ID / SKU / slug:
 * 1. Exact `cheaptoolsVariantId`
 * 2. Unique `cheaptoolsProductId` (when supplier recreated variant under same product ID)
 * 3. Unique `cheaptoolsSlug` (when supplier recreated IDs under same slug)
 */
export function matchLiveCheapToolsProduct(prod, maps) {
  if (!prod || !maps) return null;
  const vid = Number(prod.cheaptoolsVariantId);
  if (Number.isFinite(vid) && vid > 0 && maps.byVariant.has(vid)) {
    return maps.byVariant.get(vid);
  }
  const pid = Number(prod.cheaptoolsProductId);
  if (Number.isFinite(pid) && pid > 0) {
    const candidates = maps.byProductId.get(pid) || [];
    if (candidates.length === 1) return candidates[0];
  }
  const slug = String(prod.cheaptoolsSlug || "").trim().toLowerCase();
  if (slug) {
    const candidates = maps.bySlug.get(slug) || [];
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}

export async function syncImportedCheapToolsStockAndPrices({
  recalculatePrices = true,
  refreshDescriptions = false,
  maxDescriptionHeal = 12
} = {}) {
  const startedAt = performance.now();
  const catalogRes = await fetchCheapToolsCatalog();
  if (catalogRes.status !== 200 || !catalogRes.body?.ok) {
    metric("cheaptools.stock_synced", 1, { outcome: "error" });
    return {
      status: catalogRes.status || 502,
      body: {
        ok: false,
        error: catalogRes.body?.error || "Failed to fetch live CheapTools catalog for sync."
      }
    };
  }

  const ctMaps = buildCheapToolsLookupMaps(catalogRes.body.products || []);

  // Pre-fetch full untruncated descriptions ONLY for already-existing products whose
  // stored description is currently truncated with "..." (or when refreshDescriptions=true).
  // Bounded per pass with gentle concurrency so Vercel functions never exceed 30s or get throttled.
  const preDb = await loadCatalogOnly({ bypassCache: true });
  const slugsToFetch = new Set();
  for (const prod of preDb.products || []) {
    if (prod.manualDescriptionLock) continue;
    if (prod.fulfillmentType !== "auto_cheaptools" && !prod.cheaptoolsVariantId) continue;
    const live = matchLiveCheapToolsProduct(prod, ctMaps);
    if (!live?.slug) continue;
    if (refreshDescriptions || isTruncatedDescription(prod.description, prod.name)) {
      slugsToFetch.add(live.slug);
    }
  }

  const fullDescBySlug = new Map();
  const allSlugsNeedingHeal = [...slugsToFetch];
  const healCap =
    Number.isFinite(Number(maxDescriptionHeal)) && Number(maxDescriptionHeal) > 0
      ? Math.floor(Number(maxDescriptionHeal))
      : allSlugsNeedingHeal.length;
  const slugList = allSlugsNeedingHeal.slice(0, healCap);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(3, slugList.length) }, async () => {
      while (cursor < slugList.length) {
        const slug = slugList[cursor++];
        const full = await fetchCheapToolsFullDescription(slug, { timeoutMs: 12000, retries: 1 });
        if (full) fullDescBySlug.set(slug, full);
      }
    })
  );

  const result = await mutateCatalog((db) => {
    const pricing = normalizePricingConfig(db.cheaptoolsConfig || {}, db.fazercardsConfig || {});
    let totalImported = 0;
    let syncedCount = 0;
    let backInStockCount = 0;
    let newlyOutOfStockCount = 0;
    let wholesaleUpdatedCount = 0;
    let descriptionsUpdatedCount = 0;
    let missingFromSupplierCount = 0;

    for (const prod of db.products) {
      if (prod.fulfillmentType !== "auto_cheaptools" && !prod.cheaptoolsVariantId) continue;
      const vid = Number(prod.cheaptoolsVariantId);
      if (!Number.isFinite(vid) || vid <= 0) continue;
      totalImported++;

      const live = matchLiveCheapToolsProduct(prod, ctMaps);
      const wasInStock = (prod.stock ?? 0) > 0 && prod.supplierInStock !== false;
      let changed = false;

      if (!live) {
        missingFromSupplierCount++;
        if (wasInStock || prod.stock !== 0 || prod.supplierInStock !== false) {
          prod.stock = 0;
          prod.supplierInStock = false;
          prod.badge = "Out of Stock";
          if (prod.packages?.[0]) {
            prod.packages[0].tag = "Out of Stock";
            prod.packages[0].stock = 0;
            prod.packages[0].inStock = false;
          }
          newlyOutOfStockCount++;
          changed = true;
        }
        // Recalculate stale OOS ETB price dynamically from current baseCostUsd / rate / markup
        if (recalculatePrices && !prod.manualPriceLock && Array.isArray(prod.packages)) {
          let minPkgPrice = Infinity;
          for (const pkg of prod.packages) {
            const pkgUsd = Number(pkg.baseCostUsd ?? pkg.wholesaleUsd ?? prod.baseCostUsd ?? prod.wholesaleUsd ?? 0);
            if (pkgUsd > 0 && !pkg.manualPriceLock) {
              const nextEtb = suggestEtbPrice(
                pkgUsd,
                pricing.exchangeRateEtb,
                pricing.markupValue,
                pricing.markupMode
              );
              if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
                pkg.priceEtb = nextEtb;
                changed = true;
              }
            }
            if (Number(pkg.priceEtb) > 0 && Number(pkg.priceEtb) < minPkgPrice) {
              minPkgPrice = Number(pkg.priceEtb);
            }
          }
          if (Number.isFinite(minPkgPrice) && prod.priceEtb !== undefined && prod.priceEtb !== minPkgPrice) {
            prod.priceEtb = minPkgPrice;
            changed = true;
          }
        }
        if (syncOutOfStockTimestamps(prod, { inStock: false, db })) {
          changed = true;
        }
        if (changed) syncedCount++;
        continue;
      }

      // Keep stable supplier IDs synced if matched via productId/slug fallback
      if (Number(live.variant_id) > 0 && Number(prod.cheaptoolsVariantId) !== Number(live.variant_id)) {
        prod.cheaptoolsVariantId = Number(live.variant_id);
        changed = true;
      }
      if (Number(live.productId) > 0 && Number(prod.cheaptoolsProductId) !== Number(live.productId)) {
        prod.cheaptoolsProductId = Number(live.productId);
        changed = true;
      }

      const isInStock = live.in_stock === true && Number(live.available_count || 0) > 0;
      const nextStock = isInStock ? Number(live.available_count) : 0;
      const nextBadge = isInStock
        ? live.has_warranty && live.warranty_duration_days > 0
          ? `${live.warranty_duration_days}d Warranty`
          : "Instant"
        : "Out of Stock";
      const nextTag = isInStock ? "Instant" : "Out of Stock";

      if (prod.stock !== nextStock) {
        prod.stock = nextStock;
        changed = true;
      }
      if (prod.supplierInStock !== isInStock) {
        prod.supplierInStock = isInStock;
        changed = true;
      }
      if (prod.manualOutOfStock === true) {
        if (prod.inStock !== false) {
          prod.inStock = false;
          changed = true;
        }
        if (prod.outOfStock !== true) {
          prod.outOfStock = true;
          changed = true;
        }
      }
      if (prod.badge !== nextBadge) {
        prod.badge = nextBadge;
        changed = true;
      }
      if (wasInStock && !isInStock) newlyOutOfStockCount++;
      if (!wasInStock && isInStock) backInStockCount++;

      if (syncOutOfStockTimestamps(prod, { inStock: isInStock, db })) {
        changed = true;
      }

      if (live.supplierRedeemUrl && prod.supplierRedeemUrl !== live.supplierRedeemUrl) {
        prod.supplierRedeemUrl = live.supplierRedeemUrl;
        changed = true;
      }

      if (live.slug && prod.cheaptoolsSlug !== live.slug) {
        prod.cheaptoolsSlug = live.slug;
        changed = true;
      }

      if (Number(live.price_usd) > 0) {
        if (Number(prod.wholesaleUsd) !== Number(live.price_usd)) {
          prod.wholesaleUsd = Number(live.price_usd);
          changed = true;
        }
        if (Number(prod.baseCostUsd) !== Number(live.price_usd)) {
          prod.baseCostUsd = Number(live.price_usd);
          changed = true;
        }
      }

      // Never overwrite prod.imageUrl, prod.name, or manually edited admin descriptions!
      // Only replace truncated "..." supplier descriptions (or when explicitly refreshing descriptions).
      const fetchedFull = live.slug ? fullDescBySlug.get(live.slug) : null;
      if (
        !prod.manualDescriptionLock &&
        fetchedFull &&
        (refreshDescriptions || isTruncatedDescription(prod.description, prod.name))
      ) {
        const warrantyLine =
          live.has_warranty && live.warranty_duration_days > 0 && !/warranty/i.test(fetchedFull)
            ? `\n• Warranty: ${live.warranty_duration_days} days included`
            : "";
        const nextDesc = sanitizeSupplierDescription(`${fetchedFull}${warrantyLine}`);
        if (nextDesc && prod.description !== nextDesc) {
          prod.description = nextDesc;
          descriptionsUpdatedCount++;
          changed = true;
        }
      } else if (!prod.manualDescriptionLock && prod.description) {
        const cleanedExisting = sanitizeSupplierDescription(prod.description);
        if (cleanedExisting && cleanedExisting !== prod.description) {
          prod.description = cleanedExisting;
          descriptionsUpdatedCount++;
          changed = true;
        }
      }

      if (Array.isArray(prod.packages) && prod.packages.length > 0) {
        let minPkgPrice = Infinity;
        for (let idx = 0; idx < prod.packages.length; idx++) {
          const pkg = prod.packages[idx];
          if (idx === 0) {
            if (Number(live.price_usd) > 0 && Number(pkg.wholesaleUsd) !== Number(live.price_usd)) {
              pkg.wholesaleUsd = Number(live.price_usd);
              pkg.baseCostUsd = Number(live.price_usd);
              wholesaleUpdatedCount++;
              changed = true;
            } else if (Number(live.price_usd) > 0 && Number(pkg.baseCostUsd) !== Number(live.price_usd)) {
              pkg.baseCostUsd = Number(live.price_usd);
              changed = true;
            }
            if (pkg.tag !== nextTag) {
              pkg.tag = nextTag;
              changed = true;
            }
            if (pkg.stock !== nextStock) {
              pkg.stock = nextStock;
              changed = true;
            }
            if (pkg.inStock !== isInStock) {
              pkg.inStock = isInStock;
              changed = true;
            }
          }
          const pkgUsd = Number(pkg.baseCostUsd ?? pkg.wholesaleUsd ?? (idx === 0 ? live.price_usd : 0));
          if (recalculatePrices && pkgUsd > 0 && !prod.manualPriceLock && !pkg.manualPriceLock) {
            const nextEtb = suggestEtbPrice(
              pkgUsd,
              pricing.exchangeRateEtb,
              pricing.markupValue,
              pricing.markupMode
            );
            if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
              pkg.priceEtb = nextEtb;
              changed = true;
            }
          }
          if (Number(pkg.priceEtb) > 0 && Number(pkg.priceEtb) < minPkgPrice) {
            minPkgPrice = Number(pkg.priceEtb);
          }
        }
        if (
          recalculatePrices &&
          !prod.manualPriceLock &&
          Number.isFinite(minPkgPrice) &&
          prod.priceEtb !== undefined &&
          prod.priceEtb !== minPkgPrice
        ) {
          prod.priceEtb = minPkgPrice;
          changed = true;
        }
      }

      if (changed) syncedCount++;
    }

    const remainingTruncatedCount = (db.products || []).filter(
      (p) =>
        p &&
        !p.manualDescriptionLock &&
        (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0) &&
        isTruncatedDescription(p.description, p.name)
    ).length;

    return {
      save: syncedCount > 0,
      totalImported,
      syncedCount,
      backInStockCount,
      newlyOutOfStockCount,
      wholesaleUpdatedCount,
      descriptionsUpdatedCount,
      remainingTruncatedCount,
      missingFromSupplierCount
    };
  });

  metric("cheaptools.duration_ms", performance.now() - startedAt);
  metric("cheaptools.stock_synced", result.syncedCount, { outcome: "success" });

  return {
    status: 200,
    body: {
      ok: true,
      ...result
    }
  };
}

export async function bulkImportAvailableCheapToolsProducts({
  rate = null,
  marginPct = null,
  markupMode = null,
  markupValue = null,
  priceOverrides = null,
  variantIds = null,
  includeOutOfStock = true
} = {}) {
  const catalogRes = await fetchCheapToolsCatalog();
  if (catalogRes.status !== 200 || !catalogRes.body?.ok) {
    return {
      status: catalogRes.status || 502,
      body: {
        ok: false,
        error: catalogRes.body?.error || "Failed to fetch live CheapTools catalog."
      }
    };
  }

  const requestedIds =
    Array.isArray(variantIds) && variantIds.length > 0
      ? new Set(variantIds.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0))
      : null;

  const overridesMap =
    priceOverrides && typeof priceOverrides === "object" ? priceOverrides : {};

  const targetItems = (catalogRes.body.products || []).filter((item) => {
    if (!item || item.ethiopiaCompatible === false || !evaluateRegionCompatibility(item).allowed) {
      return false;
    }
    if (requestedIds) {
      return requestedIds.has(Number(item.variant_id));
    }
    if (includeOutOfStock) {
      return true;
    }
    return item.in_stock === true && Number(item.available_count || 0) > 0;
  });

  // Pre-fetch full untruncated descriptions for any manual import/re-import targets
  // whose catalog description OR existing saved description is empty, title-only, or truncated.
  let existingTruncatedVariantIds = new Set();
  try {
    const snapshot = await loadDb();
    for (const prod of snapshot.products || []) {
      const vid = Number(prod?.cheaptoolsVariantId);
      if (
        Number.isFinite(vid) &&
        vid > 0 &&
        !prod.manualDescriptionLock &&
        isTruncatedDescription(prod.description, prod.name)
      ) {
        existingTruncatedVariantIds.add(vid);
      }
    }
  } catch {
    // Non-fatal: still fetch slugs for any catalog items with truncated descriptions.
  }

  const importFullDescBySlug = new Map();
  const importSlugs = [
    ...new Set(
      targetItems
        .filter(
          (item) =>
            item?.slug &&
            (isTruncatedDescription(item.description, item.title) ||
              existingTruncatedVariantIds.has(Number(item.variant_id)))
        )
        .map((item) => item.slug)
    )
  ];
  let impCursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, importSlugs.length) }, async () => {
      while (impCursor < importSlugs.length) {
        const slug = importSlugs[impCursor++];
        const full = await fetchCheapToolsFullDescription(slug);
        if (full) importFullDescBySlug.set(slug, full);
      }
    })
  );

  const result = await mutateDb((db) => {
    const pricing = normalizePricingConfig(
      {
        exchangeRateEtb: rate ?? undefined,
        markupMode: markupMode ?? undefined,
        markupValue: markupValue ?? marginPct ?? undefined
      },
      { ...(db.fazercardsConfig || {}), ...(db.cheaptoolsConfig || {}) }
    );
    const useRate = pricing.exchangeRateEtb;
    const useMode = pricing.markupMode;
    const useMarkupVal = pricing.markupValue;

    const existingByVariant = new Map();
    const usedIds = new Set(db.products.map((p) => p.id));

    for (const prod of db.products) {
      const vid = Number(prod.cheaptoolsVariantId);
      if (Number.isFinite(vid) && vid > 0) {
        existingByVariant.set(vid, prod);
      }
    }

    const imported = [];
    let updatedExisting = 0;

    for (const item of targetItems) {
      const vid = Number(item.variant_id);
      const existing = existingByVariant.get(vid);
      const overrideRaw = overridesMap[String(vid)] ?? overridesMap[vid];
      const overrideNum = Number(overrideRaw);
      const priceEtb =
        Number.isFinite(overrideNum) && overrideNum > 0
          ? Math.round(overrideNum)
          : suggestEtbPrice(item.price_usd, useRate, useMarkupVal, useMode);
      const isInStock = item.in_stock === true && Number(item.available_count || 0) > 0;
      const stockCount = isInStock ? Number(item.available_count) : 0;
      const nextBadge = isInStock
        ? item.has_warranty && item.warranty_duration_days > 0
          ? `${item.warranty_duration_days}d Warranty`
          : "Instant"
        : "Out of Stock";
      const nextTag = isInStock ? "Instant" : "Out of Stock";

      if (existing) {
        let changed = false;
        if (item.slug && existing.cheaptoolsSlug !== item.slug) {
          existing.cheaptoolsSlug = item.slug;
          changed = true;
        }
        if (existing.stock !== stockCount) {
          existing.stock = stockCount;
          changed = true;
        }
        if (existing.supplierInStock !== isInStock) {
          existing.supplierInStock = isInStock;
          changed = true;
        }
        if (existing.badge !== nextBadge) {
          existing.badge = nextBadge;
          changed = true;
        }
        const fetchedFullForExisting =
          (item.slug ? importFullDescBySlug.get(item.slug) : null) ||
          (!isTruncatedDescription(item.description, item.title) ? item.description : null);
        if (
          !existing.manualDescriptionLock &&
          fetchedFullForExisting &&
          isTruncatedDescription(existing.description, existing.name)
        ) {
          const nextDesc = appendCheapToolsWarrantyLine(
            fetchedFullForExisting,
            item.has_warranty,
            item.warranty_duration_days
          );
          if (nextDesc && existing.description !== nextDesc) {
            existing.description = nextDesc;
            changed = true;
          }
        }
        if (existing.packages?.[0]) {
          if (existing.packages[0].priceEtb !== priceEtb) {
            existing.packages[0].priceEtb = priceEtb;
            existing.packages[0].wholesaleUsd = item.price_usd;
            changed = true;
          }
          if (existing.packages[0].tag !== nextTag) {
            existing.packages[0].tag = nextTag;
            changed = true;
          }
        }
        if (changed) updatedExisting++;
        continue;
      }

      const title = cleanTitle(item.title) || `CheapTools Variant #${vid}`;
      let id = slugifyProduct(title);
      if (usedIds.has(id)) id = `${id}-ct-${vid}`;
      if (usedIds.has(id)) id = `${id}-${crypto.randomInt(10, 99)}`;
      usedIds.add(id);

      const fetchedFullForNew = item.slug ? importFullDescBySlug.get(item.slug) : null;
      const cleanCatalogDesc =
        item.description && !isEmptyOrTitleOnlyDescription(item.description, title)
          ? item.description
          : "";
      const baseDescription =
        fetchedFullForNew ||
        cleanCatalogDesc ||
        `${title} — instant automated digital delivery to your BirrDrop Orders tab.`;
      const finalDescription = appendCheapToolsWarrantyLine(
        baseDescription,
        item.has_warranty,
        item.warranty_duration_days
      );

      const created = {
        id,
        name: title,
        category: getCanonicalCategoryNameForProduct({
          id,
          name: title,
          deliveryType: "Instant Code"
        }),
        region: item.region || "Global",
        productType: null,
        fulfillmentType: "auto_cheaptools",
        cheaptoolsProductId: item.productId,
        cheaptoolsVariantId: vid,
        cheaptoolsSlug: item.slug || null,
        hasWarranty: Boolean(item.has_warranty),
        warrantyDurationDays: item.warranty_duration_days || 0,
        badge: nextBadge,
        deliveryType: "Instant Code",
        requiresId: false,
        inputType: "none",
        inputLabel: null,
        inputPlaceholder: null,
        stock: stockCount,
        supplierInStock: isInStock,
        accent: "#ff3b30",
        voucherPrefix: null,
        imageUrl: null,
        description: finalDescription,
        packages: [
          {
            id: `${id}-ct-${vid}`,
            label: title,
            priceEtb,
            wholesaleUsd: item.price_usd,
            tag: nextTag
          }
        ]
      };

      db.products.push(created);
      existingByVariant.set(vid, created);
      imported.push({
        id: created.id,
        name: created.name,
        variant_id: vid,
        priceEtb,
        stock: created.stock,
        outOfStock: !isInStock
      });
    }

    return {
      save: imported.length > 0 || updatedExisting > 0,
      imported,
      importedInStockCount: imported.filter((i) => !i.outOfStock).length,
      importedOutOfStockCount: imported.filter((i) => i.outOfStock).length,
      skippedAlreadyLinked: targetItems.length - imported.length,
      updatedExisting,
      totalInCheapTools: targetItems.length,
      totalAvailableInCheapTools: targetItems.filter((i) => i.in_stock && i.available_count > 0).length,
      totalOutOfStockInCheapTools: targetItems.filter((i) => !i.in_stock || i.available_count <= 0).length,
      totalStoreProducts: db.products.length
    };
  });

  metric("cheaptools.bulk_imported", result.imported.length, { outcome: "success" });

  return {
    status: 200,
    body: {
      ok: true,
      importedCount: result.imported.length,
      importedInStockCount: result.importedInStockCount,
      importedOutOfStockCount: result.importedOutOfStockCount,
      skippedCount: result.skippedAlreadyLinked,
      updatedExisting: result.updatedExisting,
      totalInCheapTools: result.totalInCheapTools,
      totalAvailableInCheapTools: result.totalAvailableInCheapTools,
      totalOutOfStockInCheapTools: result.totalOutOfStockInCheapTools,
      totalStoreProducts: result.totalStoreProducts,
      imported: result.imported
    }
  };
}

export async function handleCheapToolsCatalog(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  const result = await fetchCheapToolsCatalog();
  if (result.status === 200) {
    res.removeHeader?.("Pragma");
    res.removeHeader?.("Expires");
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=30");
  } else {
    res.setHeader("Cache-Control", "no-store");
  }
  return res.status(result.status).json(result.body);
}

export async function handleCheapToolsOrderStatus(
  req,
  res,
  { isAdminRequest = null, resolveRequestTelegramUser = null } = {}
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  const publicId = String(req.query?.publicId || req.query?.orderCode || req.query?.cheaptoolsOrderId || "").trim();
  const orderId = String(req.query?.orderId || "").trim() || null;
  if (!publicId) {
    return res.status(400).json({ ok: false, error: "publicId query parameter is required." });
  }

  const isAdmin = typeof isAdminRequest === "function" && Boolean(isAdminRequest(req));
  if (!isAdmin) {
    if (typeof resolveRequestTelegramUser !== "function") {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    const auth = resolveRequestTelegramUser(req, null, null);
    if (auth.error) {
      return res.status(auth.status || 401).json({ ok: false, error: auth.error });
    }
    const db = await loadDb();
    const matchedOrder = (db.orders || []).find(
      (o) =>
        (orderId && o.id === orderId) ||
        (o.cheaptoolsOrderId && String(o.cheaptoolsOrderId) === publicId) ||
        (o.cheaptools?.orderId && String(o.cheaptools.orderId) === publicId)
    );
    if (!matchedOrder) {
      return res.status(404).json({ ok: false, error: "Order not found." });
    }
    if (String(matchedOrder.telegramId) !== String(auth.user.id)) {
      return res.status(403).json({ ok: false, error: "Forbidden." });
    }
  }

  const synced = await syncBirrDropOrderWithCheapTools(publicId, orderId);
  res.setHeader("Cache-Control", "no-store");
  return res.status(synced.httpStatus || 200).json({
    ok: synced.httpStatus >= 200 && synced.httpStatus < 300,
    ...(synced.upstream && typeof synced.upstream === "object" ? synced.upstream : {}),
    birrDropOrder: synced.birrDropOrder || undefined
  });
}

function buildSentCheapToolsOrdersList(db) {
  const pricing = normalizePricingConfig(db.cheaptoolsConfig || {}, db.fazercardsConfig || {});
  const rate = pricing.exchangeRateEtb || 200;
  const userById = new Map((db.users || []).map((u) => [String(u.telegramId), u]));
  const productById = new Map((db.products || []).map((p) => [p.id, p]));

  return (db.orders || [])
    .filter((o) => {
      if (!o) return false;
      const hasSupplierId = Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId);
      const wasDispatched = Boolean(o.cheaptools?.dispatchedAt);
      const isApprovedCt =
        o.fulfillmentType === "auto_cheaptools" &&
        o.status !== "pending_approval" &&
        (hasSupplierId || wasDispatched || o.status === "approved_failed" || o.status === "Delivered");
      return hasSupplierId || wasDispatched || isApprovedCt;
    })
    .map((o) => {
      const u = userById.get(String(o.telegramId));
      const prod = productById.get(o.productId);
      const buyerName =
        (u && [u.firstName, u.lastName].filter(Boolean).join(" ")) || o.buyerName || "Buyer";
      const buyerUsername = String(u?.username ?? o.buyerUsername ?? "").replace(/^@/, "");
      const customerLabel = buyerUsername
        ? `${buyerName} (@${buyerUsername})`
        : `${buyerName} (#${o.telegramId})`;

      const rawCost =
        o.cheaptools?.costUsd ??
        o.wholesaleUsd ??
        prod?.packages?.find((p) => p.id === o.packageId)?.wholesaleUsd ??
        prod?.packages?.[0]?.wholesaleUsd ??
        null;
      const costUsd = Number.isFinite(Number(rawCost)) && Number(rawCost) > 0 ? Number(rawCost) : null;
      const priceEtb = Number(o.priceEtb || 0);
      const costEtb = costUsd !== null ? Math.round(costUsd * rate) : null;
      const netProfitEtb =
        o.status === "Refunded" ? 0 : costEtb !== null ? priceEtb - costEtb : null;

      let cheaptoolsStatus = "pending";
      if (o.status === "Refunded") {
        cheaptoolsStatus = "refunded";
      } else if (o.status === "Delivered" || o.cheaptools?.status === "completed" || o.cheaptools?.status === "fulfilled") {
        cheaptoolsStatus = "completed";
      } else if (
        o.status === "approved_failed" ||
        o.status === "Manual Review" ||
        o.cheaptools?.status === "failed" ||
        o.cheaptools?.status === "manual_review"
      ) {
        cheaptoolsStatus = "failed";
      } else if (o.status === "Processing" || o.cheaptools?.status === "processing") {
        cheaptoolsStatus = "processing";
      }

      return {
        id: o.id,
        cheaptoolsOrderId: o.cheaptoolsOrderId || o.cheaptools?.orderId || null,
        productId: o.productId,
        productName: o.productName,
        packageLabel: o.packageLabel,
        variantId: o.cheaptools?.variantId ?? prod?.cheaptoolsVariantId ?? null,
        telegramId: String(o.telegramId || ""),
        buyerName,
        buyerUsername,
        customerLabel,
        costUsd,
        priceEtb,
        netProfitEtb,
        cheaptoolsStatus,
        birrDropStatus: o.status,
        deliveredCode: o.voucherCode || o.cheaptools?.deliveredCode || null,
        error: o.cheaptools?.error || null,
        message: o.cheaptools?.message || null,
        rawResponse: o.cheaptools?.rawResponse || null,
        sandbox: Boolean(o.cheaptools?.sandbox || String(o.cheaptoolsOrderId || o.cheaptools?.orderId || "").startsWith("SBX-")),
        dispatchedAt: o.cheaptools?.dispatchedAt || o.approvedAt || o.createdAt,
        createdAt: o.createdAt,
        fulfilledAt: o.fulfilledAt || null,
        updatedAt: o.cheaptools?.updatedAt || o.fulfilledAt || o.createdAt
      };
    })
    .sort((a, b) => new Date(b.dispatchedAt || b.createdAt || 0) - new Date(a.dispatchedAt || a.createdAt || 0));
}

export async function syncAllCheapToolsOrderStatuses() {
  const startedAt = performance.now();
  const db = await loadDb({ bypassCache: true });
  const dispatched = (db.orders || []).filter((o) =>
    Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId)
  );

  let checkedCount = 0;
  let updatedCount = 0;
  let deliveredCount = 0;
  const errors = [];

  for (const ord of dispatched) {
    const publicId = ord.cheaptoolsOrderId || ord.cheaptools?.orderId;
    if (!publicId) continue;
    checkedCount++;
    try {
      const beforeStatus = ord.status;
      const beforeCode = ord.voucherCode || null;
      const synced = await syncBirrDropOrderWithCheapTools(publicId, ord.id);
      if (synced.birrDropOrder) {
        if (
          synced.birrDropOrder.status !== beforeStatus ||
          (synced.birrDropOrder.voucherCode || null) !== beforeCode
        ) {
          updatedCount++;
        }
        if (synced.birrDropOrder.status === "Delivered") {
          deliveredCount++;
        }
      }
    } catch (err) {
      errors.push({ orderId: ord.id, publicId, error: err?.message || "Sync failed" });
    }
  }

  const freshDb = await loadDb({ bypassCache: true });
  const orders = buildSentCheapToolsOrdersList(freshDb);

  metric("cheaptools.duration_ms", performance.now() - startedAt);
  metric("cheaptools.orders_synced", checkedCount, { outcome: "success" });

  return {
    status: 200,
    body: {
      ok: true,
      checkedCount,
      updatedCount,
      deliveredCount,
      errorCount: errors.length,
      errors: errors.slice(0, 10),
      orders
    }
  };
}

export function registerCheapToolsRoutes(
  app,
  { wrap, requireAdmin, isAdminRequest = null, resolveRequestTelegramUser = null }
) {
  app.get(
    "/api/cheaptools/catalog",
    requireAdmin,
    wrap(async (req, res) => handleCheapToolsCatalog(req, res))
  );

  const handleProductDetailsRequest = async (req, res) => {
    const id = req.params?.id ?? req.query?.id ?? "";
    const slug = req.query?.slug ?? "";
    const variantId = req.query?.variantId ?? req.query?.variant_id ?? null;
    const productId = req.query?.productId ?? req.query?.product_id ?? null;
    const title = req.query?.title ?? "";
    const hasWarrantyRaw = req.query?.hasWarranty;
    const hasWarranty =
      hasWarrantyRaw === undefined
        ? null
        : hasWarrantyRaw === "1" || hasWarrantyRaw === "true" || hasWarrantyRaw === true;
    const warrantyDaysRaw = req.query?.warrantyDurationDays;
    const warrantyDurationDays =
      warrantyDaysRaw === undefined || warrantyDaysRaw === ""
        ? null
        : Number(warrantyDaysRaw);

    if (
      !String(id || "").trim() &&
      !String(slug || "").trim() &&
      !String(variantId || "").trim() &&
      !String(productId || "").trim()
    ) {
      return res.status(400).json({
        ok: false,
        error: "Provide a CheapTools id, slug, variantId, or productId."
      });
    }

    const details = await resolveFullCheapToolsDescription({
      id,
      slug,
      variantId,
      productId,
      title,
      hasWarranty,
      warrantyDurationDays
    });
    res.setHeader("Cache-Control", "no-store");
    return res.status(details.status || (details.ok ? 200 : 404)).json(details);
  };

  app.get(
    "/api/admin/cheaptools/product-details/:id",
    requireAdmin,
    wrap(handleProductDetailsRequest)
  );

  app.get(
    "/api/admin/cheaptools/product-details",
    requireAdmin,
    wrap(handleProductDetailsRequest)
  );

  app.get(
    "/api/cheaptools/balance",
    requireAdmin,
    wrap(async (_req, res) => {
      const [bal, db] = await Promise.all([fetchCheapToolsBalance(), loadDb()]);
      const pricingConfig = normalizePricingConfig(
        db.cheaptoolsConfig || {},
        db.fazercardsConfig || {}
      );
      const sentOrdersCount = buildSentCheapToolsOrdersList(db).length;
      return res.status(bal.status || 200).json({ ...bal, pricingConfig, sentOrdersCount });
    })
  );

  app.get(
    "/api/cheaptools/orders",
    requireAdmin,
    wrap(async (_req, res) => {
      const db = await loadDb();
      const orders = buildSentCheapToolsOrdersList(db);
      return res.json({ ok: true, count: orders.length, orders });
    })
  );

  app.post(
    "/api/cheaptools/orders/sync-all",
    requireAdmin,
    wrap(async (_req, res) => {
      const out = await syncAllCheapToolsOrderStatuses();
      return res.status(out.status).json(out.body);
    })
  );

  app.post(
    "/api/cheaptools/sync",
    requireAdmin,
    wrap(async (req, res) => {
      const out = await syncImportedCheapToolsStockAndPrices({
        recalculatePrices: req.body?.recalculatePrices !== false,
        refreshDescriptions: Boolean(req.body?.refreshDescriptions),
        maxDescriptionHeal: req.body?.maxDescriptionHeal
      });
      return res.status(out.status).json(out.body);
    })
  );

  app.get(
    "/api/cheaptools/order-status",
    wrap(async (req, res) =>
      handleCheapToolsOrderStatus(req, res, { isAdminRequest, resolveRequestTelegramUser })
    )
  );

  app.post(
    "/api/webhooks/cheaptools",
    wrap(async (req, res) => handleCheapToolsWebhook(req, res))
  );

  app.post(
    "/api/admin/cheaptools/config",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      const next = normalizePricingConfig(body);
      const recalculatePrices = Boolean(body.recalculatePrices);
      const result = await mutateDb((db) => {
        db.cheaptoolsConfig = next;
        let repricedPackages = 0;
        let repricedProducts = 0;

        if (recalculatePrices) {
          for (const product of db.products || []) {
            if (product.fulfillmentType !== "auto_cheaptools" && !(Number(product.cheaptoolsVariantId) > 0)) {
              continue;
            }
            if (product.manualPriceLock === true) continue;
            let productChanged = false;
            let minPkgPrice = Infinity;
            for (const pkg of product.packages || []) {
              if (pkg.manualPriceLock === true) {
                if (Number(pkg.priceEtb) > 0 && Number(pkg.priceEtb) < minPkgPrice) {
                  minPkgPrice = Number(pkg.priceEtb);
                }
                continue;
              }
              const usd = Number(pkg.wholesaleUsd ?? product.wholesaleUsd ?? 0);
              if (Number.isFinite(usd) && usd > 0) {
                const nextEtb = suggestEtbPrice(
                  usd,
                  next.exchangeRateEtb,
                  next.markupValue,
                  next.markupMode
                );
                if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
                  pkg.priceEtb = nextEtb;
                  repricedPackages++;
                  productChanged = true;
                }
              }
              if (Number(pkg.priceEtb) > 0 && Number(pkg.priceEtb) < minPkgPrice) {
                minPkgPrice = Number(pkg.priceEtb);
              }
            }
            if (Number.isFinite(minPkgPrice) && product.priceEtb !== undefined && product.priceEtb !== minPkgPrice) {
              product.priceEtb = minPkgPrice;
              productChanged = true;
            }
            if (productChanged) repricedProducts++;
          }
        }

        return { save: true, repricedPackages, repricedProducts };
      });
      return res.json({
        ok: true,
        pricingConfig: next,
        repricedPackages: result.repricedPackages,
        repricedProducts: result.repricedProducts
      });
    })
  );

  app.post(
    "/api/admin/cheaptools/import-available",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      if (body.manualConfirm !== true) {
        return res.status(403).json({
          ok: false,
          error:
            "Automatic CheapTools imports are disabled. Products can only be imported manually from the Admin panel."
        });
      }
      const out = await bulkImportAvailableCheapToolsProducts({
        rate: body.rate ?? null,
        marginPct: body.marginPct ?? null,
        markupMode: body.markupMode ?? null,
        markupValue: body.markupValue ?? null,
        priceOverrides: body.priceOverrides ?? null,
        variantIds: Array.isArray(body.variantIds) ? body.variantIds : null,
        includeOutOfStock: body.includeOutOfStock !== false
      });
      return res.status(out.status).json(out.body);
    })
  );

  app.post(
    "/api/admin/cheaptools/remove-selected",
    requireAdmin,
    wrap(async (req, res) => {
      const rawIds = Array.isArray(req.body?.variantIds) ? req.body.variantIds : [];
      const idSet = new Set(
        rawIds.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0)
      );
      if (idSet.size === 0) {
        return res.status(400).json({ ok: false, error: "variantIds array is required." });
      }
      const result = await mutateDb((db) => {
        const before = db.products.length;
        db.products = db.products.filter((p) => !idSet.has(Number(p.cheaptoolsVariantId)));
        const removedCount = before - db.products.length;
        return { save: removedCount > 0, allowShrink: removedCount > 0, removedCount, remainingCount: db.products.length };
      });
      return res.json({ ok: true, ...result });
    })
  );

  app.post(
    "/api/admin/cheaptools/remove-all",
    requireAdmin,
    wrap(async (_req, res) => {
      const startedAt = performance.now();
      const result = await mutateDb((db) => {
        const before = db.products.length;
        db.products = db.products.filter(
          (p) => !(p && (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0))
        );
        const removedCount = before - db.products.length;
        if (!db.migrations || typeof db.migrations !== "object") db.migrations = {};
        db.migrations.cheaptoolsSeededV1 = true;
        return { save: removedCount > 0, allowShrink: removedCount > 0, removedCount, remainingCount: db.products.length };
      });
      metric("cheaptools.removed_all", 1, { outcome: result.removedCount > 0 ? "success" : "noop" });
      metric("cheaptools.remove_all_duration_ms", performance.now() - startedAt);
      return res.json({ ok: true, ...result });
    })
  );
}
