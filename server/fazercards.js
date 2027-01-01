import crypto from "crypto";
import { metric } from "@vercel/functions";
import {
  getAutomationSettingsFromDb,
  getRedisDurableJson,
  getSupplierVisibilityFromDb,
  isFazerCardsEnabledInDb,
  loadCatalogOnly,
  loadDb,
  loadStateOnly,
  mutateDb,
  setRedisDurableJson,
  withRedisLock as defaultWithRedisLock
} from "./db.js";
import { enqueueJob, sendTelegramMessageDirect } from "./queue.js";
import { sanitizeOrder } from "./gemini.js";
import { evaluateRegionCompatibility } from "./regionFilter.js";
import {
  CURATED_GAME_MAP,
  CURATED_GAME_SLUGS,
  isGameCategory
} from "./gamesCurated.js";
import { executeCheapToolsFulfillmentForOrder, sanitizeSupplierDescription } from "./cheaptools.js";
import {
  FULFILLMENT_STATES,
  canTransitionToDispatching,
  runIdempotentOrderDispatch
} from "./orderDispatch.js";
import { extractSupplierRedeemUrl } from "./redeemUrl.js";
import { computeProductAvailableStock, restoreProductStockOnRefund, syncOutOfStockTimestamps } from "./stock.js";
import { calculateNiceEtbPrice, resolveCustomerSellingPrice } from "./pricing.js";

const DEFAULT_FAZERCARDS_BASE = "https://reseller.fazercards.com/api/v2";
const CATALOG_CACHE_TTL_MS = 3 * 60 * 1000;

const catalogCache = new Map();

export const getFazerCardsBaseUrl = () =>
  String(process.env.FAZERCARDS_API_BASE || DEFAULT_FAZERCARDS_BASE).replace(/\/+$/, "");

export const getFazerCardsApiKey = () => String(process.env.FAZERCARDS_API_KEY || "").trim();

export async function assertFazerCardsEnabled() {
  if (String(process.env.FAZERCARDS_ENABLED || "").trim().toLowerCase() === "false") {
    const err = new Error("FazerCards is disabled by kill switch (FAZERCARDS_ENABLED=false).");
    err.code = "FAZERCARDS_DISABLED";
    err.status = 503;
    throw err;
  }
  const catalog = await loadCatalogOnly({ bypassCache: true });
  if (!isFazerCardsEnabledInDb(catalog)) {
    const err = new Error("FazerCards is disabled by admin kill switch.");
    err.code = "FAZERCARDS_DISABLED";
    err.status = 503;
    throw err;
  }
}

export function computeEtbPrice(usdPrice, config = {}) {
  const usd = Number(usdPrice);
  const rate = Number(config?.exchangeRateEtb) > 0 ? Number(config.exchangeRateEtb) : 200;
  const markupMode = config?.markupMode === "flat" ? "flat" : "percent";
  const rawMarkup =
    config?.markupValue !== undefined && config?.markupValue !== null
      ? Number(config.markupValue)
      : Number(config?.profitMarginPct);
  const markupVal = Number.isFinite(rawMarkup) && rawMarkup >= 0 ? rawMarkup : 25;
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return calculateNiceEtbPrice(usd, {
    rate,
    markupMode,
    markupValue: markupVal
  });
}

function getCache(key) {
  const hit = catalogCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CATALOG_CACHE_TTL_MS) {
    catalogCache.delete(key);
    return null;
  }
  return hit.value;
}

function setCache(key, value) {
  catalogCache.set(key, { at: Date.now(), value });
}

let accountCache = null;
let inflightAccountPromise = null;
const ACCOUNT_CACHE_TTL_MS = 20_000;

export function clearFazerCardsCache() {
  catalogCache.clear();
  accountCache = null;
}

export async function callFazerCardsApi(
  endpointPath,
  { method = "GET", headers = {}, body = undefined, timeoutMs = 12000, retries = undefined } = {}
) {
  const apiKey = getFazerCardsApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      data: {
        ok: false,
        error: "FAZERCARDS_API_KEY is not configured on the server.",
        code: "fazercards_not_configured"
      },
      timeout: false
    };
  }

  const normalizedMethod = String(method || "GET").toUpperCase();
  // Retry once automatically for idempotent GET requests on timeout / network error / 5xx / 429;
  // never auto-retry POST requests (e.g., order creation) to prevent duplicate purchases.
  const maxRetries =
    retries !== undefined
      ? Math.max(0, Math.floor(Number(retries) || 0))
      : normalizedMethod === "GET"
      ? 1
      : 0;

  const url = `${getFazerCardsBaseUrl()}${endpointPath}`;
  const reqHeaders = {
    "X-API-Key": apiKey,
    "Content-Type": "application/json",
    Accept: "application/json",
    ...headers
  };

  let lastResult = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: normalizedMethod,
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
      lastResult = { ok: res.ok, status: res.status, data, timeout: false };
      if (res.ok || (res.status < 500 && res.status !== 429)) {
        return lastResult;
      }
    } catch (err) {
      const isAbort = err?.name === "AbortError";
      lastResult = {
        ok: false,
        status: 504,
        data: {
          ok: false,
          error: isAbort
            ? "FazerCards API request timed out."
            : err?.message || "Network error contacting FazerCards.",
          code: isAbort ? "supplier_timeout" : "supplier_network_error"
        },
        timeout: true
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return lastResult;
}

async function fetchPaginatedCategories(kind, { forceRefresh = false, maxPages = 8 } = {}) {
  const cacheKey = `cats:${kind}`;
  if (!forceRefresh) {
    const cached = getCache(cacheKey);
    if (cached) return { ok: true, items: cached, cached: true };
  }

  const endpoint = kind === "gift_card" ? "/giftcards" : "/topups";
  const items = [];
  let cursor = null;

  for (let page = 0; page < maxPages; page++) {
    const qs = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : "?limit=100";
    const res = await callFazerCardsApi(`${endpoint}${qs}`, { method: "GET", timeoutMs: 12000 });
    if (!res.ok || res.data?.ok === false) {
      if (items.length > 0) break;
      return {
        ok: false,
        status: res.status || 502,
        error: res.data?.error || res.data?.message || `Failed to load FazerCards ${kind} categories.`
      };
    }

    const batch = Array.isArray(res.data?.items)
      ? res.data.items
      : Array.isArray(res.data?.categories)
      ? res.data.categories
      : Array.isArray(res.data)
      ? res.data
      : [];

    for (const raw of batch) {
      const categoryId = String(raw.category_id ?? raw.id ?? "").trim();
      if (!categoryId) continue;
      items.push({
        category_id: categoryId,
        name: String(raw.name ?? raw.title ?? categoryId).trim(),
        note: String(raw.note ?? "").trim(),
        kind
      });
    }

    const meta = res.data?.meta || {};
    if (!meta.has_more || !meta.next_cursor) break;
    cursor = meta.next_cursor;
  }

  setCache(cacheKey, items);
  return { ok: true, items, cached: false };
}

export async function fetchCategoryOffers(kind, categoryId, config, { forceRefresh = false } = {}) {
  const cleanCat = String(categoryId || "").trim();
  const normalizedKind = kind === "gift_card" ? "gift_card" : "topup";
  const cacheKey = `offers:${normalizedKind}:${cleanCat}`;

  let rawData = !forceRefresh ? getCache(cacheKey) : null;
  if (!rawData) {
    const endpoint =
      normalizedKind === "gift_card"
        ? `/giftcards/cards?category_id=${encodeURIComponent(cleanCat)}`
        : `/topups/offers?category_id=${encodeURIComponent(cleanCat)}`;
    const res = await callFazerCardsApi(endpoint, { method: "GET", timeoutMs: 12000 });
    if (!res.ok || res.data?.ok === false) {
      return {
        ok: false,
        status: res.status || 502,
        error: res.data?.error || res.data?.message || `Could not fetch FazerCards offers for ${cleanCat}.`
      };
    }
    rawData = res.data;
    setCache(cacheKey, rawData);
  }

  const fields = Array.isArray(rawData.fields)
    ? rawData.fields.map((f) => ({
        key: String(f.key || "player_id"),
        label: String(f.label || "Player ID"),
        type: String(f.type || "text")
      }))
    : normalizedKind === "topup"
    ? [{ key: "player_id", label: "Player ID", type: "text" }]
    : [];

  const rawOffers = Array.isArray(rawData.offers)
    ? rawData.offers
    : Array.isArray(rawData.cards)
    ? rawData.cards
    : Array.isArray(rawData.items)
    ? rawData.items
    : [];

  const offers = rawOffers
    .map((raw) => {
      const cardId = String(raw.card_id ?? raw.offer_id ?? raw.id ?? "").trim();
      if (!cardId) return null;
      const priceUsd = Number(raw.price_usd ?? raw.price ?? 0);
      const stockRaw = raw.stock;
      const hasStockField = stockRaw !== undefined && stockRaw !== null;
      const stock = hasStockField ? Math.max(0, Math.floor(Number(stockRaw))) : null;
      const supplierRedeemUrl =
        extractSupplierRedeemUrl(raw) || extractSupplierRedeemUrl(rawData) || null;
      return {
        category_id: cleanCat,
        card_id: cardId,
        offer_id: cardId,
        kind: normalizedKind,
        name: String(raw.name ?? raw.title ?? cardId).trim(),
        price_usd: Number.isFinite(priceUsd) ? priceUsd : 0,
        priceEtb: computeEtbPrice(priceUsd, config),
        stock,
        inStock: hasStockField ? stock > 0 : true,
        min_order_quantity: raw.min_order_quantity ?? 1,
        max_order_quantity: raw.max_order_quantity ?? 10,
        ...(supplierRedeemUrl ? { supplierRedeemUrl } : {})
      };
    })
    .filter(Boolean);

  return {
    ok: true,
    category_id: cleanCat,
    name: String(rawData.name || cleanCat).trim(),
    kind: normalizedKind,
    fields,
    offers
  };
}

export async function fetchFazerCardsAccount({ forceRefresh = false } = {}) {
  const apiKey = getFazerCardsApiKey();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error: "FAZERCARDS_API_KEY is not configured on the server."
    };
  }

  if (!forceRefresh && accountCache && Date.now() - accountCache.at < ACCOUNT_CACHE_TTL_MS) {
    return accountCache.value;
  }

  if (inflightAccountPromise) {
    return inflightAccountPromise;
  }

  const startedAt = performance.now();
  inflightAccountPromise = (async () => {
    // /balance is lightweight (~0.5s) and gets 1 retry; /me computes full upstream
    // order summaries and can stall, so keep it capped to 1 fast attempt so it never
    // triggers a 30s Vercel 504 or blocks returning the live USD balance.
    const [balanceRes, meRes, webhookRes] = await Promise.all([
      callFazerCardsApi("/balance", { method: "GET", timeoutMs: 9000, retries: 1 }),
      callFazerCardsApi("/me", { method: "GET", timeoutMs: 7000, retries: 0 }).catch(() => ({
        ok: false,
        data: {}
      })),
      callFazerCardsApi("/account/webhook", { method: "GET", timeoutMs: 6000, retries: 0 }).catch(() => ({
        ok: false,
        data: {}
      }))
    ]);

    metric("fazercards.duration_ms", performance.now() - startedAt);

    if (!meRes.ok && !balanceRes.ok) {
      return {
        ok: false,
        configured: true,
        status: meRes.status || balanceRes.status || 502,
        error:
          meRes.data?.error ||
          balanceRes.data?.error ||
          "Failed to reach FazerCards account API."
      };
    }

    const me = meRes.ok ? meRes.data : {};
    const bal = balanceRes.ok ? balanceRes.data : {};
    const balanceNum = Number(bal.balance ?? me.balance ?? 0);

    const value = {
      ok: true,
      configured: true,
      status: 200,
      balance: Number.isFinite(balanceNum) ? balanceNum : 0,
      balanceFormatted: String(bal.balance ?? balanceNum.toFixed(4)),
      currency: String(bal.currency || "USD"),
      account: {
        login: me.login || null,
        email: me.email || null,
        plan: me.plan || null,
        planExpiresAt: me.planExpiresAt || null,
        subscriptionActive: Boolean(me.subscriptionActive),
        summary: me.summary || { totalSpent: "0.0000", totalOrders: 0 }
      },
      webhook: webhookRes?.ok ? webhookRes.data?.webhook ?? null : null
    };
    accountCache = { at: Date.now(), value };
    return value;
  })();

  try {
    return await inflightAccountPromise;
  } finally {
    inflightAccountPromise = null;
  }
}

function extractDeliveredCode(payload) {
  if (!payload) return null;
  if (typeof payload === "string") return payload.trim() || null;
  if (Array.isArray(payload)) {
    const lines = payload.map(extractDeliveredCode).filter(Boolean);
    return lines.length ? lines.join("\n") : null;
  }
  if (typeof payload === "object") {
    if (Array.isArray(payload.codes) && payload.codes.length) {
      return payload.codes
        .map((c) => (typeof c === "string" ? c.trim() : c?.code || c?.pin || JSON.stringify(c)))
        .filter(Boolean)
        .join("\n");
    }
    if (Array.isArray(payload.keys) && payload.keys.length) {
      return payload.keys
        .map((k) => (typeof k === "string" ? k.trim() : k?.key || k?.code || JSON.stringify(k)))
        .filter(Boolean)
        .join("\n");
    }
    const direct =
      payload.code ||
      payload.pin ||
      payload.key ||
      payload.voucher ||
      payload.card_code ||
      payload.redemption_code ||
      payload.value;
    if (typeof direct === "string" && direct.trim()) return direct.trim();
  }
  return null;
}

export function classifyFazerCardsStatus(rawStatus) {
  const s = String(rawStatus || "").trim().toLowerCase();
  if (["completed", "delivered", "success", "succeeded", "done", "fulfilled"].includes(s)) {
    return "delivered";
  }
  if (["failed", "failure", "error", "cancelled", "canceled", "rejected", "refund", "refunded"].includes(s)) {
    return "failed";
  }
  if (["processing", "pending", "created", "queued", "in_progress", "paid"].includes(s)) {
    return "processing";
  }
  return "unknown";
}

