import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Automatic product seeding/importing is strictly disabled.
// Products are ONLY added when the admin explicitly adds or imports them in /#/admin.
// Local development persists to server/db.json; Vercel persists strictly to Upstash Redis
// (with /tmp fallback only when Upstash Redis env vars are not configured).
const DB_PATH = process.env.VERCEL
  ? path.join(os.tmpdir(), "birrdrop-db.json")
  : path.join(__dirname, "db.json");
const REDIS_KEY = "birrdrop:db:v1";
export const REDIS_VERSION_KEY = "birrdrop:db:v1:ver";
export const REDIS_BACKUP_KEY = "birrdrop:db:v1:backup";
export const CATALOG_REDIS_KEY = "birrdrop:catalog";
export const CATALOG_BACKUP_REDIS_KEY = "birrdrop:catalog:backup";
export const VIEWS_REDIS_KEY = "birrdrop:views";
const CATALOG_FIELDS = [
  "products",
  "settings",
  "geminiConfig",
  "fazercardsConfig",
  "cheaptoolsConfig",
  "bulkepinConfig"
];
const UPSTASH_READ_TIMEOUT_MS = 8_000;
const UPSTASH_WRITE_TIMEOUT_MS = 10_000;
const DB_LOCK_TTL_SECONDS = 25;
const CATALOG_LOCK_TTL_SECONDS = 25;
const MAX_CAS_CONFLICT_RETRIES = 4;

/**
 * Atomic Compare-And-Swap (CAS) Lua script for `birrdrop:db:v1`.
 * Always executed via Upstash REST POST JSON body (`["EVAL", ...]`, never URL path segments).
 *
 * KEYS[1] = birrdrop:db:v1
 * KEYS[2] = birrdrop:db:v1:backup
 * KEYS[3] = birrdrop:db:v1:ver
 * ARGV[1] = expected version string (or "*" for unversioned direct saveDb calls)
 * ARGV[2] = serialized state JSON payload
 * ARGV[3] = "1" to also update rolling backup key KEYS[2], "0" otherwise
 *
 * Missing / nil `birrdrop:db:v1:ver` is treated as "0" so the first write after deploy succeeds cleanly.
 */
export const STATE_CAS_LUA_SCRIPT = [
  "local cur = redis.call('GET', KEYS[3])",
  "if (not cur) or (cur == '') then cur = '0' end",
  "local expected = ARGV[1]",
  "if expected ~= '*' and tostring(cur) ~= tostring(expected) then return {0, tostring(cur)} end",
  "local nextVer = tonumber(cur) or 0",
  "nextVer = nextVer + 1",
  "redis.call('SET', KEYS[1], ARGV[2])",
  "if ARGV[3] == '1' then redis.call('SET', KEYS[2], ARGV[2]) end",
  "redis.call('SET', KEYS[3], tostring(nextVer))",
  "return {1, tostring(nextVer)}"
].join("\n");

let memCacheCatalog = null;
let memCacheCatalogExpiresAt = 0;
let lastSavedCatalogJson = null;
let memCacheState = null;
let memCacheStateExpiresAt = 0;
const STATE_CACHE_TTL_MS = 10_000;
const localProductViews = new Map();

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

// In-memory read cache for non-money catalog reads (money/order/deposit reads bypass cache)
const READ_CACHE_TTL_MS = 20_000;
let memCacheDb = null;
let memCacheExpiresAt = 0;
let writeChain = Promise.resolve();

export function getStorageStatus() {
  const upstash = getUpstashConfig();
  if (upstash) {
    return {
      mode: "upstash-redis",
      persistent: true,
      envSource: upstash.envSource,
      warning: null
    };
  }
  return {
    mode: process.env.VERCEL ? "tmp-fallback" : "local-json",
    persistent: !process.env.VERCEL,
    envSource: null,
    warning: process.env.VERCEL
      ? "Upstash Redis is not configured. Connect Upstash Redis (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN) in Vercel for permanent storage."
      : null
  };
}

const DEFAULT_STOCK_BY_ID = {};

export function getDefaultPaymentAccounts() {
  return {
    telebirr: {
      accountName: (process.env.BIRRDROP_TELEBIRR_NAME || "Sudeis").trim(),
      phoneNumber: (process.env.BIRRDROP_TELEBIRR_ACCOUNT || "0951047070").trim()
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
    fazercardsEnabled: false,
    fazercardsEnvLocked: String(process.env.FAZERCARDS_ENABLED || "").trim().toLowerCase() === "false",
    launchPromoEnabled: true,
    launchPromoText: DEFAULT_LAUNCH_PROMO_TEXT,
    updatedAt: null
  };
}

export function isFazerCardsEnabledInDb(db) {
  const envVal = String(process.env.FAZERCARDS_ENABLED || "").trim().toLowerCase();
  if (envVal === "false") return false;
  const saved = db?.settings?.automation;
  return Boolean(saved?.fazercardsEnabled === true);
}

export function getAutomationSettingsFromDb(db) {
  const saved = db?.settings?.automation || {};
  const rawText = typeof saved.launchPromoText === "string" ? saved.launchPromoText.trim() : "";
  const envForcedOff = String(process.env.FAZERCARDS_ENABLED || "").trim().toLowerCase() === "false";
  return {
    autoApproveDeposits: Boolean(saved.autoApproveDeposits),
    autoBuyOrders: Boolean(saved.autoBuyOrders),
    maintenanceMode: Boolean(saved.maintenanceMode),
    fazercardsEnabled: envForcedOff ? false : Boolean(saved.fazercardsEnabled === true),
    fazercardsEnvLocked: envForcedOff,
    launchPromoEnabled:
      typeof saved.launchPromoEnabled === "boolean" ? saved.launchPromoEnabled : true,
    launchPromoText: rawText || DEFAULT_LAUNCH_PROMO_TEXT,
    updatedAt: saved.updatedAt || null
  };
}

export function setAutomationSettingsInDb(db, updates = {}) {
  if (!db.settings || typeof db.settings !== "object") db.settings = {};
  const prev = getAutomationSettingsFromDb(db);
  const envForcedOff = String(process.env.FAZERCARDS_ENABLED || "").trim().toLowerCase() === "false";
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
    fazercardsEnabled: envForcedOff
      ? false
      : typeof updates.fazercardsEnabled === "boolean"
      ? updates.fazercardsEnabled
      : prev.fazercardsEnabled,
    fazercardsEnvLocked: envForcedOff,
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

function extractCatalogSlice(db) {
  const slice = {
    products: Array.isArray(db?.products) ? db.products : [],
    settings: db?.settings && typeof db.settings === "object" ? db.settings : {},
    geminiConfig: db?.geminiConfig && typeof db.geminiConfig === "object" ? db.geminiConfig : {},
    fazercardsConfig:
      db?.fazercardsConfig && typeof db.fazercardsConfig === "object" ? db.fazercardsConfig : {}
  };
  if (db?.cheaptoolsConfig && typeof db.cheaptoolsConfig === "object") {
    slice.cheaptoolsConfig = db.cheaptoolsConfig;
  }
  if (db?.bulkepinConfig && typeof db.bulkepinConfig === "object") {
    slice.bulkepinConfig = db.bulkepinConfig;
  }
  return slice;
}

function extractStateSlice(db) {
  const state = { ...(db || {}) };
  for (const field of CATALOG_FIELDS) {
    delete state[field];
  }
  return state;
}

function updateCatalogMemCache(catalogSlice) {
  memCacheCatalog = structuredClone(catalogSlice);
  memCacheCatalogExpiresAt = Date.now() + READ_CACHE_TTL_MS;
}

function makeDbGuardError(code, message, status = 503) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function parseStrictRedisJson(raw, label) {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      `Upstash Redis ${label} returned unexpected type (${typeof raw}).`,
      503
    );
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Root value is not a JSON object");
    }
    return parsed;
  } catch (err) {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      `Upstash Redis ${label} JSON parse failed: ${err?.message || err}`,
      503
    );
  }
}

