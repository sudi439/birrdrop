import crypto from "crypto";
import { metric } from "@vercel/functions";
import {
  claimRedisDedupKey,
  invalidateCatalogCaches,
  loadDb,
  loadStateOnly,
  mutateCatalog,
  mutateDb,
  withRedisLock as defaultWithRedisLock
} from "./db.js";
import { calculateNiceEtbPrice } from "./pricing.js";
import { enqueueJob, sendTelegramMessageDirect } from "./queue.js";
import { restoreProductStockOnRefund } from "./stock.js";
import { buildOrderDeliveredHtml, lookupProductForOrder } from "./telegramNotify.js";
import {
  FULFILLMENT_STATES,
  HOLD_REASONS,
  isInsufficientSupplierBalanceError,
  runIdempotentOrderDispatch
} from "./orderDispatch.js";

const DEFAULT_BULK_EPIN_BASE = "https://bulkepin.com/api/public/v1";

export const getBulkEpinBaseUrl = () =>
  String(process.env.BULK_EPIN_BASE_URL || DEFAULT_BULK_EPIN_BASE).trim().replace(/\/+$/, "");

export const getBulkEpinApiKey = () => String(process.env.BULK_EPIN_API_KEY || "").trim();

export const getBulkEpinWebhookSecret = () =>
  String(process.env.BULK_EPIN_WEBHOOK_SECRET || "").trim();

export const isBulkEpinConfigured = () => Boolean(getBulkEpinApiKey());