export const POPULAR_FAZERCARDS_PRESETS = [
  // Direct Game Top-Ups (UID)
  {
    categoryId: "pubg_mobile_auto",
    kind: "topup",
    targetId: "pubg-uc",
    name: "PUBG Mobile UC",
    birrDropCategory: "Game Currencies",
    badge: "Popular",
    inputLabel: "Player ID (UID)",
    inputPlaceholder: "e.g. 5123456789",
    preferredCardIds: ["60_uc", "325_uc", "660_uc", "1800_uc", "3850_uc", "8100_uc"],
    maxOffers: 6,
    description:
      "Direct automatic PUBG Mobile Global UC top-up.\n• Delivered straight to your Player ID (UID)\n• Works on PUBG Mobile Global accounts\n• Live nickname verification before checkout"
  },
  {
    categoryId: "free_fire_mena",
    kind: "topup",
    targetId: "ff-diamonds",
    name: "Free Fire Diamonds (MENA)",
    birrDropCategory: "Game Currencies",
    badge: "Fast",
    inputLabel: "Player ID (UID)",
    inputPlaceholder: "e.g. 2481920341",
    maxOffers: 6,
    description:
      "Automatic Free Fire MENA Diamonds top-up.\n• Credited directly to your Free Fire Player ID\n• Region: Middle East & Africa (MENA)\n• Fast automated delivery via FazerCards"
  },
  {
    categoryId: "garena_free_fire_global",
    kind: "gift_card",
    targetId: "ff-global-pins",
    name: "Free Fire Global Pins",
    birrDropCategory: "Game Currencies",
    badge: "Global Pin",
    maxOffers: 5,
    description:
      "Global Garena Free Fire Diamond PIN codes.\n• Instant digital voucher delivered to your Orders tab\n• Redeemable globally on shop.garena.sg"
  },
  {
    categoryId: "mobile_legends_global",
    kind: "topup",
    targetId: "mobile-legends",
    name: "Mobile Legends Diamonds",
    birrDropCategory: "Game Currencies",
    badge: "Global",
    inputLabel: "Player ID & Server ID",
    inputPlaceholder: "e.g. 123456789 (1234)",
    extraFieldKey: "server_id",
    maxOffers: 6,
    description:
      "Mobile Legends: Bang Bang Global Diamonds.\n• Enter your User ID and Server/Zone ID like: 123456789 (1234)\n• Direct automated top-up to your MLBB account"
  },
  {
    categoryId: "genshin_impact_global",
    kind: "topup",
    targetId: "genshin-impact",
    name: "Genshin Impact Crystals",
    birrDropCategory: "Game Currencies",
    badge: "Global",
    inputLabel: "UID & Server",
    inputPlaceholder: "e.g. 701234567 (Europe)",
    extraFieldKey: "server",
    maxOffers: 6,
    description:
      "Genshin Impact Genesis Crystals (Global).\n• Enter your UID and Server (America, Europe, Asia, TW/HK/MO)\n• Delivered directly to your in-game account"
  },
  {
    categoryId: "honkai_star_rail_global",
    kind: "topup",
    targetId: "honkai-star-rail",
    name: "Honkai: Star Rail Shards",
    birrDropCategory: "Game Currencies",
    badge: "Global",
    inputLabel: "UID & Server",
    inputPlaceholder: "e.g. 701234567 (Europe)",
    extraFieldKey: "server",
    maxOffers: 6,
    description:
      "Honkai: Star Rail Oneiric Shards (Global).\n• Enter your UID and Server (America, Europe, Asia, TW/HK/MO)\n• Automated direct top-up"
  },
  {
    categoryId: "zenless_zone_zero_global",
    kind: "topup",
    targetId: "zenless-zone-zero",
    name: "Zenless Zone Zero",
    birrDropCategory: "Game Currencies",
    badge: "Global",
    inputLabel: "UID & Server",
    inputPlaceholder: "e.g. 1501234567 (Europe)",
    extraFieldKey: "server",
    maxOffers: 6,
    description:
      "Zenless Zone Zero Monochromes (Global).\n• Enter your UID and Server (America, Europe, Asia, TW/HK/MO)\n• Delivered straight to your ZZZ account"
  },
  {
    categoryId: "wuthering_waves",
    kind: "topup",
    targetId: "wuthering-waves",
    name: "Wuthering Waves Lunite",
    birrDropCategory: "Game Currencies",
    badge: "Global",
    inputLabel: "UID & Server",
    inputPlaceholder: "e.g. 601234567 (Europe)",
    extraFieldKey: "server",
    maxOffers: 6,
    description:
      "Wuthering Waves Lunite direct top-up.\n• Enter your Player UID and Server region\n• Fast automated delivery"
  },
  {
    categoryId: "delta_force",
    kind: "topup",
    targetId: "delta-force",
    name: "Delta Force Coins",
    birrDropCategory: "Game Currencies",
    badge: "Auto Top-Up",
    inputLabel: "Player ID (UID)",
    inputPlaceholder: "e.g. 1234567890",
    maxOffers: 6,
    description:
      "Direct Delta Force Coins top-up via Player ID.\n• Instant automated delivery to your Delta Force account"
  },
  {
    categoryId: "arena_breakout",
    kind: "topup",
    targetId: "arena-breakout",
    name: "Arena Breakout Bonds",
    birrDropCategory: "Game Currencies",
    badge: "Auto Top-Up",
    inputLabel: "Player ID (UID)",
    inputPlaceholder: "e.g. 1234567890",
    maxOffers: 6,
    description:
      "Direct Arena Breakout Bonds top-up via Player ID.\n• Fast automated credit straight to your account"
  },
  {
    categoryId: "blood_strike",
    kind: "topup",
    targetId: "blood-strike",
    name: "Blood Strike Gold",
    birrDropCategory: "Game Currencies",
    badge: "Auto Top-Up",
    inputLabel: "Player ID (UID)",
    inputPlaceholder: "e.g. 1234567890",
    maxOffers: 6,
    description:
      "Direct Blood Strike Gold / BC top-up via Player ID.\n• Delivered automatically to your in-game account"
  },
  {
    categoryId: "honor_of_kings",
    kind: "topup",
    targetId: "honor-of-kings",
    name: "Honor of Kings Tokens",
    birrDropCategory: "Game Currencies",
    badge: "Auto Top-Up",
    inputLabel: "Player ID (UID)",
    inputPlaceholder: "e.g. 1234567890",
    maxOffers: 6,
    description:
      "Honor of Kings Global Tokens top-up via Player ID.\n• Credited directly to your Honor of Kings account"
  },
  {
    categoryId: "8_ball_pool",
    kind: "topup",
    targetId: "8-ball-pool",
    name: "8 Ball Pool",
    birrDropCategory: "Game Currencies",
    badge: "Auto Top-Up",
    inputLabel: "Unique ID (User ID)",
    inputPlaceholder: "e.g. 123-456-789-0",
    maxOffers: 6,
    description:
      "8 Ball Pool Cash, Coins & Spins delivered directly via your Unique User ID."
  },
  {
    categoryId: "bigo_live",
    kind: "topup",
    targetId: "bigo-live",
    name: "Bigo Live Diamonds",
    birrDropCategory: "Game Currencies",
    badge: "Auto Top-Up",
    inputLabel: "Bigo ID",
    inputPlaceholder: "e.g. 901234567",
    maxOffers: 6,
    description:
      "Bigo Live Diamonds direct top-up via your numeric Bigo ID."
  },

  // Gift Cards & Game Passes (100% Global & Ethiopia/MENA Compatible Only)
  {
    categoryId: "steam_wallet_global",
    kind: "gift_card",
    targetId: "steam-10",
    name: "Steam Wallet (Global)",
    birrDropCategory: "Game Passes",
    badge: "Global Key",
    maxOffers: 6,
    description:
      "Steam Wallet USD Global digital gift card.\n• Delivered instantly to your BirrDrop Orders tab\n• Redeem directly in Steam → Redeem a Steam Wallet Code"
  },
  {
    categoryId: "xbox_game_pass_mena",
    kind: "gift_card",
    targetId: "xbox-gpu",
    name: "Xbox Game Pass (MENA)",
    birrDropCategory: "Game Passes",
    badge: "MENA",
    maxOffers: 6,
    description:
      "Official Xbox Game Pass MENA digital redeem codes.\n• Compatible with Middle East & Africa (MENA) accounts\n• Instant digital code in your Orders tab"
  },
  {
    categoryId: "roblox_global",
    kind: "gift_card",
    targetId: "roblox-global",
    name: "Roblox Robux (Global)",
    birrDropCategory: "Game Passes",
    badge: "Global",
    maxOffers: 6,
    description:
      "Global Roblox digital Robux codes.\n• Instant delivery in your Orders tab\n• Redeem at roblox.com/redeem"
  },
  {
    categoryId: "razer_gold_global",
    kind: "gift_card",
    targetId: "razer-gold-global",
    name: "Razer Gold (Global)",
    birrDropCategory: "Game Passes",
    badge: "Global Pin",
    maxOffers: 6,
    description:
      "Razer Gold Global USD PIN codes.\n• Top up thousands of supported games & earn Razer Silver"
  },
  {
    categoryId: "minecraft_java_bedrock_global",
    kind: "gift_card",
    targetId: "minecraft-global",
    name: "Minecraft (Global)",
    birrDropCategory: "Game Passes",
    badge: "Global Key",
    maxOffers: 4,
    description:
      "Minecraft Java & Bedrock Edition PC Global digital key.\n• Redeem on minecraft.net / Microsoft account"
  },
  {
    categoryId: "pubg_mobile",
    kind: "gift_card",
    targetId: "pubg-global-pins",
    name: "PUBG Mobile Global Pins",
    birrDropCategory: "Game Currencies",
    badge: "Global Pin",
    maxOffers: 6,
    description:
      "Global PUBG Mobile UC digital redeem PIN codes.\n• Redeemable worldwide via Midasbuy\n• Instant digital voucher in your Orders tab"
  },
  {
    categoryId: "ea_sports_fctm_26_ea_points",
    kind: "gift_card",
    targetId: "ea-fc-26-points",
    name: "EA SPORTS FC 26 Points (Global)",
    birrDropCategory: "Game Passes",
    badge: "Global",
    maxOffers: 6,
    description:
      "EA SPORTS FC 26 Global EA Points digital codes.\n• Instant delivery to your BirrDrop Orders tab"
  },
  {
    categoryId: "apex_legendstm_ea",
    kind: "gift_card",
    targetId: "apex-legends-coins",
    name: "Apex Legends Coins (Global)",
    birrDropCategory: "Game Passes",
    badge: "Global",
    maxOffers: 6,
    description:
      "Apex Legends Global EA Coins digital codes.\n• Redeemable globally on EA accounts"
  },
  {
    categoryId: "yalla_ludo_diamond",
    kind: "gift_card",
    targetId: "yalla-ludo-diamonds",
    name: "Yalla Ludo Diamonds (Global)",
    birrDropCategory: "Game Currencies",
    badge: "Global",
    maxOffers: 6,
    description:
      "Yalla Ludo Global Diamonds digital voucher codes.\n• Instant delivery in your BirrDrop Orders tab"
  },

  // Subscriptions Gift Cards (Global & MENA Compatible)
  {
    categoryId: "discord_global",
    kind: "gift_card",
    targetId: "discord-global",
    name: "Discord Nitro (Global)",
    birrDropCategory: "Subscriptions",
    badge: "Global",
    maxOffers: 4,
    description:
      "Global Discord Basic & Discord Nitro digital subscription codes.\n• Instant code delivered in your BirrDrop Orders tab"
  },
  {
    categoryId: "adobe_digital_code",
    kind: "gift_card",
    targetId: "adobe-mena-code",
    name: "Adobe Digital Code (MENA)",
    birrDropCategory: "Subscriptions",
    badge: "MENA",
    maxOffers: 4,
    description:
      "Official Adobe Creative Cloud MENA digital redeem codes.\n• Compatible across Middle East & Africa"
  }
];

function pickRepresentativeOffers(offers, { preferredCardIds = null, maxOffers = 6, kind = "topup" } = {}) {
  const available = offers.filter((o) => {
    if (!o || !o.card_id || !(Number(o.price_usd) > 0)) return false;
    if (kind === "gift_card") return o.inStock !== false && Number(o.stock || 0) > 0;
    return true;
  });

  if (available.length === 0) return [];

  if (Array.isArray(preferredCardIds) && preferredCardIds.length > 0) {
    const picked = preferredCardIds
      .map((cid) => available.find((o) => o.card_id === cid))
      .filter(Boolean);
    if (picked.length > 0) return picked;
  }

  const sorted = [...available].sort((a, b) => Number(a.price_usd) - Number(b.price_usd));
  if (sorted.length <= maxOffers) return sorted;

  // Spread cleanly across the price range (starter, mid, popular, high tiers)
  const indices = new Set([0, sorted.length - 1]);
  for (let i = 1; i < maxOffers - 1; i++) {
    const idx = Math.round((i * (sorted.length - 1)) / (maxOffers - 1));
    indices.add(idx);
  }
  return [...indices]
    .sort((a, b) => a - b)
    .slice(0, maxOffers)
    .map((idx) => sorted[idx]);
}

function splitTargetAndExtra(rawTarget, extraFieldKey) {
  const clean = String(rawTarget || "").trim();
  if (!extraFieldKey || !clean) return { primary: clean, extra: null };
  // Supports "123456789 (1234)", "123456789 / Europe", "123456789 | 1234", "123456789, Europe"
  const paren = clean.match(/^([^\s(/|,]+)\s*\(([^)]+)\)\s*$/);
  if (paren) return { primary: paren[1].trim(), extra: paren[2].trim() };
  const sep = clean.match(/^([^\s/|,:]+)\s*[/|,: ]\s*(.+)$/);
  if (sep) return { primary: sep[1].trim(), extra: sep[2].trim() };
  return { primary: clean, extra: null };
}

export async function importPopularFazerCardsCatalog() {
  const dbBefore = await loadDb();
  const config = dbBefore.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25 };

  if (!getFazerCardsApiKey()) {
    return {
      status: 503,
      body: { ok: false, error: "FAZERCARDS_API_KEY is not configured on the server." }
    };
  }

  // Fetch offers in controlled batches of 5 to stay well under FazerCards rate limits & serverless timeouts
  const fetched = [];
  const BATCH_SIZE = 5;
  for (let i = 0; i < POPULAR_FAZERCARDS_PRESETS.length; i += BATCH_SIZE) {
    const slice = POPULAR_FAZERCARDS_PRESETS.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      slice.map(async (preset) => {
        const res = await fetchCategoryOffers(preset.kind, preset.categoryId, config, {
          forceRefresh: true
        });
        return { preset, res };
      })
    );
    fetched.push(...batchResults);
  }

  const summary = await mutateDb((db) => {
    const liveConfig = db.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25 };
    const imported = [];
    const updated = [];
    const skipped = [];

    for (const { preset, res } of fetched) {
      const regionCheck = evaluateRegionCompatibility({
        category_id: preset.categoryId,
        name: preset.name,
        description: preset.description
      });
      if (!regionCheck.allowed) {
        skipped.push({ categoryId: preset.categoryId, reason: regionCheck.reason || "region_blocked" });
        continue;
      }

      if (!res.ok || !Array.isArray(res.offers) || res.offers.length === 0) {
        skipped.push({ categoryId: preset.categoryId, reason: res.error || "no_offers" });
        continue;
      }

      const selectedOffers = pickRepresentativeOffers(res.offers, {
        preferredCardIds: preset.preferredCardIds,
        maxOffers: preset.maxOffers || 6,
        kind: preset.kind
      });

      if (selectedOffers.length === 0) {
        skipped.push({ categoryId: preset.categoryId, reason: "out_of_stock" });
        continue;
      }

      const primaryFieldKey = res.fields?.[0]?.key || "player_id";
      const extraFieldKey = preset.extraFieldKey || res.fields?.[1]?.key || null;

      const packages = selectedOffers.map((o, idx) => {
        const priceEtb = computeEtbPrice(o.price_usd, liveConfig) || 250;
        const pkg = {
          id: `${slugify(preset.categoryId)}-${slugify(o.card_id)}`,
          label: String(o.name || o.card_id).trim(),
          priceEtb,
          tag:
            idx === 0
              ? "Starter"
              : idx === 1
              ? "Popular"
              : idx === selectedOffers.length - 1
              ? "Pro Pack"
              : "Auto",
          fazercardsCategoryId: preset.categoryId,
          fazercardsCardId: o.card_id,
          fazercardsKind: preset.kind,
          fazercardsFieldKey: primaryFieldKey,
          wholesaleUsd: Number(o.price_usd)
        };
        if (extraFieldKey) pkg.fazercardsExtraFieldKey = extraFieldKey;
        return pkg;
      });

      const computedStock =
        preset.kind === "gift_card"
          ? Math.max(
              1,
              selectedOffers.reduce((s, o) => s + (Number.isFinite(Number(o.stock)) ? Number(o.stock) : 10), 0)
            )
          : 50;

      const existing =
        db.products.find((p) => p.id === preset.targetId) ||
        db.products.find(
          (p) => p.fulfillmentType === "auto_fazercards" && p.fazercardsCategoryId === preset.categoryId
        );

      const fieldsPatch = {
        name: preset.name,
        category: preset.birrDropCategory,
        region: regionCheck.region || "Global",
        fulfillmentType: "auto_fazercards",
        fazercardsKind: preset.kind,
        fazercardsCategoryId: preset.categoryId,
        fazercardsFieldKey: primaryFieldKey,
        fazercardsExtraFieldKey: extraFieldKey,
        badge: preset.badge || (preset.kind === "gift_card" ? "Instant" : "Auto Top-Up"),
        deliveryType: preset.kind === "gift_card" ? "Instant Code" : "UID Top-Up",
        requiresId: preset.kind === "topup",
        inputType: preset.kind === "topup" ? "uid" : "none",
        inputLabel: preset.kind === "topup" ? preset.inputLabel || "Player ID (UID)" : null,
        inputPlaceholder:
          preset.kind === "topup" ? preset.inputPlaceholder || "e.g. 5123456789" : null,
        stock: computedStock,
        description: preset.description,
        packages
      };

      if (existing) {
        Object.assign(existing, fieldsPatch);
        updated.push({
          id: existing.id,
          name: existing.name,
          categoryId: preset.categoryId,
          packages: packages.length,
          stock: computedStock
        });
      } else {
        const created = {
          id: preset.targetId,
          productType: null,
          accent: "#ff3b30",
          voucherPrefix: null,
          imageUrl: null,
          ...fieldsPatch
        };
        db.products.push(created);
        imported.push({
          id: created.id,
          name: created.name,
          categoryId: preset.categoryId,
          packages: packages.length,
          stock: computedStock
        });
      }
    }

    return {
      save: imported.length > 0 || updated.length > 0,
      imported,
      updated,
      skipped,
      totalStoreProducts: db.products.length
    };
  });

  metric("fazercards.catalog_fetched", 1, { outcome: "success", scope: "bulk_import" });

  return {
    status: 200,
    body: {
      ok: true,
      importedCount: summary.imported.length,
      updatedCount: summary.updated.length,
      skippedCount: summary.skipped.length,
      totalStoreProducts: summary.totalStoreProducts,
      imported: summary.imported,
      updated: summary.updated,
      skipped: summary.skipped
    }
  };
}