function normalizeStateVersion(rawVer) {
  if (rawVer == null) return "0";
  const str = String(rawVer).trim();
  return str || "0";
}

async function fetchUpstashPost(upstash, body, { endpointSuffix = "", timeoutMs = UPSTASH_READ_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${upstash.url}${endpointSuffix}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    throw makeDbGuardError(
      endpointSuffix === "/pipeline" || (Array.isArray(body) && body[0] === "EVAL")
        ? "UPSTASH_WRITE_ERROR"
        : "UPSTASH_READ_ERROR",
      isAbort
        ? `Upstash Redis request timed out after ${timeoutMs}ms.`
        : `Upstash Redis network error: ${err?.message || err}`,
      503
    );
  } finally {
    clearTimeout(timer);
  }
}

async function fetchUpstashMgetRaw(upstash) {
  const res = await fetchUpstashPost(
    upstash,
    ["MGET", REDIS_KEY, CATALOG_REDIS_KEY, REDIS_VERSION_KEY],
    { timeoutMs: UPSTASH_READ_TIMEOUT_MS }
  );

  const rawText = await res.text();
  let json;
  try {
    json = JSON.parse(rawText);
  } catch (err) {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      `Upstash Redis MGET returned non-JSON response (HTTP ${res.status}): ${err?.message || err}`,
      503
    );
  }

  if (!res.ok || !json || typeof json !== "object" || json.error) {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      `Upstash Redis MGET failed: ${json?.error || `HTTP ${res.status}`}`,
      503
    );
  }

  if (!Array.isArray(json.result) || json.result.length < 2 || json.result.length > 3) {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      "Upstash Redis MGET returned malformed result array.",
      503
    );
  }

  const [rawState, rawCatalog, rawStateVer = null] = json.result;
  return [rawState, rawCatalog, normalizeStateVersion(rawStateVer)];
}

async function fetchUpstashCatalogRaw(upstash) {
  const res = await fetchUpstashPost(
    upstash,
    ["GET", CATALOG_REDIS_KEY],
    { timeoutMs: UPSTASH_READ_TIMEOUT_MS }
  );
  const rawText = await res.text();
  let json;
  try {
    json = JSON.parse(rawText);
  } catch (err) {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      `Upstash Redis GET ${CATALOG_REDIS_KEY} returned non-JSON response (HTTP ${res.status}): ${err?.message || err}`,
      503
    );
  }
  if (!res.ok || !json || typeof json !== "object" || json.error) {
    throw makeDbGuardError(
      "UPSTASH_READ_ERROR",
      `Upstash Redis GET ${CATALOG_REDIS_KEY} failed: ${json?.error || `HTTP ${res.status}`}`,
      503
    );
  }
  return json.result ?? null;
}

/**
 * Strictly read-only Upstash Redis loader (Guard #1).
 * Never swallows parse/network errors as `[null, null]` and never writes back to Redis.
 */
async function readUpstashDb(upstash) {
  const [rawState, rawCatalog, stateVer] = await fetchUpstashMgetRaw(upstash);
  if (rawState == null && rawCatalog == null) return null;

  const stateObj = rawState == null ? {} : parseStrictRedisJson(rawState, REDIS_KEY);
  const catalogObj = rawCatalog == null ? null : parseStrictRedisJson(rawCatalog, CATALOG_REDIS_KEY);

  if (catalogObj != null) {
    const cleanCatalog = extractCatalogSlice(catalogObj);
    // Seamlessly inherit legacy supplier configs from birrdrop:db:v1 until birrdrop:catalog carries them
    if (
      !cleanCatalog.cheaptoolsConfig &&
      stateObj?.cheaptoolsConfig &&
      typeof stateObj.cheaptoolsConfig === "object"
    ) {
      cleanCatalog.cheaptoolsConfig = stateObj.cheaptoolsConfig;
    }
    if (
      !cleanCatalog.bulkepinConfig &&
      stateObj?.bulkepinConfig &&
      typeof stateObj.bulkepinConfig === "object"
    ) {
      cleanCatalog.bulkepinConfig = stateObj.bulkepinConfig;
    }
    lastSavedCatalogJson = JSON.stringify(cleanCatalog);
    updateCatalogMemCache(cleanCatalog);
    return {
      db: { ...stateObj, ...cleanCatalog },
      hasState: rawState != null,
      hasCatalog: true,
      stateVer
    };
  }

  // Legacy single-key fallback in memory only — NEVER auto-write inside a read.
  const extractedCatalog = extractCatalogSlice(stateObj);
  if (extractedCatalog.products.length > 0) {
    updateCatalogMemCache(extractedCatalog);
  }
  return {
    db: stateObj,
    hasState: rawState != null,
    hasCatalog: false,
    stateVer
  };
}

/**
 * Protected Upstash Redis writer with:
 * - Atomic Redis Lua CAS (`birrdrop:db:v1:ver`) via POST JSON `EVAL` so a stale/expired-lock
 *   writer can NEVER overwrite a newer `birrdrop:db:v1` snapshot or revert wallet balances/orders.
 * - Strict state/catalog write separation: catalog-only updates (`catalogOnly: true` or unchanged
 *   `stateJson`) NEVER write `birrdrop:db:v1`, `birrdrop:db:v1:backup`, or `birrdrop:db:v1:ver`.
 * - Guard #3: Pre-write anti-shrink check against live Redis counts (users, orders, deposits, products)
 *   unless `{ allowShrink: true }` is explicitly passed by an admin delete/reset route.
 * - Guard #4: Rolling backup keys (`birrdrop:db:v1:backup` and `birrdrop:catalog:backup`) written
 *   atomically whenever valid non-empty state/catalog is saved.
 */