// Short in-memory cache for read-heavy balance / catalog calls
const memCache = new Map();
function getCache(key) {
  const hit = memCache.get(key);
  if (!hit || Date.now() > hit.expiresAt) {
    if (hit) memCache.delete(key);
    return null;
  }
  return hit.value;
}
function setCache(key, value, ttlMs = 60_000) {
  memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

async function callBulkEpinApi(
  endpoint,
  { method = "GET", headers = null, body = null, timeoutMs = 10_000, retries = undefined, retryDelayMs = null } = {}
) {
  const apiKey = getBulkEpinApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      transient: false,
      data: { error: "BULK_EPIN_API_KEY is not configured on the server." }
    };
  }

  const normalizedMethod = String(method || "GET").trim().toUpperCase();
  // Safety-by-default: only idempotent GET requests default to 1 retry; non-GET mutations default to 0.
  const effectiveRetries =
    retries !== undefined
      ? Math.max(0, Math.floor(Number(retries) || 0))
      : normalizedMethod === "GET"
      ? 1
      : 0;

  const url = `${getBulkEpinBaseUrl()}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
  const maxAttempts = Math.max(1, Math.min(3, effectiveRetries + 1));

  let lastRes = { ok: false, status: 503, transient: true, data: { error: "Upstream unavailable" } };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: normalizedMethod,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          "User-Agent": "BirrDrop/1.0 (+https://birrdrop.com)",
          ...(body !== null ? { "Content-Type": "application/json" } : {}),
          ...(headers && typeof headers === "object" ? headers : {})
        },
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal
      });
      const text = await res.text().catch(() => "");
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text.slice(0, 300) };
        }
      }
      const isTransient = res.status === 503 || res.status === 502 || res.status === 504 || res.status === 429;
      lastRes = { ok: res.ok, status: res.status, transient: isTransient, data };
      if (res.ok || !isTransient || attempt >= maxAttempts) {
        return lastRes;
      }
    } catch (err) {
      lastRes = {
        ok: false,
        status: 503,
        transient: true,
        data: { error: err?.name === "AbortError" ? "Bulk Epin request timed out." : err?.message || "Network error" }
      };
      if (attempt >= maxAttempts) {
        return lastRes;
      }
    } finally {
      clearTimeout(timer);
    }
    const delayMs =
      Number.isFinite(Number(retryDelayMs)) && Number(retryDelayMs) >= 0
        ? Number(retryDelayMs)
        : 350 * attempt;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return lastRes;
}

export async function ping() {
  const res = await callBulkEpinApi("/ping", { method: "GET", timeoutMs: 6000, retries: 0 });
  return {
    ok: res.ok,
    status: res.status,
    data: res.data
  };
}

export async function getBalance({ forceRefresh = false } = {}) {
  if (!isBulkEpinConfigured()) {
    return { ok: false, configured: false, balanceUsd: null, error: "BULK_EPIN_API_KEY not configured." };
  }
  if (!forceRefresh) {
    const cached = getCache("balance");
    if (cached) return { ...cached, cached: true };
  }
  const res = await callBulkEpinApi("/balance", { method: "GET", timeoutMs: 6000, retries: 1 });
  if (!res.ok) {
    return {
      ok: false,
      configured: true,
      status: res.status,
      balanceUsd: null,
      error: res.data?.error || res.data?.message || `HTTP ${res.status}`
    };
  }
  const raw = res.data?.balance_usd ?? res.data?.balance ?? res.data?.data?.balance_usd ?? res.data?.data?.balance;
  const balanceUsd = Number.isFinite(Number(raw)) ? Number(raw) : null;
  const result = {
    ok: true,
    configured: true,
    balanceUsd,
    currency: String(res.data?.currency || "USD").toUpperCase(),
    raw: res.data
  };
  setCache("balance", result, 45_000);
  return { ...result, cached: false };
}

const DIRECT_OFFER_KINDS = new Set([
  "telegram-stars",
  "telegram-premium",
  "steam-topup"
]);

function extractItemRegion(item) {
  const direct = String(item?.region || "").trim();
  if (direct) return direct;
  const note = String(item?.note || "");
  const noteMatch = note.match(/Region:\s*([^\r\n]+)/i);
  if (noteMatch && noteMatch[1]) return noteMatch[1].trim();
  const name = String(item?.name || item?.title || "");
  const parenMatch = name.match(/\(([^()]{2,24})\)\s*$/);
  if (parenMatch && parenMatch[1]) return parenMatch[1].trim();
  return "";
}

function normalizeProductItem(item, kind) {
  if (!item || typeof item !== "object") return null;
  const id = String(
    item.category_id ?? item.game_id ?? item.manual_service_id ?? item.id ?? item.slug ?? ""
  ).trim();
  if (!id) return null;
  const name = String(item.name || item.title || id).trim();
  const region = extractItemRegion(item);
  return {
    ...item,
    id,
    name,
    kind,
    region,
    platform: String(item.platform || "").trim(),
    note: String(item.note || "").trim(),
    imageurl: item.imageurl || item.image || null,
    region_restriction: Boolean(item.region_restriction)
  };
}

export async function listProducts(kind = "topups", search = "", { refresh = false } = {}) {
  const normKind = normalizeBulkEpinKind(kind);
  const normSearch = String(search || "").trim();
  const cacheKey = `products:${normKind}:${normSearch.toLowerCase()}`;
  if (!refresh) {
    const cached = getCache(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const limit = 200;
  const maxPages = 10;
  const allItems = [];
  let total = null;
  let offset = 0;
  let lastStatus = 200;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams();
    params.set("kind", normKind);
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    if (normSearch) params.set("search", normSearch);

    const res = await callBulkEpinApi(`/products?${params.toString()}`, {
      method: "GET",
      timeoutMs: 12_000,
      retries: 1
    });
    lastStatus = res.status || 502;
    if (!res.ok) {
      return {
        ok: false,
        status: lastStatus,
        kind: normKind,
        total: 0,
        items: [],
        products: [],
        error: res.data?.error || res.data?.message || `HTTP ${lastStatus}`
      };
    }

    const pageItems = Array.isArray(res.data?.items)
      ? res.data.items
      : Array.isArray(res.data?.products)
      ? res.data.products
      : Array.isArray(res.data?.data)
      ? res.data.data
      : [];

    if (Number.isFinite(Number(res.data?.total))) {
      total = Number(res.data.total);
    }

    for (const rawItem of pageItems) {
      const normalized = normalizeProductItem(rawItem, normKind);
      if (normalized) allItems.push(normalized);
    }

    if (pageItems.length < limit) break;
    offset += pageItems.length;
    if (total !== null && offset >= total) break;
  }

  const result = {
    ok: true,
    status: lastStatus,
    kind: normKind,
    total: total !== null ? total : allItems.length,
    items: allItems,
    products: allItems
  };
  setCache(cacheKey, result, 120_000);
  return { ...result, cached: false };
}

export function normalizeBulkEpinRequiredFields(rawFields) {
  if (!Array.isArray(rawFields)) return [];
  const seen = new Set();
  const out = [];
  for (const f of rawFields) {
    if (!f) continue;
    if (typeof f === "string") {
      const key = f.trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const label = key
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
      out.push({
        key,
        label,
        type: "text",
        required: true,
        placeholder: `Enter ${label}`,
        options: null
      });
      continue;
    }
    if (typeof f === "object") {
      const key = String(f.key || f.name || f.id || "").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const fallbackLabel = key
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
      const label = String(f.label || f.title || fallbackLabel).trim();
      const type = String(f.type || "text").trim().toLowerCase();
      const options = Array.isArray(f.options)
        ? f.options
            .map((opt) =>
              typeof opt === "string"
                ? { value: opt, label: opt }
                : opt && typeof opt === "object"
                ? {
                    value: String(opt.value ?? opt.id ?? opt.label ?? "").trim(),
                    label: String(opt.label ?? opt.name ?? opt.value ?? "").trim()
                  }
                : null
            )
            .filter((o) => o && o.value)
        : null;
      out.push({
        key,
        label,
        type: options && options.length > 0 ? "select" : type || "text",
        required: f.required !== false,
        placeholder: String(f.placeholder || f.hint || `Enter ${label}`).trim(),
        ...(options && options.length > 0 ? { options } : {})
      });
    }
  }
  return out;
}

export function resolveBulkEpinPricingConfig(db = null, overrides = {}) {
  const base = db?.bulkepinConfig || db?.fazercardsConfig || db?.cheaptoolsConfig || {};
  const fallback = db?.fazercardsConfig || db?.cheaptoolsConfig || {};
  const rateRaw = Number(
    overrides.exchangeRateEtb ??
      overrides.rate ??
      base.exchangeRateEtb ??
      base.rate ??
      fallback.exchangeRateEtb ??
      200
  );
  const rate = Number.isFinite(rateRaw) && rateRaw > 0 && rateRaw <= 10000 ? rateRaw : 200;
  const markupMode =
    overrides.markupMode === "flat" || base.markupMode === "flat" ? "flat" : "percent";
  const markupRaw = Number(
    overrides.profitMarginPct ??
      overrides.markupValue ??
      base.profitMarginPct ??
      base.markupValue ??
      fallback.profitMarginPct ??
      fallback.markupValue ??
      25
  );
  const markupValue = Number.isFinite(markupRaw) && markupRaw >= 0 ? markupRaw : 25;
  return { rate, markupMode, markupValue };
}

export function computeBulkEpinEtbPrice(priceUsd, config = {}) {
  return calculateNiceEtbPrice(priceUsd, {
    rate: config.rate ?? config.exchangeRateEtb ?? 200,
    markupMode: config.markupMode || "percent",
    markupValue: config.markupValue ?? config.profitMarginPct ?? 25
  });
}

const INTERNAL_BULKEPIN_PARAM_KEYS = new Set([
  "quantity",
  "months",
  "currency",
  "amount",
  "offer_id",
  "category_id",
  "card_id",
  "game_id",
  "key_id"
]);

const CODE_ONLY_BULKEPIN_KINDS = new Set(["giftcards", "gamekeys"]);

export function filterBuyerBulkEpinFields(fields = [], kind = "topups") {
  const normKind = normalizeBulkEpinKind(kind);
  const filtered = (Array.isArray(fields) ? fields : []).filter((f) => {
    const k = String(f?.key || f?.name || "").trim().toLowerCase();
    return Boolean(k) && !INTERNAL_BULKEPIN_PARAM_KEYS.has(k);
  });
  if (CODE_ONLY_BULKEPIN_KINDS.has(normKind)) {
    return [];
  }
  return filtered;
}

export async function getOffers(kind = "topups", id = "", { retries = 1, retryDelayMs = null } = {}) {
  const normKind = normalizeBulkEpinKind(kind);
  const params = new URLSearchParams();
  if (normKind) params.set("kind", normKind);
  if (id && !DIRECT_OFFER_KINDS.has(normKind)) params.set("id", String(id).trim());
  const qs = params.toString();
  const res = await callBulkEpinApi(`/offers${qs ? `?${qs}` : ""}`, {
    method: "GET",
    timeoutMs: 12_000,
    retries,
    retryDelayMs
  });
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      transient: Boolean(res.transient || res.status === 503),
      offers: [],
      fields: [],
      error: res.data?.error || res.data?.message || `HTTP ${res.status}`
    };
  }

  // Extract root required fields from ui.fields, fields, or required_params (for direct-offer kinds)
  const rawRootFields = Array.isArray(res.data?.ui?.fields) && res.data.ui.fields.length > 0
    ? res.data.ui.fields
    : Array.isArray(res.data?.fields) && res.data.fields.length > 0
    ? res.data.fields
    : [];

  let fields = filterBuyerBulkEpinFields(normalizeBulkEpinRequiredFields(rawRootFields), normKind);
  if (fields.length === 0 && !CODE_ONLY_BULKEPIN_KINDS.has(normKind) && Array.isArray(res.data?.required_params)) {
    const userParams = res.data.required_params.filter(
      (p) => p && !INTERNAL_BULKEPIN_PARAM_KEYS.has(String(p.name || p.key || "").trim().toLowerCase())
    );
    fields = filterBuyerBulkEpinFields(normalizeBulkEpinRequiredFields(userParams), normKind);
  }

  // Direct-offer kind: telegram-stars (priced per star)
  if (normKind === "telegram-stars" && Number(res.data?.price_per_star_usd) > 0) {
    const perStar = Number(res.data.price_per_star_usd);
    const starTiers = [50, 100, 250, 500, 1000, 2500];
    const offers = starTiers.map((qty) => ({
      offer_id: String(qty),
      name: `${qty} Telegram Stars`,
      price_usd: Math.round(qty * perStar * 10000) / 10000,
      stock: null,
      inStock: true,
      fields,
      raw: { quantity: qty, price_per_star_usd: perStar }
    }));
    return { ok: true, status: res.status, transient: false, offers, fields, raw: res.data };
  }

  // Direct-offer kind: steam-topup (rates map by currency)
  if (normKind === "steam-topup" && res.data?.rates && typeof res.data.rates === "object") {
    const usdRate = Number(res.data.rates.USD ?? 1) || 1;
    const amounts = [5, 10, 20, 25, 50, 100];
    const offers = amounts.map((amt) => ({
      offer_id: `usd_${amt}`,
      name: `Steam Wallet $${amt} USD`,
      price_usd: Math.round(amt * usdRate * 10000) / 10000,
      stock: null,
      inStock: true,
      fields,
      raw: { currency: "USD", amount: amt, rate: usdRate }
    }));
    return { ok: true, status: res.status, transient: false, offers, fields, raw: res.data };
  }

  const rawOffers = Array.isArray(res.data?.offers)
    ? res.data.offers
    : Array.isArray(res.data?.items)
    ? res.data.items
    : Array.isArray(res.data?.data)
    ? res.data.data
    : [];

  const offers = rawOffers.map((o) => {
    const months = Number(o.months || 0);
    const offerId = String(
      o.offer_id ?? o.card_id ?? o.key_id ?? o.id ?? (months > 0 ? `${months}m` : "")
    ).trim();
    const defaultName =
      months > 0 ? `Telegram Premium (${months} Months)` : offerId;
    const priceUsd = Number(o.price_usd ?? o.price ?? 0);
    const hasStock = o.stock !== undefined && o.stock !== null;
    const stock = hasStock ? Math.max(0, Math.floor(Number(o.stock))) : null;
    const offerRawFields =
      Array.isArray(o.ui?.fields) && o.ui.fields.length > 0
        ? o.ui.fields
        : Array.isArray(o.fields) && o.fields.length > 0
        ? o.fields
        : null;
    const offerFields = offerRawFields
      ? filterBuyerBulkEpinFields(normalizeBulkEpinRequiredFields(offerRawFields), normKind)
      : fields;
    return {
      offer_id: offerId,
      name: String(o.name ?? o.title ?? defaultName).trim(),
      price_usd: Number.isFinite(priceUsd) ? priceUsd : 0,
      stock,
      inStock: o.available === false ? false : hasStock ? stock > 0 : true,
      fields: offerFields,
      raw: o
    };
  });
  return { ok: true, status: res.status, transient: false, offers, fields, raw: res.data };
}

function normalizeBulkEpinKind(rawKind) {
  const k = String(rawKind || "topups").trim().toLowerCase();
  if (k === "topup" || k === "topups") return "topups";
  if (k === "gift_card" || k === "giftcard" || k === "giftcards") return "giftcards";
  if (k === "gamekey" || k === "gamekeys" || k === "game_key" || k === "game_keys") return "gamekeys";
  if (k === "telegram-stars" || k === "telegram_stars") return "telegram-stars";
  if (k === "telegram-premium" || k === "telegram_premium") return "telegram-premium";
  if (k === "steam-topup" || k === "steam_topup") return "steam-topup";
  return k || "topups";
}

function parseAccountFields(targetAccount, fieldKey = "player_id", extraFieldKey = null) {
  const raw = String(targetAccount || "").trim();
  const fields = {};
  if (!raw) return fields;

  if (extraFieldKey) {
    // Support "123456789 (1234)" or "123456789|1234" or "123456789 1234"
    const paren = raw.match(/^([^\s(|]+)\s*\(([^)]+)\)$/);
    if (paren) {
      fields[fieldKey] = paren[1].trim();
      fields[extraFieldKey] = paren[2].trim();
      return fields;
    }
    const split = raw.split(/[|,:;]+/).map((s) => s.trim()).filter(Boolean);
    if (split.length >= 2) {
      fields[fieldKey] = split[0];
      fields[extraFieldKey] = split[1];
      return fields;
    }
  }

  fields[fieldKey] = raw;
  return fields;
}

/**
 * Build a clean Bulk Epin /quote or /orders request body.
 * Cleanly supports `topups` (`category_id`, `offer_id`, `fields`) and extends cleanly
 * for `giftcards`, `gamekeys`, `telegram-stars`, and `telegram-premium`.
 * Explicit `fields` object (`{ [key]: value }`) always takes precedence over parsed `targetAccount`.
 */
export function buildBulkEpinOrderParams(
  mapping,
  { targetAccount = "", fields: explicitFields = null, quantity = 1, birrDropOrderId = null, extraFields = null } = {}
) {
  const kind = normalizeBulkEpinKind(mapping?.kind);
  const productKey = String(mapping?.productKey || "").trim();
  const offerId = String(mapping?.offerId || "").trim();
  const qty = Math.max(1, Math.floor(Number(quantity) || 1));

  const cleanExplicit = {};
  if (explicitFields && typeof explicitFields === "object" && !Array.isArray(explicitFields)) {
    for (const [k, v] of Object.entries(explicitFields)) {
      const ck = String(k || "").trim();
      const cv = String(v ?? "").trim();
      if (ck && cv) cleanExplicit[ck] = cv;
    }
  }
  const hasExplicit = Object.keys(cleanExplicit).length > 0;

  const base = {
    kind,
    product_key: productKey || kind,
    quantity: qty,
    params: {}
  };

  if (kind === "topups") {
    const parsedFields = hasExplicit
      ? cleanExplicit
      : parseAccountFields(
          targetAccount,
          mapping?.fieldKey || "player_id",
          mapping?.extraFieldKey || null
        );
    base.params = {
      category_id: productKey,
      offer_id: offerId,
      fields: {
        ...parsedFields,
        ...(extraFields && typeof extraFields === "object" ? extraFields : {})
      }
    };
  } else if (kind === "giftcards") {
    base.params = {
      category_id: productKey,
      ...(offerId ? { card_id: offerId } : {}),
      ...(hasExplicit
        ? {
            fields: {
              ...cleanExplicit,
              ...(extraFields && typeof extraFields === "object" ? extraFields : {})
            }
          }
        : {})
    };
  } else if (kind === "gamekeys") {
    base.params = {
      game_id: productKey,
      ...(offerId ? { offer_id: offerId } : {}),
      ...(hasExplicit
        ? {
            fields: {
              ...cleanExplicit,
              ...(extraFields && typeof extraFields === "object" ? extraFields : {})
            }
          }
        : {})
    };
  } else if (kind === "telegram-stars" || kind === "telegram-premium") {
    const cleanUsername = String(
      cleanExplicit.telegram_username || cleanExplicit.username || targetAccount || ""
    )
      .trim()
      .replace(/^@+/, "");
    const extraObj = extraFields && typeof extraFields === "object" ? extraFields : {};
    if (kind === "telegram-stars") {
      const starQty = Number(offerId) > 0 ? Number(offerId) : qty;
      base.params = {
        telegram_username: cleanUsername,
        quantity: starQty,
        ...extraObj
      };
    } else {
      const monthsMatch = String(offerId || "").match(/(\d+)/);
      const months = monthsMatch ? Number(monthsMatch[1]) : 3;
      base.params = {
        telegram_username: cleanUsername,
        months,
        ...extraObj
      };
    }
  } else if (kind === "steam-topup") {
    const amtMatch = String(offerId || "").match(/(\d+(?:\.\d+)?)/);
    const amount = amtMatch ? Number(amtMatch[1]) : 5;
    base.params = {
      steamLogin: String(cleanExplicit.steamLogin || targetAccount || "").trim(),
      currency: "USD",
      amount,
      ...(extraFields && typeof extraFields === "object" ? extraFields : {})
    };
  } else {
    base.params = {
      ...(productKey ? { category_id: productKey } : {}),
      ...(offerId ? { offer_id: offerId } : {}),
      ...(hasExplicit
        ? {
            fields: {
              ...cleanExplicit,
              ...(extraFields && typeof extraFields === "object" ? extraFields : {})
            }
          }
        : targetAccount
        ? {
            fields: parseAccountFields(
              targetAccount,
              mapping?.fieldKey || "player_id",
              mapping?.extraFieldKey || null
            )
          }
        : {})
    };
  }

  if (birrDropOrderId) {
    // Deterministic 8-80 char idempotency_key
    const cleanOrd = String(birrDropOrderId).trim().replace(/[^a-zA-Z0-9_-]/g, "-");
    base.idempotency_key = `birrdrop-${cleanOrd}`.slice(0, 80);
  }

  return base;
}

export async function quoteOrder(payload) {
  // Retry once on transient HTTP 503 (never confuse transient 503 with out-of-stock)
  const res = await callBulkEpinApi("/quote", {
    method: "POST",
    body: payload,
    timeoutMs: 8000,
    retries: 1
  });
  if (!res.ok) {
    const insufficientBalance = isInsufficientSupplierBalanceError({
      status: res.status,
      code: res.data?.code || res.data?.error_code || "",
      error: res.data?.error || "",
      message: res.data?.message || ""
    });
    return {
      ok: false,
      status: res.status,
      transient: Boolean(res.transient || res.status === 503),
      canPay: false,
      supplierCanPay: false,
      insufficientBalance,
      available: insufficientBalance ? true : false,
      totalUsd: null,
      error: res.data?.error || res.data?.message || `Bulk Epin quote failed (HTTP ${res.status})`
    };
  }
  const qObj =
    res.data?.quote && typeof res.data.quote === "object"
      ? res.data.quote
      : res.data?.data && typeof res.data.data === "object"
      ? res.data.data
      : res.data || {};
  const supplierCanPay =
    qObj.can_pay !== undefined
      ? Boolean(qObj.can_pay)
      : res.data?.can_pay !== undefined
      ? Boolean(res.data.can_pay)
      : true;
  const rawTotal = qObj.total_usd ?? qObj.price_usd ?? res.data?.total_usd ?? res.data?.price_usd;
  const totalUsd = Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null;
  const available =
    qObj.available !== undefined
      ? Boolean(qObj.available)
      : qObj.in_stock !== undefined
      ? Boolean(qObj.in_stock)
      : res.data?.available !== undefined
      ? Boolean(res.data.available)
      : true;
  const insufficientBalance = Boolean(available && !supplierCanPay);

  return {
    ok: true,
    status: res.status,
    transient: false,
    canPay: supplierCanPay && available,
    supplierCanPay,
    insufficientBalance,
    available,
    totalUsd,
    raw: res.data
  };
}

export async function createOrder(payload) {
  // CRITICAL: NEVER auto-retry POST /orders (retries: 0). If a timeout or 5xx occurs after
  // Bulk Epin accepted the top-up, a retry can credit the customer's UID twice.
  // Send Idempotency-Key header in addition to body.idempotency_key for defense in depth.
  const idempotencyHeader = String(payload?.idempotency_key || "").trim();
  const res = await callBulkEpinApi("/orders", {
    method: "POST",
    headers: idempotencyHeader ? { "Idempotency-Key": idempotencyHeader } : null,
    body: payload,
    timeoutMs: 22_000,
    retries: 0
  });
  return res;
}

export async function getOrder(supplierOrderId, { timeoutMs = 7000 } = {}) {
  const cleanId = String(supplierOrderId || "").trim();
  if (!cleanId) {
    return { ok: false, status: 400, transient: false, data: { error: "Missing Bulk Epin order ID." } };
  }
  return callBulkEpinApi(`/orders/${encodeURIComponent(cleanId)}`, {
    method: "GET",
    timeoutMs,
    retries: 1
  });
}

export function classifyBulkEpinStatus(rawStatus) {
  const s = String(rawStatus || "").trim().toLowerCase();
  if (["completed", "delivered", "success", "succeeded", "done", "fulfilled"].includes(s)) {
    return "delivered";
  }
  if (["failed", "failure", "error", "cancelled", "canceled", "rejected", "refunded", "refund"].includes(s)) {
    return "failed";
  }
  if (["submitted", "sent"].includes(s)) {
    return "submitted";
  }
  if (["pending", "processing", "created", "queued", "in_progress", "paid"].includes(s)) {
    return "processing";
  }
  return "unknown";
}

function extractBulkEpinDeliveredCode(orderObj, rootData) {
  const candidates = [
    orderObj?.codes,
    orderObj?.delivery?.codes,
    orderObj?.delivery?.code,
    orderObj?.delivery?.pin,
    orderObj?.delivery,
    rootData?.codes,
    rootData?.delivery
  ];
  for (const item of candidates) {
    if (!item) continue;
    if (typeof item === "string" && item.trim()) return item.trim();
    if (Array.isArray(item) && item.length > 0) {
      const joined = item
        .map((c) => {
          if (typeof c === "string") return c.trim();
          if (c && typeof c === "object") {
            return String(c.code || c.pin || c.serial || c.value || "").trim();
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
      if (joined) return joined;
    }
    if (typeof item === "object") {
      const val = item.code || item.pin || item.key || item.voucher || item.value;
      if (typeof val === "string" && val.trim()) return val.trim();
    }
  }
  return null;
}

export function interpretBulkEpinOrderResponse(apiRes) {
  const data = apiRes?.data || {};
  const supplierOrder =
    data.order && typeof data.order === "object"
      ? data.order
      : data.data?.order && typeof data.data.order === "object"
      ? data.data.order
      : data.data && typeof data.data === "object" && (data.data.id || data.data.order_id)
      ? data.data
      : data;

  const supplierOrderId =
    String(supplierOrder?.id ?? supplierOrder?.order_id ?? data.order_id ?? data.id ?? "").trim() || null;
  const rawStatus = String(supplierOrder?.status ?? data.status ?? "").trim().toLowerCase();
  const classified = classifyBulkEpinStatus(rawStatus);
  const deliveredCode = extractBulkEpinDeliveredCode(supplierOrder, data);
  const delivery = supplierOrder?.delivery ?? data.delivery ?? null;
  const codes = Array.isArray(supplierOrder?.codes)
    ? supplierOrder.codes
    : Array.isArray(data.codes)
    ? data.codes
    : null;

  const errorCode =
    String(
      supplierOrder?.error_code ||
        supplierOrder?.code ||
        data.error_code ||
        data.code ||
        data.error ||
        ""
    ).trim() || "";

  const errorMessage =
    String(
      supplierOrder?.failure_reason ||
        supplierOrder?.reason ||
        supplierOrder?.error ||
        supplierOrder?.message ||
        data.failure_reason ||
        data.reason ||
        data.error ||
        data.message ||
        ""
    ).trim() || null;

  const httpStatus = Number(apiRes?.status || 0);
  const isInsufficientBalanceHold =
    !supplierOrderId &&
    classified !== "delivered" &&
    !(apiRes.ok && data.ok !== false && (classified === "submitted" || classified === "processing")) &&
    isInsufficientSupplierBalanceError({
      status: httpStatus || (apiRes?.ok ? 200 : 0),
      code: errorCode,
      error: supplierOrder?.error || data.error || "",
      message: errorMessage || "",
      supplierOrderId
    });

  if (isInsufficientBalanceHold) {
    return {
      outcome: "held",
      holdReason: HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE,
      explicitTerminal: false,
      preCreationRejected: true,
      transient: false,
      supplierOrderId: null,
      supplierStatus: "held_insufficient_balance",
      deliveredCode: null,
      codes: null,
      delivery: null,
      error: errorMessage || "Insufficient supplier balance",
      httpStatus: httpStatus || 402
    };
  }

  if (apiRes.ok && data.ok !== false) {
    if (classified === "delivered") {
      return {
        outcome: "delivered",
        supplierOrderId,
        supplierStatus: rawStatus || "completed",
        deliveredCode,
        codes,
        delivery,
        error: null,
        httpStatus: apiRes.status
      };
    }
    if (classified === "failed") {
      return {
        outcome: "failed",
        explicitTerminal: true,
        transient: false,
        supplierOrderId,
        supplierStatus: rawStatus || "failed",
        deliveredCode: null,
        codes: null,
        delivery: null,
        error: errorMessage || "Order could not be completed by supplier.",
        httpStatus: apiRes.status
      };
    }
    if (classified === "submitted") {
      return {
        outcome: "processing",
        explicitTerminal: false,
        transient: false,
        supplierOrderId,
        supplierStatus: "submitted",
        deliveredCode: null,
        codes: null,
        delivery: null,
        error: null,
        httpStatus: apiRes.status
      };
    }
    return {
      outcome: "processing",
      explicitTerminal: false,
      transient: false,
      supplierOrderId,
      supplierStatus: "processing",
      deliveredCode: null,
      codes: null,
      delivery: null,
      error: null,
      httpStatus: apiRes.status
    };
  }

  const isTransientOrAmbiguous =
    apiRes?.transient === true ||
    !httpStatus ||
    httpStatus >= 500 ||
    httpStatus === 429 ||
    (typeof data?.raw === "string" && !rawStatus && !supplierOrderId);

  if (isTransientOrAmbiguous) {
    return {
      outcome: "processing",
      explicitTerminal: false,
      transient: true,
      supplierOrderId,
      supplierStatus: "processing",
      deliveredCode: null,
      codes: null,
      delivery: null,
      error: errorMessage || `Transient supplier response (HTTP ${httpStatus || 503}) — awaiting confirmation.`,
      httpStatus: httpStatus || 503
    };
  }

  const isDeterministicPreCreationReject =
    [400, 404, 422].includes(httpStatus) && !supplierOrderId;

  if (classified === "failed" || isDeterministicPreCreationReject) {
    return {
      outcome: "failed",
      explicitTerminal: true,
      preCreationRejected: isDeterministicPreCreationReject,
      transient: false,
      supplierOrderId,
      supplierStatus: rawStatus || "failed",
      deliveredCode: null,
      codes: null,
      delivery: null,
      error: errorMessage || `Bulk Epin rejected order (HTTP ${httpStatus}).`,
      httpStatus
    };
  }

  return {
    outcome: "processing",
    explicitTerminal: false,
    transient: true,
    supplierOrderId,
    supplierStatus: rawStatus || "processing",
    deliveredCode: null,
    codes: null,
    delivery: null,
    error: errorMessage || `Unconfirmed supplier response (HTTP ${httpStatus}) — awaiting confirmation.`,
    httpStatus
  };
}

function sanitizeBulkEpinReasonForBuyer(rawReason) {
  const cleaned = String(rawReason || "")
    .replace(/\bBulk\s*Epin\b/gi, "Fulfillment provider")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  return cleaned || "Item temporarily unavailable or rejected by game server.";
}

export function resolveBulkEpinMapping(product, pkg) {
  const productKey = String(
    pkg?.bulkepinProductKey ||
      pkg?.bulkepinCategoryId ||
      product?.bulkepinProductKey ||
      product?.bulkepinCategoryId ||
      ""
  ).trim();
  const offerId = String(
    pkg?.bulkepinOfferId || product?.bulkepinOfferId || ""
  ).trim();
  const kind = normalizeBulkEpinKind(pkg?.bulkepinKind || product?.bulkepinKind || "topups");
  const fieldKey =
    String(pkg?.bulkepinFieldKey || product?.bulkepinFieldKey || "player_id").trim() || "player_id";
  const extraFieldKey =
    String(pkg?.bulkepinExtraFieldKey || product?.bulkepinExtraFieldKey || "").trim() || null;

  const isPrimaryBulkEpin =
    product?.supplier === "bulkepin" ||
    product?.fulfillmentType === "auto_bulkepin" ||
    pkg?.supplier === "bulkepin";

  const hasMapping = Boolean(productKey && (offerId || kind !== "topups"));
  const enabled = isPrimaryBulkEpin && hasMapping;
  const failoverReady = !enabled && hasMapping;

  const requiredFields = normalizeBulkEpinRequiredFields(
    Array.isArray(pkg?.requiredFields) && pkg.requiredFields.length > 0
      ? pkg.requiredFields
      : Array.isArray(product?.requiredFields)
      ? product.requiredFields
      : []
  );

  return {
    enabled,
    failoverReady,
    kind,
    productKey,
    offerId,
    fieldKey,
    extraFieldKey,
    requiredFields
  };
}

function resolveMiniAppBaseUrl() {
  const raw = String(
    process.env.MINI_APP_URL || process.env.PUBLIC_APP_URL || "https://birrdrop.vercel.app"
  )
    .trim()
    .replace(/\/+$/, "");
  return /^https:\/\//i.test(raw) ? raw : "https://birrdrop.vercel.app";
}

function formatOrderTargetLine(order) {
  const fieldsObj =
    order?.fields && typeof order.fields === "object" && !Array.isArray(order.fields)
      ? order.fields
      : null;
  const targetVal = fieldsObj
    ? Object.values(fieldsObj)
        .map((v) => String(v ?? "").trim())
        .filter(Boolean)
        .join(" · ")
    : String(order?.targetAccount || order?.playerId || "").trim();
  const nick = String(order?.verifiedNickname || "").trim();
  if (!targetVal && !nick) return "";
  if (targetVal && nick) return `Account: ${targetVal} (${nick})`;
  return `Account: ${targetVal || nick}`;
}

export function buildBulkEpinBuyerTelegramMessage(order, outcome, reason = null, product = null) {
  const itemLabel =
    [order?.productName, order?.packageLabel].filter(Boolean).join(" — ") || "Digital Item";
  const appUrl = resolveMiniAppBaseUrl();

  if (outcome === "failed") {
    const amountStr = Number(order?.priceEtb || 0).toLocaleString("en-US");
    const safeReason = sanitizeBulkEpinReasonForBuyer(reason || order?.refundReason);
    const text = [
      `↩️ Order Refunded — BirrDrop`,
      ``,
      `Your order for ${itemLabel} could not be completed, and ${amountStr} ETB has been automatically refunded to your BirrDrop wallet.`,
      ``,
      `Order ID: ${order.id}`,
      `Reason: ${safeReason}`
    ].join("\n");
    const replyMarkup = {
      inline_keyboard: [
        [{ text: "Open Wallet in BirrDrop", web_app: { url: `${appUrl}/?tab=wallet` } }]
      ]
    };
    return { statusKey: "refunded", text, parseMode: null, replyMarkup };
  }

  if (outcome === "delivered") {
    const { html } = buildOrderDeliveredHtml({
      order,
      product,
      heading: "Order Delivered — BirrDrop"
    });
    const replyMarkup = {
      inline_keyboard: [
        [{ text: "View Order in BirrDrop", web_app: { url: `${appUrl}/?tab=orders` } }]
      ]
    };
    return { statusKey: "completed", text: html, parseMode: "HTML", replyMarkup };
  }

  return null;
}

export async function notifyBulkEpinBuyerTelegram(order, outcome, reason = null, product = null) {
  try {
    const chatId = String(order?.telegramId || "").trim();
    if (!/^-?\d{5,}$/.test(chatId)) {
      return { sent: false, skipped: true, reason: "invalid_chat_id" };
    }

    const resolvedProduct =
      outcome === "delivered" ? await lookupProductForOrder(order, product) : product;
    const built = buildBulkEpinBuyerTelegramMessage(order, outcome, reason, resolvedProduct);
    if (!built) {
      return { sent: false, skipped: true, reason: "non_terminal_status" };
    }

    const safeOrderKey = String(order.id || "ord").replace(/[^a-zA-Z0-9_-]/g, "-");
    // Share the unified order_completed dedup key for delivered messages so instant checkout never sends two DMs
    const dedupKey =
      built.statusKey === "completed"
        ? `birrdrop:tgnotify:order_completed:${safeOrderKey}`
        : `tg:notified:${safeOrderKey}:${built.statusKey}`;
    const claimed = await claimRedisDedupKey(dedupKey, 7 * 86_400).catch(() => true);
    if (!claimed) {
      return { sent: false, duplicate: true, dedupKey };
    }

    // Send directly first (tight 4.5s timeout) so buyer receives the DM immediately
    const directRes = await sendTelegramMessageDirect({
      chatId,
      text: built.text,
      parseMode: built.parseMode || null,
      replyMarkup: built.replyMarkup,
      disableWebPagePreview: true,
      timeoutMs: 4500
    });

    if (directRes?.ok) {
      return { sent: true, direct: true, dedupKey };
    }

    // Only fall back to QStash retries if the direct Telegram API call failed/timed out
    if (directRes?.retryable !== false) {
      await enqueueJob(
        "notify-telegram",
        {
          chatId,
          text: built.text,
          parseMode: built.parseMode || null,
          replyMarkup: built.replyMarkup,
          disableWebPagePreview: true,
          orderId: order.id,
          kind: built.statusKey
        },
        {
          deduplicationId: `bd-tg-${built.statusKey}-${safeOrderKey}`,
          retries: 3
        }
      ).catch(() => {});
      return { sent: false, queuedRetry: true, dedupKey, error: directRes?.error };
    }

    return { sent: false, error: directRes?.error || "telegram_send_failed", dedupKey };
  } catch (err) {
    console.warn("[bulkepin] Buyer Telegram notification failed:", err?.message || err);
    return { sent: false, error: "telegram_notify_exception" };
  }
}

export function applyBulkEpinOutcome(
  db,
  order,
  interpreted,
  { source = "submit", autoBuyMode = false } = {}
) {
  const nowIso = new Date().toISOString();
  order.fulfillmentType = "auto_bulkepin";
  const nextSupplierStatus = interpreted.supplierStatus || order.bulkepin?.status || "processing";
  const resolvedSupplierOrderId = interpreted.supplierOrderId || order.bulkepin?.orderId || order.bulkepinOrderId || null;
  order.bulkepinOrderId = resolvedSupplierOrderId;
  order.bulkepin = {
    ...(order.bulkepin || {}),
    orderId: resolvedSupplierOrderId,
    status: nextSupplierStatus,
    dispatchedAt: order.bulkepin?.dispatchedAt || order.dispatchClaimedAt || nowIso,
    submittedAt:
      nextSupplierStatus === "submitted"
        ? order.bulkepin?.submittedAt || nowIso
        : order.bulkepin?.submittedAt || null,
    codes: interpreted.codes || order.bulkepin?.codes || null,
    delivery: interpreted.delivery || order.bulkepin?.delivery || null,
    error: interpreted.error || null,
    httpStatus: interpreted.httpStatus || order.bulkepin?.httpStatus || null,
    lastSource: source,
    updatedAt: nowIso
  };

  if (
    interpreted.outcome === "held" ||
    interpreted.holdReason === HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE
  ) {
    order.status = "Processing";
    order.fulfillmentState = FULFILLMENT_STATES.PENDING;
    order.holdReason = HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE;
    order.dispatchFailedPreCreation = true;
    order.processingAt = order.processingAt || nowIso;
    order.autoBuyFailed = true;
    order.autoBuyError = "Insufficient supplier balance";
    order.note = "Order confirmed — preparing your digital item.";
    order.bulkepinOrderId = null;
    order.bulkepin = {
      ...(order.bulkepin || {}),
      orderId: null,
      status: "held_insufficient_balance",
      error: String(interpreted.error || "Insufficient supplier balance").slice(0, 220),
      httpStatus: interpreted.httpStatus || order.bulkepin?.httpStatus || null,
      lastSource: source,
      updatedAt: nowIso
    };
    return {
      refunded: false,
      held: true,
      holdReason: HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE,
      newlyDelivered: false,
      walletBalance: null
    };
  }

  if (interpreted.outcome === "delivered") {
    const newlyDelivered = order.status !== "Delivered";
    order.status = "Delivered";
    order.fulfillmentState = FULFILLMENT_STATES.COMPLETED;
    order.holdReason = null;
    order.dispatchFailedPreCreation = false;
    order.fulfilledAt = order.fulfilledAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) order.autoFulfilled = true;
    if (interpreted.deliveredCode) {
      order.voucherCode = interpreted.deliveredCode;
      order.deliveredCode = interpreted.deliveredCode;
    }
    order.note = "Delivered automatically by BirrDrop.";
    return { refunded: false, newlyDelivered, walletBalance: null };
  }

  if (interpreted.outcome !== "failed" || interpreted.explicitTerminal !== true) {
    order.status = "Processing";
    order.fulfillmentState = FULFILLMENT_STATES.PROCESSING;
    order.holdReason = null;
    order.dispatchFailedPreCreation = false;
    order.processingAt = order.processingAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = interpreted.transient ? String(interpreted.error || "").slice(0, 220) || null : null;
    if (autoBuyMode) order.autoFulfilled = true;
    order.note = "Order confirmed — preparing your digital item.";
    return { refunded: false, newlyDelivered: false, walletBalance: null };
  }

  // Explicit terminal Failed / Cancelled / Refunded -> idempotent single-credit wallet refund
  order.fulfillmentState = FULFILLMENT_STATES.FAILED;
  order.holdReason = null;
  order.dispatchFailedPreCreation = Boolean(
    interpreted.preCreationRejected === true && !resolvedSupplierOrderId
  );
  const rawFailureReason = String(interpreted.error || "Order rejected by supplier").trim().slice(0, 220);
  const buyerFailureReason = sanitizeBulkEpinReasonForBuyer(rawFailureReason);

  if (autoBuyMode) {
    order.autoBuyFailed = true;
    order.autoBuyError = rawFailureReason;
  }

  let walletBalance = null;
  let refundedNow = false;
  const canRefund =
    !order.walletRefunded &&
    !order.refundedAt &&
    !order.refundTxId &&
    order.status !== "Refunded" &&
    order.status !== "Delivered";

  if (canRefund) {
    const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
    if (user) {
      const prevBalance = Number.isFinite(Number(user.walletBalance)) ? Number(user.walletBalance) : 0;
      const refundAmount = Number(order.priceEtb || 0);
      const nextBalance = Number((prevBalance + refundAmount).toFixed(2));
      const refundTxId = `REF-${Date.now()}-${crypto.randomInt(100, 999)}`;
      user.walletBalance = nextBalance;
      walletBalance = nextBalance;
      order.walletRefunded = true;
      order.refundedAt = nowIso;
      order.refundTxId = refundTxId;
      if (!Array.isArray(user.transactions)) user.transactions = [];
      user.transactions.unshift({
        id: refundTxId,
        type: "credit",
        amount: refundAmount,
        previousBalance: prevBalance,
        newBalance: nextBalance,
        note: `Order ${order.id} auto-refunded: ${buyerFailureReason}`,
        source: "order_refund",
        orderId: order.id,
        createdAt: nowIso
      });
      refundedNow = true;
    }
    const product = db.products.find((p) => p.id === order.productId);
    if (product) {
      restoreProductStockOnRefund(product, order.packageId, db);
    }
  } else {
    const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
    walletBalance = user ? user.walletBalance : null;
  }

  if (order.status !== "Delivered") {
    order.status = "Refunded";
    order.refundedAt = order.refundedAt || nowIso;
    order.refundReason = buyerFailureReason;
    order.bulkepin.refundReason = rawFailureReason;
    order.note = `Refunded ${Number(
      order.priceEtb || 0
    ).toLocaleString("en-US")} ETB to your BirrDrop wallet. Reason: ${buyerFailureReason}`;
  }
  return { refunded: refundedNow, newlyDelivered: false, walletBalance, refundReason: buyerFailureReason };
}

export async function executeBulkEpinFulfillmentForOrder(
  birrDropOrderId,
  mapping,
  targetAccount,
  {
    autoBuyMode = false,
    telegramId = null,
    fields = null,
    allowRetryAfterPreCreationFailure = false,
    onBeforeDispatch = null,
    dispatchDeps = {}
  } = {}
) {
  const payload = buildBulkEpinOrderParams(mapping, {
    targetAccount,
    fields,
    quantity: 1,
    birrDropOrderId
  });

  const effectiveCreateOrder = dispatchDeps.createOrder || createOrder;
  const effectiveMutateDb = dispatchDeps.mutateDb || mutateDb;
  const effectiveLoadDb = dispatchDeps.loadDb || loadDb;
  const effectiveWithRedisLock = dispatchDeps.withRedisLock || defaultWithRedisLock;

  const coordinated = await runIdempotentOrderDispatch({
    orderId: birrDropOrderId,
    vendor: "bulkepin",
    allowRetryAfterPreCreationFailure,
    deps: dispatchDeps,
    onBeforeDispatch: (db, order, nowIso) => {
      order.fulfillmentType = "auto_bulkepin";
      order.holdReason = null;
      order.autoBuyFailed = false;
      order.autoBuyError = null;
      order.bulkepin = {
        ...(order.bulkepin || {}),
        kind: mapping?.kind || order.bulkepin?.kind || "topups",
        productKey: mapping?.productKey || order.bulkepin?.productKey || "",
        offerId: mapping?.offerId || order.bulkepin?.offerId || "",
        fieldKey: mapping?.fieldKey || order.bulkepin?.fieldKey || "player_id",
        ...(fields ? { fields } : {}),
        idempotencyKey: payload.idempotency_key || `birrdrop-${order.id}`,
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
      const apiRes = await effectiveCreateOrder(payload);
      const interpreted = interpretBulkEpinOrderResponse(apiRes);
      return { apiRes, interpreted };
    },
    finalizeFn: async ({ apiRes, interpreted }, { order: preTransitionOrder } = {}) => {
      const applyUpdate = () =>
        effectiveMutateDb((db) => {
          let order = db.orders.find((o) => o.id === birrDropOrderId);
          if (!order) {
            if (!preTransitionOrder) {
              return { save: false, order: null, walletBalance: null, refunded: false, newlyDelivered: false };
            }
            order = structuredClone(preTransitionOrder);
            db.orders.unshift(order);
            console.error(
              `[order-dispatch] RECOVERED_MISSING_ORDER orderId=${birrDropOrderId} vendor=bulkepin supplierOrderId=${interpreted?.supplierOrderId || "none"}`
            );
          }
          const outcome = applyBulkEpinOutcome(db, order, interpreted, {
            source: "submit",
            autoBuyMode
          });
          const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
          const product = (db.products || []).find((p) => p && String(p.id) === String(order.productId)) || null;
          return {
            save: true,
            order,
            product,
            refunded: outcome.refunded,
            held: Boolean(outcome.held),
            newlyDelivered: outcome.newlyDelivered,
            walletBalance: user ? user.walletBalance : outcome.walletBalance
          };
        });

      let finalized;
      if (interpreted.outcome === "failed") {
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

      return {
        order: finalized.order,
        product: finalized.product,
        walletBalance: finalized.walletBalance,
        refunded: finalized.refunded,
        held: Boolean(finalized.held),
        newlyDelivered: finalized.newlyDelivered,
        interpreted,
        upstreamStatus: apiRes.status,
        supplierOrderId: interpreted.supplierOrderId || null,
        preCreationRejected: Boolean(interpreted.preCreationRejected === true && !interpreted.supplierOrderId)
      };
    }
  });

  if (coordinated.blocked) {
    metric("bulkepin.order_dispatch_blocked", 1, {
      code: coordinated.code || "blocked",
      kind: mapping?.kind || "topups"
    });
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
        outcome: "processing",
        explicitTerminal: false,
        transient: Boolean(coordinated.unavailable),
        supplierOrderId: coordinated.order?.bulkepin?.orderId || null,
        supplierStatus: coordinated.order?.bulkepin?.status || "processing",
        error: coordinated.error
      },
      upstreamStatus: coordinated.status || 409
    };
  }

  if (!dispatchDeps.skipNotifications) {
    if (coordinated.refunded && coordinated.order) {
      await notifyBulkEpinBuyerTelegram(coordinated.order, "failed", coordinated.order.refundReason).catch(() => {});
    } else if (coordinated.newlyDelivered && coordinated.order) {
      await notifyBulkEpinBuyerTelegram(coordinated.order, "delivered", null, coordinated.product).catch(() => {});
    }
  }

  metric("bulkepin.order_fulfilled", 1, {
    outcome: coordinated.interpreted.outcome === "failed" ? "refunded" : coordinated.interpreted.outcome,
    kind: mapping.kind
  });

  return {
    order: coordinated.order,
    walletBalance: coordinated.walletBalance,
    refunded: coordinated.refunded,
    held: Boolean(coordinated.held || coordinated.interpreted?.outcome === "held"),
    claimReleased: Boolean(coordinated.claimReleased),
    interpreted: coordinated.interpreted,
    upstreamStatus: coordinated.upstreamStatus
  };
}

const pollInFlight = new Map();
const lastPolledMap = new Map();

export async function syncSingleBulkEpinOrder(
  birrDropOrderId,
  { cooldownMs = 5000, timeoutMs = 6000, source = "auto_poll", supplierOrderIdOverride = null } = {}
) {
  const cleanOrderId = String(birrDropOrderId || "").trim();
  if (!cleanOrderId || !isBulkEpinConfigured()) {
    return { checked: false, updated: false, order: null };
  }

  if (pollInFlight.has(cleanOrderId)) {
    return pollInFlight.get(cleanOrderId);
  }

  const run = (async () => {
    const db = await loadDb({ bypassCache: true });
    const existing = (db.orders || []).find(
      (o) =>
        String(o.id) === cleanOrderId ||
        (supplierOrderIdOverride && String(o.bulkepin?.orderId || "") === String(supplierOrderIdOverride))
    );
    if (!existing) return { checked: false, updated: false, order: null };
    if (existing.status !== "Processing") {
      return { checked: false, updated: false, order: existing };
    }

    const supplierOrderId = String(supplierOrderIdOverride || existing.bulkepin?.orderId || "").trim();
    if (!supplierOrderId) {
      return { checked: false, updated: false, order: existing };
    }

    const now = Date.now();
    const memLast = lastPolledMap.get(existing.id) || 0;
    const dbLast = existing.bulkepin?.lastPolledAt
      ? new Date(existing.bulkepin.lastPolledAt).getTime()
      : 0;
    const lastPolled = Math.max(memLast, Number.isFinite(dbLast) ? dbLast : 0);
    if (cooldownMs > 0 && now - lastPolled < cooldownMs) {
      return { checked: false, updated: false, throttled: true, order: existing };
    }

    if (cooldownMs > 0) {
      const pollLockTtlSec = Math.max(3, Math.ceil(cooldownMs / 1000));
      const claimedPoll = await claimRedisDedupKey(
        `birrdrop:lock:be-poll:${String(existing.id).replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        pollLockTtlSec
      );
      if (!claimedPoll) {
        return { checked: false, updated: false, throttled: true, order: existing };
      }
    }

    lastPolledMap.set(existing.id, now);
    const upstreamRes = await getOrder(supplierOrderId, { timeoutMs }).catch(() => null);
    if (!upstreamRes || !upstreamRes.ok) {
      return { checked: true, updated: false, upstreamFailed: true, order: existing };
    }

    const interpreted = interpretBulkEpinOrderResponse(upstreamRes);
    const applyPollUpdate = () =>
      mutateDb((draft) => {
        const target = draft.orders.find((o) => String(o.id) === String(existing.id));
        if (!target) return { save: false, order: null, updated: false, walletBalance: null };

        const nowIso = new Date().toISOString();
        target.bulkepin = {
          ...(target.bulkepin || {}),
          lastPolledAt: nowIso
        };

        if (target.status !== "Processing") {
          return { save: false, order: target, updated: false, walletBalance: null };
        }

        if (interpreted.outcome === "delivered" || interpreted.outcome === "failed") {
          const outcome = applyBulkEpinOutcome(draft, target, interpreted, { source });
          const product =
            (db.products || []).find((p) => p && String(p.id) === String(target.productId)) || null;
          return {
            save: true,
            order: target,
            product,
            updated: true,
            outcome: interpreted.outcome,
            refunded: outcome.refunded,
            newlyDelivered: outcome.newlyDelivered,
            walletBalance: outcome.walletBalance
          };
        }

        const prevSupStatus = target.bulkepin?.status || "processing";
        if (interpreted.supplierStatus) {
          target.bulkepin.status = interpreted.supplierStatus;
          if (interpreted.supplierStatus === "submitted" && !target.bulkepin.submittedAt) {
            target.bulkepin.submittedAt = nowIso;
          }
        }
        const statusChanged = prevSupStatus !== target.bulkepin.status;
        return {
          save: true,
          order: target,
          updated: statusChanged,
          outcome: interpreted.outcome,
          walletBalance: null
        };
      });

    let mutated;
    if (interpreted.outcome === "failed" && existing.telegramId) {
      const lockRes = await defaultWithRedisLock(
        `birrdrop:lock:wallet:${String(existing.telegramId)}`,
        15,
        applyPollUpdate
      );
      mutated = lockRes.locked ? lockRes.value : await applyPollUpdate();
    } else {
      mutated = await applyPollUpdate();
    }

    if (mutated.refunded && mutated.order) {
      await notifyBulkEpinBuyerTelegram(mutated.order, "failed", mutated.order.refundReason).catch(() => {});
    } else if (mutated.newlyDelivered && mutated.order) {
      await notifyBulkEpinBuyerTelegram(mutated.order, "delivered", null, mutated.product).catch(() => {});
    }

    return {
      checked: true,
      updated: Boolean(mutated.updated),
      outcome: mutated.outcome || interpreted.outcome,
      refunded: Boolean(mutated.refunded),
      walletBalance: mutated.walletBalance,
      order: mutated.order || existing
    };
  })();

  pollInFlight.set(cleanOrderId, run);
  try {
    return await run;
  } finally {
    pollInFlight.delete(cleanOrderId);
  }
}

