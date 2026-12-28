import crypto from "crypto";
import { metric } from "@vercel/functions";
import {
  claimRedisDedupKey,
  loadDb,
  mutateDb,
  withRedisLock as defaultWithRedisLock
} from "./db.js";
import { enqueueJob, sendTelegramMessageDirect } from "./queue.js";
import { restoreProductStockOnRefund } from "./stock.js";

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
  { method = "GET", body = null, timeoutMs = 10_000, retries = 1 } = {}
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

  const url = `${getBulkEpinBaseUrl()}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
  const maxAttempts = Math.max(1, Math.min(3, Number(retries) + 1));

  let lastRes = { ok: false, status: 503, transient: true, data: { error: "Upstream unavailable" } };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          ...(body !== null ? { "Content-Type": "application/json" } : {})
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
    await new Promise((r) => setTimeout(r, 350 * attempt));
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

export async function listProducts(kind = "topups", search = "") {
  const params = new URLSearchParams();
  if (kind) params.set("kind", String(kind).trim());
  if (search && String(search).trim()) params.set("search", String(search).trim());
  const qs = params.toString();
  const res = await callBulkEpinApi(`/products${qs ? `?${qs}` : ""}`, {
    method: "GET",
    timeoutMs: 12_000,
    retries: 1
  });
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      items: [],
      error: res.data?.error || res.data?.message || `HTTP ${res.status}`
    };
  }
  const items = Array.isArray(res.data?.products)
    ? res.data.products
    : Array.isArray(res.data?.items)
    ? res.data.items
    : Array.isArray(res.data?.data)
    ? res.data.data
    : [];
  return { ok: true, status: res.status, items, raw: res.data };
}

export async function getOffers(kind = "topups", id = "") {
  const params = new URLSearchParams();
  if (kind) params.set("kind", String(kind).trim());
  if (id) params.set("id", String(id).trim());
  const qs = params.toString();
  const res = await callBulkEpinApi(`/offers${qs ? `?${qs}` : ""}`, {
    method: "GET",
    timeoutMs: 12_000,
    retries: 1
  });
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      offers: [],
      fields: [],
      error: res.data?.error || res.data?.message || `HTTP ${res.status}`
    };
  }
  const rawOffers = Array.isArray(res.data?.offers)
    ? res.data.offers
    : Array.isArray(res.data?.items)
    ? res.data.items
    : Array.isArray(res.data?.data)
    ? res.data.data
    : [];
  const fields = Array.isArray(res.data?.fields) ? res.data.fields : [];
  const offers = rawOffers.map((o) => {
    const offerId = String(o.offer_id ?? o.id ?? "").trim();
    const priceUsd = Number(o.price_usd ?? o.price ?? 0);
    const hasStock = o.stock !== undefined && o.stock !== null;
    const stock = hasStock ? Math.max(0, Math.floor(Number(o.stock))) : null;
    return {
      offer_id: offerId,
      name: String(o.name ?? o.title ?? offerId).trim(),
      price_usd: Number.isFinite(priceUsd) ? priceUsd : 0,
      stock,
      inStock: o.available === false ? false : hasStock ? stock > 0 : true,
      fields: Array.isArray(o.fields) ? o.fields : fields,
      raw: o
    };
  });
  return { ok: true, status: res.status, offers, fields, raw: res.data };
}

function normalizeBulkEpinKind(rawKind) {
  const k = String(rawKind || "topups").trim().toLowerCase();
  if (k === "topup" || k === "topups") return "topups";
  if (k === "gift_card" || k === "giftcard" || k === "giftcards") return "giftcards";
  if (k === "gamekey" || k === "gamekeys" || k === "game_key" || k === "game_keys") return "gamekeys";
  if (k === "telegram-stars" || k === "telegram_stars") return "telegram-stars";
  if (k === "telegram-premium" || k === "telegram_premium") return "telegram-premium";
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
 */
export function buildBulkEpinOrderParams(
  mapping,
  { targetAccount = "", quantity = 1, birrDropOrderId = null, extraFields = null } = {}
) {
  const kind = normalizeBulkEpinKind(mapping?.kind);
  const productKey = String(mapping?.productKey || "").trim();
  const offerId = String(mapping?.offerId || "").trim();
  const qty = Math.max(1, Math.floor(Number(quantity) || 1));

  const base = {
    kind,
    quantity: qty
  };

  if (kind === "topups") {
    const parsedFields = parseAccountFields(
      targetAccount,
      mapping?.fieldKey || "player_id",
      mapping?.extraFieldKey || null
    );
    const fields = {
      ...parsedFields,
      ...(extraFields && typeof extraFields === "object" ? extraFields : {})
    };
    base.category_id = productKey;
    base.offer_id = offerId;
    base.fields = fields;
  } else if (kind === "giftcards" || kind === "gamekeys") {
    base.product_id = productKey;
    if (offerId) base.offer_id = offerId;
  } else if (kind === "telegram-stars" || kind === "telegram-premium") {
    const cleanUsername = String(targetAccount || "").trim().replace(/^@+/, "");
    if (productKey) base.product_id = productKey;
    if (offerId) base.offer_id = offerId;
    base.fields = {
      username: cleanUsername,
      ...(extraFields && typeof extraFields === "object" ? extraFields : {})
    };
  } else {
    if (productKey) base.product_id = productKey;
    if (offerId) base.offer_id = offerId;
    if (targetAccount) {
      base.fields = parseAccountFields(targetAccount, mapping?.fieldKey || "player_id", mapping?.extraFieldKey || null);
    }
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
    return {
      ok: false,
      status: res.status,
      transient: Boolean(res.transient || res.status === 503),
      canPay: false,
      totalUsd: null,
      error: res.data?.error || res.data?.message || `Bulk Epin quote failed (HTTP ${res.status})`
    };
  }
  const canPay =
    res.data?.can_pay !== undefined
      ? Boolean(res.data.can_pay)
      : res.data?.data?.can_pay !== undefined
      ? Boolean(res.data.data.can_pay)
      : true;
  const rawTotal = res.data?.total_usd ?? res.data?.data?.total_usd ?? res.data?.price_usd;
  const totalUsd = Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null;
  const available =
    res.data?.available !== undefined
      ? Boolean(res.data.available)
      : res.data?.in_stock !== undefined
      ? Boolean(res.data.in_stock)
      : true;

  return {
    ok: true,
    status: res.status,
    transient: false,
    canPay: canPay && available,
    available,
    totalUsd,
    raw: res.data
  };
}

export async function createOrder(payload) {
  const res = await callBulkEpinApi("/orders", {
    method: "POST",
    body: payload,
    timeoutMs: 12_000,
    retries: 1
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
        supplierOrderId,
        supplierStatus: rawStatus || "failed",
        deliveredCode: null,
        codes: null,
        delivery: null,
        error: errorMessage || "Order could not be completed by supplier.",
        httpStatus: apiRes.status
      };
    }
    return {
      outcome: "processing",
      supplierOrderId,
      supplierStatus: rawStatus || "processing",
      deliveredCode: null,
      codes: null,
      delivery: null,
      error: null,
      httpStatus: apiRes.status
    };
  }

  return {
    outcome: "failed",
    supplierOrderId,
    supplierStatus: rawStatus || "failed",
    deliveredCode: null,
    codes: null,
    delivery: null,
    error: errorMessage || `Bulk Epin returned HTTP ${apiRes.status || 502}.`,
    httpStatus: apiRes.status || 502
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

  return {
    enabled,
    failoverReady,
    kind,
    productKey,
    offerId,
    fieldKey,
    extraFieldKey
  };
}

async function notifyBulkEpinBuyerTelegram(order, outcome, reason = null) {
  const chatId = String(order?.telegramId || "").trim();
  if (!/^-?\d{5,}$/.test(chatId)) return;
  const safeOrderKey = String(order.id || "ord").replace(/[^a-zA-Z0-9_-]/g, "-");
  const itemLabel = [order.productName, order.packageLabel].filter(Boolean).join(" — ") || "Digital Item";

  if (outcome === "failed") {
    const amountStr = Number(order.priceEtb || 0).toLocaleString("en-US");
    const safeReason = sanitizeBulkEpinReasonForBuyer(reason || order.refundReason);
    const text = [
      `↩️ Order Refunded — BirrDrop`,
      ``,
      `Your order for ${itemLabel} could not be completed, and ${amountStr} ETB has been automatically refunded to your BirrDrop wallet.`,
      ``,
      `Order ID: ${order.id}`,
      `Reason: ${safeReason}`
    ].join("\n");
    await enqueueJob(
      "notify-telegram",
      { chatId, text, disableWebPagePreview: true, orderId: order.id, kind: "refund" },
      {
        deduplicationId: `bd-tg-refund-${safeOrderKey}`,
        retries: 3,
        fallbackFn: () => sendTelegramMessageDirect({ chatId, text, disableWebPagePreview: true })
      }
    ).catch(() => {});
    return;
  }

  if (outcome === "delivered") {
    const text = [
      `✅ Order Delivered — BirrDrop`,
      ``,
      `Your order for ${itemLabel} has been delivered!`,
      `Order ID: ${order.id}`,
      `Open BirrDrop → Orders to view your receipt or code.`
    ].join("\n");
    await enqueueJob(
      "notify-telegram",
      { chatId, text, disableWebPagePreview: true, orderId: order.id, kind: "delivered" },
      {
        deduplicationId: `bd-tg-delivered-${safeOrderKey}`,
        retries: 3,
        fallbackFn: () => sendTelegramMessageDirect({ chatId, text, disableWebPagePreview: true })
      }
    ).catch(() => {});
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
  order.bulkepin = {
    ...(order.bulkepin || {}),
    orderId: interpreted.supplierOrderId || order.bulkepin?.orderId || null,
    status: interpreted.supplierStatus || order.bulkepin?.status || "processing",
    codes: interpreted.codes || order.bulkepin?.codes || null,
    delivery: interpreted.delivery || order.bulkepin?.delivery || null,
    error: interpreted.error || null,
    httpStatus: interpreted.httpStatus || order.bulkepin?.httpStatus || null,
    lastSource: source,
    updatedAt: nowIso
  };

  if (interpreted.outcome === "delivered") {
    const newlyDelivered = order.status !== "Delivered";
    order.status = "Delivered";
    order.fulfilledAt = order.fulfilledAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) order.autoFulfilled = true;
    if (interpreted.deliveredCode) {
      order.voucherCode = interpreted.deliveredCode;
    }
    order.note = "Delivered automatically by BirrDrop.";
    return { refunded: false, newlyDelivered, walletBalance: null };
  }

  if (interpreted.outcome === "processing") {
    order.status = "Processing";
    order.processingAt = order.processingAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) order.autoFulfilled = true;
    order.note = "Order confirmed — preparing your digital item.";
    return { refunded: false, newlyDelivered: false, walletBalance: null };
  }

  // Failed / Cancelled / Refunded -> idempotent single-credit wallet refund
  const rawFailureReason = String(interpreted.error || "Order rejected by supplier").trim().slice(0, 220);
  const buyerFailureReason = sanitizeBulkEpinReasonForBuyer(rawFailureReason);

  if (autoBuyMode) {
    order.autoBuyFailed = true;
    order.autoBuyError = rawFailureReason;
  }

  let walletBalance = null;
  let refundedNow = false;
  if (!order.walletRefunded) {
    const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
    if (user) {
      user.walletBalance = Number((Number(user.walletBalance || 0) + Number(order.priceEtb || 0)).toFixed(2));
      walletBalance = user.walletBalance;
      order.walletRefunded = true;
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

  order.status = "Refunded";
  order.refundedAt = order.refundedAt || nowIso;
  order.refundReason = buyerFailureReason;
  order.bulkepin.refundReason = rawFailureReason;
  order.note = `Refunded ${Number(
    order.priceEtb || 0
  ).toLocaleString("en-US")} ETB to your BirrDrop wallet. Reason: ${buyerFailureReason}`;
  return { refunded: refundedNow, newlyDelivered: false, walletBalance, refundReason: buyerFailureReason };
}

export async function executeBulkEpinFulfillmentForOrder(
  birrDropOrderId,
  mapping,
  targetAccount,
  { autoBuyMode = false, telegramId = null } = {}
) {
  const payload = buildBulkEpinOrderParams(mapping, {
    targetAccount,
    quantity: 1,
    birrDropOrderId
  });
  const apiRes = await createOrder(payload);
  const interpreted = interpretBulkEpinOrderResponse(apiRes);

  const applyUpdate = () =>
    mutateDb((db) => {
      const order = db.orders.find((o) => o.id === birrDropOrderId);
      if (!order) return { save: false, order: null, walletBalance: null, refunded: false, newlyDelivered: false };
      const outcome = applyBulkEpinOutcome(db, order, interpreted, {
        source: "submit",
        autoBuyMode
      });
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      return {
        save: true,
        order,
        refunded: outcome.refunded,
        newlyDelivered: outcome.newlyDelivered,
        walletBalance: user ? user.walletBalance : outcome.walletBalance
      };
    });

  let finalized;
  if (interpreted.outcome === "failed") {
    let targetTgId = telegramId ? String(telegramId) : "";
    if (!targetTgId) {
      const snap = await loadDb({ bypassCache: true }).catch(() => null);
      const found = snap?.orders?.find((o) => o.id === birrDropOrderId);
      if (found) targetTgId = String(found.telegramId || "");
    }
    if (targetTgId) {
      const lockRes = await defaultWithRedisLock(`birrdrop:lock:wallet:${targetTgId}`, 15, applyUpdate);
      finalized = lockRes.locked ? lockRes.value : await applyUpdate();
    } else {
      finalized = await applyUpdate();
    }
  } else {
    finalized = await applyUpdate();
  }

  if (finalized.refunded && finalized.order) {
    await notifyBulkEpinBuyerTelegram(finalized.order, "failed", finalized.order.refundReason);
  } else if (finalized.newlyDelivered && finalized.order) {
    await notifyBulkEpinBuyerTelegram(finalized.order, "delivered");
  }

  metric("bulkepin.order_fulfilled", 1, {
    outcome: interpreted.outcome === "failed" ? "refunded" : interpreted.outcome,
    kind: mapping.kind
  });

  return {
    order: finalized.order,
    walletBalance: finalized.walletBalance,
    refunded: finalized.refunded,
    interpreted,
    upstreamStatus: apiRes.status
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

    lastPolledMap.set(existing.id, now);
    const upstreamRes = await getOrder(supplierOrderId, { timeoutMs }).catch(() => null);
    if (!upstreamRes || !upstreamRes.ok) {
      return { checked: true, updated: false, order: existing };
    }

    const interpreted = interpretBulkEpinOrderResponse(upstreamRes);
    const applyPollUpdate = () =>
      mutateDb((draft) => {
        const target = draft.orders.find((o) => String(o.id) === String(existing.id));
        if (!target) return { save: false, order: null, updated: false, walletBalance: null };

        target.bulkepin = {
          ...(target.bulkepin || {}),
          lastPolledAt: new Date().toISOString()
        };

        if (target.status !== "Processing") {
          return { save: false, order: target, updated: false, walletBalance: null };
        }

        if (interpreted.outcome === "delivered" || interpreted.outcome === "failed") {
          const outcome = applyBulkEpinOutcome(draft, target, interpreted, { source });
          return {
            save: true,
            order: target,
            updated: true,
            outcome: interpreted.outcome,
            refunded: outcome.refunded,
            newlyDelivered: outcome.newlyDelivered,
            walletBalance: outcome.walletBalance
          };
        }

        if (interpreted.supplierStatus) {
          target.bulkepin.status = interpreted.supplierStatus;
        }
        return { save: true, order: target, updated: false, outcome: interpreted.outcome, walletBalance: null };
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
      await notifyBulkEpinBuyerTelegram(mutated.order, "failed", mutated.order.refundReason);
    } else if (mutated.newlyDelivered && mutated.order) {
      await notifyBulkEpinBuyerTelegram(mutated.order, "delivered");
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
  const db = await loadDb({ bypassCache: true });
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

  if (eventId) {
    const dedupKey = `birrdrop:webhook:bulkepin:${eventId.replace(/[^a-zA-Z0-9_:-]/g, "_")}`;
    const claimed = await claimRedisDedupKey(dedupKey, 86_400);
    if (!claimed) {
      metric("bulkepin.webhook_received", 1, { outcome: "duplicate" });
      return res.status(200).json({ ok: true, duplicate: true, eventId });
    }
  }

  const supplierOrderId = String(data.order_id ?? data.id ?? "").trim();
  const rawIdem = String(data.idempotency_key ?? data.external_id ?? "").trim();
  const birrDropOrderId = rawIdem.startsWith("birrdrop-") ? rawIdem.slice("birrdrop-".length) : rawIdem;

  if (event === "order.status_changed" || supplierOrderId || birrDropOrderId) {
    // Always await enqueueJob before responding 200 so Vercel doesn't freeze before QStash receives it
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
        retries: 3,
        fallbackFn: () =>
          syncSingleBulkEpinOrder(birrDropOrderId || supplierOrderId, {
            cooldownMs: 0,
            timeoutMs: 7000,
            source: "bulkepin_webhook",
            supplierOrderIdOverride: supplierOrderId || null
          })
      }
    );
  }

  metric("bulkepin.webhook_received", 1, { outcome: "accepted", event: event || "unknown" });
  return res.status(200).json({ ok: true, accepted: true, event: event || "order.status_changed" });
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
      const out = await getBalance({ forceRefresh: req.query?.refresh === "1" });
      return res.status(out.ok ? 200 : out.status || 503).json(out);
    })
  );

  app.get(
    "/api/bulkepin/catalog",
    requireAdmin,
    wrap(async (req, res) => {
      const kind = String(req.query?.kind || "topups").trim();
      const id = String(req.query?.id || "").trim();
      const search = String(req.query?.q || req.query?.search || "").trim();
      if (id) {
        const offersRes = await getOffers(kind, id);
        return res.status(offersRes.ok ? 200 : offersRes.status || 502).json(offersRes);
      }
      const listRes = await listProducts(kind, search);
      return res.status(listRes.ok ? 200 : listRes.status || 502).json(listRes);
    })
  );
}
