import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { get, put } from "@vercel/blob";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let BUNDLED_CATALOG_SEED = null;
try {
  const loaded = require("./catalogSeed.json");
  if (Array.isArray(loaded) && loaded.length > 0) {
    BUNDLED_CATALOG_SEED = loaded;
  }
} catch {
  BUNDLED_CATALOG_SEED = null;
}
// Local development persists to server/db.json; Vercel persists to Upstash Redis / Vercel Blob
// with an automatic in-memory TTL cache and /tmp fallback if Blob quota is suspended.
const DB_PATH = process.env.VERCEL
  ? path.join(os.tmpdir(), "birrdrop-db.json")
  : path.join(__dirname, "db.json");
const BLOB_KEY = "db/birrdrop-db.json";
const REDIS_KEY = "birrdrop:db:v1";

const getUpstashConfig = () => {
  const url = String(
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || ""
  )
    .trim()
    .replace(/\/+$/, "");
  const token = String(
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || ""
  ).trim();
  return url && token ? { url, token } : null;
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
      blobSuspended: false,
      warning: null
    };
  }
  if (hasBlobToken()) {
    const suspended = Date.now() < blobSuspendedUntil;
    return {
      mode: suspended ? "tmp-fallback" : "vercel-blob",
      persistent: !suspended,
      blobSuspended: suspended,
      warning: suspended
        ? `Vercel Blob storage is currently suspended (${blobSuspendedReason || "403 Forbidden / Hobby quota exceeded"}). Running on temporary instance storage — connect free Upstash Redis in Vercel Marketplace or upgrade Blob for permanent cross-device persistence.`
        : null
    };
  }
  return {
    mode: process.env.VERCEL ? "tmp-fallback" : "local-json",
    persistent: !process.env.VERCEL,
    blobSuspended: false,
    warning: process.env.VERCEL
      ? "No remote database configured. Connect Upstash Redis in Vercel Marketplace for permanent storage."
      : null
  };
}

const DEFAULT_STOCK_BY_ID = {
  "pubg-uc": 25,
  "ff-diamonds": 18,
  "xbox-gpu": 12,
  "steam-10": 15,
  "canva-pro": 20,
  "chatgpt-plus": 10,
  "netflix-4k": 14,
  "gemini-pro-3m": 20
};

const GEMINI_PRO_PRODUCT = {
  id: "gemini-pro-3m",
  name: "Gemini Pro 3 Months",
  category: "Subscriptions",
  region: "Global",
  badge: "AI Pro",
  deliveryType: "Automated Activation",
  productType: "gemini-3m",
  requiresId: true,
  inputType: "gemini_account",
  inputLabel: "Google Account",
  inputPlaceholder: "you@gmail.com",
  stock: 20,
  accent: "#ff3b30",
  voucherPrefix: null,
  description:
    "3 Months of Google AI Pro (Gemini Advanced + 2TB Google One) activated directly on your Google account.",
  packages: [
    { id: "gemini-3m-plan", label: "Gemini Pro (3 Months)", priceEtb: 850, tag: "Best Value" }
  ]
};

