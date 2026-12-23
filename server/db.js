import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { get, put } from "@vercel/blob";
import { metric } from "@vercel/functions";
import { evaluateRegionCompatibility } from "./regionFilter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Automatic product seeding/importing is strictly disabled.
// Products are ONLY added when the admin explicitly adds or imports them in /#/admin.
// Local development persists to server/db.json; Vercel persists to Upstash Redis / Vercel Blob
// with an automatic in-memory TTL cache and /tmp fallback if Blob quota is suspended.
const DB_PATH = process.env.VERCEL
  ? path.join(os.tmpdir(), "birrdrop-db.json")
  : path.join(__dirname, "db.json");
const BLOB_KEY = "db/birrdrop-db.json";
const REDIS_KEY = "birrdrop:db:v1";

const getUpstashConfig = () => {
  const directUrl = String(process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const directToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (directUrl && directToken) {
    return { url: directUrl, token: directToken, envSource: "UPSTASH_REDIS_REST_URL" };
  }
  const kvUrl = String(process.env.KV_REST_API_URL || "").trim().replace(/\/+$/, "");
  const kvToken = String(process.env.KV_REST_API_TOKEN || "").trim();
  if (kvUrl && kvToken) {
    return { url: kvUrl, token: kvToken, envSource: "KV_REST_API_URL" };
  }
  return null;
};

const hasBlobToken = () => Boolean((process.env.BLOB_READ_WRITE_TOKEN || "").trim());

// In-memory read cache (prevents burning Hobby Vercel Blob operation quotas on repeated reads)
const READ_CACHE_TTL_MS = 20_000;
const BLOB_SUSPENDED_COOLDOWN_MS = 5 * 60_000;
let memCacheDb = null;
let memCacheExpiresAt = 0;
let blobSuspendedUntil = 0;
let blobSuspendedReason = null;
let writeChain = Promise.resolve();

function isBlobQuotaOrAuthError(err) {
  const status = Number(err?.statusCode || err?.status || 0);
  const msg = String(err?.message || "").toLowerCase();
  return (
    status === 403 ||
    status === 402 ||
    status === 429 ||
    msg.includes("403 forbidden") ||
    msg.includes("suspended") ||
    msg.includes("quota") ||
    msg.includes("limits-exceeded") ||
    msg.includes("access denied")
  );
}

export function getStorageStatus() {
  const upstash = getUpstashConfig();
  if (upstash) {
    return {
      mode: "upstash-redis",
      persistent: true,
      envSource: upstash.envSource,
      legacyBlobConfigured: hasBlobToken(),
      blobSuspended: false,
      warning: null
    };
  }
  if (hasBlobToken()) {
    const suspended = Date.now() < blobSuspendedUntil;
    return {
      mode: suspended ? "tmp-fallback" : "vercel-blob",
      persistent: !suspended,
      envSource: "BLOB_READ_WRITE_TOKEN",
      legacyBlobConfigured: true,
      blobSuspended: suspended,
      warning: suspended
        ? `Vercel Blob storage is currently suspended (${blobSuspendedReason || "403 Forbidden / Hobby quota exceeded"}). Running on temporary instance storage — connect free Upstash Redis in Vercel Marketplace or upgrade Blob for permanent cross-device persistence.`
        : null
    };
  }
  return {
    mode: process.env.VERCEL ? "tmp-fallback" : "local-json",
    persistent: !process.env.VERCEL,
    envSource: null,
    legacyBlobConfigured: false,
    blobSuspended: false,
    warning: process.env.VERCEL
      ? "No remote database configured. Connect Upstash Redis in Vercel Marketplace for permanent storage."
      : null
  };
}

const DEFAULT_STOCK_BY_ID = {};

export function getDefaultPaymentAccounts() {
  return {
    telebirr: {
      accountName: (process.env.BIRRDROP_TELEBIRR_NAME || "BirrDrop Digital ET").trim(),
      phoneNumber: (process.env.BIRRDROP_TELEBIRR_ACCOUNT || "0911 24 88 90").trim()
    },
    cbe: {
      accountName: (process.env.BIRRDROP_CBE_NAME || "BirrDrop Digital Trading").trim(),
      accountNumber: (process.env.BIRRDROP_CBE_ACCOUNT || "1000482910457").trim()
    },
    updatedAt: null
  };
}

export function getPaymentAccountsFromDb(db) {
  const defaults = getDefaultPaymentAccounts();
  const saved = db?.settings?.paymentAccounts || {};
  return {
    telebirr: {
      accountName: String(saved.telebirr?.accountName || "").trim() || defaults.telebirr.accountName,
      phoneNumber: String(saved.telebirr?.phoneNumber || "").trim() || defaults.telebirr.phoneNumber
    },
    cbe: {
      accountName: String(saved.cbe?.accountName || "").trim() || defaults.cbe.accountName,
      accountNumber: String(saved.cbe?.accountNumber || "").trim() || defaults.cbe.accountNumber
    },
    updatedAt: saved.updatedAt || null
  };
}

export function getDefaultSupplierVisibility() {
  return {
    hideCheapTools: false,
    hideFazerCards: false,
    updatedAt: null
  };
}

export function getSupplierVisibilityFromDb(db) {
  const saved = db?.settings?.supplierVisibility || {};
  return {
    hideCheapTools: Boolean(saved.hideCheapTools),
    hideFazerCards: Boolean(saved.hideFazerCards),
    updatedAt: saved.updatedAt || null
  };
}

export function setSupplierVisibilityInDb(db, updates = {}) {
  if (!db.settings || typeof db.settings !== "object") db.settings = {};
  const prev = getSupplierVisibilityFromDb(db);
  const next = {
    hideCheapTools:
      typeof updates.hideCheapTools === "boolean"
        ? updates.hideCheapTools
        : typeof updates.cheaptools === "boolean"
        ? updates.cheaptools
        : prev.hideCheapTools,
    hideFazerCards:
      typeof updates.hideFazerCards === "boolean"
        ? updates.hideFazerCards
        : typeof updates.fazercards === "boolean"
        ? updates.fazercards
        : prev.hideFazerCards,
    updatedAt: new Date().toISOString()
  };
  db.settings.supplierVisibility = next;
  return next;
}

export const DEFAULT_LAUNCH_PROMO_TEXT =
  "Launch Promo — Wholesale rates active for a limited time";

export function getDefaultAutomationSettings() {
  return {
    autoApproveDeposits: false,
    autoBuyOrders: false,
    maintenanceMode: false,
    launchPromoEnabled: true,
    launchPromoText: DEFAULT_LAUNCH_PROMO_TEXT,
    updatedAt: null
  };
}

export function getAutomationSettingsFromDb(db) {
  const saved = db?.settings?.automation || {};
  const rawText = typeof saved.launchPromoText === "string" ? saved.launchPromoText.trim() : "";
  return {
    autoApproveDeposits: Boolean(saved.autoApproveDeposits),
    autoBuyOrders: Boolean(saved.autoBuyOrders),
    maintenanceMode: Boolean(saved.maintenanceMode),
    launchPromoEnabled:
      typeof saved.launchPromoEnabled === "boolean" ? saved.launchPromoEnabled : true,
    launchPromoText: rawText || DEFAULT_LAUNCH_PROMO_TEXT,
    updatedAt: saved.updatedAt || null
  };
}

export function setAutomationSettingsInDb(db, updates = {}) {
  if (!db.settings || typeof db.settings !== "object") db.settings = {};
  const prev = getAutomationSettingsFromDb(db);
  const nextText =
    typeof updates.launchPromoText === "string"
      ? updates.launchPromoText.trim().slice(0, 160) || DEFAULT_LAUNCH_PROMO_TEXT
      : prev.launchPromoText;
  const next = {
    autoApproveDeposits:
      typeof updates.autoApproveDeposits === "boolean"
        ? updates.autoApproveDeposits
        : prev.autoApproveDeposits,
    autoBuyOrders:
      typeof updates.autoBuyOrders === "boolean"
        ? updates.autoBuyOrders
        : prev.autoBuyOrders,
    maintenanceMode:
      typeof updates.maintenanceMode === "boolean"
        ? updates.maintenanceMode
        : prev.maintenanceMode,
    launchPromoEnabled:
      typeof updates.launchPromoEnabled === "boolean"
        ? updates.launchPromoEnabled
        : prev.launchPromoEnabled,
    launchPromoText: nextText,
    updatedAt: new Date().toISOString()
  };
  db.settings.automation = next;
  return next;
}

export function getDefaultCategories() {
  return [
    {
      id: "cat-games-passes",
      slug: "games-passes",
      name: "Games & Passes",
      description: "Game top-ups, currencies, and passes",
      sortOrder: 0,
      visible: true,
      featured: true
    },
    {
      id: "cat-subscriptions",
      slug: "subscriptions",
      name: "Subscriptions",
      description: "AI tools, streaming, and digital subscriptions",
      sortOrder: 1,
      visible: true,
      featured: true
    },
    {
      id: "cat-game-currencies",
      slug: "game-currencies",
      name: "Game Currencies",
      description: "Direct UID top-ups and game credits",
      sortOrder: 2,
      visible: false,
      featured: false
    },
    {
      id: "cat-game-passes",
      slug: "game-passes",
      name: "Game Passes",
      description: "Memberships and game passes",
      sortOrder: 3,
      visible: false,
      featured: false
    }
  ];
}

function slugifyCategory(name) {
  return (
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "category"
  );
}

export function getCategoriesFromDb(db) {
  const saved = Array.isArray(db?.settings?.categories) && db.settings.categories.length > 0
    ? db.settings.categories
    : Array.isArray(db?.categories) && db.categories.length > 0
    ? db.categories
    : getDefaultCategories();
  return [...saved]
    .map((c, idx) => ({
      id: String(c.id || `cat-${slugifyCategory(c.name)}`),
      slug: String(c.slug || slugifyCategory(c.name)),
      name: String(c.name || "").trim() || "Uncategorized",
      description: String(c.description || "").trim(),
      sortOrder: Number.isFinite(Number(c.sortOrder)) ? Number(c.sortOrder) : idx,
      visible: c.visible !== false,
      featured: Boolean(c.featured)
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function setCategoriesInDb(db, categories) {
  if (!db.settings || typeof db.settings !== "object" || Array.isArray(db.settings)) {
    db.settings = {
      paymentAccounts: getDefaultPaymentAccounts(),
      categories: [],
      storefrontFilters: getDefaultStorefrontFilters()
    };
  }
  db.settings.categories = categories;
  if ("categories" in db) delete db.categories;
}

const ALLOWED_FILTER_TYPES = new Set(["max_price", "flag", "manual", "category"]);
const ALLOWED_FILTER_FLAGS = new Set(["popular", "in_stock", "auto_delivery", "new"]);

export function getDefaultStorefrontFilters() {
  return [
    {
      id: "filter-popular",
      label: "Popular",
      slug: "popular",
      type: "flag",
      config: { flag: "popular" },
      sortOrder: 0,
      visible: true
    },
    {
      id: "filter-under-600",
      label: "Under 600 ETB",
      slug: "under-600-etb",
      type: "max_price",
      config: { maxPrice: 600 },
      sortOrder: 1,
      visible: true
    }
  ];
}

function sanitizeIdList(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((x) => String(x || "").trim()).filter(Boolean))];
}

export function normalizeStorefrontFilter(raw, idx = 0) {
  const label = String(raw?.label || "").trim().slice(0, 60) || "Collection";
  const slug = slugifyCategory(String(raw?.slug || "").trim() || label);
  const type = ALLOWED_FILTER_TYPES.has(raw?.type) ? raw.type : "flag";
  const rawCfg = raw?.config && typeof raw.config === "object" ? raw.config : {};
  const includeProductIds = sanitizeIdList(rawCfg.includeProductIds ?? raw?.includeProductIds);
  const excludeSet = new Set(sanitizeIdList(rawCfg.excludeProductIds ?? raw?.excludeProductIds));
  for (const id of includeProductIds) excludeSet.delete(id);
  const excludeProductIds = [...excludeSet];

  let config = {};
  if (type === "max_price") {
    const parsedMax = Math.round(Number(rawCfg.maxPrice ?? raw?.maxPrice ?? 600));
    config = {
      maxPrice: Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 600,
      includeProductIds,
      excludeProductIds
    };
  } else if (type === "flag") {
    const f = String(rawCfg.flag || raw?.flag || "popular").trim().toLowerCase();
    config = {
      flag: ALLOWED_FILTER_FLAGS.has(f) ? f : "popular",
      includeProductIds,
      excludeProductIds
    };
  } else if (type === "manual") {
    const ids = sanitizeIdList(rawCfg.productIds ?? raw?.productIds);
    config = { productIds: ids };
  } else if (type === "category") {
    const categorySlug = slugifyCategory(
      String(rawCfg.categorySlug || rawCfg.categoryName || "").trim()
    );
    const categoryName = String(rawCfg.categoryName || "").trim();
    config = {
      categorySlug,
      ...(categoryName ? { categoryName } : {}),
      includeProductIds,
      excludeProductIds
    };
  }
  const rawPlacement = String(raw?.placement || "").trim().toLowerCase();
  const placement =
    rawPlacement === "top_bar" || rawPlacement === "home_shelf"
      ? rawPlacement
      : type === "category"
      ? "top_bar"
      : "home_shelf";

  return {
    id: String(raw?.id || `filter-${slug}`),
    label,
    slug,
    type,
    placement,
    config,
    sortOrder: Number.isFinite(Number(raw?.sortOrder)) ? Math.floor(Number(raw.sortOrder)) : idx,
    visible: raw?.visible !== false
  };
}

export function getStorefrontFiltersFromDb(db) {
  const saved = db?.settings?.storefrontFilters;
  const list = Array.isArray(saved) ? saved : getDefaultStorefrontFilters();
  return [...list]
    .map((f, idx) => normalizeStorefrontFilter(f, idx))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

const SEED_DATA = {
  users: [],
  orders: [],
  deposits: [],
  reseller_cdks: [],
  settings: {
    paymentAccounts: getDefaultPaymentAccounts(),
    categories: getDefaultCategories(),
    storefrontFilters: getDefaultStorefrontFilters()
  },
  geminiConfig: {
    simulationMode: false,
    simulatedUses: 10,
    simulatedOutcome: "success"
  },
  fazercardsConfig: {
    exchangeRateEtb: 200,
    profitMarginPct: 25,
    webhookSecret: ""
  },
  productViews: {},
  reviews: [],
  migrations: {
    geminiPrice850: true,
    geminiSeededV1: true,
    prostoreRemoved: true,
    cheaptoolsSeededV1: true,
    autoImportDisabled: true
  },
  // Strictly empty by default: never auto-seed or auto-import products on startup.
  products: []
};

function normalizeDb(db) {
  let migrated = false;
  if (!Array.isArray(db.users)) {
    db.users = [];
    migrated = true;
  }
  if (!Array.isArray(db.orders)) {
    db.orders = [];
    migrated = true;
  }
  if (!Array.isArray(db.deposits)) {
    db.deposits = [];
    migrated = true;
  }
  if (!Array.isArray(db.reseller_cdks)) {
    db.reseller_cdks = [];
    migrated = true;
  }
  if (!db.settings || typeof db.settings !== "object" || Array.isArray(db.settings)) {
    db.settings = {
      paymentAccounts: getDefaultPaymentAccounts(),
      categories: getDefaultCategories(),
      storefrontFilters: getDefaultStorefrontFilters()
    };
    migrated = true;
  } else {
    if (!db.settings.paymentAccounts || typeof db.settings.paymentAccounts !== "object") {
      db.settings.paymentAccounts = getDefaultPaymentAccounts();
      migrated = true;
    }
    if (!Array.isArray(db.settings.storefrontFilters)) {
      db.settings.storefrontFilters = getDefaultStorefrontFilters();
      migrated = true;
    }
  }
  // Migrate legacy top-level db.categories strictly into db.settings.categories
  if (!Array.isArray(db.settings.categories) || db.settings.categories.length === 0) {
    if (Array.isArray(db.categories) && db.categories.length > 0) {
      db.settings.categories = db.categories;
    } else {
      const seeded = getDefaultCategories();
      const seenNames = new Set(seeded.map((c) => c.name.toLowerCase()));
      let nextOrder = seeded.length;
      for (const p of Array.isArray(db.products) ? db.products : []) {
        const catName = String(p?.category || "").trim();
        if (!catName || seenNames.has(catName.toLowerCase())) continue;
        seenNames.add(catName.toLowerCase());
        const slug = slugifyCategory(catName);
        seeded.push({
          id: `cat-${slug}`,
          slug,
          name: catName,
          description: "",
          sortOrder: nextOrder++,
          visible: true,
          featured: false
        });
      }
      db.settings.categories = seeded;
    }
    migrated = true;
  }
  if ("categories" in db) {
    delete db.categories;
    migrated = true;
  }
  if (!db.geminiConfig || typeof db.geminiConfig !== "object") {
    db.geminiConfig = {
      simulationMode: false,
      simulatedUses: 10,
      simulatedOutcome: "success"
    };
    migrated = true;
  }
  if (!db.fazercardsConfig || typeof db.fazercardsConfig !== "object") {
    db.fazercardsConfig = {
      exchangeRateEtb: 200,
      profitMarginPct: 25,
      webhookSecret: ""
    };
    migrated = true;
  } else {
    if (
      !Number.isFinite(Number(db.fazercardsConfig.exchangeRateEtb)) ||
      Number(db.fazercardsConfig.exchangeRateEtb) <= 0
    ) {
      db.fazercardsConfig.exchangeRateEtb = 200;
      migrated = true;
    }
    if (
      !Number.isFinite(Number(db.fazercardsConfig.profitMarginPct)) ||
      Number(db.fazercardsConfig.profitMarginPct) < 0
    ) {
      db.fazercardsConfig.profitMarginPct = 25;
      migrated = true;
    }
    if (typeof db.fazercardsConfig.webhookSecret !== "string") {
      db.fazercardsConfig.webhookSecret = "";
      migrated = true;
    }
  }
  if (!db.productViews || typeof db.productViews !== "object" || Array.isArray(db.productViews)) {
    db.productViews = {};
    migrated = true;
  }
  if (!Array.isArray(db.reviews)) {
    db.reviews = [];
    migrated = true;
  }
  if (!Array.isArray(db.redemptions)) {
    db.redemptions = [];
    migrated = true;
  }
  if (!db.migrations || typeof db.migrations !== "object") {
    db.migrations = {};
    migrated = true;
  }
  if (!Array.isArray(db.products)) {
    db.products = [];
    migrated = true;
  }

  // Strip any legacy ProStore-linked products cleanly (CheapTools + FazerCards only)
  const beforeCount = db.products.length;
  db.products = db.products.filter(
    (p) => p && p.fulfillmentType !== "auto_prostore" && !p.prostoreProductId
  );
  if (db.products.length !== beforeCount) {
    migrated = true;
  }

  // Automatic catalog seeding (Gemini / CheapTools / bundled seeds) is permanently disabled.
  // Mark legacy seed flags completed so no products are ever inserted automatically.
  if (!db.migrations.geminiSeededV1 || !db.migrations.cheaptoolsSeededV1 || !db.migrations.autoImportDisabled) {
    db.migrations.geminiSeededV1 = true;
    db.migrations.geminiPrice850 = true;
    db.migrations.cheaptoolsSeededV1 = true;
    db.migrations.autoImportDisabled = true;
    migrated = true;
  }

  for (const p of db.products) {
    if ("prostoreProductId" in p) {
      delete p.prostoreProductId;
      migrated = true;
    }
    if (typeof p.stock !== "number" || !Number.isFinite(p.stock)) {
      p.stock = DEFAULT_STOCK_BY_ID[p.id] ?? 15;
      migrated = true;
    }
    if (typeof p.requiresId !== "boolean") {
      p.requiresId = p.inputType !== "none";
      migrated = true;
    }
  }
  return migrated;
}

function readLocalDb() {
  if (!fs.existsSync(DB_PATH)) {
    const seeded = structuredClone(SEED_DATA);
    writeLocalDb(seeded);
    return seeded;
  }
  const raw = fs.readFileSync(DB_PATH, "utf-8");
  const db = JSON.parse(raw);
  if (normalizeDb(db)) {
    writeLocalDb(db);
  }
  return db;
}

function writeLocalDb(db) {
  const payload = JSON.stringify(db, null, 2);
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, payload, "utf-8");
  fs.renameSync(tmpPath, DB_PATH);
}

async function readUpstashDb(upstash) {
  const res = await fetch(upstash.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${upstash.token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(["GET", REDIS_KEY])
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.error) {
    throw new Error(`Upstash Redis GET failed: ${json?.error || `HTTP ${res.status}`}`);
  }
  if (json.result == null) return null;
  return typeof json.result === "string" ? JSON.parse(json.result) : json.result;
}

async function writeUpstashDb(upstash, db) {
  const payload = JSON.stringify(db);
  const res = await fetch(upstash.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${upstash.token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(["SET", REDIS_KEY, payload])
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.error) {
    throw new Error(`Upstash Redis SET failed: ${json?.error || `HTTP ${res.status}`}`);
  }
}

function updateMemCache(db) {
  memCacheDb = structuredClone(db);
  memCacheExpiresAt = Date.now() + READ_CACHE_TTL_MS;
}

/**
 * Load JSON database from Upstash Redis, Vercel Blob (with in-memory TTL cache + 403 fallback),
 * or local disk, seeding cleanly on first run.
 */
export async function loadDb({ bypassCache = false } = {}) {
  if (!bypassCache && memCacheDb && Date.now() < memCacheExpiresAt) {
    return structuredClone(memCacheDb);
  }

  const upstash = getUpstashConfig();
  if (upstash) {
    const remote = await readUpstashDb(upstash);
    if (remote) {
      if (normalizeDb(remote)) {
        await writeUpstashDb(upstash, remote);
      }
      updateMemCache(remote);
      return structuredClone(remote);
    }
    const seeded = structuredClone(SEED_DATA);
    await writeUpstashDb(upstash, seeded);
    updateMemCache(seeded);
    return structuredClone(seeded);
  }

  if (hasBlobToken() && Date.now() >= blobSuspendedUntil) {
    try {
      const result = await get(BLOB_KEY, { access: "private", useCache: !bypassCache });
      if (result && result.statusCode === 200 && result.stream) {
        const raw = await new Response(result.stream).text();
        const db = JSON.parse(raw);
        if (normalizeDb(db)) {
          await saveDb(db);
        }
        // Mirror to local /tmp so fallback retains the latest known state if Blob later throttles
        try {
          writeLocalDb(db);
        } catch {
          // ignore /tmp mirror errors
        }
        blobSuspendedUntil = 0;
        blobSuspendedReason = null;
        updateMemCache(db);
        return structuredClone(db);
      }
      const seeded = structuredClone(SEED_DATA);
      await saveDb(seeded);
      return structuredClone(seeded);
    } catch (err) {
      if (err?.name === "BlobNotFoundError" || err?.statusCode === 404) {
        const seeded = structuredClone(SEED_DATA);
        await saveDb(seeded);
        return structuredClone(seeded);
      }
      if (isBlobQuotaOrAuthError(err)) {
        blobSuspendedUntil = Date.now() + BLOB_SUSPENDED_COOLDOWN_MS;
        blobSuspendedReason = err?.message || "403 Forbidden";
        console.warn(`[db] Vercel Blob unavailable (${blobSuspendedReason}) — using /tmp fallback cache.`);
        const fallback = memCacheDb ? structuredClone(memCacheDb) : readLocalDb();
        updateMemCache(fallback);
        return structuredClone(fallback);
      }
      throw err;
    }
  }

  const local = readLocalDb();
  updateMemCache(local);
  return structuredClone(local);
}

export function invalidateDbCache() {
  memCacheDb = null;
  memCacheExpiresAt = 0;
}

/**
 * Persist JSON database to Upstash Redis, Vercel Blob (with automatic 403 fallback), or local disk.
 */
export async function saveDb(db) {
  updateMemCache(db);

  const upstash = getUpstashConfig();
  if (upstash) {
    await writeUpstashDb(upstash, db);
    return;
  }

  if (hasBlobToken() && Date.now() >= blobSuspendedUntil) {
    try {
      const payload = JSON.stringify(db, null, 2);
      await put(BLOB_KEY, payload, {
        access: "private",
        contentType: "application/json",
        addRandomSuffix: false,
        allowOverwrite: true
      });
      try {
        writeLocalDb(db);
      } catch {
        // ignore /tmp mirror errors
      }
      return;
    } catch (err) {
      if (isBlobQuotaOrAuthError(err)) {
        blobSuspendedUntil = Date.now() + BLOB_SUSPENDED_COOLDOWN_MS;
        blobSuspendedReason = err?.message || "403 Forbidden";
        console.warn(`[db] Vercel Blob write unavailable (${blobSuspendedReason}) — persisting to /tmp fallback.`);
        writeLocalDb(db);
        return;
      }
      throw err;
    }
  }

  writeLocalDb(db);
}

/**
 * Serialize database read-modify-write mutations within the current server instance,
 * and across Vercel serverless instances via a short global Upstash Redis lock (`birrdrop:lock:db`).
 */
export function mutateDb(mutator) {
  const runLocal = async () => {
    const db = await loadDb({ bypassCache: true });
    const out = await mutator(db);
    if (out?.save !== false) {
      await saveDb(db);
    }
    return out;
  };

  const run = async () => {
    const upstash = getUpstashConfig();
    if (!upstash) {
      return runLocal();
    }

    const deadline = Date.now() + 4500;
    let attempt = 0;
    while (true) {
      const lockRes = await withRedisLock("birrdrop:lock:db", 10, runLocal);
      if (lockRes.locked) {
        return lockRes.value;
      }
      if (lockRes.unavailable) {
        const err = new Error("Storage temporarily busy, please retry.");
        err.status = 503;
        err.code = "STORAGE_BUSY";
        throw err;
      }
      if (Date.now() >= deadline) {
        const err = new Error("Storage temporarily busy, please retry.");
        err.status = 503;
        err.code = "STORAGE_BUSY";
        throw err;
      }
      attempt++;
      const delayMs = Math.min(120, 30 + attempt * 10 + crypto.randomInt(0, 25));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  };
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}

const localLocks = new Map();
const localSupplierSyncMeta = new Map();

/**
 * Read per-supplier `supplier:lastSyncedAt:<supplier>` timestamp from Upstash Redis
 * (with in-process fallback for local dev/tests).
 */
export async function getSupplierLastSyncedAt(supplier) {
  const name = String(supplier || "").trim().toLowerCase();
  if (!name) return null;
  const key = `supplier:lastSyncedAt:${name}`;
  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["GET", key])
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error && typeof json?.result === "string" && json.result.trim()) {
        return json.result.trim();
      }
      return null;
    } catch {
      return localSupplierSyncMeta.get(key) || null;
    }
  }
  return localSupplierSyncMeta.get(key) || null;
}

/**
 * Persist per-supplier `supplier:lastSyncedAt:<supplier>` timestamp in Upstash Redis
 * (with in-process fallback for local dev/tests).
 */
export async function setSupplierLastSyncedAt(supplier, isoTimestamp) {
  const name = String(supplier || "").trim().toLowerCase();
  if (!name) return;
  const key = `supplier:lastSyncedAt:${name}`;
  const val = String(isoTimestamp || new Date().toISOString());
  localSupplierSyncMeta.set(key, val);
  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", key, val])
      });
    } catch {
      // Non-fatal: DB settings.stockSync also stores lastSyncedAt
    }
  }
}