export async function writeUpstashDb(
  upstash,
  db,
  {
    allowShrink = false,
    expectedStateVer = null,
    previousStateJson = null,
    previousCatalogJson = null,
    catalogOnly = false
  } = {}
) {
  const catalogSlice = extractCatalogSlice(db);
  const stateSlice = extractStateSlice(db);
  const catalogJson = JSON.stringify(catalogSlice);
  const stateJson = JSON.stringify(stateSlice);

  const stateChanged =
    !catalogOnly && (previousStateJson === null ? true : stateJson !== previousStateJson);
  const catalogChanged = catalogOnly
    ? true
    : previousCatalogJson !== null
    ? catalogJson !== previousCatalogJson
    : catalogJson !== lastSavedCatalogJson;

  if (!stateChanged && !catalogChanged) {
    return { stateWritten: false, catalogWritten: false };
  }

  const nextUsers = Array.isArray(stateSlice.users) ? stateSlice.users.length : 0;
  const nextOrders = Array.isArray(stateSlice.orders) ? stateSlice.orders.length : 0;
  const nextDeposits = Array.isArray(stateSlice.deposits) ? stateSlice.deposits.length : 0;
  const nextProducts = Array.isArray(catalogSlice.products) ? catalogSlice.products.length : 0;

  let observedLiveVer = null;

  // Guard #3: Always verify live Upstash counts before overwriting unless explicitly authorized.
  if (!allowShrink) {
    if (catalogOnly) {
      const liveRawCatalog = await fetchUpstashCatalogRaw(upstash);
      const liveCatalog =
        liveRawCatalog == null ? null : parseStrictRedisJson(liveRawCatalog, CATALOG_REDIS_KEY);
      const liveProducts = Array.isArray(liveCatalog?.products) ? liveCatalog.products.length : 0;
      if (liveProducts > 0 && nextProducts < liveProducts) {
        throw makeDbGuardError(
          "REFUSED_DESTRUCTIVE_CATALOG_WRITE",
          `Refused destructive write to ${CATALOG_REDIS_KEY}: would shrink products (${liveProducts}->${nextProducts}) without allowShrink: true.`,
          409
        );
      }
    } else {
      const [liveRawState, liveRawCatalog, liveVer] = await fetchUpstashMgetRaw(upstash);
      observedLiveVer = liveVer;

      if (stateChanged && expectedStateVer !== null && String(expectedStateVer) !== liveVer) {
        throw makeDbGuardError(
          "DB_WRITE_CONFLICT",
          `Concurrent write conflict on ${REDIS_KEY}: expected ver ${expectedStateVer}, live ver ${liveVer}.`,
          409
        );
      }

      const liveState = liveRawState == null ? null : parseStrictRedisJson(liveRawState, REDIS_KEY);
      const liveCatalog =
        liveRawCatalog == null ? null : parseStrictRedisJson(liveRawCatalog, CATALOG_REDIS_KEY);

      const liveUsers = Array.isArray(liveState?.users) ? liveState.users.length : 0;
      const liveOrders = Array.isArray(liveState?.orders) ? liveState.orders.length : 0;
      const liveDeposits = Array.isArray(liveState?.deposits) ? liveState.deposits.length : 0;
      const liveProducts = Array.isArray(liveCatalog?.products) ? liveCatalog.products.length : 0;

      if (stateChanged && (nextUsers < liveUsers || nextOrders < liveOrders || nextDeposits < liveDeposits)) {
        throw makeDbGuardError(
          "REFUSED_DESTRUCTIVE_DB_WRITE",
          `Refused destructive write to ${REDIS_KEY}: would shrink state (users ${liveUsers}->${nextUsers}, orders ${liveOrders}->${nextOrders}, deposits ${liveDeposits}->${nextDeposits}) without allowShrink: true.`,
          409
        );
      }

      if (catalogChanged && liveProducts > 0 && nextProducts < liveProducts) {
        throw makeDbGuardError(
          "REFUSED_DESTRUCTIVE_CATALOG_WRITE",
          `Refused destructive write to ${CATALOG_REDIS_KEY}: would shrink products (${liveProducts}->${nextProducts}) without allowShrink: true.`,
          409
        );
      }
    }
  }

  let nextStateVer = null;

  // Step 1: Atomic Redis Lua CAS write for birrdrop:db:v1 + rolling backup + version bump
  // Sent strictly via Upstash REST POST JSON body (never URL path segments).
  if (stateChanged) {
    const casExpectedVer =
      expectedStateVer !== null
        ? normalizeStateVersion(expectedStateVer)
        : observedLiveVer !== null
        ? normalizeStateVersion(observedLiveVer)
        : "*";
    const writeBackupFlag = nextUsers > 0 || nextOrders > 0 || nextDeposits > 0 ? "1" : "0";

    const evalRes = await fetchUpstashPost(
      upstash,
      [
        "EVAL",
        STATE_CAS_LUA_SCRIPT,
        "3",
        REDIS_KEY,
        REDIS_BACKUP_KEY,
        REDIS_VERSION_KEY,
        casExpectedVer,
        stateJson,
        writeBackupFlag
      ],
      { timeoutMs: UPSTASH_WRITE_TIMEOUT_MS }
    );
    const evalRawText = await evalRes.text();
    let evalJson;
    try {
      evalJson = JSON.parse(evalRawText);
    } catch (err) {
      throw makeDbGuardError(
        "UPSTASH_WRITE_ERROR",
        `Upstash Redis EVAL CAS returned non-JSON response (HTTP ${evalRes.status}): ${err?.message || err}`,
        503
      );
    }
    if (!evalRes.ok || !evalJson || typeof evalJson !== "object" || evalJson.error) {
      throw makeDbGuardError(
        "UPSTASH_WRITE_ERROR",
        `Upstash Redis EVAL CAS failed: ${evalJson?.error || `HTTP ${evalRes.status}`}`,
        503
      );
    }
    if (!Array.isArray(evalJson.result) || evalJson.result.length < 2) {
      throw makeDbGuardError(
        "UPSTASH_WRITE_ERROR",
        `Upstash Redis EVAL CAS returned unexpected result: ${JSON.stringify(evalJson.result)}`,
        503
      );
    }
    const [okFlag, verOut] = evalJson.result;
    if (Number(okFlag) !== 1) {
      throw makeDbGuardError(
        "DB_WRITE_CONFLICT",
        `Concurrent write conflict on ${REDIS_KEY}: expected ver ${casExpectedVer}, live ver ${verOut}.`,
        409
      );
    }
    nextStateVer = normalizeStateVersion(verOut);
  }

  // Step 2: Catalog write via Upstash /pipeline POST JSON body (ONLY when catalog changed)
  if (catalogChanged) {
    const commands = [["SET", CATALOG_REDIS_KEY, catalogJson]];
    if (nextProducts > 0) {
      commands.push(["SET", CATALOG_BACKUP_REDIS_KEY, catalogJson]);
    }
    commands.push(["DEL", CATEGORIES_CACHE_KEY, ...KNOWN_PRODUCT_CACHE_KEYS]);

    const res = await fetchUpstashPost(upstash, commands, {
      endpointSuffix: "/pipeline",
      timeoutMs: UPSTASH_WRITE_TIMEOUT_MS
    });
    const rawText = await res.text();
    let json;
    try {
      json = JSON.parse(rawText);
    } catch (err) {
      throw makeDbGuardError(
        "UPSTASH_WRITE_ERROR",
        `Upstash Redis pipeline returned non-JSON response (HTTP ${res.status}): ${err?.message || err}`,
        503
      );
    }
    if (!res.ok || !Array.isArray(json) || json.some((item) => item?.error)) {
      const errMsg = Array.isArray(json)
        ? json.find((item) => item?.error)?.error || `HTTP ${res.status}`
        : `HTTP ${res.status}`;
      throw makeDbGuardError("UPSTASH_WRITE_ERROR", `Upstash Redis pipeline SET failed: ${errMsg}`, 503);
    }

    updateCatalogMemCache(catalogSlice);
    lastSavedCatalogJson = catalogJson;
    await invalidateCatalogCaches().catch(() => {});
  } else {
    updateCatalogMemCache(catalogSlice);
  }

  return { stateWritten: stateChanged, catalogWritten: catalogChanged, nextStateVer };
}