export async function placeFazerCardsOrder({
  birrDropOrderId,
  kind = "topup",
  categoryId,
  cardId,
  targetAccount = "",
  fieldKey = "player_id",
  extraFieldKey = null,
  extraFields = {},
  quantity = 1
}) {
  await assertFazerCardsEnabled();
  const startedAt = performance.now();
  const normalizedKind = kind === "gift_card" ? "gift_card" : "topup";
  const cleanCategory = String(categoryId || "").trim();
  const cleanCard = String(cardId || "").trim();
  const idempotencyKey = String(birrDropOrderId || "").trim().slice(0, 255);

  if (!idempotencyKey) {
    return {
      ok: false,
      status: 400,
      data: { ok: false, error: "Idempotency key (BirrDrop order ID) is required." }
    };
  }
  if (!cleanCategory || !cleanCard) {
    return {
      ok: false,
      status: 400,
      data: { ok: false, error: "FazerCards category_id and card_id are required." }
    };
  }

  let endpoint = "/topups/order";
  let payload;

  if (normalizedKind === "gift_card") {
    endpoint = "/giftcards/order";
    payload = {
      category_id: cleanCategory,
      card_id: cleanCard,
      quantity: Math.max(1, Math.min(100, Math.floor(Number(quantity || 1))))
    };
  } else {
    const cleanUid = String(targetAccount || "").trim();
    if (!cleanUid) {
      return {
        ok: false,
        status: 400,
        data: { ok: false, error: "Player UID / target account is required for game top-ups." }
      };
    }
    const key = String(fieldKey || "player_id").trim() || "player_id";
    const parsed = splitTargetAndExtra(cleanUid, extraFieldKey);
    const fieldsObj = {
      ...(extraFields && typeof extraFields === "object" ? extraFields : {}),
      [key]: parsed.primary
    };
    if (extraFieldKey && parsed.extra && !fieldsObj[extraFieldKey]) {
      fieldsObj[extraFieldKey] = parsed.extra;
    }
    payload = {
      category_id: cleanCategory,
      offer_id: cleanCard,
      fields: fieldsObj
    };
  }

  const res = await callFazerCardsApi(endpoint, {
    method: "POST",
    headers: {
      "Idempotency-Key": idempotencyKey
    },
    body: payload,
    timeoutMs: 18000
  });

  metric("fazercards.duration_ms", performance.now() - startedAt);
  return res;
}

export async function getFazerCardsOrder(fazerOrderId) {
  const cleanId = String(fazerOrderId || "").trim();
  if (!cleanId) {
    return { ok: false, status: 400, data: { ok: false, error: "FazerCards order ID is required." } };
  }
  return callFazerCardsApi(`/orders/${encodeURIComponent(cleanId)}`, {
    method: "GET",
    timeoutMs: 12000
  });
}

export function interpretFazerCardsOrderResponse(apiRes) {
  const data = apiRes?.data || {};
  const supplierOrder =
    data.order && typeof data.order === "object"
      ? data.order
      : data.data?.order && typeof data.data.order === "object"
      ? data.data.order
      : null;

  const supplierOrderId =
    String(supplierOrder?.id ?? data.order_id ?? data.id ?? "").trim() || null;
  const rawStatus = String(supplierOrder?.status ?? data.status ?? "").trim().toLowerCase();
  const classified = classifyFazerCardsStatus(rawStatus);
  const deliveredCode = extractDeliveredCode(
    supplierOrder?.payload ?? data.payload ?? supplierOrder?.codes ?? data.codes ?? null
  );
  const supplierRedeemUrl =
    extractSupplierRedeemUrl(supplierOrder) || extractSupplierRedeemUrl(data) || null;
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
        data.detail ||
        ""
    ).trim() || null;
  const errorCode = String(supplierOrder?.code || data.code || "").trim() || null;

  if (apiRes.ok && data.ok !== false) {
    if (classified === "delivered") {
      return {
        outcome: "delivered",
        supplierOrderId,
        supplierStatus: rawStatus || "completed",
        deliveredCode,
        redeemUrl: supplierRedeemUrl,
        error: null,
        errorCode: null,
        httpStatus: apiRes.status
      };
    }
    if (classified === "failed") {
      return {
        outcome: "failed",
        supplierOrderId,
        supplierStatus: rawStatus || "failed",
        deliveredCode: null,
        redeemUrl: null,
        error: errorMessage || "FazerCards order failed.",
        errorCode: errorCode || "supplier_failed",
        httpStatus: apiRes.status
      };
    }
    return {
      outcome: "processing",
      supplierOrderId,
      supplierStatus: rawStatus || "processing",
      deliveredCode: null,
      redeemUrl: supplierRedeemUrl,
      error: null,
      errorCode: null,
      httpStatus: apiRes.status
    };
  }

  return {
    outcome: "failed",
    supplierOrderId,
    supplierStatus: rawStatus || "failed",
    deliveredCode: null,
    error: errorMessage || `FazerCards returned HTTP ${apiRes.status || 502}.`,
    errorCode: errorCode || `http_${apiRes.status || 502}`,
    httpStatus: apiRes.status || 502
  };
}

function sanitizeRefundReasonForBuyer(rawReason) {
  const cleaned = String(rawReason || "")
    .replace(/\bFazerCards\b/gi, "Fulfillment provider")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  return cleaned || "Item temporarily unavailable or rejected by game server.";
}

/**
 * Send a concise Telegram notification via @BirrDropBot when a FazerCards order
 * is automatically refunded to the buyer's BirrDrop ETB wallet.
 * Best-effort and non-blocking; never throws.
 */
export async function sendTelegramRefundNotification(order, reason) {
  try {
    const botToken = String(process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || "").trim();
    const chatId = String(order?.telegramId || "").trim();
    if (!botToken || !/^-?\d{5,}$/.test(chatId)) {
      return { sent: false, skipped: true };
    }

    const amountStr = Number(order.priceEtb || 0).toLocaleString("en-US");
    const itemLabel = [order.productName, order.packageLabel].filter(Boolean).join(" — ") || "Digital Item";
    const safeReason = sanitizeRefundReasonForBuyer(reason || order.refundReason);

    const text = [
      `↩️ Order Refunded — BirrDrop`,
      ``,
      `Your order for ${itemLabel} could not be completed, and ${amountStr} ETB has been automatically refunded to your BirrDrop wallet.`,
      ``,
      `Order ID: ${order.id}`,
      `Reason: ${safeReason}`
    ].join("\n");

    const safeOrderKey = String(order.id || "ord").replace(/[^a-zA-Z0-9_-]/g, "-");
    const res = await enqueueJob(
      "notify-telegram",
      {
        chatId,
        text,
        disableWebPagePreview: true,
        orderId: order.id,
        kind: "refund"
      },
      {
        deduplicationId: `bd-tg-refund-${safeOrderKey}`,
        retries: 3,
        fallbackFn: () =>
          sendTelegramMessageDirect({ chatId, text, disableWebPagePreview: true })
      }
    );
    return { sent: Boolean(res?.queued || res?.value?.ok), ...res };
  } catch (err) {
    console.warn("[fazercards] Telegram refund notification failed:", err?.message || err);
    return { sent: false, error: err?.message || "network_error" };
  }
}

/**
 * Real-time pre-checkout availability check against FazerCards live endpoints
 * (`GET /topups/offers` for topup, `GET /giftcards/cards` for gift_card).
 */
export async function checkFazerCardsSkuAvailability(mapping, config = {}) {
  if (!mapping?.enabled || !mapping.categoryId || !mapping.cardId) {
    return { available: true, skipped: true };
  }
  if (!getFazerCardsApiKey()) {
    return { available: false, reason: "FazerCards API key is not configured." };
  }

  const offersRes = await fetchCategoryOffers(mapping.kind, mapping.categoryId, config, {
    forceRefresh: true
  });
  if (!offersRes.ok) {
    return {
      available: false,
      reason: offersRes.error || "Could not verify live SKU availability."
    };
  }

  const targetCardId = String(mapping.cardId).trim().toLowerCase();
  const matched = (offersRes.offers || []).find(
    (o) =>
      String(o.card_id || "").trim().toLowerCase() === targetCardId ||
      String(o.offer_id || "").trim().toLowerCase() === targetCardId
  );

  if (!matched) {
    return { available: false, reason: "SKU not found in live catalog." };
  }
  if (matched.inStock === false || (typeof matched.stock === "number" && matched.stock <= 0)) {
    return { available: false, reason: "SKU is currently out of stock." };
  }

  return { available: true, offer: matched };
}

/**
 * Apply FazerCards outcome to a BirrDrop order inside mutateDb.
 * Automatically refunds ETB wallet ONCE if outcome === "failed".
 */
export function applyFazerCardsOutcome(
  db,
  order,
  interpreted,
  { source = "submit", autoBuyMode = false } = {}
) {
  const nowIso = new Date().toISOString();
  const resolvedSupplierRedeemUrl =
    interpreted.redeemUrl || order.fazercards?.redeemUrl || order.supplierRedeemUrl || null;
  if (resolvedSupplierRedeemUrl) {
    order.supplierRedeemUrl = resolvedSupplierRedeemUrl;
  }

  order.fulfillmentType = "auto_fazercards";
  order.fazercards = {
    ...(order.fazercards || {}),
    orderId: interpreted.supplierOrderId || order.fazercards?.orderId || null,
    status: interpreted.supplierStatus || order.fazercards?.status || "processing",
    redeemUrl: resolvedSupplierRedeemUrl,
    error: interpreted.error || null,
    errorCode: interpreted.errorCode || null,
    httpStatus: interpreted.httpStatus || order.fazercards?.httpStatus || null,
    lastSource: source,
    updatedAt: nowIso
  };

  if (interpreted.outcome === "delivered") {
    order.status = "Delivered";
    order.fulfillmentState = FULFILLMENT_STATES.COMPLETED;
    order.dispatchFailedPreCreation = false;
    order.fulfilledAt = order.fulfilledAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) {
      order.autoFulfilled = true;
    }
    if (interpreted.deliveredCode) {
      order.voucherCode = interpreted.deliveredCode;
    }
    order.note = "Delivered automatically by BirrDrop.";
    return { refunded: false, walletBalance: null };
  }

  if (interpreted.outcome === "processing") {
    order.status = "Processing";
    order.fulfillmentState = FULFILLMENT_STATES.PROCESSING;
    order.dispatchFailedPreCreation = false;
    order.processingAt = order.processingAt || nowIso;
    order.autoBuyFailed = false;
    order.autoBuyError = null;
    if (autoBuyMode) {
      order.autoFulfilled = true;
    }
    order.note = "Order confirmed — preparing your digital item.";
    return { refunded: false, walletBalance: null };
  }

  // Failed / Refunded -> log supplier reason, mark Refunded,
  // and refund ETB wallet atomically ONCE (idempotent via walletRefunded)
  order.fulfillmentState = FULFILLMENT_STATES.FAILED;
  order.dispatchFailedPreCreation = Boolean(
    [400, 404, 422].includes(Number(interpreted.httpStatus || 0)) && !interpreted.supplierOrderId
  );
  const rawFailureReason = String(interpreted.error || "Order rejected by supplier").trim().slice(0, 220);
  const buyerFailureReason = sanitizeRefundReasonForBuyer(rawFailureReason);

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
  order.fazercards.refundReason = rawFailureReason;
  order.note = `Refunded ${Number(
    order.priceEtb || 0
  ).toLocaleString("en-US")} ETB to your BirrDrop wallet. Reason: ${buyerFailureReason}`;
  return { refunded: refundedNow, walletBalance, refundReason: buyerFailureReason };
}

export function resolveFazerCardsMapping(product, pkg) {
  const categoryId = String(
    pkg?.fazercardsCategoryId || product?.fazercardsCategoryId || ""
  ).trim();
  const cardId = String(
    pkg?.fazercardsCardId || pkg?.fazercardsOfferId || product?.fazercardsCardId || ""
  ).trim();
  const kind =
    pkg?.fazercardsKind === "gift_card" || product?.fazercardsKind === "gift_card"
      ? "gift_card"
      : "topup";
  const fieldKey = String(
    pkg?.fazercardsFieldKey || product?.fazercardsFieldKey || "player_id"
  ).trim() || "player_id";
  const extraFieldKey =
    String(pkg?.fazercardsExtraFieldKey || product?.fazercardsExtraFieldKey || "").trim() || null;

  const enabled =
    product?.fulfillmentType === "auto_fazercards" && Boolean(categoryId) && Boolean(cardId);

  return { enabled, kind, categoryId, cardId, fieldKey, extraFieldKey };
}

/**
 * Execute automated FazerCards fulfillment for a newly created BirrDrop order
 * (already atomically deducted from user's ETB wallet).
 */