const SEED_DATA = {
  users: [],
  orders: [],
  deposits: [],
  reseller_cdks: [],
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
  migrations: { geminiPrice850: true, prostoreRemoved: true, cheaptoolsSeededV1: true },
  products: BUNDLED_CATALOG_SEED || [
    {
      id: "pubg-uc",
      name: "PUBG Mobile UC",
      category: "Game Currencies",
      region: "Global",
      badge: "Popular",
      deliveryType: "UID Top-Up",
      requiresId: true,
      inputType: "uid",
      inputLabel: "Player ID (UID)",
      inputPlaceholder: "e.g. 5123456789",
      stock: 25,
      accent: "#f59e0b",
      voucherPrefix: null,
      description: "Direct UC top-up to your PUBG Mobile Global account via Player ID.",
      packages: [
        { id: "pubg-60", label: "60 UC", priceEtb: 220, tag: "Starter" },
        { id: "pubg-325", label: "325 UC", priceEtb: 1000, tag: "Best Value" },
        { id: "pubg-660", label: "660 UC", priceEtb: 1950, tag: "Royale Pass" }
      ]
    },
    {
      id: "ff-diamonds",
      name: "Free Fire Diamonds",
      category: "Game Currencies",
      region: "MENA",
      badge: "Fast",
      deliveryType: "UID Top-Up",
      requiresId: true,
      inputType: "uid",
      inputLabel: "Player ID (UID)",
      inputPlaceholder: "e.g. 2481920341",
      stock: 18,
      accent: "#ef4444",
      voucherPrefix: null,
      description: "Fast Free Fire Diamonds credited directly to your Player UID.",
      packages: [
        { id: "ff-100", label: "100 Diamonds", priceEtb: 190, tag: "Starter" },
        { id: "ff-310", label: "310 Diamonds", priceEtb: 550, tag: "Popular" }
      ]
    },
    {
      id: "xbox-gpu",
      name: "Xbox Game Pass Ultimate",
      category: "Game Passes",
      region: "Global",
      badge: "Instant",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      inputLabel: null,
      inputPlaceholder: null,
      stock: 12,
      accent: "#10b981",
      voucherPrefix: "XBOX",
      description: "1-Month Global digital redeem code delivered instantly in your Orders tab.",
      packages: [
        { id: "xbox-1m", label: "Xbox Game Pass Ultimate 1 Month", priceEtb: 1850, tag: "Global Key" }
      ]
    },
    {
      id: "steam-10",
      name: "Steam Wallet Global",
      category: "Game Passes",
      region: "Global",
      badge: "Instant",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      inputLabel: null,
      inputPlaceholder: null,
      stock: 15,
      accent: "#6366f1",
      voucherPrefix: "STM",
      description: "Steam Global Wallet digital gift code with instant order delivery.",
      packages: [
        { id: "steam-10-usd", label: "Steam $10 Global Wallet", priceEtb: 2100, tag: "Global Key" }
      ]
    },
    {
      id: "canva-pro",
      name: "Canva Pro",
      category: "Subscriptions",
      region: "Global",
      badge: "Team Invite",
      deliveryType: "Account Invite",
      requiresId: true,
      inputType: "email",
      inputLabel: "Account Email",
      inputPlaceholder: "you@example.com",
      stock: 20,
      accent: "#06b6d4",
      voucherPrefix: null,
      description: "Canva Pro invitation sent straight to your personal Canva email.",
      packages: [
        { id: "canva-1m", label: "Canva Pro 1 Month", priceEtb: 450, tag: "Pro Access" }
      ]
    },
    {
      id: "chatgpt-plus",
      name: "ChatGPT Plus",
      category: "Subscriptions",
      region: "Global",
      badge: "AI Pro",
      deliveryType: "Account Activation",
      requiresId: true,
      inputType: "email",
      inputLabel: "Account Email",
      inputPlaceholder: "you@example.com",
      stock: 10,
      accent: "#14b8a6",
      voucherPrefix: null,
      description: "ChatGPT Plus shared or private workspace activation via email.",
      packages: [
        { id: "gpt-1m", label: "ChatGPT Plus Shared/Private (1 Month)", priceEtb: 1200, tag: "Monthly" }
      ]
    },
    {
      id: "netflix-4k",
      name: "Netflix 4K",
      category: "Subscriptions",
      region: "Global",
      badge: "UHD",
      deliveryType: "Account Activation",
      requiresId: true,
      inputType: "email",
      inputLabel: "Account Email",
      inputPlaceholder: "you@example.com",
      stock: 14,
      accent: "#e11d48",
      voucherPrefix: null,
      description: "Private PIN-locked 4K UHD profile credentials sent to your email.",
      packages: [
        { id: "nf-1m", label: "Netflix 4K 1 Profile (1 Month)", priceEtb: 650, tag: "4K HDR" }
      ]
    },
    GEMINI_PRO_PRODUCT
  ]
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
  if (!db.migrations || typeof db.migrations !== "object") {
    db.migrations = {};
    migrated = true;
  }
  if (!Array.isArray(db.products)) {
    db.products = structuredClone(SEED_DATA.products);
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

  if (!db.products.some((p) => p.id === "gemini-pro-3m")) {
    db.products.push(structuredClone(GEMINI_PRO_PRODUCT));
    migrated = true;
  }
  if (!db.migrations.geminiPrice850) {
    const geminiProd = db.products.find((p) => p.id === "gemini-pro-3m");
    const plan = geminiProd?.packages?.find((pkg) => pkg.id === "gemini-3m-plan");
    if (plan && plan.priceEtb === 1450) {
      plan.priceEtb = 850;
    }
    db.migrations.geminiPrice850 = true;
    migrated = true;
  }
  if (!db.migrations.cheaptoolsSeededV1 && Array.isArray(BUNDLED_CATALOG_SEED)) {
    const existingIds = new Set(db.products.map((p) => p.id));
    const existingVariants = new Set(
      db.products
        .map((p) => Number(p.cheaptoolsVariantId))
        .filter((n) => Number.isFinite(n) && n > 0)
    );
    for (const item of BUNDLED_CATALOG_SEED) {
      if (item.fulfillmentType !== "auto_cheaptools") continue;
      const vid = Number(item.cheaptoolsVariantId);
      if (existingIds.has(item.id) || (Number.isFinite(vid) && existingVariants.has(vid))) {
        continue;
      }
      db.products.push(structuredClone(item));
      existingIds.add(item.id);
      if (Number.isFinite(vid) && vid > 0) existingVariants.add(vid);
    }
    db.migrations.cheaptoolsSeededV1 = true;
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
  const res = await fetch(`${upstash.url}/get/${encodeURIComponent(REDIS_KEY)}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${upstash.token}` }
  });
  if (!res.ok) {
    throw new Error(`Upstash Redis GET failed: HTTP ${res.status}`);
  }
  const json = await res.json();
  if (!json || json.result == null) return null;
  return typeof json.result === "string" ? JSON.parse(json.result) : json.result;
}

async function writeUpstashDb(upstash, db) {
  const payload = JSON.stringify(db);
  const res = await fetch(`${upstash.url}/set/${encodeURIComponent(REDIS_KEY)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${upstash.token}`,
      "Content-Type": "text/plain"
    },
    body: payload
  });
  if (!res.ok) {
    throw new Error(`Upstash Redis SET failed: HTTP ${res.status}`);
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
 * Serialize database read-modify-write mutations within the current server instance.
 */
export function mutateDb(mutator) {
  const run = async () => {
    const db = await loadDb({ bypassCache: true });
    const out = await mutator(db);
    if (out?.save !== false) {
      await saveDb(db);
    }
    return out;
  };
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}