/**
 * Load ONLY transactional state (`birrdrop:db:v1`: users, orders, deposits, redemptions)
 * WITHOUT downloading the ~150 KB `birrdrop:catalog` key from Upstash Redis.
 * Cuts Redis bandwidth by ~65–75% on auth, order polling, deposit, and buyer endpoints.
 */
export async function loadStateOnly({ bypassCache = false } = {}) {
  if (!bypassCache && memCacheState && Date.now() < memCacheStateExpiresAt) {
    return structuredClone(memCacheState);
  }

  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const res = await fetchUpstashPost(upstash, ["GET", REDIS_KEY], {
        timeoutMs: UPSTASH_READ_TIMEOUT_MS
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error && json.result != null) {
        const parsed =
          typeof json.result === "string" ? JSON.parse(json.result) : json.result;
        const slice = {
          users: Array.isArray(parsed?.users) ? parsed.users : [],
          orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
          deposits: Array.isArray(parsed?.deposits) ? parsed.deposits : [],
          reseller_cdks: Array.isArray(parsed?.reseller_cdks) ? parsed.reseller_cdks : [],
          redemptions: Array.isArray(parsed?.redemptions) ? parsed.redemptions : [],
          productViews:
            parsed?.productViews && typeof parsed.productViews === "object"
              ? parsed.productViews
              : {}
        };
        memCacheState = structuredClone(slice);
        memCacheStateExpiresAt = Date.now() + STATE_CACHE_TTL_MS;
        return structuredClone(slice);
      }
    } catch {
      // Fall through to full loadDb() fallback
    }
  }

  const fullDb = await loadDb({ bypassCache });
  const slice = extractStateSlice(fullDb);
  memCacheState = structuredClone(slice);
  memCacheStateExpiresAt = Date.now() + STATE_CACHE_TTL_MS;
  return structuredClone(slice);
}

/**
 * Load ONLY birrdrop:catalog (products + settings + supplier configs) without
 * downloading users, orders, or deposits from birrdrop:db:v1.
 * Auto-falls back to loadDb() on first cold run to trigger birrdrop:catalog auto-seeding.
 */
export async function loadCatalogOnly({ bypassCache = false } = {}) {
  if (!bypassCache && memCacheCatalog && Date.now() < memCacheCatalogExpiresAt) {
    return structuredClone(memCacheCatalog);
  }

  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const res = await fetchUpstashPost(upstash, ["GET", CATALOG_REDIS_KEY], {
        timeoutMs: UPSTASH_READ_TIMEOUT_MS
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error && json.result != null) {
        const parsed =
          typeof json.result === "string" ? JSON.parse(json.result) : json.result;
        const slice = extractCatalogSlice(parsed);
        lastSavedCatalogJson = JSON.stringify(slice);
        updateCatalogMemCache(slice);
        return structuredClone(slice);
      }
    } catch {
      // Fall through to full loadDb() fallback
    }
  }

  const fullDb = await loadDb({ bypassCache });
  const slice = extractCatalogSlice(fullDb);
  updateCatalogMemCache(slice);
  return structuredClone(slice);
}

/**
 * Atomically increment a product's view counter via Upstash Redis HINCRBY
 * (no global DB lock, no full-DB read/write).
 */
export async function incrementProductView(productId) {
  const cleanId = String(productId || "").trim();
  if (!cleanId) return 0;

  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["HINCRBY", VIEWS_REDIS_KEY, cleanId, "1"])
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error && Number.isFinite(Number(json?.result))) {
        const count = Number(json.result);
        localProductViews.set(cleanId, count);
        return count;
      }
    } catch (err) {
      console.warn("[db] HINCRBY birrdrop:views failed:", err?.message || err);
    }
  }

  const next = Number(localProductViews.get(cleanId) || 0) + 1;
  localProductViews.set(cleanId, next);
  return next;
}

/**
 * Fetch all atomic product view counts from Redis Hash `birrdrop:views` and merge
 * with legacy `db.productViews` so historical counts are preserved seamlessly.
 */
export async function getAllProductViews(fallbackViews = {}) {
  const merged = {};
  if (fallbackViews && typeof fallbackViews === "object") {
    for (const [k, v] of Object.entries(fallbackViews)) {
      const n = Number(v || 0);
      if (Number.isFinite(n) && n > 0) merged[k] = n;
    }
  }

  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["HGETALL", VIEWS_REDIS_KEY])
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error && json?.result != null) {
        const raw = json.result;
        if (Array.isArray(raw)) {
          for (let i = 0; i + 1 < raw.length; i += 2) {
            const field = String(raw[i]);
            const val = Number(raw[i + 1] || 0);
            if (Number.isFinite(val) && val > 0) {
              merged[field] = Number(merged[field] || 0) + val;
            }
          }
        } else if (typeof raw === "object") {
          for (const [field, valRaw] of Object.entries(raw)) {
            const val = Number(valRaw || 0);
            if (Number.isFinite(val) && val > 0) {
              merged[field] = Number(merged[field] || 0) + val;
            }
          }
        }
        return merged;
      }
    } catch {
      // Fall back gracefully to legacy + local counts
    }
  }

  for (const [field, val] of localProductViews.entries()) {
    if (Number.isFinite(val) && val > 0) {
      merged[field] = Number(merged[field] || 0) + val;
    }
  }
  return merged;
}