export function clearLocalSupplierSyncMeta() {
  localSupplierSyncMeta.clear();
}

/**
 * Acquire a distributed atomic lock (Upstash Redis `SET key token NX EX ttlSeconds`,
 * with a deterministic in-process lock fallback when Upstash Redis is not configured)
 * to prevent concurrent double-spend and double-credit race conditions across requests
 * and serverless instances.
 *
 * Returns `{ locked: true, value }` when the lock was acquired and `fn()` ran,
 * or `{ locked: false }` if another operation already holds the lock.
 */
export async function withRedisLock(lockKey, ttlSecondsOrFn = 15, maybeFn) {
  const ttlSeconds =
    typeof ttlSecondsOrFn === "function"
      ? 15
      : Math.max(1, Math.min(120, Math.floor(Number(ttlSecondsOrFn) || 15)));
  const fn = typeof ttlSecondsOrFn === "function" ? ttlSecondsOrFn : maybeFn;
  if (typeof fn !== "function") {
    throw new Error("withRedisLock requires a callback function.");
  }

  const key = String(lockKey || "").trim();
  if (!key) {
    throw new Error("withRedisLock requires a non-empty lockKey.");
  }

  const token = crypto.randomBytes(16).toString("hex");
  const upstash = getUpstashConfig();

  if (upstash) {
    let acquired = false;
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", key, token, "NX", "EX", String(ttlSeconds)])
      });
      const json = await res.json().catch(() => ({}));
      acquired = res.ok && json?.result === "OK";
    } catch (err) {
      console.error("[db] Redis lock acquisition error:", err?.message || err);
      return { locked: false, unavailable: true };
    }

    if (!acquired) {
      return { locked: false };
    }

    try {
      const value = await fn();
      return { locked: true, value };
    } finally {
      try {
        await fetch(upstash.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${upstash.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify([
            "EVAL",
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            "1",
            key,
            token
          ])
        });
      } catch {
        // TTL will expire automatically if release fails transiently
      }
    }
  }

  // Deterministic in-process lock fallback (local dev & unit tests without Redis)
  const now = Date.now();
  const existing = localLocks.get(key);
  if (existing && existing.expiresAt > now) {
    return { locked: false };
  }
  localLocks.set(key, { token, expiresAt: now + ttlSeconds * 1000 });
  try {
    const value = await fn();
    return { locked: true, value };
  } finally {
    const current = localLocks.get(key);
    if (current && current.token === token) {
      localLocks.delete(key);
    }
  }
}

