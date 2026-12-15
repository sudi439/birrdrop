import crypto from "crypto";
import { metric } from "@vercel/functions";
import { loadDb, mutateDb } from "./db.js";
import { sanitizeOrder } from "./gemini.js";
import { evaluateRegionCompatibility } from "./regionFilter.js";
import { executeProstoreFulfillmentForOrder } from "./prostore.js";
import { executeCheapToolsFulfillmentForOrder } from "./cheaptools.js";

const DEFAULT_FAZERCARDS_BASE = "https://reseller.fazercards.com/api/v2";
const CATALOG_CACHE_TTL_MS = 3 * 60 * 1000;

const catalogCache = new Map();

export const getFazerCardsBaseUrl = () =>
  String(process.env.FAZERCARDS_API_BASE || DEFAULT_FAZERCARDS_BASE).replace(/\/+$/, "");

export const getFazerCardsApiKey = () => String(process.env.FAZERCARDS_API_KEY || "").trim();

export function computeEtbPrice(usdPrice, config = {}) {
  const usd = Number(usdPrice);
  const rate = Number(config?.exchangeRateEtb) > 0 ? Number(config.exchangeRateEtb) : 200;
  const marginPct =
    Number.isFinite(Number(config?.profitMarginPct)) && Number(config.profitMarginPct) >= 0
      ? Number(config.profitMarginPct)
      : 25;
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.max(1, Math.ceil(usd * rate * (1 + marginPct / 100)));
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

export function clearFazerCardsCache() {
  catalogCache.clear();
}

export async function callFazerCardsApi(
  endpointPath,
  { method = "GET", headers = {}, body = undefined, timeoutMs = 15000 } = {}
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

  const url = `${getFazerCardsBaseUrl()}${endpointPath}`;
  const reqHeaders = {
    "X-API-Key": apiKey,
    "Content-Type": "application/json",
    Accept: "application/json",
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
    return { ok: res.ok, status: res.status, data, timeout: false };
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    return {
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
        max_order_quantity: raw.max_order_quantity ?? 10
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

export async function fetchFazerCardsAccount() {
  const startedAt = performance.now();
  const apiKey = getFazerCardsApiKey();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error: "FAZERCARDS_API_KEY is not configured on the server."
    };
  }

  const [meRes, balanceRes, webhookRes] = await Promise.all([
    callFazerCardsApi("/me", { method: "GET", timeoutMs: 10000 }),
    callFazerCardsApi("/balance", { method: "GET", timeoutMs: 10000 }),
    callFazerCardsApi("/account/webhook", { method: "GET", timeoutMs: 10000 }).catch(() => ({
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

  return {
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
  if (["completed", "delivered", "success", "done", "fulfilled"].includes(s)) {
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
          prostoreProductId: null,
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
  const errorMessage =
    String(data.error || data.message || data.detail || "").trim() || null;
  const errorCode = String(data.code || "").trim() || null;

  if (apiRes.ok && data.ok !== false) {
    if (classified === "delivered") {
      return {
        outcome: "delivered",
        supplierOrderId,
        supplierStatus: rawStatus || "completed",
        deliveredCode,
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

/**
 * Apply FazerCards outcome to a BirrDrop order inside mutateDb.
 * Automatically refunds ETB wallet ONCE if outcome === "failed".
 */
export function applyFazerCardsOutcome(db, order, interpreted, { source = "submit" } = {}) {
  const nowIso = new Date().toISOString();
  order.fulfillmentType = "auto_fazercards";
  order.fazercards = {
    ...(order.fazercards || {}),
    orderId: interpreted.supplierOrderId || order.fazercards?.orderId || null,
    status: interpreted.supplierStatus || order.fazercards?.status || "processing",
    error: interpreted.error || null,
    errorCode: interpreted.errorCode || null,
    httpStatus: interpreted.httpStatus || order.fazercards?.httpStatus || null,
    lastSource: source,
    updatedAt: nowIso
  };

  if (interpreted.outcome === "delivered") {
    order.status = "Delivered";
    order.fulfilledAt = order.fulfilledAt || nowIso;
    if (interpreted.deliveredCode) {
      order.voucherCode = interpreted.deliveredCode;
    }
    order.note = interpreted.deliveredCode
      ? "Delivered automatically via FazerCards — copy your code below."
      : "Top-up delivered automatically to your Player ID via FazerCards.";
    return { refunded: false, walletBalance: null };
  }

  if (interpreted.outcome === "processing") {
    order.status = "Processing";
    order.processingAt = order.processingAt || nowIso;
    order.note = "Order sent to FazerCards — live delivery status will update automatically.";
    return { refunded: false, walletBalance: null };
  }

  // Failed -> Mark Refunded and refund ETB wallet atomically (idempotent via walletRefunded)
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
      product.stock = (product.stock ?? 0) + 1;
    }
  } else {
    const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
    walletBalance = user ? user.walletBalance : null;
  }

  order.status = "Refunded";
  order.refundedAt = order.refundedAt || nowIso;
  order.note = `Automated delivery failed (${interpreted.error || "supplier error"}). ${Number(
    order.priceEtb || 0
  ).toLocaleString("en-US")} ETB has been refunded to your BirrDrop wallet.`;
  return { refunded: refundedNow, walletBalance };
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
export async function executeFazerCardsFulfillmentForOrder(birrDropOrderId, mapping, targetAccount) {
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

  const finalized = await mutateDb((db) => {
    const order = db.orders.find((o) => o.id === birrDropOrderId);
    if (!order) return { save: false, order: null, walletBalance: null, refunded: false };
    const outcome = applyFazerCardsOutcome(db, order, interpreted, { source: "submit" });
    const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
    return {
      save: true,
      order,
      refunded: outcome.refunded,
      walletBalance: user ? user.walletBalance : outcome.walletBalance
    };
  });

  metric("fazercards.order_fulfilled", 1, {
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

/**
 * Verify FazerCards HMAC-SHA256 webhook signature when a secret is configured.
 */
export function verifyFazerCardsWebhookSignature(rawBody, signatureHeader, secret) {
  const cleanSecret = String(secret || "").trim();
  if (!cleanSecret) return { verified: true, enforced: false };
  const sig = String(signatureHeader || "").trim();
  if (!sig) return { verified: false, enforced: true };

  const expected = `sha256=${crypto
    .createHmac("sha256", cleanSecret)
    .update(rawBody, "utf8")
    .digest("hex")}`;

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return { verified: false, enforced: true };
  return { verified: crypto.timingSafeEqual(sigBuf, expBuf), enforced: true };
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
  { isAdminRequest, resolveRequestTelegramUser, upsertUser, hasBotToken } = {}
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
    const prep = await mutateDb((db) => {
      const order = db.orders.find((o) => o.id === orderId);
      if (!order) return { save: false, status: 404, error: "Order not found." };
      if (order.status === "Delivered") {
        return { save: false, status: 400, error: "Order is already delivered." };
      }
      if (order.status === "Refunded") {
        return { save: false, status: 400, error: "Order has already been refunded." };
      }
      if (order.fazercards?.orderId && order.status === "Processing") {
        return {
          save: false,
          status: 409,
          error: `Order was already submitted to FazerCards (${order.fazercards.orderId}). Check status instead.`
        };
      }

      const product = db.products.find((p) => p.id === order.productId);
      const pkg = product?.packages?.find((p) => p.id === order.packageId);

      // Multi-vendor parity: support CheapTools fulfillment when product is auto_cheaptools
      const isCheapTools =
        (product?.fulfillmentType === "auto_cheaptools" &&
          Number.isFinite(Number(product?.cheaptoolsVariantId)) &&
          Number(product.cheaptoolsVariantId) > 0) ||
        (order.fulfillmentType === "auto_cheaptools" &&
          Number.isFinite(Number(order.cheaptools?.variantId)) &&
          Number(order.cheaptools.variantId) > 0);
      if (isCheapTools) {
        if (order.cheaptools?.orderId && order.status === "Processing") {
          return {
            save: false,
            status: 409,
            error: `Order was already submitted to CheapTools (${order.cheaptools.orderId}).`
          };
        }
        const regionCheck = evaluateRegionCompatibility(product || { name: order.productName });
        if (!regionCheck.allowed) {
          return { save: false, status: 403, error: regionCheck.reason };
        }
        const variantId = Number(
          body.variant_id || body.variantId || product?.cheaptoolsVariantId || order.cheaptools?.variantId
        );
        const nowIso = new Date().toISOString();
        order.status = "Processing";
        order.processingAt = order.processingAt || nowIso;
        order.fulfillmentType = "auto_cheaptools";
        order.cheaptools = {
          ...(order.cheaptools || {}),
          variantId,
          quantity: 1,
          status: "processing",
          updatedAt: nowIso
        };
        return {
          save: true,
          vendor: "cheaptools",
          orderId: order.id,
          cheaptoolsVariantId: variantId,
          customerEmail: order.targetAccount || "",
          sandboxScenario: body.sandbox_scenario || body.sandboxScenario || null
        };
      }

      // Multi-vendor parity: support legacy ProStore fulfillment when the order's product is auto_prostore
      const isProstore =
        product?.fulfillmentType === "auto_prostore" &&
        Number.isFinite(Number(product?.prostoreProductId)) &&
        Number(product.prostoreProductId) > 0;
      if (isProstore) {
        if (order.prostore?.orderCode && order.status === "Processing") {
          return {
            save: false,
            status: 409,
            error: `Order was already submitted to ProStore (${order.prostore.orderCode}).`
          };
        }
        const regionCheck = evaluateRegionCompatibility(product);
        if (!regionCheck.allowed) {
          return { save: false, status: 403, error: regionCheck.reason };
        }
        const nowIso = new Date().toISOString();
        order.status = "Processing";
        order.processingAt = order.processingAt || nowIso;
        order.fulfillmentType = "auto_prostore";
        order.prostore = {
          ...(order.prostore || {}),
          productId: Number(product.prostoreProductId),
          quantity: 1,
          status: "processing",
          updatedAt: nowIso
        };
        return {
          save: true,
          vendor: "prostore",
          orderId: order.id,
          prostoreProductId: Number(product.prostoreProductId)
        };
      }

      const baseMap = resolveFazerCardsMapping(product, pkg);

      const categoryId = String(body.category_id || body.categoryId || baseMap.categoryId || "").trim();
      const cardId = String(body.card_id || body.cardId || body.offer_id || baseMap.cardId || "").trim();
      const kind = body.kind === "gift_card" || baseMap.kind === "gift_card" ? "gift_card" : "topup";
      const fieldKey = String(body.fieldKey || baseMap.fieldKey || "player_id").trim() || "player_id";
      const extraFieldKey = body.extraFieldKey || baseMap.extraFieldKey || null;
      const targetAccount = String(body.targetAccount || order.targetAccount || "").trim();

      if (!categoryId || !cardId) {
        return {
          save: false,
          status: 400,
          error: "This order is not mapped to a FazerCards category_id and card_id yet."
        };
      }
      const regionCheck = evaluateRegionCompatibility({
        category_id: categoryId,
        name: product?.name || order.productName,
        region: product?.region || "",
        description: product?.description || ""
      });
      if (!regionCheck.allowed) {
        metric("orders.region_blocked", 1, { vendor: "fazercards", region: regionCheck.region });
        return { save: false, status: 403, error: regionCheck.reason };
      }
      if (kind === "topup" && (!targetAccount || targetAccount === "Instant Digital Delivery")) {
        return {
          save: false,
          status: 400,
          error: "A valid Player UID / target account is required for FazerCards top-up fulfillment."
        };
      }

      const nowIso = new Date().toISOString();
      order.status = "Processing";
      order.processingAt = order.processingAt || nowIso;
      order.fulfillmentType = "auto_fazercards";
      order.fazercards = {
        ...(order.fazercards || {}),
        kind,
        categoryId,
        cardId,
        fieldKey,
        idempotencyKey: order.id,
        status: "submitting",
        updatedAt: nowIso
      };

      return {
        save: true,
        vendor: "fazercards",
        orderId: order.id,
        mapping: { kind, categoryId, cardId, fieldKey, extraFieldKey },
        targetAccount
      };
    });

    if (prep.error) {
      return res.status(prep.status || 400).json({ ok: false, error: prep.error });
    }

    if (prep.vendor === "cheaptools") {
      const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
        prep.orderId,
        prep.cheaptoolsVariantId,
        {
          quantity: 1,
          customerEmail: prep.customerEmail,
          sandboxScenario: prep.sandboxScenario
        }
      );
      return res.status(200).json({
        ok: fulfilledCt.interpreted.outcome !== "manual_review",
        vendor: "cheaptools",
        outcome: fulfilledCt.interpreted.outcome,
        order: sanitizeOrder(fulfilledCt.order),
        walletBalance: fulfilledCt.walletBalance,
        error: fulfilledCt.interpreted.message || undefined
      });
    }

    if (prep.vendor === "prostore") {
      const fulfilledPs = await executeProstoreFulfillmentForOrder(
        prep.orderId,
        prep.prostoreProductId,
        1
      );
      return res.status(200).json({
        ok: fulfilledPs.interpreted.outcome !== "manual_review",
        vendor: "prostore",
        outcome: fulfilledPs.interpreted.outcome,
        order: sanitizeOrder(fulfilledPs.order),
        walletBalance: fulfilledPs.walletBalance,
        error: fulfilledPs.interpreted.message || undefined
      });
    }

    const fulfilled = await executeFazerCardsFulfillmentForOrder(
      prep.orderId,
      prep.mapping,
      prep.targetAccount
    );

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
  const {
    telegramId: bodyTelegramId,
    user: bodyUser,
    productId,
    packageId,
    targetAccount = "",
    verifiedNickname = ""
  } = body;

  let resolvedTelegramId = String(bodyTelegramId || "").trim();
  let authUser = bodyUser || null;
  let authVerified = false;
  if (resolveRequestTelegramUser) {
    const auth = resolveRequestTelegramUser(req, bodyUser, bodyTelegramId);
    if (auth.error) {
      return res.status(auth.status).json({ ok: false, error: auth.error });
    }
    authUser = auth.user;
    authVerified = Boolean(auth.verified);
    resolvedTelegramId = hasBotToken && hasBotToken()
      ? String(auth.user.id)
      : String(bodyTelegramId || auth.user?.id || "");
  }

  if (!resolvedTelegramId || !productId || !packageId) {
    return res.status(400).json({ ok: false, error: "telegramId, productId, and packageId are required." });
  }

  const created = await mutateDb((db) => {
    let user = db.users.find((u) => String(u.telegramId) === resolvedTelegramId);
    if (!user && upsertUser && (bodyUser || authVerified)) {
      user = upsertUser(db, {
        ...(bodyUser || {}),
        ...(authVerified ? authUser : {}),
        id: resolvedTelegramId
      }).user;
    }
    if (!user) {
      return { save: false, status: 404, error: "User wallet not found. Please refresh session." };
    }

    const product = db.products.find((p) => p.id === productId);
    if (!product) return { save: false, status: 404, error: "Product not found." };

    // Strict server-side regional compatibility check (parity across FazerCards & ProStore)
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

    const isAutoProstore =
      !isAutoCheapTools &&
      product.fulfillmentType === "auto_prostore" &&
      Number.isFinite(Number(product.prostoreProductId)) &&
      Number(product.prostoreProductId) > 0;

    if (!isAutoCheapTools && !isAutoProstore && (product.stock ?? 0) <= 0) {
      return { save: false, status: 400, error: "This item is currently out of stock." };
    }

    const pkg = product.packages.find((p) => p.id === packageId);
    if (!pkg) return { save: false, status: 404, error: "Selected package not found." };

    const mapping = resolveFazerCardsMapping(product, pkg);
    if (!isAutoCheapTools && !isAutoProstore && !mapping.enabled) {
      return {
        save: false,
        status: 400,
        error: "This package is not configured for automated FazerCards, CheapTools, or ProStore fulfillment."
      };
    }

    const trimmedTarget = String(targetAccount || "").trim();
    if (!isAutoCheapTools && !isAutoProstore && mapping.kind === "topup" && !trimmedTarget) {
      return {
        save: false,
        status: 400,
        error: `${product.inputLabel || "Player ID (UID)"} is required.`
      };
    }

    if (user.walletBalance < pkg.priceEtb) {
      return {
        save: false,
        status: 400,
        error: `Insufficient wallet balance. Need ${pkg.priceEtb.toLocaleString()} ETB, have ${user.walletBalance.toLocaleString()} ETB.`
      };
    }

    // Atomic wallet deduction + stock decrement
    user.walletBalance = Number((user.walletBalance - pkg.priceEtb).toFixed(2));
    product.stock = Math.max(0, (product.stock ?? 0) - 1);

    const nowIso = new Date().toISOString();
    const buyerName = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Buyer";
    const cleanNick = String(verifiedNickname || "").trim().slice(0, 80);
    const order = {
      id: `ORD-${Date.now()}-${crypto.randomInt(100, 999)}`,
      telegramId: String(user.telegramId),
      buyerName,
      buyerUsername: user.username || "",
      productId: product.id,
      productName: product.name,
      category: product.category,
      region: regionCheck.region,
      packageId: pkg.id,
      packageLabel: pkg.label,
      priceEtb: pkg.priceEtb,
      deliveryType:
        product.deliveryType ||
        (isAutoCheapTools || isAutoProstore || mapping.kind === "gift_card" ? "Instant Code" : "UID Top-Up"),
      fulfillmentType: isAutoCheapTools
        ? "auto_cheaptools"
        : isAutoProstore
        ? "auto_prostore"
        : "auto_fazercards",
      targetAccount:
        !isAutoCheapTools && !isAutoProstore && mapping.kind === "topup"
          ? trimmedTarget
          : "Instant Digital Delivery",
      verifiedNickname:
        !isAutoCheapTools && !isAutoProstore && mapping.kind === "topup" && cleanNick ? cleanNick : null,
      status: "Processing",
      voucherCode: null,
      walletRefunded: false,
      createdAt: nowIso,
      processingAt: nowIso,
      fulfilledAt: null,
      ...(isAutoCheapTools
        ? {
            cheaptools: {
              variantId: Number(product.cheaptoolsVariantId),
              productId: product.cheaptoolsProductId ? Number(product.cheaptoolsProductId) : null,
              quantity: 1,
              status: "processing",
              orderId: null,
              deliveredCode: null,
              error: null,
              message: null,
              updatedAt: nowIso
            }
          }
        : isAutoProstore
        ? {
            prostore: {
              productId: Number(product.prostoreProductId),
              quantity: 1,
              status: "processing",
              orderCode: null,
              value: null,
              error: null,
              message: null,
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
              status: "submitting",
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
      vendor: isAutoCheapTools ? "cheaptools" : isAutoProstore ? "prostore" : "fazercards",
      orderId: order.id,
      cheaptoolsVariantId: isAutoCheapTools ? Number(product.cheaptoolsVariantId) : null,
      prostoreProductId: isAutoProstore ? Number(product.prostoreProductId) : null,
      mapping: !isAutoCheapTools && !isAutoProstore ? mapping : null,
      targetAccount: trimmedTarget,
      productStock: product.stock
    };
  });

  if (created.error) {
    return res.status(created.status || 400).json({ ok: false, error: created.error });
  }

  if (created.vendor === "cheaptools") {
    const requestedEmail = body.customerEmail || body.customer_email || created.targetAccount || "";
    const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
      created.orderId,
      created.cheaptoolsVariantId,
      {
        quantity: 1,
        customerEmail: requestedEmail,
        sandboxScenario: body.sandbox_scenario || body.sandboxScenario || null
      }
    );
    return res.status(201).json({
      ok: fulfilledCt.interpreted.outcome !== "manual_review",
      vendor: "cheaptools",
      outcome: fulfilledCt.interpreted.outcome,
      order: sanitizeOrder(fulfilledCt.order),
      walletBalance: fulfilledCt.walletBalance,
      productStock: created.productStock,
      error: fulfilledCt.interpreted.message || undefined
    });
  }

  if (created.vendor === "prostore") {
    const fulfilledPs = await executeProstoreFulfillmentForOrder(
      created.orderId,
      created.prostoreProductId,
      1
    );
    return res.status(201).json({
      ok: fulfilledPs.interpreted.outcome !== "manual_review",
      vendor: "prostore",
      outcome: fulfilledPs.interpreted.outcome,
      order: sanitizeOrder(fulfilledPs.order),
      walletBalance: fulfilledPs.walletBalance,
      productStock: created.productStock,
      error: fulfilledPs.interpreted.message || undefined
    });
  }

  const fulfilled = await executeFazerCardsFulfillmentForOrder(
    created.orderId,
    created.mapping,
    created.targetAccount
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
  const db = await loadDb();
  const secret = String(
    process.env.FAZERCARDS_WEBHOOK_SECRET || db.fazercardsConfig?.webhookSecret || ""
  ).trim();

  const rawBody =
    typeof req.rawBody === "string"
      ? req.rawBody
      : typeof req.body === "string"
      ? req.body
      : JSON.stringify(req.body || {});

  const signature = req.headers?.["x-webhook-signature"] || "";
  const sigCheck = verifyFazerCardsWebhookSignature(rawBody, signature, secret);
  if (!sigCheck.verified) {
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
  let errorDetail = String(data.error || data.reason || data.message || "").trim() || null;
  if (classified === "delivered" && !deliveredCode && supplierOrderId && getFazerCardsApiKey()) {
    const fullOrderRes = await getFazerCardsOrder(supplierOrderId).catch(() => null);
    if (fullOrderRes?.ok) {
      const fullInterpreted = interpretFazerCardsOrderResponse(fullOrderRes);
      if (fullInterpreted.deliveredCode) {
        deliveredCode = fullInterpreted.deliveredCode;
      }
    }
  }

  const updated = await mutateDb((draft) => {
    const order = draft.orders.find(
      (o) =>
        (supplierOrderId && String(o.fazercards?.orderId || "") === supplierOrderId) ||
        (externalId && String(o.id) === externalId)
    );
    if (!order) {
      return { save: false, found: false };
    }

    // Event deduplication
    const seen = Array.isArray(order.fazercards?.processedEventIds)
      ? order.fazercards.processedEventIds
      : [];
    if (eventId && seen.includes(eventId)) {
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
      error: classified === "failed" ? errorDetail || "FazerCards reported order failure." : null,
      errorCode: classified === "failed" ? "webhook_failed" : null,
      httpStatus: 200
    };

    const outcome = applyFazerCardsOutcome(draft, order, interpreted, { source: "webhook" });
    if (eventId) {
      order.fazercards.processedEventIds = [...seen.slice(-19), eventId];
    }

    return {
      save: true,
      found: true,
      outcome: classified,
      refunded: outcome.refunded,
      order
    };
  });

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

/**
 * Register all FazerCards routes on Express app.
 */
export function registerFazerCardsRoutes(
  app,
  { wrap, requireAdmin, isAdminRequest, resolveRequestTelegramUser, upsertUser, hasBotToken }
) {
  app.get(
    "/api/fazercards/catalog",
    wrap(async (req, res) => handleFazerCardsCatalog(req, res, { isAdminRequest }))
  );

  app.post(
    "/api/orders/fulfill",
    wrap(async (req, res) =>
      handleOrderFulfill(req, res, {
        isAdminRequest,
        resolveRequestTelegramUser,
        upsertUser,
        hasBotToken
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
          profitMarginPct: db.fazercardsConfig?.profitMarginPct ?? 25,
          hasWebhookSecret: Boolean(
            (process.env.FAZERCARDS_WEBHOOK_SECRET || db.fazercardsConfig?.webhookSecret || "").trim()
          )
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
      const marginPct = Number(body.profitMarginPct);
      const recalculatePrices = Boolean(body.recalculatePrices);
      const webhookSecret = body.webhookSecret;

      if (!Number.isFinite(rate) || rate <= 0 || rate > 10000) {
        return res.status(400).json({ error: "ETB/USD exchange rate must be a positive number." });
      }
      if (!Number.isFinite(marginPct) || marginPct < 0 || marginPct > 500) {
        return res.status(400).json({ error: "Profit margin must be between 0% and 500%." });
      }

      const result = await mutateDb((db) => {
        db.fazercardsConfig = {
          ...(db.fazercardsConfig || {}),
          exchangeRateEtb: Number(rate.toFixed(2)),
          profitMarginPct: Number(marginPct.toFixed(2)),
          webhookSecret:
            webhookSecret !== undefined
              ? String(webhookSecret || "").trim()
              : db.fazercardsConfig?.webhookSecret || ""
        };

        let repricedPackages = 0;
        if (recalculatePrices) {
          for (const product of db.products) {
            for (const pkg of product.packages || []) {
              const usd = Number(pkg.wholesaleUsd);
              if (Number.isFinite(usd) && usd > 0 && (pkg.fazercardsCardId || product.fazercardsCategoryId)) {
                const nextEtb = computeEtbPrice(usd, db.fazercardsConfig);
                if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
                  pkg.priceEtb = nextEtb;
                  repricedPackages++;
                }
              }
            }
          }
        }

        return {
          save: true,
          config: {
            exchangeRateEtb: db.fazercardsConfig.exchangeRateEtb,
            profitMarginPct: db.fazercardsConfig.profitMarginPct,
            hasWebhookSecret: Boolean(
              (process.env.FAZERCARDS_WEBHOOK_SECRET || db.fazercardsConfig.webhookSecret || "").trim()
            )
          },
          repricedPackages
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
    wrap(async (_req, res) => {
      const out = await importPopularFazerCardsCatalog();
      return res.status(out.status).json(out.body);
    })
  );

  app.post(
    "/api/admin/fazercards/map-product",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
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
          prostoreProductId: null,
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
            String(body.description || "").trim() ||
            `${categoryName} — automated FazerCards delivery directly to your ${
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