function updateMemCache(db) {
  memCacheDb = structuredClone(db);
  memCacheExpiresAt = Date.now() + READ_CACHE_TTL_MS;
}

/**
 * Load JSON database from Upstash Redis (strictly read-only: Guard #2) or local disk in local dev.
 * NEVER writes to Upstash Redis on read failures, partial reads, or empty states.
 */
export async function loadDb({ bypassCache = false } = {}) {
  if (!bypassCache && memCacheDb && Date.now() < memCacheExpiresAt) {
    return structuredClone(memCacheDb);
  }

  const upstash = getUpstashConfig();
  if (upstash) {
    const remote = await readUpstashDb(upstash);
    if (remote) {
      // Normalize strictly in memory; never trigger a destructive write inside a read.
      normalizeDb(remote.db);
      if (remote.hasState && remote.hasCatalog) {
        updateMemCache(remote.db);
      }
      return structuredClone(remote.db);
    }

    // Both keys literally null in Upstash: refuse to silently overwrite with SEED_DATA
    // unless explicitly bootstrapped via ALLOW_EMPTY_DB_SEED=true.
    if (String(process.env.ALLOW_EMPTY_DB_SEED || "").trim().toLowerCase() === "true") {
      const seeded = structuredClone(SEED_DATA);
      await writeUpstashDb(upstash, seeded, { allowShrink: true });
      updateMemCache(seeded);
      return structuredClone(seeded);
    }

    throw makeDbGuardError(
      "STORAGE_EMPTY_OR_UNAVAILABLE",
      "Upstash Redis database keys are empty or missing. Refusing to auto-seed over production storage.",
      503
    );
  }

  const local = readLocalDb();
  updateMemCache(local);
  return structuredClone(local);
}

export function invalidateDbCache() {
  memCacheDb = null;
  memCacheExpiresAt = 0;
  memCacheCatalog = null;
  memCacheCatalogExpiresAt = 0;
  memCacheState = null;
  memCacheStateExpiresAt = 0;
  lastSavedCatalogJson = null;
  invalidateCatalogCaches().catch(() => {});
}

async function loadUpstashDbWithMeta(upstash) {
  const remote = await readUpstashDb(upstash);
  if (remote) {
    normalizeDb(remote.db);
    if (remote.hasState && remote.hasCatalog) {
      updateMemCache(remote.db);
    }
    const cloned = structuredClone(remote.db);
    return {
      db: cloned,
      stateVer: remote.stateVer,
      stateJson: JSON.stringify(extractStateSlice(cloned)),
      catalogJson: JSON.stringify(extractCatalogSlice(cloned))
    };
  }

  if (String(process.env.ALLOW_EMPTY_DB_SEED || "").trim().toLowerCase() === "true") {
    const seeded = structuredClone(SEED_DATA);
    await writeUpstashDb(upstash, seeded, { allowShrink: true, expectedStateVer: "0" });
    updateMemCache(seeded);
    const cloned = structuredClone(seeded);
    return {
      db: cloned,
      stateVer: "1",
      stateJson: JSON.stringify(extractStateSlice(cloned)),
      catalogJson: JSON.stringify(extractCatalogSlice(cloned))
    };
  }

  throw makeDbGuardError(
    "STORAGE_EMPTY_OR_UNAVAILABLE",
    "Upstash Redis database keys are empty or missing. Refusing to auto-seed over production storage.",
    503
  );
}

/**
 * Persist JSON database to Upstash Redis (or local disk in local dev).
 * Updates in-memory caches only AFTER the write succeeds.
 */
export async function saveDb(
  db,
  {
    allowShrink = false,
    expectedStateVer = null,
    previousStateJson = null,
    previousCatalogJson = null,
    catalogOnly = false
  } = {}
) {
  const upstash = getUpstashConfig();
  if (upstash) {
    const writeRes = await writeUpstashDb(upstash, db, {
      allowShrink,
      expectedStateVer,
      previousStateJson,
      previousCatalogJson,
      catalogOnly
    });
    if (!catalogOnly) {
      updateMemCache(db);
      if (writeRes.stateWritten) {
        memCacheState = structuredClone(extractStateSlice(db));
        memCacheStateExpiresAt = Date.now() + STATE_CACHE_TTL_MS;
      }
    }
    return writeRes;
  }

  writeLocalDb(db);
  updateMemCache(db);
  memCacheState = structuredClone(extractStateSlice(db));
  memCacheStateExpiresAt = Date.now() + STATE_CACHE_TTL_MS;
  return { stateWritten: true, catalogWritten: true };
}

/**
 * Serialize database read-modify-write mutations within the current server instance,
 * and across Vercel serverless instances via Upstash Redis lock (`birrdrop:lock:db`)
 * PLUS atomic Redis Lua CAS (`birrdrop:db:v1:ver`) with bounded conflict retries.
 *
 * If the mutator only changes catalog fields (`products`, `settings`, `stockSync`, supplier configs),
 * `birrdrop:db:v1` is NOT touched at all.
 */