export async function syncPendingBulkEpinOrders({
  telegramId = null,
  maxOrders = 5,
  minIntervalMs = 15_000,
  timeoutMs = 5500,
  source = "auto_poll"
} = {}) {
  if (!isBulkEpinConfigured()) return { checked: 0, delivered: 0, failed: 0 };
  const db = await loadStateOnly({ bypassCache: true });
  const now = Date.now();
  const candidates = (db.orders || []).filter((o) => {
    if (!o || o.status !== "Processing") return false;
    if (telegramId !== null && String(o.telegramId) !== String(telegramId)) return false;
    if (!o.bulkepin?.orderId) return false;
    const lastPolled = o.bulkepin?.lastPolledAt
      ? new Date(o.bulkepin.lastPolledAt).getTime()
      : 0;
    if (Number.isFinite(lastPolled) && now - lastPolled < minIntervalMs) return false;
    return true;
  });

  if (candidates.length === 0) return { checked: 0, delivered: 0, failed: 0 };

  const results = await Promise.all(
    candidates
      .slice(0, maxOrders)
      .map((ord) =>
        syncSingleBulkEpinOrder(ord.id, { cooldownMs: minIntervalMs, timeoutMs, source }).catch(
          () => null
        )
      )
  );

  let checked = 0;
  let delivered = 0;
  let failed = 0;
  for (const res of results) {
    if (res?.checked) checked++;
    if (res?.updated && res?.outcome === "delivered") delivered++;
    if (res?.updated && res?.outcome === "failed") failed++;
  }
  return { checked, delivered, failed };
}