export async function executeFazerCardsFulfillmentForOrder(
  birrDropOrderId,
  mapping,
  targetAccount,
  {
    autoBuyMode = false,
    telegramId = null,
    allowRetryAfterPreCreationFailure = false,
    onBeforeDispatch = null,
    dispatchDeps = {}
  } = {}
) {
  await assertFazerCardsEnabled();

  const coordinated = await runIdempotentOrderDispatch({
    orderId: birrDropOrderId,
    vendor: "fazercards",
    allowRetryAfterPreCreationFailure,
    deps: dispatchDeps,
    onBeforeDispatch: (db, order, nowIso) => {
      order.fulfillmentType = "auto_fazercards";
      order.autoBuyFailed = false;
      order.autoBuyError = null;
      order.fazercards = {
        ...(order.fazercards || {}),
        kind: mapping?.kind || order.fazercards?.kind || "topup",
        categoryId: mapping?.categoryId || order.fazercards?.categoryId || "",
        cardId: mapping?.cardId || order.fazercards?.cardId || "",
        fieldKey: mapping?.fieldKey || order.fazercards?.fieldKey || "player_id",
        idempotencyKey: order.id,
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
      const apiRes = await placeFazerCardsOrder({
        birrDropOrderId,
        kind: mapping.kind,
        categoryId: mapping.categoryId,
        cardId: mapping.cardId,
        targetAccount,
        fieldKey: mapping.fieldKey,
        extraFieldKey: mapping.extraFieldKey,
        quantity: 1
      });
      const interpreted = interpretFazerCardsOrderResponse(apiRes);
      return { apiRes, interpreted };
    },
    finalizeFn: async ({ apiRes, interpreted }, { order: preTransitionOrder } = {}) => {
      const applyUpdate = () =>
        mutateDb((db) => {
          let order = db.orders.find((o) => o.id === birrDropOrderId);
          if (!order) {
            if (!preTransitionOrder) {
              return { save: false, order: null, walletBalance: null, refunded: false };
            }
            order = structuredClone(preTransitionOrder);
            db.orders.unshift(order);
            console.error(
              `[order-dispatch] RECOVERED_MISSING_ORDER orderId=${birrDropOrderId} vendor=fazercards supplierOrderId=${interpreted?.supplierOrderId || "none"}`
            );
          }
          const outcome = applyFazerCardsOutcome(db, order, interpreted, {
            source: "submit",
            autoBuyMode
          });
          const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
          return {
            save: true,
            order,
            refunded: outcome.refunded,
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

      const preCreationRejected = Boolean(
        interpreted.outcome === "failed" &&
          [400, 404, 422].includes(Number(apiRes?.status || 0)) &&
          !interpreted.supplierOrderId
      );

      return {
        order: finalized.order,
        walletBalance: finalized.walletBalance,
        refunded: finalized.refunded,
        interpreted,
        upstreamStatus: apiRes.status,
        supplierOrderId: interpreted.supplierOrderId || null,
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
        outcome: "processing",
        supplierOrderId: coordinated.order?.fazercards?.orderId || null,
        error: coordinated.error
      },
      upstreamStatus: coordinated.status || 409
    };
  }

  if (coordinated.refunded && coordinated.order) {
    await sendTelegramRefundNotification(coordinated.order, coordinated.order.refundReason).catch(() => {});
  }

  metric("fazercards.order_fulfilled", 1, {
    outcome: coordinated.interpreted.outcome === "failed" ? "refunded" : coordinated.interpreted.outcome,
    kind: mapping.kind
  });

  return {
    order: coordinated.order,
    walletBalance: coordinated.walletBalance,
    refunded: coordinated.refunded,
    interpreted: coordinated.interpreted,
    upstreamStatus: coordinated.upstreamStatus
  };
}

/**
 * Verify FazerCards HMAC-SHA256 webhook signature (fails closed when secret is unset or invalid).
 * Accepts both `sha256=<hex>` and bare `<hex>` (case-insensitive hex).
 */
export function verifyFazerCardsWebhookSignature(rawBody, signatureHeader, secret) {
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
    const sigBuf = Buffer.from(sig, "utf8");
    const expBuf = Buffer.from(exp, "utf8");
    if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { verified: true, enforced: true };
    }
  }
  return { verified: false, enforced: true };
}

const fazerCardsOrderPollInFlight = new Map();
const fazerCardsOrderLastPolled = new Map();

/**
 * Check live FazerCards status for a single Processing BirrDrop order with
 * per-order cooldown and in-flight coalescing so rapid buyer polls never spam FazerCards.
 */
export async function syncSingleFazerCardsOrder(
  birrDropOrderId,
  { cooldownMs = 5000, timeoutMs = 6000, source = "buyer_poll" } = {}
) {
  const cleanOrderId = String(birrDropOrderId || "").trim();
  if (!cleanOrderId || !getFazerCardsApiKey()) {
    return { checked: false, updated: false, order: null };
  }

  if (fazerCardsOrderPollInFlight.has(cleanOrderId)) {
    return fazerCardsOrderPollInFlight.get(cleanOrderId);
  }

  const run = (async () => {
    const db = await loadDb({ bypassCache: true });
    const existing = (db.orders || []).find((o) => String(o.id) === cleanOrderId);
    if (!existing) return { checked: false, updated: false, order: null };
    if (existing.status !== "Processing") {
      return { checked: false, updated: false, order: existing };
    }
    const supplierOrderId = String(existing.fazercards?.orderId || "").trim();
    if (!supplierOrderId) {
      return { checked: false, updated: false, order: existing };
    }

    const now = Date.now();
    const memLast = fazerCardsOrderLastPolled.get(cleanOrderId) || 0;
    const dbLast = existing.fazercards?.lastPolledAt
      ? new Date(existing.fazercards.lastPolledAt).getTime()
      : 0;
    const lastPolled = Math.max(memLast, Number.isFinite(dbLast) ? dbLast : 0);
    if (cooldownMs > 0 && now - lastPolled < cooldownMs) {
      return { checked: false, updated: false, throttled: true, order: existing };
    }

    fazerCardsOrderLastPolled.set(cleanOrderId, now);
    const upstreamRes = await callFazerCardsApi(`/orders/${encodeURIComponent(supplierOrderId)}`, {
      method: "GET",
      timeoutMs,
      retries: 0
    }).catch(() => null);

    if (!upstreamRes || !upstreamRes.ok) {
      return { checked: true, updated: false, order: existing };
    }

    const interpreted = interpretFazerCardsOrderResponse(upstreamRes);
    const applyPollUpdate = () =>
      mutateDb((draft) => {
        const target = draft.orders.find((o) => String(o.id) === cleanOrderId);
        if (!target) return { save: false, order: null, updated: false, walletBalance: null };

        target.fazercards = {
          ...(target.fazercards || {}),
          lastPolledAt: new Date().toISOString()
        };

        if (target.status !== "Processing") {
          return { save: false, order: target, updated: false, walletBalance: null };
        }

        if (interpreted.outcome === "delivered" || interpreted.outcome === "failed") {
          const outcome = applyFazerCardsOutcome(draft, target, interpreted, { source });
          return {
            save: true,
            order: target,
            updated: true,
            outcome: interpreted.outcome,
            refunded: outcome.refunded,
            walletBalance: outcome.walletBalance
          };
        }

        if (interpreted.supplierStatus) {
          target.fazercards.status = interpreted.supplierStatus;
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
      await sendTelegramRefundNotification(mutated.order, mutated.order.refundReason).catch(() => {});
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

  fazerCardsOrderPollInFlight.set(cleanOrderId, run);
  try {
    return await run;
  } finally {
    fazerCardsOrderPollInFlight.delete(cleanOrderId);
  }
}

export async function syncPendingFazerCardsOrders({
  telegramId = null,
  maxOrders = 5,
  minIntervalMs = 15_000,
  timeoutMs = 5000,
  source = "auto_poll"
} = {}) {
  if (
    !getFazerCardsApiKey() ||
    String(process.env.FAZERCARDS_ENABLED || "").trim().toLowerCase() === "false"
  ) {
    return { checked: 0, delivered: 0, failed: 0, skipped: true };
  }
  const db = await loadStateOnly({ bypassCache: true });
  const now = Date.now();
  const candidates = (db.orders || []).filter((o) => {
    if (!o || o.status !== "Processing") return false;
    if (telegramId !== null && String(o.telegramId) !== String(telegramId)) return false;
    if (!o.fazercards?.orderId) return false;
    const lastPolled = o.fazercards?.lastPolledAt
      ? new Date(o.fazercards.lastPolledAt).getTime()
      : 0;
    if (Number.isFinite(lastPolled) && now - lastPolled < minIntervalMs) return false;
    return true;
  });

  if (candidates.length === 0) return { checked: 0, delivered: 0, failed: 0 };

  const results = await Promise.all(
    candidates
      .slice(0, maxOrders)
      .map((ord) =>
        syncSingleFazerCardsOrder(ord.id, { cooldownMs: minIntervalMs, timeoutMs, source }).catch(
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
 * Express / Serverless handler: GET /api/fazercards/catalog
 */
export async function handleFazerCardsCatalog(req, res, { isAdminRequest } = {}) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const startedAt = performance.now();
  const db = await loadDb();
  const config = db.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25 };
  const kind = String(req.query?.kind || "topup").trim().toLowerCase();
  const categoryId = String(req.query?.category_id || "").trim();
  const search = String(req.query?.q || "").trim().toLowerCase();
  const forceRefresh = req.query?.refresh === "true" || req.query?.refresh === "1";

  if (!getFazerCardsApiKey()) {
    return res.status(503).json({
      ok: false,
      configured: false,
      error: "FAZERCARDS_API_KEY is not configured on the server.",
      config: {
        exchangeRateEtb: config.exchangeRateEtb,
        profitMarginPct: config.profitMarginPct
      },
      categories: [],
      offers: []
    });
  }

  if (categoryId) {
    const preCheck = evaluateRegionCompatibility({ category_id: categoryId });
    if (!preCheck.allowed) {
      return res.status(403).json({
        ok: false,
        error: preCheck.reason,
        region: preCheck.region
      });
    }
    const offersRes = await fetchCategoryOffers(kind, categoryId, config, { forceRefresh });
    metric("fazercards.duration_ms", performance.now() - startedAt);
    metric("fazercards.catalog_fetched", 1, {
      outcome: offersRes.ok ? "success" : "error",
      scope: "offers"
    });
    if (!offersRes.ok) {
      return res.status(offersRes.status || 502).json({
        ok: false,
        error: offersRes.error
      });
    }
    const postCheck = evaluateRegionCompatibility({
      category_id: categoryId,
      name: offersRes.name,
      note: offersRes.note || ""
    });
    if (!postCheck.allowed) {
      return res.status(403).json({
        ok: false,
        error: postCheck.reason,
        region: postCheck.region
      });
    }
    return res.status(200).json({
      ok: true,
      configured: true,
      region: postCheck.region,
      config: {
        exchangeRateEtb: config.exchangeRateEtb,
        profitMarginPct: config.profitMarginPct
      },
      ...offersRes
    });
  }

  const kindsToLoad = kind === "all" ? ["topup", "gift_card"] : [kind === "gift_card" ? "gift_card" : "topup"];
  const results = await Promise.all(
    kindsToLoad.map((k) => fetchPaginatedCategories(k, { forceRefresh }))
  );

  const failedAll = results.every((r) => !r.ok);
  metric("fazercards.duration_ms", performance.now() - startedAt);
  metric("fazercards.catalog_fetched", 1, {
    outcome: failedAll ? "error" : "success",
    scope: "categories"
  });

  if (failedAll) {
    const firstErr = results[0];
    return res.status(firstErr.status || 502).json({
      ok: false,
      configured: true,
      error: firstErr.error,
      categories: []
    });
  }

  const rawCategories = results.flatMap((r) => (r.ok ? r.items : []));
  // Strict regional SKU filtering: only Global & Ethiopia/MENA compatible categories pass
  let categories = [];
  let filteredOutCount = 0;
  for (const c of rawCategories) {
    const check = evaluateRegionCompatibility(c);
    if (!check.allowed) {
      filteredOutCount++;
      continue;
    }
    categories.push({ ...c, region: check.region });
  }
  if (filteredOutCount > 0) {
    metric("catalog.regional_filtered", filteredOutCount, { vendor: "fazercards" });
  }

  if (search) {
    categories = categories.filter(
      (c) =>
        c.name.toLowerCase().includes(search) ||
        c.category_id.toLowerCase().includes(search)
    );
  }

  const includeAccount = Boolean(isAdminRequest && isAdminRequest(req));
  let accountInfo = null;
  if (includeAccount) {
    accountInfo = await fetchFazerCardsAccount();
  }

  return res.status(200).json({
    ok: true,
    configured: true,
    kind,
    config: {
      exchangeRateEtb: config.exchangeRateEtb,
      profitMarginPct: config.profitMarginPct
    },
    total: categories.length,
    filteredOutCount,
    categories,
    ...(accountInfo?.ok
      ? {
          balance: accountInfo.balance,
          balanceFormatted: accountInfo.balanceFormatted,
          currency: accountInfo.currency,
          account: accountInfo.account,
          webhook: accountInfo.webhook
        }
      : {})
  });
}

/**
 * Express / Serverless handler: POST /api/orders/fulfill
 * Supports both:
 *  1) Admin fulfilling/retrying an existing BirrDrop order by { orderId, category_id?, card_id?, kind? }
 *  2) Buyer placing & immediately fulfilling an auto_fazercards order by { productId, packageId, targetAccount, telegramId }
 */
export async function handleOrderFulfill(
  req,
  res,
  {
    isAdminRequest,
    resolveRequestTelegramUser,
    upsertUser,
    hasBotToken,
    withRedisLock,
    assertNoClientFinancialOverrides
  } = {}
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const body = req.body || {};
  const isAdmin = Boolean(isAdminRequest && isAdminRequest(req));

  // Mode 1: Fulfill an existing BirrDrop order (e.g., after admin deposit approval / manual queue)
  if (body.orderId) {
    if (!isAdmin) {
      return res.status(401).json({ ok: false, error: "Admin authorization is required to fulfill an existing order." });
    }

    const orderId = String(body.orderId).trim();
    const db = await loadDb({ bypassCache: true });
    const order = (db.orders || []).find((o) => o.id === orderId);
    if (!order) {
      return res.status(404).json({ ok: false, error: "Order not found." });
    }
    const transitionCheck = canTransitionToDispatching(order, {
      allowRetryAfterPreCreationFailure: true
    });
    if (!transitionCheck.allowed) {
      return res.status(transitionCheck.code === "ORDER_TERMINAL" ? 400 : 409).json({
        ok: false,
        code: transitionCheck.code,
        error: transitionCheck.reason
      });
    }

    const product = (db.products || []).find((p) => p.id === order.productId);
    const pkg = product?.packages?.find((p) => p.id === order.packageId);

    const isCheapTools =
      (product?.fulfillmentType === "auto_cheaptools" &&
        Number.isFinite(Number(product?.cheaptoolsVariantId)) &&
        Number(product.cheaptoolsVariantId) > 0) ||
      (order.fulfillmentType === "auto_cheaptools" &&
        Number.isFinite(Number(order.cheaptools?.variantId)) &&
        Number(order.cheaptools.variantId) > 0);

    if (isCheapTools) {
      const regionCheck = evaluateRegionCompatibility(product || { name: order.productName });
      if (!regionCheck.allowed) {
        return res.status(403).json({ ok: false, error: regionCheck.reason });
      }
      const variantId = Number(
        body.variant_id || body.variantId || product?.cheaptoolsVariantId || order.cheaptools?.variantId
      );
      const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
        order.id,
        variantId,
        {
          quantity: 1,
          customerEmail: order.targetAccount || "",
          sandboxScenario: body.sandbox_scenario || body.sandboxScenario || null,
          allowRetryAfterPreCreationFailure: true
        }
      );
      if (fulfilledCt.blocked) {
        return res.status(fulfilledCt.status || 409).json({
          ok: false,
          code: fulfilledCt.code,
          error: fulfilledCt.error
        });
      }
      return res.status(200).json({
        ok: fulfilledCt.interpreted.outcome !== "manual_review",
        vendor: "cheaptools",
        outcome: fulfilledCt.interpreted.outcome,
        order: sanitizeOrder(fulfilledCt.order),
        walletBalance: fulfilledCt.walletBalance,
        error: fulfilledCt.interpreted.message || undefined
      });
    }

    if (!isFazerCardsEnabledInDb(db)) {
      return res.status(503).json({
        ok: false,
        code: "FAZERCARDS_DISABLED",
        error: "FazerCards is currently disabled by the admin kill switch."
      });
    }

    const baseMap = resolveFazerCardsMapping(product, pkg);
    const categoryId = String(body.category_id || body.categoryId || baseMap.categoryId || "").trim();
    const cardId = String(body.card_id || body.cardId || body.offer_id || baseMap.cardId || "").trim();
    const kind = body.kind === "gift_card" || baseMap.kind === "gift_card" ? "gift_card" : "topup";
    const fieldKey = String(body.fieldKey || baseMap.fieldKey || "player_id").trim() || "player_id";
    const extraFieldKey = body.extraFieldKey || baseMap.extraFieldKey || null;
    const targetAccount = String(body.targetAccount || order.targetAccount || "").trim();

    if (!categoryId || !cardId) {
      return res.status(400).json({
        ok: false,
        error: "This order is not mapped to a FazerCards category_id and card_id yet."
      });
    }
    const regionCheck = evaluateRegionCompatibility({
      category_id: categoryId,
      name: product?.name || order.productName,
      region: product?.region || "",
      description: product?.description || ""
    });
    if (!regionCheck.allowed) {
      metric("orders.region_blocked", 1, { vendor: "fazercards", region: regionCheck.region });
      return res.status(403).json({ ok: false, error: regionCheck.reason });
    }
    if (kind === "topup" && (!targetAccount || targetAccount === "Instant Digital Delivery")) {
      return res.status(400).json({
        ok: false,
        error: "A valid Player UID / target account is required for FazerCards top-up fulfillment."
      });
    }

    const fulfilled = await executeFazerCardsFulfillmentForOrder(
      order.id,
      { kind, categoryId, cardId, fieldKey, extraFieldKey },
      targetAccount,
      { allowRetryAfterPreCreationFailure: true }
    );
    if (fulfilled.blocked) {
      return res.status(fulfilled.status || 409).json({
        ok: false,
        code: fulfilled.code,
        error: fulfilled.error
      });
    }

    return res.status(200).json({
      ok: fulfilled.interpreted.outcome !== "failed",
      vendor: "fazercards",
      outcome: fulfilled.interpreted.outcome,
      refunded: fulfilled.refunded,
      order: sanitizeOrder(fulfilled.order),
      walletBalance: fulfilled.walletBalance,
      error: fulfilled.interpreted.error || undefined
    });
  }

  // Mode 2: Atomic buyer checkout + automated FazerCards fulfillment
  if (assertNoClientFinancialOverrides) {
    const overrideCheck = assertNoClientFinancialOverrides(body, { forbidAmount: true });
    if (!overrideCheck.ok) {
      return res.status(403).json({ ok: false, error: overrideCheck.error });
    }
  }

  const {
    telegramId: bodyTelegramId,
    user: bodyUser,
    productId,
    packageId,
    quantity,
    targetAccount = "",
    verifiedNickname = "",
    idempotencyKey: bodyIdempotencyKey = ""
  } = body;

  const rawCheckoutIdemp = String(
    (typeof req.get === "function" ? req.get("idempotency-key") : req.headers?.["idempotency-key"]) ||
      bodyIdempotencyKey ||
      ""
  ).trim();
  const checkoutIdempotencyKey = /^[a-zA-Z0-9._:-]{8,128}$/.test(rawCheckoutIdemp)
    ? rawCheckoutIdemp
    : null;

  if (quantity !== undefined) {
    const qNum = Number(quantity);
    if (typeof quantity === "boolean" || !Number.isInteger(qNum) || qNum !== 1) {
      return res.status(400).json({ ok: false, error: "Order quantity must be 1." });
    }
  }

  let resolvedTelegramId = "";
  let authUser = null;
  let authVerified = false;
  if (resolveRequestTelegramUser) {
    const auth = resolveRequestTelegramUser(req, bodyUser, bodyTelegramId);
    if (auth.error) {
      return res.status(auth.status).json({ ok: false, error: auth.error });
    }
    authUser = auth.user;
    authVerified = Boolean(auth.verified);
    resolvedTelegramId = String(auth.user.id);
  } else {
    return res.status(401).json({ ok: false, error: "Authentication is required." });
  }

  if (!resolvedTelegramId || !productId || !packageId) {
    return res.status(400).json({ ok: false, error: "telegramId, productId, and packageId are required." });
  }

  const checkoutRedisKey = checkoutIdempotencyKey
    ? `birrdrop:checkout:${resolvedTelegramId}:${checkoutIdempotencyKey}`
    : null;

  const runCheckout = async () => {
    if (checkoutRedisKey) {
      const priorReceipt = await getRedisDurableJson(checkoutRedisKey).catch(() => null);
      if (priorReceipt?.orderId) {
        const snap = await loadDb({ bypassCache: true }).catch(() => null);
        const existingDup = (snap?.orders || []).find(
          (o) => o && String(o.id) === String(priorReceipt.orderId)
        );
        if (existingDup) {
          const existingUser = (snap?.users || []).find(
            (u) => String(u.telegramId) === resolvedTelegramId
          );
          return {
            deduplicated: true,
            orderId: existingDup.id,
            order: existingDup,
            walletBalance: existingUser ? existingUser.walletBalance : null
          };
        }
        return {
          status: 409,
          code: "DUPLICATE_CHECKOUT",
          error: "This checkout request was already submitted. Check your Orders tab before retrying."
        };
      }
    }

    const createdRes = await mutateDb((db) => {
      const automationSettings = getAutomationSettingsFromDb(db);
      if (automationSettings.maintenanceMode) {
        return {
          save: false,
          status: 503,
          code: "MAINTENANCE_MODE",
          error: "Store is currently in Maintenance Mode. New orders are temporarily paused."
        };
      }

      let user = db.users.find((u) => String(u.telegramId) === resolvedTelegramId);
      if (!user && upsertUser && authVerified) {
        user = upsertUser(db, {
          ...authUser,
          id: resolvedTelegramId
        }).user;
      }
      if (!user) {
        return { save: false, status: 404, error: "User wallet not found. Please refresh session." };
      }
      if (user.isBlocked) {
        return {
          save: false,
          status: 403,
          code: "USER_BLOCKED",
          error: "Your account is currently blocked from placing orders. Please contact support."
        };
      }

      if (checkoutIdempotencyKey) {
        const existingDup = (db.orders || []).find(
          (o) =>
            o &&
            String(o.telegramId) === resolvedTelegramId &&
            o.checkoutIdempotencyKey === checkoutIdempotencyKey
        );
        if (existingDup) {
          return {
            save: false,
            deduplicated: true,
            orderId: existingDup.id,
            order: existingDup,
            walletBalance: user.walletBalance
          };
        }
      }

      const product = db.products.find((p) => p.id === productId);
      if (!product) return { save: false, status: 404, error: "Product not found." };

      // Strict server-side regional compatibility check (parity across FazerCards & CheapTools)
      const regionCheck = evaluateRegionCompatibility(product);
      if (!regionCheck.allowed) {
        metric("orders.region_blocked", 1, {
          vendor: product.fulfillmentType || "unknown",
          region: regionCheck.region
        });
        return { save: false, status: 403, error: regionCheck.reason };
      }

      const isAutoCheapTools =
        product.fulfillmentType === "auto_cheaptools" &&
        Number.isFinite(Number(product.cheaptoolsVariantId)) &&
        Number(product.cheaptoolsVariantId) > 0;

      const supplierVis = getSupplierVisibilityFromDb(db);
      if (isAutoCheapTools && supplierVis.hideCheapTools) {
        return {
          save: false,
          status: 503,
          code: "SUPPLIER_DISABLED",
          error: "This supplier is temporarily unavailable. Please try again later."
        };
      }
      if (!isAutoCheapTools && (!isFazerCardsEnabledInDb(db) || supplierVis.hideFazerCards)) {
        return {
          save: false,
          status: 503,
          code: "FAZERCARDS_DISABLED",
          error: "FazerCards fulfillment is currently disabled."
        };
      }

      const pkg = product.packages.find((p) => p.id === packageId);
      if (!pkg) return { save: false, status: 404, error: "Selected package not found." };
      if (pkg.active === false) {
        return { save: false, status: 400, error: "Selected package is currently unavailable." };
      }
      const availableStock = computeProductAvailableStock(product, pkg);
      if (availableStock <= 0 || product.supplierInStock === false || pkg.inStock === false) {
        return { save: false, status: 400, error: "This item is currently out of stock." };
      }
      const serverPriceEtb = resolveCustomerSellingPrice(product, pkg, db).priceEtb;
      if (!Number.isFinite(serverPriceEtb) || serverPriceEtb <= 0) {
        return { save: false, status: 400, error: "Product pricing is invalid. Please contact support." };
      }

      const mapping = resolveFazerCardsMapping(product, pkg);
      if (!isAutoCheapTools && !mapping.enabled) {
        return {
          save: false,
          status: 400,
          error: "This package is not configured for automated FazerCards or CheapTools fulfillment."
        };
      }

      const trimmedTarget = String(targetAccount || "").trim();
      if (!isAutoCheapTools && mapping.kind === "topup" && !trimmedTarget) {
        return {
          save: false,
          status: 400,
          error: `${product.inputLabel || "Player ID (UID)"} is required.`
        };
      }

      const currentBalance = Number(user.walletBalance);
      if (!Number.isFinite(currentBalance) || currentBalance < serverPriceEtb) {
        return {
          save: false,
          status: 400,
          error: `Insufficient wallet balance. Need ${serverPriceEtb.toLocaleString()} ETB, have ${Math.max(0, Number.isFinite(currentBalance) ? currentBalance : 0).toLocaleString()} ETB.`
        };
      }

      const autoBuyEnabled = Boolean(automationSettings.autoBuyOrders);

      // Atomic wallet deduction + stock decrement
      user.walletBalance = Number((currentBalance - serverPriceEtb).toFixed(2));
      product.stock = Math.max(0, (product.stock ?? 0) - 1);

      const nowIso = new Date().toISOString();
      const buyerName = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Buyer";
      const cleanNick = String(verifiedNickname || "").trim().slice(0, 80);
      const order = {
        id: `ORD-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        telegramId: String(user.telegramId),
        buyerName,
        buyerUsername: user.username || "",
        productId: product.id,
        productName: product.name,
        category: product.category,
        region: regionCheck.region,
        packageId: pkg.id,
        packageLabel: pkg.label,
        priceEtb: serverPriceEtb,
        deliveryType:
          product.deliveryType ||
          (isAutoCheapTools || mapping.kind === "gift_card" ? "Instant Code" : "UID Top-Up"),
        fulfillmentType: isAutoCheapTools ? "auto_cheaptools" : "auto_fazercards",
        targetAccount:
          !isAutoCheapTools && mapping.kind === "topup"
            ? trimmedTarget
            : "Instant Digital Delivery",
        verifiedNickname:
          !isAutoCheapTools && mapping.kind === "topup" && cleanNick ? cleanNick : null,
        status: autoBuyEnabled ? "Processing" : "pending_approval",
        fulfillmentState: "pending",
        dispatchAttempts: 0,
        dispatchClaimedAt: null,
        dispatchToken: null,
        dispatchFailedPreCreation: false,
        ...(checkoutIdempotencyKey ? { checkoutIdempotencyKey } : {}),
        autoFulfilled: false,
        autoBuyFailed: false,
        autoBuyError: null,
        voucherCode: null,
        walletRefunded: false,
        createdAt: nowIso,
        approvedAt: autoBuyEnabled ? nowIso : null,
        processingAt: autoBuyEnabled ? nowIso : null,
        fulfilledAt: null,
        note: autoBuyEnabled
          ? "Order confirmed — preparing your digital item."
          : "Payment held safely — awaiting admin approval before dispatch.",
        ...(isAutoCheapTools
          ? {
              cheaptools: {
                variantId: Number(product.cheaptoolsVariantId),
                productId: product.cheaptoolsProductId ? Number(product.cheaptoolsProductId) : null,
                quantity: 1,
                status: autoBuyEnabled ? "processing" : "pending",
                orderId: null,
                deliveredCode: null,
                error: null,
                message: null,
                dispatchedAt: null,
                updatedAt: nowIso
              }
            }
          : {
              fazercards: {
                kind: mapping.kind,
                categoryId: mapping.categoryId,
                cardId: mapping.cardId,
                fieldKey: mapping.fieldKey,
                idempotencyKey: null,
                orderId: null,
                status: autoBuyEnabled ? "pending" : "pending_approval",
                dispatchedAt: null,
                error: null,
                updatedAt: nowIso
              }
            })
      };
      if (order.fazercards) {
        order.fazercards.idempotencyKey = order.id;
      }
      db.orders.unshift(order);

      return {
        save: true,
        autoBuyEnabled,
        vendor: isAutoCheapTools ? "cheaptools" : "fazercards",
        orderId: order.id,
        order,
        walletBalance: user.walletBalance,
        cheaptoolsVariantId: isAutoCheapTools ? Number(product.cheaptoolsVariantId) : null,
        mapping: !isAutoCheapTools ? mapping : null,
        targetAccount: trimmedTarget,
        productStock: product.stock
      };
    });

    if (checkoutRedisKey && !createdRes?.error && !createdRes?.deduplicated && createdRes?.orderId) {
      await setRedisDurableJson(
        checkoutRedisKey,
        {
          orderId: createdRes.orderId,
          telegramId: resolvedTelegramId,
          productId,
          packageId,
          createdAt: createdRes.order?.createdAt || new Date().toISOString()
        },
        600
      ).catch(() => {});
    }

    return createdRes;
  };

  let created;
  if (withRedisLock) {
    const lockRes = await withRedisLock(`birrdrop:lock:wallet:${resolvedTelegramId}`, 15, runCheckout);
    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({
          ok: false,
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        ok: false,
        error: "Another wallet transaction is already in progress. Please wait a moment and try again."
      });
    }
    created = lockRes.value;
  } else {
    created = await runCheckout();
  }

  if (created.error) {
    return res.status(created.status || 400).json({
      ok: false,
      error: created.error,
      ...(created.code ? { code: created.code } : {})
    });
  }

  if (created.deduplicated) {
    return res.status(200).json({
      ok: true,
      deduplicated: true,
      order: sanitizeOrder(created.order),
      walletBalance: created.walletBalance
    });
  }

  if (!created.autoBuyEnabled) {
    return res.status(201).json({
      ok: true,
      vendor: created.vendor,
      outcome: "pending_approval",
      order: sanitizeOrder(created.order),
      walletBalance: created.walletBalance,
      productStock: created.productStock
    });
  }

  if (created.vendor === "cheaptools") {
    const requestedEmail = body.customerEmail || body.customer_email || created.targetAccount || "";
    const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
      created.orderId,
      created.cheaptoolsVariantId,
      {
        quantity: 1,
        customerEmail: requestedEmail,
        sandboxScenario: body.sandbox_scenario || body.sandboxScenario || null,
        autoBuyMode: true,
        telegramId: resolvedTelegramId
      }
    );
    return res.status(201).json({
      ok: fulfilledCt.interpreted.outcome !== "manual_review",
      vendor: "cheaptools",
      outcome: fulfilledCt.interpreted.outcome,
      refunded: Boolean(fulfilledCt.refunded),
      order: sanitizeOrder(fulfilledCt.order),
      walletBalance: fulfilledCt.walletBalance,
      productStock: created.productStock,
      error: fulfilledCt.interpreted.message || undefined
    });
  }

  const fulfilled = await executeFazerCardsFulfillmentForOrder(
    created.orderId,
    created.mapping,
    created.targetAccount,
    { autoBuyMode: true, telegramId: resolvedTelegramId }
  );

  return res.status(201).json({
    ok: fulfilled.interpreted.outcome !== "failed",
    vendor: "fazercards",
    outcome: fulfilled.interpreted.outcome,
    refunded: fulfilled.refunded,
    order: sanitizeOrder(fulfilled.order),
    walletBalance: fulfilled.walletBalance,
    productStock: created.productStock,
    error: fulfilled.interpreted.error || undefined
  });
}

/**
 * Express / Serverless handler: POST /api/webhooks/fazercards
 * Receives async FazerCards status updates (`order.status_changed`, `order.created`, `webhook.test`),
 * verifies HMAC-SHA256 `X-Webhook-Signature` when secret is set, fetches full order details on completion
 * to extract gift card codes, and auto-refunds BirrDrop wallet once on failure.
 */
export async function handleFazerCardsWebhook(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const startedAt = performance.now();
  // Read webhook secret strictly from server-side environment variables
  const secret = String(process.env.FAZERCARDS_WEBHOOK_SECRET || "").trim();

  const rawBody =
    typeof req.rawBody === "string"
      ? req.rawBody
      : typeof req.body === "string"
      ? req.body
      : JSON.stringify(req.body || {});

  const signature =
    req.headers?.["x-webhook-signature"] ||
    req.headers?.["x-fazercards-signature"] ||
    req.headers?.["x-signature"] ||
    "";
  const sigCheck = verifyFazerCardsWebhookSignature(rawBody, signature, secret);
  if (!sigCheck.verified) {
    console.warn("[fazercards-webhook] rejected 401:", {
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
    metric("fazercards.webhook_received", 1, { outcome: "unauthorized", event: "invalid_signature" });
    metric("fazercards.duration_ms", performance.now() - startedAt);
    return res.status(401).json({ ok: false, error: "Invalid webhook signature." });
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

  const event = String(payload.event || req.headers?.["x-webhook-event"] || "order.status_changed").trim();
  const eventId = String(payload.event_id || req.headers?.["x-webhook-event-id"] || "").trim() || null;
  const data = payload.data && typeof payload.data === "object" ? payload.data : payload;

  if (event === "webhook.test") {
    metric("fazercards.webhook_received", 1, { outcome: "ignored", event });
    metric("fazercards.duration_ms", performance.now() - startedAt);
    return res.status(200).json({ ok: true, received: "webhook.test" });
  }

  const supplierOrderId = String(data.order_id ?? data.orderId ?? data.id ?? "").trim();
  const externalId = String(data.external_id ?? data.idempotency_key ?? data.birrDropOrderId ?? "").trim();
  const rawStatus = String(data.status || "").trim().toLowerCase();
  const classified = classifyFazerCardsStatus(rawStatus);

  if (!supplierOrderId && !externalId) {
    metric("fazercards.webhook_received", 1, { outcome: "ignored", event });
    return res.status(400).json({ ok: false, error: "Missing order_id in webhook payload." });
  }

  // If completed, pull full order details from FazerCards to retrieve any delivered voucher codes/PINs
  let deliveredCode = extractDeliveredCode(data.payload ?? data.codes ?? null);
  let webhookRedeemUrl = extractSupplierRedeemUrl(data) || null;
  let errorDetail = String(data.error || data.reason || data.message || "").trim() || null;
  if (classified === "delivered" && (!deliveredCode || !webhookRedeemUrl) && supplierOrderId && getFazerCardsApiKey()) {
    const fullOrderRes = await getFazerCardsOrder(supplierOrderId).catch(() => null);
    if (fullOrderRes?.ok) {
      const fullInterpreted = interpretFazerCardsOrderResponse(fullOrderRes);
      if (!deliveredCode && fullInterpreted.deliveredCode) {
        deliveredCode = fullInterpreted.deliveredCode;
      }
      if (!webhookRedeemUrl && fullInterpreted.redeemUrl) {
        webhookRedeemUrl = fullInterpreted.redeemUrl;
      }
    }
  }

  const applyWebhookUpdate = () =>
    mutateDb((draft) => {
      const order = draft.orders.find(
        (o) =>
          (supplierOrderId && String(o.fazercards?.orderId || "") === supplierOrderId) ||
          (externalId && String(o.id) === externalId)
      );
      if (!order) {
        return { save: false, found: false };
      }

      // Event deduplication (deterministic SHA-256 fallback when event_id is absent)
      const effectiveEventId =
        eventId ||
        `sha256:${crypto.createHash("sha256").update(`fazercards:${rawBody || JSON.stringify(payload || {})}`, "utf8").digest("hex")}`;
      const seen = Array.isArray(order.fazercards?.processedEventIds)
        ? order.fazercards.processedEventIds
        : [];
      if (seen.includes(effectiveEventId)) {
        return { save: false, found: true, duplicate: true, order };
      }

      if (classified === "unknown") {
        return { save: false, found: true, ignored: true, order };
      }

      // Don't regress an already Delivered order back to Processing
      if (order.status === "Delivered" && classified === "processing") {
        return { save: false, found: true, ignored: true, order };
      }

      const interpreted = {
        outcome: classified,
        supplierOrderId: supplierOrderId || order.fazercards?.orderId || null,
        supplierStatus: rawStatus || classified,
        deliveredCode,
        redeemUrl: webhookRedeemUrl,
        error: classified === "failed" ? errorDetail || "FazerCards reported order failure." : null,
        errorCode: classified === "failed" ? "webhook_failed" : null,
        httpStatus: 200
      };

      const outcome = applyFazerCardsOutcome(draft, order, interpreted, { source: "webhook" });
      if (effectiveEventId) {
        order.fazercards.processedEventIds = [...seen.slice(-19), effectiveEventId];
      }

      return {
        save: true,
        found: true,
        outcome: classified,
        refunded: outcome.refunded,
        order
      };
    });

  let updated;
  if (classified === "failed") {
    const snap = await loadDb({ bypassCache: true }).catch(() => null);
    const matchedOrd = snap?.orders?.find(
      (o) =>
        (supplierOrderId && String(o.fazercards?.orderId || "") === supplierOrderId) ||
        (externalId && String(o.id) === externalId)
    );
    const targetTgId = matchedOrd?.telegramId ? String(matchedOrd.telegramId) : "";
    if (targetTgId) {
      const lockRes = await defaultWithRedisLock(
        `birrdrop:lock:wallet:${targetTgId}`,
        15,
        applyWebhookUpdate
      );
      updated = lockRes.locked ? lockRes.value : await applyWebhookUpdate();
    } else {
      updated = await applyWebhookUpdate();
    }
  } else {
    updated = await applyWebhookUpdate();
  }

  if (updated.refunded && updated.order) {
    await sendTelegramRefundNotification(updated.order, updated.order.refundReason).catch(() => {});
  }

  metric("fazercards.duration_ms", performance.now() - startedAt);
  metric("fazercards.webhook_received", 1, {
    outcome: !updated.found
      ? "ignored"
      : updated.outcome === "failed"
      ? "refunded"
      : updated.outcome || "ignored",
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
    refunded: Boolean(updated.refunded)
  });
}

function guessBirrDropCategory(name = "", kind = "topup") {
  const lower = String(name).toLowerCase();
  if (kind === "topup") return "Game Currencies";
  if (/netflix|spotify|canva|chatgpt|gemini|claude|youtube|discord|telegram|vpn|microsoft|adobe/i.test(lower)) {
    return "Subscriptions";
  }
  return "Game Passes";
}

function slugify(value) {
  return (
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "fazercards-item"
  );
}

function pickBalancedFazerCardsOffers(offers, maxCount = 6) {
  const list = Array.isArray(offers) ? offers : [];
  const inStock = list.filter((o) => o.inStock !== false && (o.stock === null || o.stock > 0));
  const pool = inStock.length > 0 ? inStock : list;
  const sorted = [...pool].sort((a, b) => (a.price_usd || 0) - (b.price_usd || 0));
  if (sorted.length <= maxCount) return sorted;
  const picked = [];
  const step = (sorted.length - 1) / (maxCount - 1);
  const seen = new Set();
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round(i * step);
    const item = sorted[idx];
    if (item && !seen.has(item.card_id)) {
      seen.add(item.card_id);
      picked.push(item);
    }
  }
  return picked;
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Dynamic stock & wholesale price sync for all imported FazerCards products.
 * Automatically clears `Out of Stock` when restocked and marks `Out of Stock` when unavailable,
 * WITHOUT overwriting custom product artwork, descriptions, or edited titles.
 */
export async function syncImportedFazerCardsStockAndPrices({
  recalculatePrices = true,
  offset = 0,
  limit = null
} = {}) {
  const startedAt = performance.now();
  if (!getFazerCardsApiKey()) {
    return {
      status: 503,
      body: { ok: false, error: "FAZERCARDS_API_KEY is not configured on the server." }
    };
  }

  const dbSnapshot = await loadDb({ bypassCache: true });
  const config = dbSnapshot.fazercardsConfig || {
    exchangeRateEtb: 200,
    profitMarginPct: 25,
    markupMode: "percent",
    markupValue: 25
  };

  const allImported = (dbSnapshot.products || []).filter(
    (p) => p && (p.fulfillmentType === "auto_fazercards" || p.fazercardsCategoryId)
  );
  const startIdx = Math.max(0, Math.floor(Number(offset) || 0));
  const slice =
    limit && Number(limit) > 0
      ? allImported.slice(startIdx, startIdx + Math.floor(Number(limit)))
      : allImported.slice(startIdx);

  const fetchedOffers = await runWithConcurrency(slice, 10, async (prod) => {
    const kind = prod.fazercardsKind === "gift_card" ? "gift_card" : "topup";
    const catId = String(prod.fazercardsCategoryId || "").trim();
    if (!catId) return { productId: prod.id, offersRes: null };
    const offersRes = await fetchCategoryOffers(kind, catId, config, { forceRefresh: true }).catch(
      () => ({ ok: false })
    );
    return { productId: prod.id, kind, offersRes };
  });

  const offerByProdId = new Map(fetchedOffers.map((r) => [r.productId, r]));

  const result = await mutateDb((db) => {
    const cfg = db.fazercardsConfig || config;
    let syncedCount = 0;
    let backInStockCount = 0;
    let newlyOutOfStockCount = 0;
    let wholesaleUpdatedCount = 0;
    let unavailableCount = 0;

    for (const prod of db.products) {
      const entry = offerByProdId.get(prod.id);
      if (!entry) continue;

      const kind = entry.kind || (prod.fazercardsKind === "gift_card" ? "gift_card" : "topup");
      const wasInStock =
        (prod.stock ?? 0) > 0 &&
        prod.supplierInStock !== false &&
        String(prod.badge || "").toLowerCase() !== "out of stock";
      const offersRes = entry.offersRes;
      let changed = false;

      if (!offersRes || !offersRes.ok || !Array.isArray(offersRes.offers) || offersRes.offers.length === 0) {
        unavailableCount++;
        if (wasInStock || prod.stock !== 0 || prod.supplierInStock !== false || prod.badge !== "Out of Stock") {
          prod.stock = 0;
          prod.supplierInStock = false;
          prod.badge = "Out of Stock";
          for (const pkg of prod.packages || []) {
            pkg.tag = "Out of Stock";
            pkg.stock = 0;
            pkg.inStock = false;
          }
          if (wasInStock) newlyOutOfStockCount++;
          changed = true;
        }
        if (syncOutOfStockTimestamps(prod, { inStock: false, db })) {
          changed = true;
        }
        if (changed) syncedCount++;
        continue;
      }

      const offersById = new Map(offersRes.offers.map((o) => [String(o.card_id), o]));
      const availableOffers = offersRes.offers.filter(
        (o) => o.inStock !== false && (o.stock === null || o.stock > 0)
      );
      const isInStock = availableOffers.length > 0;

      // Update each package's wholesale USD (`baseCostUsd` + `wholesaleUsd`), live stock, & dynamic ETB price
      // matched strictly by stable supplier offer ID (`fazercardsCardId`), never by title string
      let matchedActiveCount = 0;
      let computedStock = 0;
      let minPkgPrice = Infinity;
      for (const pkg of prod.packages || []) {
        const liveOffer = pkg.fazercardsCardId ? offersById.get(String(pkg.fazercardsCardId)) : null;
        if (liveOffer) {
          const offerInStock = liveOffer.inStock !== false && (liveOffer.stock === null || liveOffer.stock > 0);
          const pkgStockVal = offerInStock ? (liveOffer.stock !== null ? liveOffer.stock : 25) : 0;
          if (offerInStock && pkg.active !== false) {
            matchedActiveCount++;
            computedStock += pkgStockVal;
          }
          if (pkg.stock !== pkgStockVal) {
            pkg.stock = pkgStockVal;
            changed = true;
          }
          if (pkg.inStock !== offerInStock) {
            pkg.inStock = offerInStock;
            changed = true;
          }
          if (liveOffer.price_usd > 0) {
            if (Number(pkg.wholesaleUsd) !== Number(liveOffer.price_usd)) {
              pkg.wholesaleUsd = liveOffer.price_usd;
              pkg.baseCostUsd = liveOffer.price_usd;
              wholesaleUpdatedCount++;
              changed = true;
            } else if (Number(pkg.baseCostUsd) !== Number(liveOffer.price_usd)) {
              pkg.baseCostUsd = liveOffer.price_usd;
              changed = true;
            }
          }
          const nextPkgTag = offerInStock
            ? pkg.tag === "Out of Stock"
              ? "Auto"
              : pkg.tag || "Auto"
            : "Out of Stock";
          if (pkg.tag !== nextPkgTag) {
            pkg.tag = nextPkgTag;
            changed = true;
          }
          const effectiveUsd = Number(liveOffer.price_usd > 0 ? liveOffer.price_usd : pkg.baseCostUsd ?? pkg.wholesaleUsd ?? 0);
          if (recalculatePrices && effectiveUsd > 0 && !prod.manualPriceLock && !pkg.manualPriceLock) {
            const nextEtb = computeEtbPrice(effectiveUsd, cfg);
            if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
              pkg.priceEtb = nextEtb;
              changed = true;
            }
          }
        } else if (recalculatePrices && !prod.manualPriceLock && !pkg.manualPriceLock) {
          // Recalculate stale OOS/unmatched package ETB price from current baseCostUsd + active rate/markup
          const fallbackUsd = Number(pkg.baseCostUsd ?? pkg.wholesaleUsd ?? 0);
          if (fallbackUsd > 0) {
            const nextEtb = computeEtbPrice(fallbackUsd, cfg);
            if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
              pkg.priceEtb = nextEtb;
              changed = true;
            }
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

      // If an OOS product had only a placeholder package and is now back in stock, hydrate real offers!
      const hasRealMappedPkg = (prod.packages || []).some((p) => p.fazercardsCardId && offersById.has(String(p.fazercardsCardId)));
      if (!hasRealMappedPkg && isInStock) {
        const selected = pickBalancedFazerCardsOffers(availableOffers, 6);
        const primaryFieldKey = offersRes.fields?.[0]?.key || prod.fazercardsFieldKey || "player_id";
        prod.packages = selected.map((o, idx) => {
          const oStock = o.stock !== null ? o.stock : 25;
          return {
            id: `${slugify(prod.fazercardsCategoryId)}-${slugify(o.card_id)}-${idx + 1}`,
            label: o.name,
            priceEtb: computeEtbPrice(o.price_usd, cfg) || 250,
            tag: idx === 0 ? "Popular" : "Auto",
            stock: oStock,
            inStock: oStock > 0,
            fazercardsCategoryId: prod.fazercardsCategoryId,
            fazercardsCardId: o.card_id,
            fazercardsKind: kind,
            fazercardsFieldKey: primaryFieldKey,
            wholesaleUsd: o.price_usd
          };
        });
        matchedActiveCount = selected.length;
        computedStock = selected.reduce((s, o) => s + (o.stock !== null ? o.stock : 25), 0);
        changed = true;
      }

      const finalInStock = isInStock && (matchedActiveCount > 0 || !hasRealMappedPkg);
      const nextStock = finalInStock
        ? Math.max(1, computedStock || (kind === "gift_card" ? availableOffers.reduce((s, o) => s + (o.stock ?? 15), 0) : 50))
        : 0;
      const defaultActiveBadge = kind === "gift_card" ? "Instant" : "Auto Top-Up";
      const nextBadge = finalInStock
        ? String(prod.badge || "").toLowerCase() === "out of stock" || !prod.badge
          ? defaultActiveBadge
          : prod.badge
        : "Out of Stock";

      if (prod.stock !== nextStock) {
        prod.stock = nextStock;
        changed = true;
      }
      if (prod.supplierInStock !== finalInStock) {
        prod.supplierInStock = finalInStock;
        changed = true;
      }
      if (prod.badge !== nextBadge) {
        prod.badge = nextBadge;
        changed = true;
      }
      if (!finalInStock) {
        for (const pkg of prod.packages || []) {
          if (pkg.tag !== "Out of Stock") {
            pkg.tag = "Out of Stock";
            changed = true;
          }
          if (pkg.stock !== 0) {
            pkg.stock = 0;
            changed = true;
          }
          if (pkg.inStock !== false) {
            pkg.inStock = false;
            changed = true;
          }
        }
      }

      if (wasInStock && !finalInStock) newlyOutOfStockCount++;
      if (!wasInStock && finalInStock) backInStockCount++;
      if (syncOutOfStockTimestamps(prod, { inStock: finalInStock, db })) {
        changed = true;
      }
      if (changed) syncedCount++;
    }

    return {
      save: syncedCount > 0,
      totalImported: allImported.length,
      checkedCount: slice.length,
      syncedCount,
      backInStockCount,
      newlyOutOfStockCount,
      wholesaleUpdatedCount,
      unavailableCount,
      nextOffset: startIdx + slice.length,
      hasMore: startIdx + slice.length < allImported.length
    };
  });

  metric("fazercards.duration_ms", performance.now() - startedAt);
  metric("fazercards.stock_synced", result.syncedCount, { outcome: "success" });

  return { status: 200, body: { ok: true, ...result } };
}

/**
 * Bulk import Ethiopia-compatible FazerCards categories (including Out of Stock items labeled clearly)
 * with chunking support (`offset` + `limit`) so full-catalog imports never time out on Vercel.
 */
export async function bulkImportFazerCardsCatalog({
  rate = null,
  marginPct = null,
  markupMode = null,
  markupValue = null,
  categoryIds = null,
  kind = "all",
  includeOutOfStock = true,
  offset = 0,
  limit = 40
} = {}) {
  const startedAt = performance.now();
  if (!getFazerCardsApiKey()) {
    return {
      status: 503,
      body: { ok: false, error: "FAZERCARDS_API_KEY is not configured on the server." }
    };
  }

  const kindsToLoad =
    kind === "topup" ? ["topup"] : kind === "gift_card" ? ["gift_card"] : ["topup", "gift_card"];
  const catResults = await Promise.all(kindsToLoad.map((k) => fetchPaginatedCategories(k)));
  const rawAll = catResults.flatMap((r) => (r.ok ? r.items : []));
  const compatible = [];
  for (const c of rawAll) {
    const check = evaluateRegionCompatibility(c);
    if (!check.allowed) continue;
    compatible.push({ ...c, region: check.region });
  }

  const requestedSet =
    Array.isArray(categoryIds) && categoryIds.length > 0
      ? new Set(categoryIds.map((id) => String(id).trim()).filter(Boolean))
      : null;

  const filteredPool = requestedSet
    ? compatible.filter((c) => requestedSet.has(c.category_id))
    : compatible;

  const startIdx = Math.max(0, Math.floor(Number(offset) || 0));
  const batchLimit = requestedSet
    ? Math.min(filteredPool.length, 60)
    : Math.max(1, Math.min(60, Math.floor(Number(limit) || 40)));
  const batch = filteredPool.slice(startIdx, startIdx + batchLimit);

  const dbSnap = await loadDb();
  const baseCfg = dbSnap.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25, markupMode: "percent", markupValue: 25 };
  const effectiveCfg = {
    exchangeRateEtb: Number(rate) > 0 ? Number(rate) : Number(baseCfg.exchangeRateEtb) || 200,
    markupMode: markupMode === "flat" ? "flat" : markupMode === "percent" ? "percent" : baseCfg.markupMode || "percent",
    markupValue:
      markupValue !== null && Number.isFinite(Number(markupValue)) && Number(markupValue) >= 0
        ? Number(markupValue)
        : marginPct !== null && Number.isFinite(Number(marginPct)) && Number(marginPct) >= 0
        ? Number(marginPct)
        : Number(baseCfg.markupValue ?? baseCfg.profitMarginPct ?? 25),
    profitMarginPct:
      marginPct !== null && Number.isFinite(Number(marginPct)) && Number(marginPct) >= 0
        ? Number(marginPct)
        : Number(baseCfg.profitMarginPct ?? 25)
  };

  const offerBatch = await runWithConcurrency(batch, 10, async (cat) => {
    const offersRes = await fetchCategoryOffers(cat.kind, cat.category_id, effectiveCfg).catch(() => ({
      ok: false,
      offers: [],
      fields: []
    }));
    return { cat, offersRes };
  });

  const result = await mutateDb((db) => {
    const existingByCat = new Map();
    const usedIds = new Set(db.products.map((p) => p.id));
    for (const p of db.products) {
      if (p.fazercardsCategoryId) {
        existingByCat.set(String(p.fazercardsCategoryId), p);
      }
    }

    const imported = [];
    let updatedExisting = 0;
    let importedOutOfStockCount = 0;
    let backInStockCount = 0;
    let skippedOutOfStock = 0;

    for (const { cat, offersRes } of offerBatch) {
      const offers = offersRes?.ok && Array.isArray(offersRes.offers) ? offersRes.offers : [];
      const availableOffers = offers.filter(
        (o) => o.inStock !== false && (o.stock === null || o.stock > 0)
      );
      const isInStock = availableOffers.length > 0;
      if (!isInStock && !includeOutOfStock) {
        skippedOutOfStock++;
        continue;
      }

      const selected = pickBalancedFazerCardsOffers(isInStock ? availableOffers : offers, 6);
      const fields = Array.isArray(offersRes?.fields) ? offersRes.fields : [];
      const primaryFieldKey = fields[0]?.key || "player_id";
      const extraFieldKey = fields.length > 1 ? fields[1].key : null;

      const packages =
        selected.length > 0
          ? selected.map((o, idx) => ({
              id: `${slugify(cat.category_id)}-${slugify(o.card_id)}-${idx + 1}`,
              label: o.name,
              priceEtb: computeEtbPrice(o.price_usd, effectiveCfg) || 250,
              tag: isInStock ? (idx === 0 ? "Popular" : "Auto") : "Out of Stock",
              fazercardsCategoryId: cat.category_id,
              fazercardsCardId: o.card_id,
              fazercardsKind: cat.kind,
              fazercardsFieldKey: primaryFieldKey,
              ...(extraFieldKey ? { fazercardsExtraFieldKey: extraFieldKey } : {}),
              wholesaleUsd: o.price_usd > 0 ? o.price_usd : null
            }))
          : [
              {
                id: `${slugify(cat.category_id)}-oos`,
                label: `${cat.name} (Restocking)`,
                priceEtb: 250,
                tag: "Out of Stock",
                fazercardsCategoryId: cat.category_id,
                fazercardsCardId: null,
                fazercardsKind: cat.kind,
                fazercardsFieldKey: primaryFieldKey,
                wholesaleUsd: null
              }
            ];

      const computedStock = isInStock
        ? cat.kind === "gift_card"
          ? Math.max(1, selected.reduce((s, o) => s + (o.stock !== null ? o.stock : 15), 0))
          : 50
        : 0;
      const badge = isInStock
        ? cat.kind === "gift_card"
          ? "Instant"
          : "Auto Top-Up"
        : "Out of Stock";

      const existing = existingByCat.get(cat.category_id);
      if (existing) {
        const wasOos = (existing.stock ?? 0) <= 0 || existing.supplierInStock === false;
        existing.stock = computedStock;
        existing.supplierInStock = isInStock;
        existing.badge = badge;
        if (selected.length > 0) {
          existing.packages = packages;
        }
        if (wasOos && isInStock) backInStockCount++;
        updatedExisting++;
        continue;
      }

      let id = slugify(cat.name);
      if (usedIds.has(id)) id = `${id}-fc-${slugify(cat.category_id).slice(0, 12)}`;
      if (usedIds.has(id)) id = `${id}-${crypto.randomInt(10, 99)}`;
      usedIds.add(id);

      const created = {
        id,
        name: cat.name,
        category: guessBirrDropCategory(cat.name, cat.kind),
        region: cat.region || "Global",
        productType: null,
        fulfillmentType: "auto_fazercards",
        fazercardsKind: cat.kind,
        fazercardsCategoryId: cat.category_id,
        fazercardsFieldKey: primaryFieldKey,
        ...(extraFieldKey ? { fazercardsExtraFieldKey: extraFieldKey } : {}),
        badge,
        deliveryType: cat.kind === "gift_card" ? "Instant Code" : "UID Top-Up",
        requiresId: cat.kind === "topup",
        inputType: cat.kind === "topup" ? "uid" : "none",
        inputLabel: cat.kind === "topup" ? fields[0]?.label || "Player ID (UID)" : null,
        inputPlaceholder: cat.kind === "topup" ? "e.g. 5123456789" : null,
        stock: computedStock,
        supplierInStock: isInStock,
        accent: "#ff4500",
        voucherPrefix: null,
        imageUrl: null,
        description:
          sanitizeSupplierDescription(cat.note || cat.description || "") ||
          `${cat.name} — automated BirrDrop delivery directly to your ${
            cat.kind === "topup" ? "Player ID" : "BirrDrop Orders tab"
          }.`,
        packages
      };

      db.products.push(created);
      existingByCat.set(cat.category_id, created);
      if (!isInStock) importedOutOfStockCount++;
      imported.push({
        id: created.id,
        name: created.name,
        category_id: cat.category_id,
        kind: cat.kind,
        stock: created.stock,
        outOfStock: !isInStock
      });
    }

    return {
      save: imported.length > 0 || updatedExisting > 0,
      imported,
      importedCount: imported.length,
      importedInStockCount: imported.length - importedOutOfStockCount,
      importedOutOfStockCount,
      updatedExisting,
      backInStockCount,
      skippedOutOfStock,
      totalCategories: filteredPool.length,
      processedCount: Math.min(filteredPool.length, startIdx + batch.length),
      nextOffset: startIdx + batch.length,
      hasMore: startIdx + batch.length < filteredPool.length,
      totalStoreProducts: db.products.length
    };
  });

  metric("fazercards.duration_ms", performance.now() - startedAt);
  metric("fazercards.bulk_imported", result.importedCount, { outcome: "success" });

  return { status: 200, body: { ok: true, ...result } };
}

function buildSentFazerCardsOrdersReport(db) {
  const cfg = db.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25 };
  const rate = Number(cfg.exchangeRateEtb) > 0 ? Number(cfg.exchangeRateEtb) : 200;
  const userById = new Map((db.users || []).map((u) => [String(u.telegramId), u]));
  const productById = new Map((db.products || []).map((p) => [p.id, p]));

  const orders = (db.orders || [])
    .filter((o) => {
      if (!o) return false;
      const hasFcObj = Boolean(o.fazercards?.orderId || o.fazercards?.categoryId);
      const isFcFulfilled =
        o.fulfillmentType === "auto_fazercards" && o.status !== "pending_approval";
      return hasFcObj || isFcFulfilled;
    })
    .map((o) => {
      const u = userById.get(String(o.telegramId));
      const prod = productById.get(o.productId);
      const pkg = prod?.packages?.find((p) => p.id === o.packageId) || prod?.packages?.[0] || null;
      const buyerName =
        (u && [u.firstName, u.lastName].filter(Boolean).join(" ")) || o.buyerName || "Buyer";
      const buyerUsername = String(u?.username ?? o.buyerUsername ?? "").replace(/^@/, "");
      const customerLabel = buyerUsername
        ? `${buyerName} (@${buyerUsername})`
        : `${buyerName} (#${o.telegramId})`;

      const rawCost = o.fazercards?.costUsd ?? o.wholesaleUsd ?? pkg?.wholesaleUsd ?? null;
      const costUsd = Number.isFinite(Number(rawCost)) && Number(rawCost) > 0 ? Number(rawCost) : null;
      const priceEtb = Number(o.priceEtb || 0);
      const costEtb = costUsd !== null ? Math.round(costUsd * rate) : null;
      const netProfitEtb = o.status === "Refunded" ? 0 : costEtb !== null ? priceEtb - costEtb : null;

      let fazercardsStatus = "pending";
      if (o.status === "Refunded") {
        fazercardsStatus = "refunded";
      } else if (o.status === "Delivered" || o.fazercards?.status === "completed") {
        fazercardsStatus = "completed";
      } else if (
        o.status === "approved_failed" ||
        o.status === "Manual Review" ||
        o.fazercards?.status === "failed"
      ) {
        fazercardsStatus = "failed";
      } else if (o.status === "Processing" || o.fazercards?.status === "processing" || o.fazercards?.status === "submitting") {
        fazercardsStatus = "processing";
      }

      return {
        id: o.id,
        fazercardsOrderId: o.fazercards?.orderId || null,
        productId: o.productId,
        productName: o.productName,
        packageLabel: o.packageLabel,
        categoryId: o.fazercards?.categoryId || prod?.fazercardsCategoryId || null,
        cardId: o.fazercards?.cardId || pkg?.fazercardsCardId || null,
        kind: o.fazercards?.kind || prod?.fazercardsKind || "topup",
        targetAccount: o.targetAccount || "",
        verifiedNickname: o.verifiedNickname || null,
        telegramId: String(o.telegramId || ""),
        buyerName,
        buyerUsername,
        customerLabel,
        costUsd,
        priceEtb,
        netProfitEtb,
        fazercardsStatus,
        birrDropStatus: o.status,
        deliveredCode: o.voucherCode || null,
        error: o.fazercards?.error || null,
        note: o.note || null,
        createdAt: o.createdAt,
        dispatchedAt: o.approvedAt || o.processingAt || o.createdAt,
        fulfilledAt: o.fulfilledAt || null,
        updatedAt: o.fazercards?.updatedAt || o.fulfilledAt || o.createdAt
      };
    })
    .sort((a, b) => new Date(b.dispatchedAt || b.createdAt || 0) - new Date(a.dispatchedAt || a.createdAt || 0));

  let salesVolumeEtb = 0;
  let consumedUsd = 0;
  let netProfitEtb = 0;
  const counts = { totalSent: orders.length, completed: 0, processing: 0, pending: 0, failed: 0, refunded: 0 };

  for (const ord of orders) {
    if (counts[ord.fazercardsStatus] !== undefined) counts[ord.fazercardsStatus]++;
    if (ord.fazercardsStatus !== "refunded" && ord.fazercardsStatus !== "failed") {
      salesVolumeEtb += ord.priceEtb;
      if (ord.costUsd !== null) consumedUsd += ord.costUsd;
      if (ord.netProfitEtb !== null) netProfitEtb += ord.netProfitEtb;
    }
  }

  return {
    orders,
    analytics: {
      salesVolumeEtb: Math.round(salesVolumeEtb),
      consumedUsd: Number(consumedUsd.toFixed(4)),
      netProfitEtb: Math.round(netProfitEtb),
      exchangeRateEtb: rate,
      counts
    }
  };
}

export async function syncAllFazerCardsOrderStatuses() {
  const startedAt = performance.now();
  const db = await loadDb({ bypassCache: true });
  const dispatched = (db.orders || []).filter((o) => Boolean(o.fazercards?.orderId));

  let checkedCount = 0;
  let updatedCount = 0;
  let deliveredCount = 0;

  for (const ord of dispatched) {
    const supplierOrderId = ord.fazercards?.orderId;
    if (!supplierOrderId) continue;
    checkedCount++;
    try {
      const apiRes = await getFazerCardsOrder(supplierOrderId);
      if (!apiRes.ok) continue;
      const interpreted = interpretFazerCardsOrderResponse(apiRes);
      const beforeStatus = ord.status;
      const res = await mutateDb((draft) => {
        const target = draft.orders.find((x) => x.id === ord.id);
        if (!target) return { save: false };
        applyFazerCardsOutcome(draft, target, interpreted, { source: "sync" });
        return { save: true, status: target.status };
      });
      if (res.status && res.status !== beforeStatus) updatedCount++;
      if (res.status === "Delivered") deliveredCount++;
    } catch {
      // continue syncing remaining orders
    }
  }

  const freshDb = await loadDb({ bypassCache: true });
  const report = buildSentFazerCardsOrdersReport(freshDb);

  metric("fazercards.duration_ms", performance.now() - startedAt);
  metric("fazercards.orders_synced", checkedCount, { outcome: "success" });

  return {
    status: 200,
    body: {
      ok: true,
      checkedCount,
      updatedCount,
      deliveredCount,
      ...report
    }
  };
}

/**
 * Register all FazerCards routes on Express app.
 */
export function registerFazerCardsRoutes(
  app,
  {
    wrap,
    requireAdmin,
    isAdminRequest,
    resolveRequestTelegramUser,
    upsertUser,
    hasBotToken,
    withRedisLock,
    assertNoClientFinancialOverrides
  }
) {
  app.get(
    "/api/fazercards/catalog",
    requireAdmin,
    wrap(async (req, res) => handleFazerCardsCatalog(req, res, { isAdminRequest }))
  );

  app.post(
    "/api/fazercards/sync",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      const out = await syncImportedFazerCardsStockAndPrices({
        recalculatePrices: body.recalculatePrices !== false,
        offset: body.offset ?? 0,
        limit: body.limit ?? null
      });
      return res.status(out.status).json(out.body);
    })
  );

  app.get(
    "/api/fazercards/orders",
    requireAdmin,
    wrap(async (_req, res) => {
      const [db, accountRes] = await Promise.all([
        loadDb(),
        fetchFazerCardsAccount().catch(() => ({ ok: false, balance: 0 }))
      ]);
      const report = buildSentFazerCardsOrdersReport(db);
      return res.json({
        ok: true,
        remainingBalanceUsd: accountRes?.ok ? accountRes.balance : null,
        accountSummary: accountRes?.account?.summary || null,
        ...report
      });
    })
  );

  app.post(
    "/api/fazercards/orders/sync-all",
    requireAdmin,
    wrap(async (_req, res) => {
      const out = await syncAllFazerCardsOrderStatuses();
      return res.status(out.status).json(out.body);
    })
  );

  app.post(
    "/api/admin/fazercards/import-all",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      if (body.manualConfirm !== true) {
        return res.status(403).json({
          ok: false,
          error:
            "Automatic FazerCards imports are disabled. Products can only be imported manually from the Admin panel."
        });
      }
      const out = await bulkImportFazerCardsCatalog({
        rate: body.rate ?? null,
        marginPct: body.marginPct ?? null,
        markupMode: body.markupMode ?? null,
        markupValue: body.markupValue ?? null,
        categoryIds: Array.isArray(body.categoryIds) ? body.categoryIds : null,
        kind: body.kind || "all",
        includeOutOfStock: body.includeOutOfStock !== false,
        offset: body.offset ?? 0,
        limit: body.limit ?? 40
      });
      return res.status(out.status).json(out.body);
    })
  );

  // Strictly read-only w.r.t. adding new items: ONLY updates metadata on already-imported
  // FazerCards products and NEVER auto-imports new products into the storefront catalog.
  app.post(
    "/api/admin/fazercards/sync-curated",
    requireAdmin,
    wrap(async (req, res) => {
      const startedAt = performance.now();
      const body = req.body || {};
      const pruneOthers = Boolean(body.pruneOthers);

      const normalized = await mutateDb((db) => {
        let renamedCount = 0;
        let prunedCount = 0;
        const nextProducts = [];

        for (const p of db.products) {
          if (!p) continue;
          if (!isGameCategory(p.category)) {
            // Strictly untouched: AI & Subscriptions / software tools
            nextProducts.push(p);
            continue;
          }
          const slug = String(p.fazercardsCategoryId || "").trim().toLowerCase();
          const spec = CURATED_GAME_MAP.get(slug);
          if (spec) {
            let changed = false;
            if (p.name !== spec.displayName) {
              p.name = spec.displayName;
              changed = true;
            }
            if (p.region !== spec.region) {
              p.region = spec.region;
              changed = true;
            }
            if (p.curatedTier !== spec.tier || p.curatedOrder !== spec.order) {
              p.curatedTier = spec.tier;
              p.curatedOrder = spec.order;
              changed = true;
            }
            if (changed) renamedCount++;
            nextProducts.push(p);
          } else if (pruneOthers) {
            prunedCount++;
          } else {
            nextProducts.push(p);
          }
        }

        if (renamedCount > 0 || prunedCount > 0) {
          db.products = nextProducts;
        }
        return {
          save: renamedCount > 0 || prunedCount > 0,
          allowShrink: prunedCount > 0,
          renamedCount,
          prunedCount,
          totalProductsNow: db.products.length
        };
      });

      metric("fazercards.curated_synced", 1, { outcome: "success" });
      metric("fazercards.curated_sync_duration_ms", performance.now() - startedAt);

      return res.json({
        ok: true,
        autoImportDisabled: true,
        importedCount: 0,
        updatedExisting: normalized.renamedCount,
        hasMore: false,
        ...normalized
      });
    })
  );

  app.post(
    "/api/admin/fazercards/remove-selected",
    requireAdmin,
    wrap(async (req, res) => {
      const rawIds = Array.isArray(req.body?.categoryIds) ? req.body.categoryIds : [];
      const idSet = new Set(rawIds.map((id) => String(id).trim()).filter(Boolean));
      if (idSet.size === 0) {
        return res.status(400).json({ ok: false, error: "categoryIds array is required." });
      }
      const result = await mutateDb((db) => {
        const before = db.products.length;
        db.products = db.products.filter((p) => !idSet.has(String(p.fazercardsCategoryId || "")));
        const removedCount = before - db.products.length;
        return { save: removedCount > 0, allowShrink: removedCount > 0, removedCount, remainingCount: db.products.length };
      });
      return res.json({ ok: true, ...result });
    })
  );

  app.post(
    "/api/admin/fazercards/remove-all",
    requireAdmin,
    wrap(async (_req, res) => {
      const startedAt = performance.now();
      const result = await mutateDb((db) => {
        const before = db.products.length;
        db.products = db.products.filter(
          (p) => !(p && (p.fulfillmentType === "auto_fazercards" || Boolean(p.fazercardsCategoryId)))
        );
        const removedCount = before - db.products.length;
        return { save: removedCount > 0, allowShrink: removedCount > 0, removedCount, remainingCount: db.products.length };
      });
      metric("fazercards.removed_all", 1, { outcome: result.removedCount > 0 ? "success" : "noop" });
      metric("fazercards.remove_all_duration_ms", performance.now() - startedAt);
      return res.json({ ok: true, ...result });
    })
  );

  app.post(
    "/api/orders/fulfill",
    wrap(async (req, res) =>
      handleOrderFulfill(req, res, {
        isAdminRequest,
        resolveRequestTelegramUser,
        upsertUser,
        hasBotToken,
        withRedisLock,
        assertNoClientFinancialOverrides
      })
    )
  );

  app.post(
    "/api/webhooks/fazercards",
    wrap(async (req, res) => handleFazerCardsWebhook(req, res))
  );

  app.get(
    "/api/admin/fazercards/me",
    requireAdmin,
    wrap(async (_req, res) => {
      const db = await loadDb();
      const accountRes = await fetchFazerCardsAccount();
      return res.status(accountRes.ok ? 200 : accountRes.status || 502).json({
        ...accountRes,
        config: {
          exchangeRateEtb: db.fazercardsConfig?.exchangeRateEtb ?? 200,
          markupMode: db.fazercardsConfig?.markupMode === "flat" ? "flat" : "percent",
          markupValue: db.fazercardsConfig?.markupValue ?? db.fazercardsConfig?.profitMarginPct ?? 25,
          profitMarginPct: db.fazercardsConfig?.profitMarginPct ?? 25,
          hasWebhookSecret: Boolean(String(process.env.FAZERCARDS_WEBHOOK_SECRET || "").trim())
        }
      });
    })
  );

  app.post(
    "/api/admin/fazercards/config",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      const rate = Number(body.exchangeRateEtb);
      const markupMode = body.markupMode === "flat" ? "flat" : "percent";
      const markupValRaw =
        body.markupValue !== undefined ? Number(body.markupValue) : Number(body.profitMarginPct);
      const marginPct = Number.isFinite(Number(body.profitMarginPct))
        ? Number(body.profitMarginPct)
        : markupValRaw;
      const recalculatePrices = Boolean(body.recalculatePrices);
      const webhookSecret = body.webhookSecret;

      if (!Number.isFinite(rate) || rate <= 0 || rate > 10000) {
        return res.status(400).json({ error: "ETB/USD exchange rate must be a positive number." });
      }
      if (!Number.isFinite(markupValRaw) || markupValRaw < 0 || markupValRaw > 100000) {
        return res.status(400).json({ error: "Markup value must be a non-negative number." });
      }

      const result = await mutateDb((db) => {
        const safeMarginPct =
          markupMode === "percent"
            ? markupValRaw
            : Number.isFinite(marginPct) && marginPct >= 0
            ? marginPct
            : 25;
        db.fazercardsConfig = {
          ...(db.fazercardsConfig || {}),
          exchangeRateEtb: Number(rate.toFixed(2)),
          markupMode,
          markupValue: Number(markupValRaw.toFixed(2)),
          profitMarginPct: Number(safeMarginPct.toFixed(2)),
          webhookSecret:
            webhookSecret !== undefined
              ? String(webhookSecret || "").trim()
              : db.fazercardsConfig?.webhookSecret || ""
        };

        let repricedPackages = 0;
        let repricedProducts = 0;
        if (recalculatePrices) {
          for (const product of db.products) {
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
              const usd = Number(pkg.wholesaleUsd);
              if (Number.isFinite(usd) && usd > 0 && (pkg.fazercardsCardId || product.fazercardsCategoryId)) {
                const nextEtb = computeEtbPrice(usd, db.fazercardsConfig);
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
            if (
              productChanged &&
              Number.isFinite(minPkgPrice) &&
              product.priceEtb !== undefined &&
              product.priceEtb !== minPkgPrice
            ) {
              product.priceEtb = minPkgPrice;
            }
            if (productChanged) repricedProducts++;
          }
        }

        return {
          save: true,
          config: {
            exchangeRateEtb: db.fazercardsConfig.exchangeRateEtb,
            markupMode: db.fazercardsConfig.markupMode,
            markupValue: db.fazercardsConfig.markupValue,
            profitMarginPct: db.fazercardsConfig.profitMarginPct,
            hasWebhookSecret: Boolean(String(process.env.FAZERCARDS_WEBHOOK_SECRET || "").trim())
          },
          repricedPackages,
          repricedProducts
        };
      });

      return res.json({ ok: true, ...result });
    })
  );

  app.post(
    "/api/admin/fazercards/sync-order",
    requireAdmin,
    wrap(async (req, res) => {
      const orderId = String(req.body?.orderId || "").trim();
      if (!orderId) return res.status(400).json({ error: "orderId is required." });

      const db = await loadDb();
      const target = db.orders.find((o) => o.id === orderId);
      if (!target) return res.status(404).json({ error: "Order not found." });
      const supplierOrderId = target.fazercards?.orderId;
      if (!supplierOrderId) {
        return res.status(400).json({ error: "This order does not have a FazerCards supplier order ID yet." });
      }

      const apiRes = await getFazerCardsOrder(supplierOrderId);
      if (!apiRes.ok) {
        return res.status(apiRes.status || 502).json({
          error: apiRes.data?.error || "Could not fetch order status from FazerCards."
        });
      }

      const interpreted = interpretFazerCardsOrderResponse(apiRes);
      const updated = await mutateDb((draft) => {
        const ord = draft.orders.find((o) => o.id === orderId);
        if (!ord) return { save: false, order: null };
        const outcome = applyFazerCardsOutcome(draft, ord, interpreted, { source: "sync" });
        return { save: true, order: ord, refunded: outcome.refunded, walletBalance: outcome.walletBalance };
      });

      return res.json({
        ok: true,
        outcome: interpreted.outcome,
        refunded: Boolean(updated.refunded),
        order: sanitizeOrder(updated.order)
      });
    })
  );

  app.post(
    "/api/admin/fazercards/import-popular",
    requireAdmin,
    wrap(async (req, res) => {
      if (req.body?.manualConfirm !== true) {
        return res.status(403).json({
          ok: false,
          error:
            "Automatic FazerCards imports are disabled. Products can only be imported manually from the Admin panel."
        });
      }
      const out = await importPopularFazerCardsCatalog();
      return res.status(out.status).json(out.body);
    })
  );

  app.post(
    "/api/admin/fazercards/map-product",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      if (body.manualConfirm !== true) {
        return res.status(403).json({
          ok: false,
          error:
            "Automatic FazerCards imports are disabled. Products can only be imported manually from the Admin panel."
        });
      }
      const targetProductId = String(body.productId || "").trim();
      const categoryId = String(body.category_id || "").trim();
      const categoryName = String(body.name || categoryId).trim();
      const kind = body.kind === "gift_card" ? "gift_card" : "topup";
      const fieldKey = String(body.fieldKey || "player_id").trim() || "player_id";
      const offers = Array.isArray(body.offers) ? body.offers : [];

      if (!categoryId || offers.length === 0) {
        return res.status(400).json({ error: "category_id and at least one offer are required." });
      }

      const regionCheck = evaluateRegionCompatibility({
        category_id: categoryId,
        name: categoryName,
        description: body.description || ""
      });
      if (!regionCheck.allowed) {
        return res.status(400).json({ error: regionCheck.reason, region: regionCheck.region });
      }

      const result = await mutateDb((db) => {
        const config = db.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25 };
        const builtPackages = offers.map((o, idx) => {
          const cardId = String(o.card_id || o.offer_id || "").trim();
          const usd = Number(o.price_usd ?? o.wholesaleUsd ?? 0);
          const priceEtb =
            Number(o.priceEtb) > 0 ? Math.round(Number(o.priceEtb)) : computeEtbPrice(usd, config) || 250;
          return {
            id: `${slugify(categoryId)}-${slugify(cardId)}-${idx + 1}`,
            label: String(o.name || cardId).trim(),
            priceEtb,
            tag: idx === 0 ? "Popular" : "Auto",
            fazercardsCategoryId: categoryId,
            fazercardsCardId: cardId,
            fazercardsKind: kind,
            fazercardsFieldKey: fieldKey,
            wholesaleUsd: Number.isFinite(usd) && usd > 0 ? usd : null
          };
        });

        if (targetProductId) {
          const existing = db.products.find((p) => p.id === targetProductId);
          if (!existing) return { save: false, status: 404, error: "Target BirrDrop product not found." };
          existing.fulfillmentType = "auto_fazercards";
          existing.region = regionCheck.region;
          existing.fazercardsKind = kind;
          existing.fazercardsCategoryId = categoryId;
          existing.fazercardsFieldKey = fieldKey;
          existing.deliveryType = kind === "gift_card" ? "Instant Code" : "UID Top-Up";
          existing.requiresId = kind === "topup";
          existing.inputType = kind === "topup" ? "uid" : "none";
          existing.inputLabel = kind === "topup" ? existing.inputLabel || "Player ID (UID)" : null;
          existing.inputPlaceholder = kind === "topup" ? existing.inputPlaceholder || "e.g. 5123456789" : null;
          existing.packages = builtPackages;
          if ((existing.stock ?? 0) <= 0) existing.stock = 50;
          return { save: true, mode: "mapped", product: existing };
        }

        let id = slugify(categoryName);
        if (db.products.some((p) => p.id === id)) {
          id = `${id}-fc-${crypto.randomInt(10, 99)}`;
        }
        const totalStock =
          kind === "gift_card"
            ? offers.reduce((sum, o) => sum + (Number.isFinite(Number(o.stock)) ? Number(o.stock) : 25), 0)
            : 50;

        const created = {
          id,
          name: categoryName,
          category: String(body.birrDropCategory || guessBirrDropCategory(categoryName, kind)),
          region: regionCheck.region,
          productType: null,
          fulfillmentType: "auto_fazercards",
          fazercardsKind: kind,
          fazercardsCategoryId: categoryId,
          fazercardsFieldKey: fieldKey,
          badge: kind === "gift_card" ? "Instant" : "Auto Top-Up",
          deliveryType: kind === "gift_card" ? "Instant Code" : "UID Top-Up",
          requiresId: kind === "topup",
          inputType: kind === "topup" ? "uid" : "none",
          inputLabel: kind === "topup" ? "Player ID (UID)" : null,
          inputPlaceholder: kind === "topup" ? "e.g. 5123456789" : null,
          stock: Math.max(1, totalStock),
          accent: "#ff3b30",
          voucherPrefix: null,
          imageUrl: null,
          description:
            sanitizeSupplierDescription(String(body.description || "")) ||
            `${categoryName} — automated BirrDrop delivery directly to your ${
              kind === "topup" ? "Player ID" : "BirrDrop Orders tab"
            }.`,
          packages: builtPackages
        };

        db.products.unshift(created);
        return { save: true, mode: "created", product: created };
      });

      if (result.error) {
        return res.status(result.status || 400).json({ error: result.error });
      }
      return res.status(201).json({ ok: true, mode: result.mode, product: result.product });
    })
  );
}