/**
 * Acquire multiple Redis locks in deterministic sorted order to prevent deadlocks
 * and eliminate cross-instance race conditions across composite keys (e.g., depositId + reference + imageHash).
 */
export async function withRedisLocks(lockKeys = [], ttlSeconds = 15, fn) {
  const uniqueSorted = [...new Set((lockKeys || []).map((k) => String(k || "").trim()).filter(Boolean))].sort();
  if (uniqueSorted.length === 0) {
    const value = await fn();
    return { locked: true, value };
  }
  const runAt = (idx) => {
    if (idx >= uniqueSorted.length) {
      return fn();
    }
    return withRedisLock(uniqueSorted[idx], ttlSeconds, () => runAt(idx + 1)).then((res) => {
      if (!res.locked) {
        const err = new Error("LOCK_BUSY");
        err.__lockBusy = true;
        err.__lockUnavailable = Boolean(res.unavailable);
        throw err;
      }
      return res.value;
    });
  };
  try {
    const value = await runAt(0);
    return { locked: true, value };
  } catch (err) {
    if (err && err.__lockBusy) {
      return {
        locked: false,
        ...(err.__lockUnavailable ? { unavailable: true } : {}),
        value: undefined
      };
    }
    throw err;
  }
}

/**
 * Persist an uploaded receipt screenshot outside the main DB JSON blob so large
 * images never bloat Upstash Redis's main DB key, while staying durable across
 * serverless invocations.
 * Priority: Upstash Redis dedicated key -> Vercel Blob -> local/tmp file -> inline fallback.
 */