/**
 * Verify Bulk Epin HMAC-SHA256 webhook signature (`x-bulkepin-signature: sha256=<hex>`).
 * Fails closed when secret or signature header is missing or invalid.
 */
export function verifyBulkEpinWebhookSignature(rawBody, signatureHeader, secret = getBulkEpinWebhookSecret()) {
  const cleanSecret = String(secret || "").trim();
  if (!cleanSecret) return { verified: false, reason: "missing_secret" };
  const sig = String(signatureHeader || "").trim().toLowerCase();
  if (!sig) return { verified: false, reason: "missing_signature" };

  const hex = crypto
    .createHmac("sha256", cleanSecret)
    .update(rawBody, "utf8")
    .digest("hex")
    .toLowerCase();
  const expected = `sha256=${hex}`;

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { verified: true };
  }
  return { verified: false, reason: "signature_mismatch" };
}

/**
 * Express handler for POST /api/webhooks/bulkepin.
 * - Verifies x-bulkepin-signature (fail closed 401)
 * - Responds 200 OK to webhook.test
 * - Deduplicates event_id in Upstash Redis
 * - Always awaits enqueueJob(...) before responding 200 OK so Vercel Serverless
 *   never cuts off the QStash publish.
 */
export async function handleBulkEpinWebhook(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const rawBody =
    typeof req.rawBody === "string"
      ? req.rawBody
      : typeof req.body === "string"
      ? req.body
      : JSON.stringify(req.body || {});

  const sigHeader = req.headers?.["x-bulkepin-signature"] || "";
  const sigCheck = verifyBulkEpinWebhookSignature(rawBody, sigHeader);
  if (!sigCheck.verified) {
    metric("bulkepin.webhook_received", 1, { outcome: "unauthorized" });
    return res.status(401).json({ ok: false, error: "Invalid Bulk Epin webhook signature." });
  }

  let payload = req.body;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON payload." });
    }
  }
  payload = payload && typeof payload === "object" ? payload : {};

  const event = String(payload.event || req.headers?.["x-bulkepin-event"] || "").trim();
  const eventId = String(payload.event_id || req.headers?.["x-bulkepin-event-id"] || "").trim();
  const data = payload.data && typeof payload.data === "object" ? payload.data : payload;

  if (event === "webhook.test") {
    metric("bulkepin.webhook_received", 1, { outcome: "test" });
    return res.status(200).json({ ok: true, received: "webhook.test" });
  }

  const effectiveEventId =
    eventId ||
    `sha256:${crypto.createHash("sha256").update(`bulkepin:${rawBody}`, "utf8").digest("hex")}`;
  const dedupKey = `birrdrop:webhook:bulkepin:${effectiveEventId.replace(/[^a-zA-Z0-9_:-]/g, "_")}`;
  const claimed = await claimRedisDedupKey(dedupKey, 86_400);
  if (!claimed) {
    metric("bulkepin.webhook_received", 1, { outcome: "duplicate" });
    return res.status(200).json({ ok: true, duplicate: true, eventId: effectiveEventId });
  }

  const supplierOrderId = String(data.order_id ?? data.id ?? "").trim();
  const rawIdem = String(data.idempotency_key ?? data.external_id ?? "").trim();
  const birrDropOrderId = rawIdem.startsWith("birrdrop-") ? rawIdem.slice("birrdrop-".length) : rawIdem;

  if (event === "order.status_changed" || supplierOrderId || birrDropOrderId) {
    // Fast direct processing right inside the webhook handler (skips QStash round-trip delay)
    let directOk = false;
    try {
      const syncRes = await syncSingleBulkEpinOrder(birrDropOrderId || supplierOrderId, {
        cooldownMs: 0,
        timeoutMs: 4500,
        source: "bulkepin_webhook",
        supplierOrderIdOverride: supplierOrderId || null
      });
      directOk = Boolean(syncRes && !syncRes.upstreamFailed);
    } catch (err) {
      console.warn("[bulkepin-webhook] direct sync failed, falling back to QStash:", err?.message || err);
    }

    // Only fall back to QStash retries if direct processing failed/timed out
    if (!directOk) {
      await enqueueJob(
        "sync-bulkepin-order",
        {
          orderId: birrDropOrderId || supplierOrderId,
          supplierOrderId,
          source: "bulkepin_webhook"
        },
        {
          deduplicationId: eventId
            ? `bd-be-wh-${eventId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48)}`
            : undefined,
          retries: 3
        }
      ).catch(() => {});
    }
  }

  metric("bulkepin.webhook_received", 1, { outcome: "accepted", event: event || "unknown" });
  return res.status(200).json({ ok: true, accepted: true, event: event || "order.status_changed" });
}