export function mutateDb(mutator) {
  const runLocal = async () => {
    const upstash = getUpstashConfig();
    if (upstash) {
      const loaded = await loadUpstashDbWithMeta(upstash);
      const out = await mutator(loaded.db);
      if (out?.save !== false) {
        await saveDb(loaded.db, {
          allowShrink: Boolean(out?.allowShrink),
          expectedStateVer: loaded.stateVer,
          previousStateJson: loaded.stateJson,
          previousCatalogJson: loaded.catalogJson
        });
      }
      return out;
    }
    const db = await loadDb({ bypassCache: true });
    const out = await mutator(db);
    if (out?.save !== false) {
      await saveDb(db, { allowShrink: Boolean(out?.allowShrink) });
    }
    return out;
  };

  const run = async () => {
    const upstash = getUpstashConfig();
    if (!upstash) {
      return runLocal();
    }

    const deadline = Date.now() + 12_000;
    let attempt = 0;
    let unavailableRetries = 0;
    let conflictRetries = 0;
    while (true) {
      let lockRes;
      try {
        lockRes = await withRedisLock("birrdrop:lock:db", DB_LOCK_TTL_SECONDS, runLocal);
      } catch (err) {
        if (err?.code === "DB_WRITE_CONFLICT") {
          conflictRetries++;
          console.warn(
            `[db] Atomic CAS conflict retry ${conflictRetries}/${MAX_CAS_CONFLICT_RETRIES}: ${err.message}`
          );
          if (conflictRetries >= MAX_CAS_CONFLICT_RETRIES || Date.now() >= deadline) {
            throw err;
          }
          const backoffMs = Math.min(350, 50 * conflictRetries + crypto.randomInt(0, 60));
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }
        throw err;
      }
      if (lockRes.locked) {
        return lockRes.value;
      }
      if (lockRes.unavailable) {
        unavailableRetries++;
        if (unavailableRetries >= 3 || Date.now() >= deadline) {
          const err = new Error("Storage temporarily busy, please retry.");
          err.status = 503;
          err.code = "STORAGE_BUSY";
          throw err;
        }
        const delayMs = 150 * unavailableRetries;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      if (Date.now() >= deadline) {
        const err = new Error("Storage temporarily busy, please retry.");
        err.status = 503;
        err.code = "STORAGE_BUSY";
        throw err;
      }
      attempt++;
      const delayMs = Math.min(200, 40 + attempt * 15 + crypto.randomInt(0, 30));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  };
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}

let catalogWriteChain = Promise.resolve();

/**
 * Strictly catalog-only read-modify-write helper (`birrdrop:catalog` + `birrdrop:catalog:backup`).
 * Uses a dedicated lock (`birrdrop:lock:catalog`) and NEVER reads/writes `birrdrop:db:v1`,
 * so background supplier stock/price syncs and `stockSync` metadata writes can NEVER
 * contend with or overwrite transactional buyer wallets, orders, or deposits.
 * Falls back cleanly to `mutateDb()` when Upstash is not configured (local dev / tests).
 */
export function mutateCatalog(mutator) {
  const upstash = getUpstashConfig();
  if (!upstash) {
    return mutateDb(mutator);
  }

  const runCatalogLocal = async () => {
    const rawCatalog = await fetchUpstashCatalogRaw(upstash);
    let catalogObj = rawCatalog == null ? null : parseStrictRedisJson(rawCatalog, CATALOG_REDIS_KEY);
    let cleanCatalog;

    if (catalogObj != null) {
      cleanCatalog = extractCatalogSlice(catalogObj);
      // One-time read-only inheritance of legacy supplier configs if not yet copied to birrdrop:catalog
      if (!cleanCatalog.cheaptoolsConfig || !cleanCatalog.bulkepinConfig) {
        try {
          const [rawState] = await fetchUpstashMgetRaw(upstash);
          const legacyState = rawState == null ? null : parseStrictRedisJson(rawState, REDIS_KEY);
          if (
            !cleanCatalog.cheaptoolsConfig &&
            legacyState?.cheaptoolsConfig &&
            typeof legacyState.cheaptoolsConfig === "object"
          ) {
            cleanCatalog.cheaptoolsConfig = legacyState.cheaptoolsConfig;
          }
          if (
            !cleanCatalog.bulkepinConfig &&
            legacyState?.bulkepinConfig &&
            typeof legacyState.bulkepinConfig === "object"
          ) {
            cleanCatalog.bulkepinConfig = legacyState.bulkepinConfig;
          }
        } catch {
          // Non-fatal: continue with existing catalog slice
        }
      }
    } else {
      const remote = await readUpstashDb(upstash);
      if (!remote) {
        throw makeDbGuardError(
          "STORAGE_EMPTY_OR_UNAVAILABLE",
          "Upstash Redis catalog key is empty or missing.",
          503
        );
      }
      cleanCatalog = extractCatalogSlice(remote.db);
    }

    const catalogDraft = structuredClone({
      ...cleanCatalog,
      users: [],
      orders: [],
      deposits: [],
      reseller_cdks: [],
      redemptions: [],
      productViews: {}
    });
    normalizeDb(catalogDraft);
    const beforeCatalogJson = JSON.stringify(extractCatalogSlice(catalogDraft));

    const out = await mutator(catalogDraft);
    if (out?.save !== false) {
      const afterCatalogJson = JSON.stringify(extractCatalogSlice(catalogDraft));
      if (afterCatalogJson !== beforeCatalogJson) {
        await writeUpstashDb(upstash, catalogDraft, {
          allowShrink: Boolean(out?.allowShrink),
          previousCatalogJson: beforeCatalogJson,
          catalogOnly: true
        });
      }
    }
    return out;
  };

  const run = async () => {
    const deadline = Date.now() + 12_000;
    let attempt = 0;
    let unavailableRetries = 0;
    while (true) {
      const lockRes = await withRedisLock("birrdrop:lock:catalog", CATALOG_LOCK_TTL_SECONDS, runCatalogLocal);
      if (lockRes.locked) {
        return lockRes.value;
      }
      if (lockRes.unavailable) {
        unavailableRetries++;
        if (unavailableRetries >= 3 || Date.now() >= deadline) {
          const err = new Error("Catalog storage temporarily busy, please retry.");
          err.status = 503;
          err.code = "STORAGE_BUSY";
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 150 * unavailableRetries));
        continue;
      }
      if (Date.now() >= deadline) {
        const err = new Error("Catalog storage temporarily busy, please retry.");
        err.status = 503;
        err.code = "STORAGE_BUSY";
        throw err;
      }
      attempt++;
      const delayMs = Math.min(200, 40 + attempt * 15 + crypto.randomInt(0, 30));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  };

  const next = catalogWriteChain.then(run, run);
  catalogWriteChain = next.catch(() => {});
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

const localJsonCache = new Map();
export const CATEGORIES_CACHE_KEY = "birrdrop:cache:categories:v1";
export const PRODUCTS_CACHE_KEY_PREFIX = "birrdrop:cache:products:v1:";
const KNOWN_PRODUCT_CACHE_KEYS = [
  `${PRODUCTS_CACHE_KEY_PREFIX}all`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:game-topups`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:gift-cards`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:ai-tools`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:streaming-music`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:design-video`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:social`,
  `${PRODUCTS_CACHE_KEY_PREFIX}cat:vpn-software`
];

/**
 * Invalidate cached public catalog summaries & product lists across memory and Upstash Redis.
 * Also scans `birrdrop:cache:*` so dynamic category cache keys are cleared immediately.
 */
export async function invalidateCatalogCaches() {
  const keys = new Set([CATEGORIES_CACHE_KEY, ...KNOWN_PRODUCT_CACHE_KEYS]);
  localJsonCache.clear();
  memCacheCatalog = null;
  memCacheCatalogExpiresAt = 0;
  memCacheDb = null;
  memCacheExpiresAt = 0;

  const upstash = getUpstashConfig();
  if (!upstash) return;

  try {
    let cursor = "0";
    for (let page = 0; page < 10; page++) {
      const scanRes = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SCAN", cursor, "MATCH", "birrdrop:cache:*", "COUNT", "200"])
      });
      if (!scanRes.ok) break;
      const scanJson = await scanRes.json().catch(() => ({}));
      const pair = Array.isArray(scanJson?.result) ? scanJson.result : null;
      if (!pair) break;
      cursor = String(pair[0] ?? "0");
      const found = Array.isArray(pair[1]) ? pair[1] : [];
      for (const k of found) keys.add(String(k));
      if (cursor === "0") break;
    }

    await fetch(upstash.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["DEL", ...Array.from(keys)])
    });
  } catch {
    // Non-fatal
  }
}