export async function saveReceiptProofRecord(
  depositId,
  { buf, base64Body, mimeType, ext, fileName, thumbDataUrl = null, sha256 = null }
) {
  const uploadedAt = new Date().toISOString();
  const imageSha256 =
    typeof sha256 === "string" && sha256.trim()
      ? sha256.trim().toLowerCase()
      : crypto.createHash("sha256").update(buf).digest("hex");
  const dataUrl = `data:${mimeType};base64,${base64Body}`;
  const safeThumb =
    typeof thumbDataUrl === "string" &&
    thumbDataUrl.startsWith("data:image/") &&
    thumbDataUrl.length <= 40_000
      ? thumbDataUrl
      : null;

  // 1. Upstash Redis dedicated key (keeps main DB key small & fast)
  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const key = `birrdrop:receipt:${depositId}`;
      const payload = JSON.stringify({ dataUrl, mimeType, fileName, sha256: imageSha256, uploadedAt });
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", key, payload])
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error) {
        return {
          storage: "upstash-redis",
          redisKey: key,
          mimeType,
          fileName,
          sizeBytes: buf.length,
          sha256: imageSha256,
          thumbDataUrl: safeThumb,
          uploadedAt
        };
      }
    } catch {
      // Fall through to Blob / inline
    }
  }

  // 2. Vercel Blob (when configured and not suspended)
  if (hasBlobToken() && Date.now() >= blobSuspendedUntil) {
    try {
      const blobKey = `receipts/${depositId}.${ext}`;
      const uploaded = await put(blobKey, buf, {
        access: "private",
        contentType: mimeType,
        addRandomSuffix: false,
        allowOverwrite: true
      });
      return {
        storage: "vercel-blob",
        blobUrl: uploaded.url,
        pathname: uploaded.pathname || blobKey,
        mimeType,
        fileName,
        sizeBytes: buf.length,
        sha256: imageSha256,
        thumbDataUrl: safeThumb,
        uploadedAt
      };
    } catch {
      // Fall through to inline
    }
  }

  // 3. Inline fallback (local dev / no external store)
  return {
    storage: "inline",
    dataUrl,
    mimeType,
    fileName,
    sizeBytes: buf.length,
    sha256: imageSha256,
    thumbDataUrl: safeThumb,
    uploadedAt
  };
}