/**
 * Sync live Bulk Epin USD prices, availability/stock, and requiredFields for all
 * active Bulk Epin-linked products in the BirrDrop catalog.
 * Treats HTTP 503 as transient (never wipes stock on 503).
 */
export async function syncImportedBulkEpinStockAndPrices({
  recalculatePrices = true,
  productId = ""
} = {}) {
  if (!isBulkEpinConfigured()) {
    return {
      ok: false,
      status: 503,
      syncedProducts: 0,
      updatedPackages: 0,
      warnings: ["BULK_EPIN_API_KEY is not configured."]
    };
  }

  const targetProductId = String(productId || "").trim();
  const preDb = await loadDb({ bypassCache: true });
  const pricingCfg = resolveBulkEpinPricingConfig(preDb);
  const targetsMap = new Map();

  for (const prod of preDb.products || []) {
    if (!prod) continue;
    if (targetProductId && String(prod.id) !== targetProductId) continue;
    const prodKey = String(prod.bulkepinProductKey || prod.bulkepinCategoryId || "").trim();
    const prodKind = normalizeBulkEpinKind(prod.bulkepinKind || "topups");
    if (prodKey) {
      targetsMap.set(`${prodKind}::${prodKey}`, { kind: prodKind, id: prodKey });
    }
    for (const pkg of prod.packages || []) {
      const pkKey = String(pkg?.bulkepinProductKey || pkg?.bulkepinCategoryId || "").trim();
      const pkKind = normalizeBulkEpinKind(pkg?.bulkepinKind || prodKind);
      if (pkKey) {
        targetsMap.set(`${pkKind}::${pkKey}`, { kind: pkKind, id: pkKey });
      }
    }
  }

  if (targetsMap.size === 0) {
    return { ok: true, status: 200, syncedProducts: 0, updatedPackages: 0, warnings: [] };
  }

  const offersByTarget = new Map();
  const warnings = [];
  const otherWarnings = [];
  const failed503Targets = new Set();
  const skippedCircuitTargets = new Set();

  const BATCH_SIZE = 2;
  const BATCH_DELAY_MS = 400;
  const RETRY_503_DELAY_MS = 1500;
  const CIRCUIT_BREAKER_THRESHOLD = 3;

  const targetEntries = Array.from(targetsMap.entries());
  let failed503Count = 0;
  let circuitBroken = false;

  for (let i = 0; i < targetEntries.length; i += BATCH_SIZE) {
    if (circuitBroken) {
      for (let j = i; j < targetEntries.length; j++) {
        skippedCircuitTargets.add(targetEntries[j][0]);
      }
      break;
    }

    if (i > 0) {
      await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
    }

    const batch = targetEntries.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async ([mapKey, target]) => {
        let res = await getOffers(target.kind, target.id, { retries: 0 });
        if (!res.ok && res.status === 503) {
          await new Promise((r) => setTimeout(r, RETRY_503_DELAY_MS));
          res = await getOffers(target.kind, target.id, { retries: 0 });
        }
        return { mapKey, target, res };
      })
    );

    for (const { mapKey, target, res } of batchResults) {
      if (res.ok) {
        offersByTarget.set(mapKey, res);
      } else if (res.status === 503 || res.transient) {
        failed503Count++;
        failed503Targets.add(mapKey);
        if (failed503Count >= CIRCUIT_BREAKER_THRESHOLD) {
          circuitBroken = true;
        }
      } else {
        otherWarnings.push(`Bulk Epin ${target.kind}/${target.id}: ${res.error || `HTTP ${res.status}`}`);
      }
    }
  }

  // Count Bulk Epin products impacted by 503 failures or circuit-breaker skips (all preserve last known stock)
  const impactedTargetKeys = new Set([...failed503Targets, ...skippedCircuitTargets]);
  let affected503ProductCount = 0;
  if (impactedTargetKeys.size > 0) {
    for (const prod of preDb.products || []) {
      if (!prod) continue;
      if (targetProductId && String(prod.id) !== targetProductId) continue;
      const prodKey = String(prod.bulkepinProductKey || prod.bulkepinCategoryId || "").trim();
      const prodKind = normalizeBulkEpinKind(prod.bulkepinKind || "topups");
      const prodImpacted = prodKey && impactedTargetKeys.has(`${prodKind}::${prodKey}`);
      const pkgImpacted = (prod.packages || []).some((pkg) => {
        const pkKey = String(pkg?.bulkepinProductKey || pkg?.bulkepinCategoryId || "").trim();
        const pkKind = normalizeBulkEpinKind(pkg?.bulkepinKind || prodKind);
        return pkKey && impactedTargetKeys.has(`${pkKind}::${pkKey}`);
      });
      if (prodImpacted || pkgImpacted) {
        affected503ProductCount++;
      }
    }
    const countLabel = affected503ProductCount || impactedTargetKeys.size;
    warnings.push(
      `Bulk Epin API temporarily unavailable (HTTP 503) — showing last known stock for ${countLabel} product${
        countLabel === 1 ? "" : "s"
      }`
    );
  }
  warnings.push(...otherWarnings);

  if (offersByTarget.size === 0) {
    return {
      ok: true,
      status: 200,
      syncedProducts: 0,
      updatedPackages: 0,
      warnings,
      circuitBroken,
      failed503Count,
      affected503ProductCount
    };
  }

  const nowIso = new Date().toISOString();
  const mutated = await mutateCatalog((db) => {
    let syncedProducts = 0;
    let updatedPackages = 0;

    for (const prod of db.products || []) {
      if (!prod) continue;
      if (targetProductId && String(prod.id) !== targetProductId) continue;
      const prodKey = String(prod.bulkepinProductKey || prod.bulkepinCategoryId || "").trim();
      const prodKind = normalizeBulkEpinKind(prod.bulkepinKind || "topups");
      const prodMapKey = prodKey ? `${prodKind}::${prodKey}` : "";
      const prodOffersRes = prodMapKey ? offersByTarget.get(prodMapKey) : null;

      let touchedProd = false;
      let anyInStock = false;
      let totalStock = 0;

      const isCodeOnlyKind = CODE_ONLY_BULKEPIN_KINDS.has(prodKind);
      if (isCodeOnlyKind) {
        const hadBadFields =
          Array.isArray(prod.requiredFields) &&
          prod.requiredFields.some((f) =>
            INTERNAL_BULKEPIN_PARAM_KEYS.has(String(f?.key || "").trim().toLowerCase())
          );
        if (hadBadFields || prod.requiresId === true) {
          prod.requiredFields = [];
          prod.requiresId = false;
          prod.inputType = "none";
          prod.inputLabel = null;
          prod.inputPlaceholder = null;
          if (!prod.deliveryMode || prod.deliveryMode === "uid_topup") {
            prod.deliveryMode = "redeem_code";
          }
          touchedProd = true;
        }
      } else if (prodOffersRes && Array.isArray(prodOffersRes.fields) && prodOffersRes.fields.length > 0) {
        const cleanRootFields = filterBuyerBulkEpinFields(prodOffersRes.fields, prodKind);
        if (cleanRootFields.length > 0) {
          prod.requiredFields = cleanRootFields;
          if (cleanRootFields[0]?.key) {
            prod.bulkepinFieldKey = cleanRootFields[0].key;
          }
          if (cleanRootFields[1]?.key) {
            prod.bulkepinExtraFieldKey = cleanRootFields[1].key;
          }
          prod.requiresId = true;
          touchedProd = true;
        }
      }

      for (const pkg of prod.packages || []) {
        if (!pkg) continue;
        const pkKey = String(pkg.bulkepinProductKey || pkg.bulkepinCategoryId || prodKey).trim();
        const pkKind = normalizeBulkEpinKind(pkg.bulkepinKind || prodKind);
        const pkOfferId = String(pkg.bulkepinOfferId || "").trim();
        if (!pkKey || !pkOfferId) {
          if (pkg.inStock !== false && (pkg.stock === undefined || pkg.stock > 0)) {
            anyInStock = true;
            totalStock += typeof pkg.stock === "number" ? pkg.stock : 50;
          }
          continue;
        }

        const res = offersByTarget.get(`${pkKind}::${pkKey}`);
        if (!res) {
          // Transient error or 503 -> preserve existing stock & prices untouched
          if (pkg.inStock !== false && (pkg.stock === undefined || pkg.stock > 0)) {
            anyInStock = true;
            totalStock += typeof pkg.stock === "number" ? pkg.stock : 50;
          }
          continue;
        }

        touchedProd = true;
        const matched = (res.offers || []).find(
          (o) => String(o.offer_id || "").trim().toLowerCase() === pkOfferId.toLowerCase()
        );

        if (!matched) {
          pkg.inStock = false;
          pkg.stock = 0;
          updatedPackages++;
          continue;
        }

        const nextInStock = pkg.manualOutOfStock === true ? false : matched.inStock !== false;
        const nextStock =
          pkg.manualOutOfStock === true
            ? typeof pkg.stock === "number"
              ? pkg.stock
              : 99
            : nextInStock
            ? typeof matched.stock === "number"
              ? matched.stock
              : 99
            : 0;
        pkg.inStock = nextInStock;
        pkg.stock = nextStock;
        if (!String(pkg.tag || "").trim()) {
          pkg.tag = "Standard";
        }
        if (CODE_ONLY_BULKEPIN_KINDS.has(pkKind)) {
          if (Array.isArray(pkg.requiredFields) && pkg.requiredFields.length > 0) {
            delete pkg.requiredFields;
          }
        } else {
          const cleanPkgFields = filterBuyerBulkEpinFields(
            Array.isArray(matched.fields) && matched.fields.length > 0 ? matched.fields : res.fields,
            pkKind
          );
          if (cleanPkgFields.length > 0) {
            pkg.requiredFields = cleanPkgFields;
          }
        }

        if (matched.price_usd > 0) {
          pkg.baseCostUsd = matched.price_usd;
          pkg.wholesaleUsd = matched.price_usd;
          if (recalculatePrices && prod.manualPriceLock !== true && pkg.manualPriceLock !== true) {
            const nextEtb = computeBulkEpinEtbPrice(matched.price_usd, pricingCfg);
            if (nextEtb > 0) pkg.priceEtb = nextEtb;
          }
        }

        if (nextInStock) {
          anyInStock = true;
          totalStock += nextStock;
        }
        updatedPackages++;
      }

      if (touchedProd) {
        prod.supplierInStock = anyInStock;
        if (prod.manualOutOfStock === true) {
          prod.inStock = false;
          prod.outOfStock = true;
          prod.availableStock = 0;
        } else {
          prod.inStock = anyInStock;
          prod.outOfStock = !anyInStock;
          prod.stock = anyInStock ? Math.max(1, totalStock) : 0;
          prod.availableStock = prod.stock;
        }
        prod.lastSyncedAt = nowIso;
        syncedProducts++;
      }
    }

    return { save: syncedProducts > 0 || updatedPackages > 0, syncedProducts, updatedPackages };
  });

  if (mutated.syncedProducts > 0 || mutated.updatedPackages > 0) {
    await invalidateCatalogCaches().catch(() => {});
  }

  return {
    ok: true,
    status: 200,
    syncedProducts: mutated.syncedProducts,
    updatedPackages: mutated.updatedPackages,
    warnings,
    circuitBroken,
    failed503Count,
    affected503ProductCount,
    pricing: pricingCfg
  };
}

