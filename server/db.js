import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { get, put } from "@vercel/blob";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Local development persists to server/db.json; Vercel persists to private Vercel Blob when configured.
const DB_PATH = process.env.VERCEL
  ? path.join(os.tmpdir(), "birrdrop-db.json")
  : path.join(__dirname, "db.json");
const BLOB_KEY = "db/birrdrop-db.json";
const hasBlobToken = () => Boolean((process.env.BLOB_READ_WRITE_TOKEN || "").trim());

let writeChain = Promise.resolve();

const DEFAULT_STOCK_BY_ID = {
  "pubg-uc": 25,
  "ff-diamonds": 18,
  "xbox-gpu": 12,
  "psn-10": 8,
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
  description: "3 Months of Google AI Pro (Gemini Advanced + 2TB Google One) activated directly on your Google account.",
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
  migrations: { geminiPrice850: true },
  products: [
    {
      id: "pubg-uc",
      name: "PUBG Mobile UC",
      category: "Game Currencies",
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
      badge: "Instant",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      inputLabel: null,
      inputPlaceholder: null,
      stock: 12,
      accent: "#10b981",
      voucherPrefix: "XBOX",
      description: "1-Month digital redeem code delivered instantly in your Orders tab.",
      packages: [
        { id: "xbox-1m", label: "Xbox Game Pass Ultimate 1 Month", priceEtb: 1850, tag: "Global Key" }
      ]
    },
    {
      id: "psn-10",
      name: "PSN Gift Card",
      category: "Game Passes",
      badge: "Instant",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      inputLabel: null,
      inputPlaceholder: null,
      stock: 8,
      accent: "#3b82f6",
      voucherPrefix: "PSN",
      description: "US Region PlayStation Store $10 digital code delivered immediately.",
      packages: [
        { id: "psn-10-usd", label: "PSN $10 Gift Card", priceEtb: 2100, tag: "US Store" }
      ]
    },
    {
      id: "steam-10",
      name: "Steam Wallet",
      category: "Game Passes",
      badge: "Instant",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      inputLabel: null,
      inputPlaceholder: null,
      stock: 15,
      accent: "#6366f1",
      voucherPrefix: "STM",
      description: "Steam $10 Wallet digital gift code with instant order delivery.",
      packages: [
        { id: "steam-10-usd", label: "Steam $10 Wallet", priceEtb: 2100, tag: "USD Key" }
      ]
    },
    {
      id: "canva-pro",
      name: "Canva Pro",
      category: "Subscriptions",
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
    if (!Number.isFinite(Number(db.fazercardsConfig.exchangeRateEtb)) || Number(db.fazercardsConfig.exchangeRateEtb) <= 0) {
      db.fazercardsConfig.exchangeRateEtb = 200;
      migrated = true;
    }
    if (!Number.isFinite(Number(db.fazercardsConfig.profitMarginPct)) || Number(db.fazercardsConfig.profitMarginPct) < 0) {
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
  for (const p of db.products) {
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

/**
 * Load JSON database from Vercel Blob (when configured) or local disk, seeding on first run.
 */
export async function loadDb() {
  if (hasBlobToken()) {
    try {
      const result = await get(BLOB_KEY, { access: "private", useCache: false });
      if (result && result.statusCode === 200 && result.stream) {
        const raw = await new Response(result.stream).text();
        const db = JSON.parse(raw);
        if (normalizeDb(db)) {
          await saveDb(db);
        }
        return db;
      }
    } catch (err) {
      if (err?.name !== "BlobNotFoundError" && err?.statusCode !== 404) {
        throw err;
      }
    }
    const seeded = structuredClone(SEED_DATA);
    await saveDb(seeded);
    return seeded;
  }

  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(SEED_DATA, null, 2), "utf-8");
    return structuredClone(SEED_DATA);
  }
  const raw = fs.readFileSync(DB_PATH, "utf-8");
  const db = JSON.parse(raw);
  if (normalizeDb(db)) {
    await saveDb(db);
  }
  return db;
}

/**
 * Persist JSON database to Vercel Blob (when configured) or atomically to local disk.
 */
export async function saveDb(db) {
  const payload = JSON.stringify(db, null, 2);
  if (hasBlobToken()) {
    await put(BLOB_KEY, payload, {
      access: "private",
      contentType: "application/json",
      addRandomSuffix: false,
      allowOverwrite: true
    });
    return;
  }

  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, payload, "utf-8");
  fs.renameSync(tmpPath, DB_PATH);
}

/**
 * Serialize database read-modify-write mutations within the current server instance.
 */
export function mutateDb(mutator) {
  const run = async () => {
    const db = await loadDb();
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