/**
 * Read a JSON payload from Upstash Redis (with in-process TTL Map fallback).
 */
export async function getRedisJsonCache(key) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return null;

  const localHit = localJsonCache.get(cleanKey);
  if (localHit && localHit.expiresAt > Date.now()) {
    return localHit.value;
  }
  if (localHit) {
    localJsonCache.delete(cleanKey);
  }

  const upstash = getUpstashConfig();
  if (!upstash) return null;

  try {
    const res = await fetch(upstash.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["GET", cleanKey])
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.error || json?.result == null) return null;
    const parsed = typeof json.result === "string" ? JSON.parse(json.result) : json.result;
    if (parsed && typeof parsed === "object") {
      localJsonCache.set(cleanKey, { value: parsed, expiresAt: Date.now() + 60_000 });
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Write a JSON payload to Upstash Redis with an EX TTL (default 15 minutes),
 * plus an in-process cache entry for warm serverless invocations.
 */
export async function setRedisJsonCache(key, value, ttlSeconds = 900) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey || value === undefined) return false;
  const ttl = Math.max(30, Math.min(3600, Math.floor(Number(ttlSeconds) || 900)));

  localJsonCache.set(cleanKey, { value, expiresAt: Date.now() + Math.min(ttl * 1000, 120_000) });

  const upstash = getUpstashConfig();
  if (!upstash) return true;

  try {
    const res = await fetch(upstash.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["SET", cleanKey, JSON.stringify(value), "EX", String(ttl)])
    });
    const json = await res.json().catch(() => ({}));
    return Boolean(res.ok && !json?.error);
  } catch {
    return false;
  }
}

const localDedupKeys = new Map();
const localStrictIdempKeys = new Map();
const localRateLimits = new Map();

/**
 * Increment a fixed-window rate-limit counter in Upstash Redis (`INCR` + `EXPIRE` on first hit),
 * with a bounded in-memory fallback when Upstash is unconfigured or transiently unreachable.
 */
export async function incrementRateLimitCounter(key, windowSeconds = 60, { readOnly = false } = {}) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { count: 0, unavailable: false };
  const ttl = Math.max(10, Math.floor(Number(windowSeconds) || 60));

  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3000);
    try {
      const body = readOnly
        ? JSON.stringify(["GET", cleanKey])
        : JSON.stringify([
            ["INCR", cleanKey],
            ["EXPIRE", cleanKey, String(ttl), "NX"]
          ]);
      const endpoint = readOnly ? upstash.url : `${upstash.url}/pipeline`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body,
        signal: ac.signal
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json) {
        if (readOnly) {
          return { count: Math.max(0, Number(json?.result || 0) || 0), unavailable: false };
        }
        if (Array.isArray(json) && !json[0]?.error) {
          return { count: Math.max(0, Number(json[0]?.result || 0) || 0), unavailable: false };
        }
      }
    } catch {
      // Fall through to bounded in-memory fallback
    } finally {
      clearTimeout(timer);
    }
  }

  const now = Date.now();
  const existing = localRateLimits.get(cleanKey);
  if (readOnly) {
    if (!existing || existing.expiresAt <= now) return { count: 0, unavailable: Boolean(upstash) };
    return { count: existing.count, unavailable: Boolean(upstash) };
  }
  let nextCount = 1;
  if (existing && existing.expiresAt > now) {
    nextCount = existing.count + 1;
    existing.count = nextCount;
  } else {
    localRateLimits.set(cleanKey, { count: 1, expiresAt: now + ttl * 1000 });
    if (localRateLimits.size > 2000) {
      for (const [k, v] of localRateLimits.entries()) {
        if (v.expiresAt <= now) localRateLimits.delete(k);
      }
    }
  }
  return { count: nextCount, unavailable: Boolean(upstash) };
}

/**
 * Atomically claim a deduplication key in Upstash Redis (`SET key 1 NX EX ttlSeconds`).
 * Returns `true` if this caller claimed it first, `false` if already seen within TTL.
 */
export async function claimRedisDedupKey(key, ttlSeconds = 86_400) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return true;
  const ttl = Math.max(60, Math.floor(Number(ttlSeconds) || 86_400));

  const upstash = getUpstashConfig();
  if (upstash) {
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", cleanKey, "1", "NX", "EX", String(ttl)])
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json?.error) {
        return json?.result === "OK";
      }
    } catch {
      // Fall back to in-process dedup
    }
  }

  const now = Date.now();
  const exp = localDedupKeys.get(cleanKey);
  if (exp && exp > now) return false;
  localDedupKeys.set(cleanKey, now + ttl * 1000);
  if (localDedupKeys.size > 2000) {
    for (const [k, v] of localDedupKeys.entries()) {
      if (v <= now) localDedupKeys.delete(k);
    }
  }
  return true;
}

/**
 * Fail-closed atomic idempotency claim in Upstash Redis (`SET key token NX EX ttlSeconds`).
 * Unlike `claimRedisDedupKey`, this NEVER falls back to local in-memory state when Upstash is
 * configured — if Redis is unreachable or errors, it returns `{ claimed: false, unavailable: true }`
 * so financial / supplier dispatch code refuses to send a potentially duplicate request.
 */
export async function claimRedisIdempotencyKey(key, token, ttlSeconds = 604_800) {
  const cleanKey = String(key || "").trim();
  const cleanToken = String(token || "").trim();
  if (!cleanKey || !cleanToken) {
    throw new Error("claimRedisIdempotencyKey requires non-empty key and token.");
  }
  const ttl = Math.max(60, Math.floor(Number(ttlSeconds) || 604_800));
  const upstash = getUpstashConfig();

  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", cleanKey, cleanToken, "NX", "EX", String(ttl)]),
        signal: ac.signal
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.error) {
        console.error("[db] Strict idempotency claim HTTP error:", {
          key: cleanKey,
          status: res.status,
          error: json?.error || null
        });
        return { claimed: false, unavailable: true, duplicate: false };
      }
      if (json?.result === "OK") {
        return { claimed: true, unavailable: false, duplicate: false };
      }
      return { claimed: false, unavailable: false, duplicate: true };
    } catch (err) {
      console.error("[db] Strict idempotency claim error:", err?.message || err);
      return { claimed: false, unavailable: true, duplicate: false };
    } finally {
      clearTimeout(timer);
    }
  }

  // Deterministic in-process fallback ONLY when Upstash is not configured (local dev & unit tests)
  const now = Date.now();
  const existing = localStrictIdempKeys.get(cleanKey);
  if (existing && existing.expiresAt > now) {
    return { claimed: false, unavailable: false, duplicate: true };
  }
  localStrictIdempKeys.set(cleanKey, { token: cleanToken, expiresAt: now + ttl * 1000 });
  if (localStrictIdempKeys.size > 4000) {
    for (const [k, v] of localStrictIdempKeys.entries()) {
      if (v.expiresAt <= now) localStrictIdempKeys.delete(k);
    }
  }
  return { claimed: true, unavailable: false, duplicate: false };
}