/**
 * Load a stored receipt screenshot binary buffer & mimeType for Admin viewing.
 */
export async function loadReceiptProofRecord(depositId, proof) {
  if (!proof || typeof proof !== "object") return null;

  if (proof.storage === "inline" && proof.dataUrl) {
    const m = String(proof.dataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) return null;
    return { mimeType: m[1], buffer: Buffer.from(m[2], "base64") };
  }

  if (proof.storage === "upstash-redis") {
    const upstash = getUpstashConfig();
    if (!upstash) return null;
    const key = proof.redisKey || `birrdrop:receipt:${depositId}`;
    const res = await fetch(upstash.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["GET", key])
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.error || json?.result == null) return null;
    const parsed = typeof json.result === "string" ? JSON.parse(json.result) : json.result;
    const m = String(parsed?.dataUrl || "").match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) return null;
    return { mimeType: m[1], buffer: Buffer.from(m[2], "base64") };
  }

  if (proof.storage === "vercel-blob" && (proof.pathname || proof.blobUrl)) {
    const result = await get(proof.pathname || proof.blobUrl, { access: "private" });
    if (!result || !result.stream) return null;
    const chunks = [];
    for await (const chunk of result.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return { mimeType: proof.mimeType || "image/jpeg", buffer: Buffer.concat(chunks) };
  }

  return null;
}