/**
 * One-click Admin importer / mapper for Bulk Epin products & offers.
 * Supports creating a new BirrDrop product OR mapping Bulk Epin offers onto an existing product.
 */
export async function importBulkEpinProduct(body = {}) {
  const kind = normalizeBulkEpinKind(body.kind || "topups");
  const productKey = String(
    body.productKey || body.id || (DIRECT_OFFER_KINDS.has(kind) ? kind : "")
  ).trim();
  const displayName = String(body.name || productKey).trim();
  const defaultBulkCategory =
    kind === "topups"
      ? "Game Top-Ups"
      : kind === "telegram-stars" || kind === "telegram-premium"
      ? "Social"
      : "Gift Cards";
  const category = String(body.category || defaultBulkCategory).trim();
  const existingProductId = String(body.existingProductId || body.targetProductId || "").trim();
  const selectedOfferIds = Array.isArray(body.offerIds)
    ? new Set(body.offerIds.map((x) => String(x || "").trim()).filter(Boolean))
    : null;

  if (!productKey) {
    return { ok: false, status: 400, error: "productKey (Bulk Epin product/category ID) is required." };
  }

  const offersRes = await getOffers(kind, productKey);
  if (!offersRes.ok) {
    return {
      ok: false,
      status: offersRes.status || 502,
      error: offersRes.error || "Could not fetch live Bulk Epin offers."
    };
  }

  const chosenOffers = (offersRes.offers || []).filter(
    (o) => o.offer_id && (!selectedOfferIds || selectedOfferIds.size === 0 || selectedOfferIds.has(o.offer_id))
  );
  if (chosenOffers.length === 0) {
    return { ok: false, status: 400, error: "No matching Bulk Epin offers selected to import." };
  }

  const nowIso = new Date().toISOString();
  const result = await mutateDb((db) => {
    const pricingCfg = resolveBulkEpinPricingConfig(db, {
      exchangeRateEtb: body.exchangeRateEtb,
      profitMarginPct: body.profitMarginPct
    });

    const isCodeOnlyKind = CODE_ONLY_BULKEPIN_KINDS.has(kind);
    const rootFields = filterBuyerBulkEpinFields(
      normalizeBulkEpinRequiredFields(
        Array.isArray(body.requiredFields) && body.requiredFields.length > 0
          ? body.requiredFields
          : offersRes.fields
      ),
      kind
    );
    const deliveryType =
      kind === "topups"
        ? "UID Top-Up"
        : kind === "telegram-stars" || kind === "telegram-premium"
        ? "Direct Delivery"
        : "Instant Code";
    const deliveryMode =
      kind === "topups"
        ? "uid_topup"
        : isCodeOnlyKind
        ? "redeem_code"
        : "manual";
    const needsId = !isCodeOnlyKind && (rootFields.length > 0 || kind === "topups" || kind.startsWith("telegram-"));

    const builtPackages = chosenOffers.map((o, idx) => {
      const pkgFields = filterBuyerBulkEpinFields(
        Array.isArray(o.fields) && o.fields.length > 0 ? o.fields : rootFields,
        kind
      );
      const priceEtb = computeBulkEpinEtbPrice(o.price_usd, pricingCfg);
      const safeId = `be-${productKey}-${o.offer_id}`
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .slice(0, 64);
      const inStock = o.inStock !== false;
      const stock = inStock ? (typeof o.stock === "number" ? o.stock : 99) : 0;
      return {
        id: safeId || `be-pkg-${idx + 1}`,
        label: o.name || o.offer_id,
        priceEtb: priceEtb > 0 ? priceEtb : 100,
        tag: "Standard",
        baseCostUsd: o.price_usd,
        wholesaleUsd: o.price_usd,
        stock,
        inStock,
        active: true,
        supplier: "bulkepin",
        bulkepinKind: kind,
        bulkepinProductKey: productKey,
        bulkepinOfferId: o.offer_id,
        bulkepinFieldKey: pkgFields[0]?.key || (isCodeOnlyKind ? "card_id" : "player_id"),
        ...(pkgFields[1]?.key ? { bulkepinExtraFieldKey: pkgFields[1].key } : {}),
        ...(pkgFields.length > 0 ? { requiredFields: pkgFields } : {})
      };
    });

    if (existingProductId) {
      const existing = (db.products || []).find((p) => String(p.id) === existingProductId);
      if (!existing) {
        return { save: false, status: 404, error: `Product "${existingProductId}" not found.` };
      }
      existing.supplier = "bulkepin";
      existing.fulfillmentType = "auto_bulkepin";
      existing.bulkepinKind = kind;
      existing.bulkepinProductKey = productKey;
      existing.bulkepinFieldKey =
        rootFields[0]?.key || (isCodeOnlyKind ? "card_id" : existing.bulkepinFieldKey || "player_id");
      if (rootFields[1]?.key) existing.bulkepinExtraFieldKey = rootFields[1].key;
      existing.requiredFields = rootFields;
      existing.requiresId = needsId;
      existing.inputType = needsId ? "uid" : "none";
      if (!needsId) {
        existing.inputLabel = null;
        existing.inputPlaceholder = null;
      }
      existing.deliveryType = deliveryType;
      existing.deliveryMode = deliveryMode;
      existing.packages = builtPackages;
      const totalStock = builtPackages.reduce((s, p) => s + (p.inStock ? p.stock : 0), 0);
      existing.stock = totalStock;
      existing.availableStock = totalStock;
      existing.inStock = totalStock > 0;
      existing.supplierInStock = totalStock > 0;
      existing.visible = true;
      existing.updatedAt = nowIso;
      return { save: true, status: 200, action: "mapped", product: existing };
    }

    const baseSlug = `be-${kind}-${productKey}`
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, 56);
    const already = (db.products || []).find((p) => p.id === baseSlug);
    const totalStock = builtPackages.reduce((s, p) => s + (p.inStock ? p.stock : 0), 0);

    const nextProduct = {
      id: already ? already.id : baseSlug || `be-${Date.now()}`,
      name: displayName,
      category,
      supplier: "bulkepin",
      fulfillmentType: "auto_bulkepin",
      deliveryType,
      deliveryMode,
      requiresId: needsId,
      inputType: needsId ? "uid" : "none",
      inputLabel: needsId ? rootFields[0]?.label || (kind.startsWith("telegram-") ? "Telegram Username" : "Player ID") : null,
      inputPlaceholder: needsId ? rootFields[0]?.placeholder || "Enter account ID" : null,
      bulkepinKind: kind,
      bulkepinProductKey: productKey,
      bulkepinFieldKey: rootFields[0]?.key || (isCodeOnlyKind ? "card_id" : "player_id"),
      ...(rootFields[1]?.key ? { bulkepinExtraFieldKey: rootFields[1].key } : {}),
      requiredFields: rootFields,
      packages: builtPackages,
      stock: totalStock,
      availableStock: totalStock,
      inStock: totalStock > 0,
      supplierInStock: totalStock > 0,
      visible: true,
      description: String(body.description || `${displayName} — Automated delivery via BirrDrop.`),
      createdAt: already?.createdAt || nowIso,
      updatedAt: nowIso
    };

    if (already) {
      Object.assign(already, nextProduct);
      return { save: true, status: 200, action: "updated", product: already };
    }

    db.products.unshift(nextProduct);
    return { save: true, status: 201, action: "created", product: nextProduct };
  });

  if (result.error) {
    return { ok: false, status: result.status || 400, error: result.error };
  }
  invalidateCatalogCaches().catch(() => {});
  return { ok: true, status: result.status || 200, action: result.action, product: result.product };
}