/**
 * Atomically release a strict idempotency claim ONLY if its stored value matches `token`.
 * Only call this when a dispatch was aborted BEFORE reaching the supplier OR after an
 * explicit deterministic pre-creation rejection (e.g. HTTP 400/422 with zero supplier order created).
 */
export async function releaseRedisIdempotencyKey(key, token) {
  const cleanKey = String(key || "").trim();
  const cleanToken = String(token || "").trim();
  if (!cleanKey || !cleanToken) return false;

  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify([
          "EVAL",
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          "1",
          cleanKey,
          cleanToken
        ]),
        signal: ac.signal
      });
      const json = await res.json().catch(() => ({}));
      return Boolean(res.ok && !json?.error && Number(json?.result) === 1);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  const current = localStrictIdempKeys.get(cleanKey);
  if (current && current.token === cleanToken) {
    localStrictIdempKeys.delete(cleanKey);
    return true;
  }
  return false;
}

export function resetLocalIdempotencyKeysForTests() {
  localStrictIdempKeys.clear();
  localDurableKvJson.clear();
}

const localDurableKvJson = new Map();

/**
 * Persist a durable JSON receipt in Upstash Redis (POST JSON body) with a long TTL (up to 7 days),
 * used for supplier dispatch audit receipts (`birrdrop:dispatch:result:<orderId>`) and checkout
 * idempotency receipts (`birrdrop:checkout:<tgId>:<key>`).
 */
export async function setRedisDurableJson(key, value, ttlSeconds = 604_800) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey || value === undefined) return false;
  const ttl = Math.max(60, Math.min(30 * 86_400, Math.floor(Number(ttlSeconds) || 604_800)));

  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", cleanKey, JSON.stringify(value), "EX", String(ttl)]),
        signal: ac.signal
      });
      const json = await res.json().catch(() => ({}));
      return Boolean(res.ok && !json?.error && json?.result === "OK");
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  localDurableKvJson.set(cleanKey, {
    value: structuredClone(value),
    expiresAt: Date.now() + ttl * 1000
  });
  if (localDurableKvJson.size > 4000) {
    const now = Date.now();
    for (const [k, v] of localDurableKvJson.entries()) {
      if (v.expiresAt <= now) localDurableKvJson.delete(k);
    }
  }
  return true;
}

export async function getRedisDurableJson(key) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return null;

  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["GET", cleanKey]),
        signal: ac.signal
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.error || json?.result == null) return null;
      return typeof json.result === "string" ? JSON.parse(json.result) : json.result;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const entry = localDurableKvJson.get(cleanKey);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    localDurableKvJson.delete(cleanKey);
    return null;
  }
  return structuredClone(entry.value);
}

/**
 * Delete a cached key from both in-process memory and Upstash Redis (best-effort).
 */
export async function deleteRedisCacheKey(key) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return;
  localJsonCache.delete(cleanKey);

  const upstash = getUpstashConfig();
  if (!upstash) return;

  try {
    await fetch(upstash.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["DEL", cleanKey])
    });
  } catch {
    // Non-fatal
  }
}

const localAdminKv = new Map();

/**
 * Strict key-value helpers for admin TOTP replay protection & HttpOnly session revocation.
 * When Upstash Redis is configured, errors return `{ ok: false, unavailable: true }` so callers
 * can fail closed on Redis outages. Local dev / tests without Upstash use an in-process Map.
 */
export async function getAdminRedisValue(key) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { ok: true, value: null, unavailable: false };
  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["GET", cleanKey]),
        signal: ac.signal
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.error) {
        return { ok: false, value: null, unavailable: true };
      }
      return { ok: true, value: json.result == null ? null : String(json.result), unavailable: false };
    } catch {
      return { ok: false, value: null, unavailable: true };
    } finally {
      clearTimeout(timer);
    }
  }
  const entry = localAdminKv.get(cleanKey);
  if (!entry) return { ok: true, value: null, unavailable: false };
  if (entry.expiresAt && entry.expiresAt <= Date.now()) {
    localAdminKv.delete(cleanKey);
    return { ok: true, value: null, unavailable: false };
  }
  return { ok: true, value: entry.value, unavailable: false };
}

export async function setAdminRedisValue(key, value, ttlSeconds = 0) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { ok: false, unavailable: false };
  const strVal = String(value ?? "");
  const ttl = Math.floor(Number(ttlSeconds) || 0);
  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3500);
    try {
      const cmd = ttl > 0 ? ["SET", cleanKey, strVal, "EX", String(ttl)] : ["SET", cleanKey, strVal];
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(cmd),
        signal: ac.signal
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.error || json.result !== "OK") {
        return { ok: false, unavailable: true };
      }
      return { ok: true, unavailable: false };
    } catch {
      return { ok: false, unavailable: true };
    } finally {
      clearTimeout(timer);
    }
  }
  localAdminKv.set(cleanKey, {
    value: strVal,
    expiresAt: ttl > 0 ? Date.now() + ttl * 1000 : 0
  });
  return { ok: true, unavailable: false };
}

export async function deleteAdminRedisValue(key) {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { ok: true, unavailable: false };
  localAdminKv.delete(cleanKey);
  const upstash = getUpstashConfig();
  if (upstash) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["DEL", cleanKey]),
        signal: ac.signal
      });
      if (!res.ok) return { ok: false, unavailable: true };
      return { ok: true, unavailable: false };
    } catch {
      return { ok: false, unavailable: true };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: true, unavailable: false };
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
    const ac = new AbortController();
    const lockTimer = setTimeout(() => ac.abort(), 4500);
    try {
      const res = await fetch(upstash.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", key, token, "NX", "EX", String(ttlSeconds)]),
        signal: ac.signal
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.error) {
        console.error("[db] Redis lock HTTP error:", {
          key,
          status: res.status,
          error: json?.error || null
        });
        return { locked: false, unavailable: true };
      }
      acquired = json?.result === "OK";
    } catch (err) {
      console.error("[db] Redis lock acquisition error:", err?.message || err);
      return { locked: false, unavailable: true };
    } finally {
      clearTimeout(lockTimer);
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
 * Persist an uploaded receipt screenshot outside the main DB JSON key so large
 * images never bloat Upstash Redis's main DB key, while staying durable across
 * serverless invocations.
 * Priority: Upstash Redis dedicated key -> inline fallback (local dev).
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
      // Fall through to inline fallback
    }
  }

  // 2. Inline fallback (local dev / no external store)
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