/**
 * Best-effort cleanup of stored Upstash Redis receipt proof keys when test deposits are cleared.
 */
export async function deleteReceiptProofKeys(redisKeys = []) {
  const upstash = getUpstashConfig();
  const uniqueKeys = [
    ...new Set((Array.isArray(redisKeys) ? redisKeys : []).map((k) => String(k || "").trim()).filter(Boolean))
  ];
  if (!upstash || uniqueKeys.length === 0) return 0;

  let deleted = 0;
  try {
    for (let i = 0; i < uniqueKeys.length; i += 100) {
      const chunk = uniqueKeys.slice(i, i + 100);
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["DEL", ...chunk])
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error && Number.isFinite(Number(json?.result))) {
        deleted += Number(json.result);
      }
    }
  } catch (err) {
    console.warn("[db] Failed to clean up receipt proof keys:", err?.message || err);
  }
  return deleted;
}

/**
 * Non-destructively read legacy `db/birrdrop-db.json` from Vercel Blob (when accessible)
 * and merge existing users, ETB balances, orders, deposits, and non-ProStore Ethiopia-compatible
 * products into the active store (Upstash Redis). Does NOT delete or mutate the Blob store.
 */
export async function migrateLegacyBlobToCurrentStore({
  forceLocal = false,
  includeProducts = false
} = {}) {
  const startedAt = performance.now();
  if (!hasBlobToken()) {
    return {
      status: 400,
      body: { ok: false, error: "BLOB_READ_WRITE_TOKEN is not configured on this server." }
    };
  }

  const upstash = getUpstashConfig();
  if (!upstash && !forceLocal) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          "Upstash Redis (UPSTASH_REDIS_REST_URL / KV_REST_API_URL) is not configured yet. Connect Upstash Redis before migrating from Blob."
      }
    };
  }

  let legacyDb = null;
  try {
    const result = await get(BLOB_KEY, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return {
        status: 404,
        body: { ok: false, error: `Legacy blob '${BLOB_KEY}' was not found.` }
      };
    }
    const raw = await new Response(result.stream).text();
    legacyDb = JSON.parse(raw);
  } catch (err) {
    if (err?.name === "BlobNotFoundError" || err?.statusCode === 404) {
      return {
        status: 404,
        body: { ok: false, error: `Legacy blob '${BLOB_KEY}' was not found.` }
      };
    }
    if (isBlobQuotaOrAuthError(err)) {
      metric("storage.blob_migrated", 1, { outcome: "blob_suspended" });
      metric("storage.migration_duration_ms", performance.now() - startedAt);
      return {
        status: 503,
        body: {
          ok: false,
          blobSuspended: true,
          targetMode: upstash ? "upstash-redis" : "local",
          error: `Legacy Vercel Blob store is still suspended (${err?.message || "403 Forbidden"}). Retry POST /api/admin/migrate-from-blob once Vercel lifts the suspension.`
        }
      };
    }
    return {
      status: 502,
      body: { ok: false, error: err?.message || "Failed to read legacy Vercel Blob." }
    };
  }

  if (!legacyDb || typeof legacyDb !== "object") {
    return {
      status: 422,
      body: { ok: false, error: "Legacy Vercel Blob did not contain a valid JSON object." }
    };
  }

  const migratedAt = new Date().toISOString();
  const merged = await mutateDb((db) => {
    const summary = {
      usersAdded: 0,
      usersUpdated: 0,
      ordersAdded: 0,
      depositsAdded: 0,
      productsAdded: 0,
      prostoreSkipped: 0,
      regionSkipped: 0,
      cdksAdded: 0,
      reviewsAdded: 0
    };

    // 1. Merge users & preserve highest ETB walletBalance non-destructively
    const userById = new Map(db.users.map((u) => [String(u.telegramId), u]));
    for (const lu of Array.isArray(legacyDb.users) ? legacyDb.users : []) {
      if (!lu || lu.telegramId == null) continue;
      const key = String(lu.telegramId);
      const existing = userById.get(key);
      const legacyBal = Number(lu.walletBalance || 0);
      if (!existing) {
        const copy = { ...lu, telegramId: key, walletBalance: Number.isFinite(legacyBal) ? legacyBal : 0 };
        db.users.push(copy);
        userById.set(key, copy);
        summary.usersAdded++;
      } else {
        let changed = false;
        const currBal = Number(existing.walletBalance || 0);
        if (Number.isFinite(legacyBal) && legacyBal > currBal) {
          existing.walletBalance = legacyBal;
          changed = true;
        }
        if (!existing.username && lu.username) {
          existing.username = lu.username;
          changed = true;
        }
        if (!existing.firstName && lu.firstName) {
          existing.firstName = lu.firstName;
          changed = true;
        }
        if (!existing.lastName && lu.lastName) {
          existing.lastName = lu.lastName;
          changed = true;
        }
        if (changed) summary.usersUpdated++;
      }
    }

    // 2. Merge orders (deduped by order.id)
    const orderIds = new Set(db.orders.map((o) => String(o.id)));
    for (const lo of Array.isArray(legacyDb.orders) ? legacyDb.orders : []) {
      if (!lo || !lo.id || orderIds.has(String(lo.id))) continue;
      db.orders.push(structuredClone(lo));
      orderIds.add(String(lo.id));
      summary.ordersAdded++;
    }
    if (summary.ordersAdded > 0) {
      db.orders.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    }

    // 3. Merge deposits (deduped by deposit.id)
    const depositIds = new Set(db.deposits.map((d) => String(d.id)));
    for (const ld of Array.isArray(legacyDb.deposits) ? legacyDb.deposits : []) {
      if (!ld || !ld.id || depositIds.has(String(ld.id))) continue;
      db.deposits.push(structuredClone(ld));
      depositIds.add(String(ld.id));
      summary.depositsAdded++;
    }
    if (summary.depositsAdded > 0) {
      db.deposits.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    }

    // 4. Only merge products if explicitly requested (never auto-import products during migration)
    if (includeProducts) {
      const prodIds = new Set(db.products.map((p) => String(p.id)));
      const ctVariantIds = new Set(
        db.products
          .map((p) => Number(p.cheaptoolsVariantId))
          .filter((n) => Number.isFinite(n) && n > 0)
      );
      for (const lp of Array.isArray(legacyDb.products) ? legacyDb.products : []) {
        if (!lp || !lp.id) continue;
        if (lp.fulfillmentType === "auto_prostore" || lp.prostoreProductId) {
          summary.prostoreSkipped++;
          continue;
        }
        const regionCheck = evaluateRegionCompatibility(lp);
        if (!regionCheck.allowed) {
          summary.regionSkipped++;
          continue;
        }
        const vid = Number(lp.cheaptoolsVariantId);
        if (prodIds.has(String(lp.id)) || (Number.isFinite(vid) && vid > 0 && ctVariantIds.has(vid))) {
          continue;
        }
        const cleanProd = structuredClone(lp);
        delete cleanProd.prostoreProductId;
        cleanProd.region = cleanProd.region || regionCheck.region || "Global";
        db.products.push(cleanProd);
        prodIds.add(String(cleanProd.id));
        if (Number.isFinite(vid) && vid > 0) ctVariantIds.add(vid);
        summary.productsAdded++;
      }
    }

    // 5. Merge reseller_cdks, reviews, productViews, and vendor config
    const cdkKeys = new Set(db.reseller_cdks.map((c) => String(c.cdk || c.id || "")));
    for (const lc of Array.isArray(legacyDb.reseller_cdks) ? legacyDb.reseller_cdks : []) {
      const k = String(lc?.cdk || lc?.id || "");
      if (!k || cdkKeys.has(k)) continue;
      db.reseller_cdks.push(structuredClone(lc));
      cdkKeys.add(k);
      summary.cdksAdded++;
    }

    const reviewIds = new Set(db.reviews.map((r) => String(r.id || "")));
    for (const lr of Array.isArray(legacyDb.reviews) ? legacyDb.reviews : []) {
      if (!lr?.id || reviewIds.has(String(lr.id))) continue;
      db.reviews.push(structuredClone(lr));
      reviewIds.add(String(lr.id));
      summary.reviewsAdded++;
    }

    if (legacyDb.productViews && typeof legacyDb.productViews === "object") {
      for (const [pid, count] of Object.entries(legacyDb.productViews)) {
        const n = Number(count || 0);
        if (Number.isFinite(n) && n > Number(db.productViews[pid] || 0)) {
          db.productViews[pid] = n;
        }
      }
    }

    if (legacyDb.fazercardsConfig && typeof legacyDb.fazercardsConfig === "object") {
      if (!db.fazercardsConfig.webhookSecret && legacyDb.fazercardsConfig.webhookSecret) {
        db.fazercardsConfig.webhookSecret = legacyDb.fazercardsConfig.webhookSecret;
      }
    }

    db.migrations.blobMigratedAt = migratedAt;

    return {
      save: true,
      summary,
      totals: {
        users: db.users.length,
        orders: db.orders.length,
        deposits: db.deposits.length,
        products: db.products.length
      }
    };
  });

  metric("storage.blob_migrated", 1, { outcome: "success" });
  metric("storage.migration_duration_ms", performance.now() - startedAt);

  return {
    status: 200,
    body: {
      ok: true,
      targetMode: upstash ? "upstash-redis" : "local",
      migratedAt,
      summary: merged.summary,
      totals: merged.totals
    }
  };
}