/**
 * Register Bulk Epin admin & webhook routes on Express app.
 */
export function registerBulkEpinRoutes(app, { wrap, requireAdmin }) {
  app.post("/api/webhooks/bulkepin", wrap(handleBulkEpinWebhook));

  app.get(
    "/api/bulkepin/ping",
    requireAdmin,
    wrap(async (_req, res) => {
      const out = await ping();
      return res.status(out.ok ? 200 : out.status || 502).json(out);
    })
  );

  app.get(
    "/api/bulkepin/balance",
    requireAdmin,
    wrap(async (req, res) => {
      const [out, db] = await Promise.all([
        getBalance({ forceRefresh: req.query?.refresh === "1" }),
        loadDb()
      ]);
      const pricing = resolveBulkEpinPricingConfig(db);
      const totalSpentUsd = Number(out?.raw?.total_spent ?? out?.raw?.totalSpent ?? 0);
      return res.status(out.ok ? 200 : out.status || 503).json({
        ...out,
        totalSpentUsd: Number.isFinite(totalSpentUsd) ? totalSpentUsd : 0,
        pricing
      });
    })
  );

  app.get(
    "/api/bulkepin/catalog",
    requireAdmin,
    wrap(async (req, res) => {
      const kind = normalizeBulkEpinKind(req.query?.kind || "topups");
      const id = String(req.query?.id || "").trim();
      const search = String(req.query?.q || req.query?.search || "").trim();
      const refresh = req.query?.refresh === "1" || req.query?.refresh === "true";
      const db = await loadDb();
      const pricing = resolveBulkEpinPricingConfig(db);

      if (DIRECT_OFFER_KINDS.has(kind)) {
        const offersRes = await getOffers(kind, "");
        if (!offersRes.ok) {
          return res.status(offersRes.status || 502).json({
            ...offersRes,
            directOffers: true,
            kind,
            pricing
          });
        }
        const enrichedOffers = (offersRes.offers || []).map((o) => ({
          ...o,
          priceEtb: computeBulkEpinEtbPrice(o.price_usd, pricing)
        }));
        return res.status(200).json({
          ...offersRes,
          directOffers: true,
          kind,
          productKey: kind,
          offers: enrichedOffers,
          pricing
        });
      }

      if (id) {
        const offersRes = await getOffers(kind, id);
        if (!offersRes.ok) {
          return res.status(offersRes.status || 502).json({ ...offersRes, pricing });
        }
        const enrichedOffers = (offersRes.offers || []).map((o) => ({
          ...o,
          priceEtb: computeBulkEpinEtbPrice(o.price_usd, pricing)
        }));
        return res.status(200).json({
          ...offersRes,
          offers: enrichedOffers,
          pricing
        });
      }

      const listRes = await listProducts(kind, search, { refresh });
      return res.status(listRes.ok ? 200 : listRes.status || 502).json({ ...listRes, pricing });
    })
  );

  app.post(
    "/api/bulkepin/sync",
    requireAdmin,
    wrap(async (req, res) => {
      const recalculatePrices = req.body?.recalculatePrices !== false;
      const productId = String(req.body?.productId || "").trim();
      const out = await syncImportedBulkEpinStockAndPrices({ recalculatePrices, productId });
      return res.status(out.status || 200).json(out);
    })
  );

  app.post(
    "/api/bulkepin/import",
    requireAdmin,
    wrap(async (req, res) => {
      const out = await importBulkEpinProduct(req.body || {});
      return res.status(out.status || 200).json(out);
    })
  );

  app.post(
    "/api/bulkepin/config",
    requireAdmin,
    wrap(async (req, res) => {
      const rateRaw = Number(req.body?.exchangeRateEtb ?? req.body?.rate ?? 200);
      const exchangeRateEtb =
        Number.isFinite(rateRaw) && rateRaw > 0 && rateRaw <= 10000 ? rateRaw : 200;
      const markupMode = req.body?.markupMode === "flat" ? "flat" : "percent";
      const markupRaw = Number(req.body?.markupValue ?? req.body?.profitMarginPct ?? 25);
      const markupValue = Number.isFinite(markupRaw) && markupRaw >= 0 ? markupRaw : 25;
      const repriceAll = Boolean(req.body?.repriceAll);
      const nowIso = new Date().toISOString();

      let repricedPackages = 0;
      await mutateDb((db) => {
        db.bulkepinConfig = {
          exchangeRateEtb,
          markupMode,
          markupValue,
          profitMarginPct: markupMode === "percent" ? markupValue : undefined,
          updatedAt: nowIso
        };
        if (repriceAll) {
          const cfg = { rate: exchangeRateEtb, markupMode, markupValue };
          for (const prod of db.products || []) {
            if (!prod) continue;
            const isBulkEpinProd =
              String(prod.supplier || "").toLowerCase() === "bulkepin" ||
              prod.fulfillmentType === "auto_bulkepin" ||
              Boolean(String(prod.bulkepinProductKey || prod.bulkepinCategoryId || "").trim());
            if (!isBulkEpinProd) continue;
            for (const pkg of prod.packages || []) {
              const usd = Number(pkg?.wholesaleUsd ?? pkg?.baseCostUsd ?? 0);
              if (Number.isFinite(usd) && usd > 0) {
                pkg.priceEtb = computeBulkEpinEtbPrice(usd, cfg);
                repricedPackages += 1;
              }
            }
          }
        }
      });

      if (repriceAll) {
        await invalidateCatalogCaches().catch(() => {});
      }

      return res.status(200).json({
        ok: true,
        config: { exchangeRateEtb, markupMode, markupValue, updatedAt: nowIso },
        repricedPackages
      });
    })
  );

  app.get(
    "/api/bulkepin/orders",
    requireAdmin,
    wrap(async (_req, res) => {
      const db = await loadDb();
      const usersById = new Map();
      for (const u of db.users || []) {
        if (u?.telegramId) usersById.set(String(u.telegramId), u);
      }

      const rawOrders = (db.orders || [])
        .filter((o) => {
          if (!o) return false;
          return (
            String(o.supplier || "").toLowerCase() === "bulkepin" ||
            o.fulfillmentType === "auto_bulkepin" ||
            Boolean(o.bulkepinOrderId)
          );
        })
        .sort((a, b) => {
          const ta = Date.parse(a.bulkepinDispatchedAt || a.createdAt || 0) || 0;
          const tb = Date.parse(b.bulkepinDispatchedAt || b.createdAt || 0) || 0;
          return tb - ta;
        });

      const counts = { completed: 0, processing: 0, pending: 0, failed: 0, refunded: 0 };
      let salesVolumeEtb = 0;
      let consumedUsd = 0;

      const orders = rawOrders.map((o) => {
        const user = usersById.get(String(o.telegramId || ""));
        const cls = classifyBulkEpinStatus(o.bulkepinStatus || o.status);
        let normalizedStatus = "processing";
        if (cls === "completed" || o.status === "Delivered") normalizedStatus = "completed";
        else if (o.status === "Refunded" || cls === "refunded") normalizedStatus = "refunded";
        else if (cls === "failed" || o.status === "Rejected" || o.status === "Failed") {
          normalizedStatus = "failed";
        } else if (o.status === "Pending" && !o.bulkepinOrderId) {
          normalizedStatus = "pending";
        }

        counts[normalizedStatus] = (counts[normalizedStatus] || 0) + 1;
        const priceEtb = Number(o.priceEtb || 0);
        const costUsdNum = Number(o.bulkepinTotalUsd ?? o.supplierCostUsd ?? NaN);
        const costUsd = Number.isFinite(costUsdNum) ? costUsdNum : null;

        if (normalizedStatus === "completed") {
          salesVolumeEtb += priceEtb;
          if (costUsd !== null) consumedUsd += costUsd;
        }

        const fieldsObj =
          o.fields && typeof o.fields === "object" && !Array.isArray(o.fields) ? o.fields : null;
        const recipientParts = fieldsObj
          ? Object.entries(fieldsObj)
              .filter(([, v]) => String(v ?? "").trim() !== "")
              .map(([k, v]) => `${k}: ${String(v).trim()}`)
          : [];
        const recipient =
          recipientParts.length > 0
            ? recipientParts.join(" · ")
            : String(o.playerId || o.targetAccount || o.email || "").trim();

        const deliveredCode = String(
          o.deliveredCode ||
            o.voucherCode ||
            (Array.isArray(o.bulkepinCodes) ? o.bulkepinCodes.join(", ") : "") ||
            ""
        ).trim();

        return {
          id: o.id,
          bulkepinOrderId: o.bulkepinOrderId || null,
          productName: o.productName || "Product",
          packageLabel: o.packageLabel || "",
          bulkepinKind: o.bulkepinKind || "",
          bulkepinProductKey: o.bulkepinProductKey || "",
          bulkepinOfferId: o.bulkepinOfferId || "",
          recipient,
          buyerName: user?.name || user?.firstName || o.customerName || "Customer",
          buyerUsername: user?.username || "",
          telegramId: o.telegramId || "",
          costUsd,
          priceEtb,
          bulkepinStatus: normalizedStatus,
          birrDropStatus: o.status || "Pending",
          deliveredCode,
          error: String(o.bulkepinError || o.supplierError || "").trim(),
          dispatchedAt: o.bulkepinDispatchedAt || o.createdAt || null
        };
      });

      return res.status(200).json({
        ok: true,
        orders,
        analytics: {
          salesVolumeEtb,
          consumedUsd: Math.round(consumedUsd * 10000) / 10000,
          counts
        }
      });
    })
  );

  app.post(
    "/api/bulkepin/orders/sync-all",
    requireAdmin,
    wrap(async (_req, res) => {
      const out = await syncPendingBulkEpinOrders({ maxOrders: 30 });
      return res.status(200).json({ ok: true, ...out });
    })
  );

  app.post(
    "/api/bulkepin/sync-order",
    requireAdmin,
    wrap(async (req, res) => {
      const orderId = String(req.body?.orderId || "").trim();
      if (!orderId) {
        return res.status(400).json({ ok: false, error: "orderId is required." });
      }
      const out = await syncSingleBulkEpinOrder(orderId);
      return res.status(out?.ok === false ? out.status || 400 : 200).json(out);
    })
  );
}
