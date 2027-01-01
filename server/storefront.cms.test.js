import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.BIRRDROP_DISABLE_LISTEN = "1";
process.env.ADMIN_TOKEN = "test-admin-token-storefront-cms";
process.env.UPSTASH_REDIS_REST_URL = "https://mock-upstash-cms.local";
process.env.UPSTASH_REDIS_REST_TOKEN = "mock-cms-token";
delete process.env.ALLOW_EMPTY_DB_SEED;

const {
  CATEGORIES_CACHE_KEY,
  CATALOG_REDIS_KEY,
  PRODUCTS_CACHE_KEY_PREFIX,
  REDIS_BACKUP_KEY,
  REDIS_VERSION_KEY,
  invalidateDbCache
} = await import("./db.js");
const {
  STOREFRONT_CATEGORY_DEFS,
  migrateStorefrontCategoriesAndProducts
} = await import("./storefrontCategories.js");
const { default: app } = await import("./index.js");

function makeJsonResponse(body, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
    async json() {
      return JSON.parse(text);
    }
  };
}

function makeLiveSampleProducts() {
  const makeProd = (id, name, category, deliveryType, priceEtb = 500, ft = "auto_cheaptools") => ({
    id,
    name,
    category,
    fulfillmentType: ft,
    deliveryType,
    region: "Global",
    stock: 20,
    availableStock: 20,
    inStock: true,
    supplierInStock: true,
    visible: true,
    packages: [{ id: `${id}-p1`, label: name, priceEtb, stock: 20, active: true }]
  });

  return [
    makeProd("be-topups-pubg-mobile-auto", "PUBG Mobile (Auto)", "Game Currencies", "UID Top-Up", 250, "auto_bulkepin"),
    makeProd("be-topups-free-fire-mena", "Free Fire (MENA)", "Game Currencies", "UID Top-Up", 220, "auto_bulkepin"),
    makeProd("be-topups-mobile-legends-global", "Mobile Legends (Global)", "Game Currencies", "UID Top-Up", 300, "auto_bulkepin"),
    makeProd("be-topups-8-ball-pool", "8 Ball Pool", "Game Currencies", "UID Top-Up", 180, "auto_bulkepin"),
    makeProd("be-topups-blood-strike-mena", "Blood Strike (Mena)", "Game Currencies", "UID Top-Up", 190, "auto_bulkepin"),
    makeProd("be-topups-delta-force", "Delta Force", "Game Currencies", "UID Top-Up", 400, "auto_bulkepin"),
    makeProd("be-topups-arena-breakout", "Arena Breakout", "Game Currencies", "UID Top-Up", 450, "auto_bulkepin"),
    makeProd("be-topups-genshin-impact-global", "Genshin Impact (Global)", "Game Currencies", "UID Top-Up", 850, "auto_bulkepin"),
    makeProd("be-topups-honkai-star-rail-global", "Honkai: Star Rail (Global)", "Game Currencies", "UID Top-Up", 850, "auto_bulkepin"),
    makeProd("be-topups-marvel-rivals", "Marvel Rivals", "Game Currencies", "UID Top-Up", 700, "auto_bulkepin"),
    makeProd("be-giftcards-steam-wallet-global", "Steam Wallet (Global)", "Gift Cards", "Instant Code", 1100, "auto_bulkepin"),
    makeProd("be-giftcards-roblox-global", "Roblox (Global)", "Gift Cards", "Instant Code", 900, "auto_bulkepin"),
    makeProd("be-giftcards-minecraft-java-bedrock-global", "Minecraft Java & Bedrock (Global)", "Gift Cards", "Instant Code", 2500, "auto_bulkepin"),
    makeProd("be-giftcards-ea-sports-fctm-26-ea-points", "EA SPORTS FC™ 26 (EA, Points)", "Gift Cards", "Instant Code", 1500, "auto_bulkepin"),
    makeProd("be-giftcards-xbox-game-pass-mena", "Xbox Game Pass (MENA)", "Gift Cards", "Instant Code", 1200, "auto_bulkepin"),
    makeProd("be-giftcards-minecraft-minecoins", "Minecraft (Minecoins)", "Gift Cards", "Instant Code", 650, "auto_bulkepin"),
    makeProd("lovable-pro-3m-nw", "Lovable Pro 3m NW", "Subscriptions", "Subscription Activation", 550),
    makeProd("gemini-pro-18m-family-slot-nw", "Gemini Pro 18M Family Slot NW", "Subscriptions", "Subscription Activation", 750),
    makeProd("gemini-plus-12m-links", "Gemini Plus 12m Links", "Subscriptions", "Instant Code", 450),
    makeProd("chatgpt-plus-1-month-full-warranty", "ChatGPT Plus 1 Month Full Warranty", "Subscriptions", "Instant Code", 950),
    makeProd("link-netflix-premium-4k-uhd-1-month", "[LINK] Netflix Premium 4K UHD 1 Month", "Subscriptions", "Instant Code", 450),
    makeProd("spotify-3-months-link", "Spotify 3 Months Link", "Subscriptions", "Instant Code", 380),
    makeProd("youtube-premium-lite-3m", "YouTube Premium Lite 3M", "Subscriptions", "Instant Code", 750),
    makeProd("amazon-prime-video-1m", "Amazon Prime Video 1M", "Subscriptions", "Instant Code", 300),
    makeProd("canva-pro-2-years", "Canva Pro 2 Years", "Subscriptions", "Instant Code", 400),
    makeProd("capcut-pro-personal-1-month-fw", "Capcut Pro Personal 1 Month (FW)", "Subscriptions", "Instant Code", 500),
    makeProd("figma-pro-education-plan-2-year", "Figma Pro Education Plan 2 year", "Subscriptions", "Instant Code", 700),
    makeProd("adobe-express-12m", "Adobe Express 12M", "Subscriptions", "Instant Code", 500),
    makeProd("linkedin-career-3-month", "Linkedin Career 3 month", "Subscriptions", "Instant Code", 900),
    makeProd("surfshark-2-month-private-account", "SurfShark 2 Month Private Account", "Subscriptions", "Instant Code", 480),
    makeProd("proton-vpn-1m-fw", "Proton Vpn 1M (FW)", "Subscriptions", "Instant Code", 520),
    makeProd("coursera-premium-12m", "Coursera Premium 12m", "Subscriptions", "Instant Code", 1400),
    makeProd("ilovepdf-premium-1yr", "iLovePdf Premium 1Yr", "Subscriptions", "Instant Code", 420)
  ];
}

test("1. Legacy 4-category migration maps all products cleanly (Lovable Pro -> AI Tools) with zero loss and stays idempotent", () => {
  const catalog = {
    products: makeLiveSampleProducts(),
    settings: {
      categories: [
        { id: "cat-games-passes", slug: "games-passes", name: "Games & Passes", sortOrder: 0, visible: true },
        { id: "cat-subscriptions", slug: "subscriptions", name: "Subscriptions", sortOrder: 1, visible: true },
        { id: "cat-game-currencies", slug: "game-currencies", name: "Game Currencies", sortOrder: 2, visible: false },
        { id: "cat-game-passes", slug: "game-passes", name: "Game Passes", sortOrder: 3, visible: false }
      ],
      storefrontFilters: [
        {
          id: "filter-popular",
          label: "Popular",
          slug: "popular",
          type: "flag",
          placement: "home_shelf",
          config: { flag: "popular", includeProductIds: ["canva-pro-2-years", "lovable-pro-3m-nw"], excludeProductIds: [] },
          sortOrder: 0,
          visible: true
        },
        {
          id: "filter-under-600",
          label: "Under 600 ETB",
          slug: "under-600-etb",
          type: "max_price",
          placement: "home_shelf",
          config: { maxPrice: 600, includeProductIds: [], excludeProductIds: [] },
          sortOrder: 1,
          visible: true
        }
      ]
    }
  };

  const didMigrate = migrateStorefrontCategoriesAndProducts(catalog);
  assert.equal(didMigrate, true);
  assert.equal(catalog.settings.storefrontCategoriesMigratedV2, true);

  // Exact 7 live storefront categories in exact order
  assert.deepEqual(
    catalog.settings.categories.map((c) => c.name),
    [
      "Game Top-Ups",
      "Gift Cards",
      "AI Tools",
      "Streaming & Music",
      "Design & Video",
      "Social",
      "VPN & Software"
    ]
  );

  // Lovable Pro moved into AI Tools (not VPN & Software)
  const lovable = catalog.products.find((p) => p.id === "lovable-pro-3m-nw");
  assert.equal(lovable.category, "AI Tools");

  // Honkai & Marvel Rivals mapped to Game Top-Ups
  assert.equal(catalog.products.find((p) => p.id === "be-topups-honkai-star-rail-global").category, "Game Top-Ups");
  assert.equal(catalog.products.find((p) => p.id === "be-topups-marvel-rivals").category, "Game Top-Ups");

  // Every product maps to one of the 7 canonical categories (zero lost/uncategorized)
  const validCatNames = new Set(STOREFRONT_CATEGORY_DEFS.map((c) => c.name));
  for (const p of catalog.products) {
    assert.ok(validCatNames.has(p.category), `Product ${p.id} mapped to unexpected category ${p.category}`);
  }

  // Idempotency: once migrated, Admin edits are NEVER overwritten
  catalog.settings.categories.reverse();
  lovable.category = "Design & Video";
  const secondPass = migrateStorefrontCategoriesAndProducts(catalog);
  assert.equal(secondPass, false);
  assert.equal(lovable.category, "Design & Video");
  assert.equal(catalog.settings.categories[0].name, "VPN & Software");
});

test("2. End-to-end Admin Category & Shelf CRUD, reordering, pinning, visibility, cache busting, and ZERO birrdrop:db:v1 writes", async () => {
  const store = new Map();
  const stateWrites = [];
  const cacheDeletes = [];

  const liveState = {
    users: [{ telegramId: "1001", walletBalance: 5000 }],
    orders: [{ id: "ORD-1", telegramId: "1001", status: "Delivered" }],
    deposits: [{ id: "DEP-1", telegramId: "1001", status: "approved", amount: 5000 }],
    reseller_cdks: [],
    redemptions: [],
    productViews: {}
  };
  const liveCatalog = {
    products: makeLiveSampleProducts(),
    settings: {
      paymentAccounts: {},
      categories: [
        { id: "cat-games-passes", slug: "games-passes", name: "Games & Passes", sortOrder: 0, visible: true },
        { id: "cat-subscriptions", slug: "subscriptions", name: "Subscriptions", sortOrder: 1, visible: true }
      ],
      storefrontFilters: [
        {
          id: "filter-popular",
          label: "Popular",
          slug: "popular",
          type: "flag",
          placement: "home_shelf",
          config: { flag: "popular", includeProductIds: ["lovable-pro-3m-nw"], excludeProductIds: [] },
          sortOrder: 0,
          visible: true
        },
        {
          id: "filter-under-600",
          label: "Under 600 ETB",
          slug: "under-600-etb",
          type: "max_price",
          placement: "home_shelf",
          config: { maxPrice: 600, includeProductIds: [], excludeProductIds: [] },
          sortOrder: 1,
          visible: true
        }
      ]
    },
    geminiConfig: {},
    fazercardsConfig: {}
  };

  store.set("birrdrop:db:v1", JSON.stringify(liveState));
  store.set(REDIS_VERSION_KEY, "5");
  store.set(CATALOG_REDIS_KEY, JSON.stringify(liveCatalog));
  // Pre-seed stale cache keys to prove mutations clear them immediately
  store.set(CATEGORIES_CACHE_KEY, JSON.stringify({ categories: [{ id: "stale" }], totalItems: 1 }));
  store.set(`${PRODUCTS_CACHE_KEY_PREFIX}all`, JSON.stringify({ products: [{ id: "stale" }] }));

  const execRedisCmd = (cmd) => {
    const op = String(cmd[0] || "").toUpperCase();
    if (op === "GET") return { result: store.has(cmd[1]) ? store.get(cmd[1]) : null };
    if (op === "MGET") return { result: cmd.slice(1).map((k) => (store.has(k) ? store.get(k) : null)) };
    if (op === "HGETALL") return { result: {} };
    if (op === "SET") {
      const key = String(cmd[1]);
      if (key === "birrdrop:db:v1" || key === REDIS_BACKUP_KEY || key === REDIS_VERSION_KEY) {
        stateWrites.push({ op, key });
      }
      const hasNx = cmd.includes("NX");
      if (hasNx && store.has(key)) return { result: null };
      store.set(key, String(cmd[2]));
      return { result: "OK" };
    }
    if (op === "DEL") {
      let deleted = 0;
      for (const k of cmd.slice(1)) {
        if (String(k).startsWith("birrdrop:cache:")) cacheDeletes.push(String(k));
        if (store.delete(String(k))) deleted++;
      }
      return { result: deleted };
    }
    if (op === "SCAN") {
      const pattern = String(cmd[3] || "*");
      const prefix = pattern.replace(/\*$/, "");
      const matched = [...store.keys()].filter((k) => k.startsWith(prefix));
      return { result: ["0", matched] };
    }
    if (op === "EVAL") {
      const keys = cmd.slice(3, 3 + Number(cmd[2] || 0)).map(String);
      if (keys.some((k) => k === "birrdrop:db:v1" || k === REDIS_BACKUP_KEY || k === REDIS_VERSION_KEY)) {
        stateWrites.push({ op, keys });
      }
      // Lock release LUA
      if (String(cmd[1]).includes("redis.call('del', KEYS[1])")) {
        const lockKey = keys[0];
        const token = String(cmd[4] || "");
        if (store.get(lockKey) === token) {
          store.delete(lockKey);
          return { result: 1 };
        }
        return { result: 0 };
      }
      return { result: [1, "6"] };
    }
    return { result: "OK" };
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const sUrl = String(url);
    if (!sUrl.startsWith("https://mock-upstash-cms.local")) {
      return origFetch(url, opts);
    }
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (sUrl.endsWith("/pipeline")) {
      return makeJsonResponse((body || []).map((cmd) => execRedisCmd(cmd)));
    }
    return makeJsonResponse(execRedisCmd(body));
  };

  invalidateDbCache();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const api = async (path, { method = "GET", body, admin = false } = {}) => {
    const res = await origFetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(admin ? { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  try {
    // A. Admin GET categories returns the 7 migrated canonical categories
    const initCats = await api("/api/admin/categories", { admin: true });
    assert.equal(initCats.status, 200);
    assert.equal(initCats.data.categories.length, 7);
    assert.equal(initCats.data.categories[0].name, "Game Top-Ups");
    assert.equal(initCats.data.categories[2].name, "AI Tools");

    // B. Create a new custom category with icon -> persists via mutateCatalog & busts cache
    const createdCat = await api("/api/admin/categories", {
      method: "POST",
      admin: true,
      body: { name: "Bundles", slug: "bundles", description: "Value combos", icon: "zap", visible: true }
    });
    assert.equal(createdCat.status, 201);
    assert.equal(createdCat.data.category.icon, "zap");
    assert.ok(cacheDeletes.includes(CATEGORIES_CACHE_KEY), "Creating category must invalidate categories cache");
    assert.ok(!store.has(CATEGORIES_CACHE_KEY), "Stale categories cache key must be deleted");
    assert.ok(!store.has(`${PRODUCTS_CACHE_KEY_PREFIX}all`), "Stale products cache key must be deleted");

    // C. Reorder categories: move AI Tools to #1 (index 0)
    const aiCat = createdCat.data.categories.find((c) => c.slug === "ai-tools");
    const others = createdCat.data.categories.filter((c) => c.id !== aiCat.id);
    const reordered = await api("/api/admin/categories/reorder", {
      method: "PUT",
      admin: true,
      body: { orderedIds: [aiCat.id, ...others.map((c) => c.id)] }
    });
    assert.equal(reordered.status, 200);
    assert.equal(reordered.data.categories[0].slug, "ai-tools");

    // Public /api/categories immediately reflects new order & accurate AI Tools count (including Lovable Pro!)
    const pubCats1 = await api("/api/categories");
    assert.equal(pubCats1.status, 200);
    assert.equal(pubCats1.data.categories[0].slug, "ai-tools");
    assert.equal(pubCats1.data.categories[0].name, "AI Tools");
    assert.ok(pubCats1.data.categories[0].productCount >= 4, "AI Tools should include Lovable Pro + Gemini + ChatGPT");
    assert.equal(pubCats1.data.storefrontFilters.length, 2, "Public /api/categories includes visible storefrontFilters");

    // D. Hide VPN & Software category -> immediately hidden on /api/categories and products hidden from /api/products
    const vpnCat = reordered.data.categories.find((c) => c.slug === "vpn-software");
    const hidVpn = await api(`/api/admin/categories/${encodeURIComponent(vpnCat.id)}`, {
      method: "PUT",
      admin: true,
      body: { visible: false }
    });
    assert.equal(hidVpn.status, 200);

    const pubProdsHidden = await api("/api/products");
    assert.equal(pubProdsHidden.status, 200);
    assert.ok(!pubProdsHidden.data.categoryRecords.some((c) => c.slug === "vpn-software"));
    assert.ok(!pubProdsHidden.data.products.some((p) => p.id === "surfshark-2-month-private-account"));
    // Lovable Pro MUST still be visible under AI Tools!
    const lovableLive = pubProdsHidden.data.products.find((p) => p.id === "lovable-pro-3m-nw");
    assert.ok(lovableLive);
    assert.equal(lovableLive.category, "AI Tools");

    // Restore VPN & Software visibility
    await api(`/api/admin/categories/${encodeURIComponent(vpnCat.id)}`, {
      method: "PUT",
      admin: true,
      body: { visible: true }
    });

    // E. Edit category title + icon -> cascades to products cleanly
    const socialCat = reordered.data.categories.find((c) => c.slug === "social");
    const renamedSocial = await api(`/api/admin/categories/${encodeURIComponent(socialCat.id)}`, {
      method: "PUT",
      admin: true,
      body: { name: "Social & Career", slug: "social", icon: "star" }
    });
    assert.equal(renamedSocial.status, 200);
    assert.equal(renamedSocial.data.renamedProducts, 1);

    const pubAfterRename = await api("/api/products");
    assert.equal(
      pubAfterRename.data.products.find((p) => p.id === "linkedin-career-3-month").category,
      "Social & Career"
    );

    // F. Delete custom category safely (with product assigned to Social & Career left intact, and deleting Bundles works)
    const deletedBundles = await api(
      `/api/admin/categories/${encodeURIComponent(createdCat.data.category.id)}`,
      { method: "DELETE", admin: true }
    );
    assert.equal(deletedBundles.status, 200);
    assert.equal(deletedBundles.data.ok, true);

    // G. Storefront Filters / Homepage Shelves CRUD:
    // 1) Toggle Under 600 ETB hidden -> disappears from public API immediately
    const hideUnder600 = await api("/api/admin/storefront-filters/filter-under-600", {
      method: "PUT",
      admin: true,
      body: { visible: false }
    });
    assert.equal(hideUnder600.status, 200);
    const pubShelfHidden = await api("/api/products");
    assert.ok(!pubShelfHidden.data.storefrontFilters.some((f) => f.id === "filter-under-600"));

    // 2) Re-show Under 600 ETB, pin Lovable Pro & Canva, reorder Under 600 ETB ABOVE Popular
    await api("/api/admin/storefront-filters/filter-under-600", {
      method: "PUT",
      admin: true,
      body: {
        visible: true,
        config: {
          maxPrice: 600,
          includeProductIds: ["lovable-pro-3m-nw", "canva-pro-2-years"],
          excludeProductIds: ["be-topups-8-ball-pool"]
        }
      }
    });
    const reorderShelves = await api("/api/admin/storefront-filters/reorder", {
      method: "PUT",
      admin: true,
      body: { orderedIds: ["filter-under-600", "filter-popular"] }
    });
    assert.equal(reorderShelves.status, 200);
    assert.equal(reorderShelves.data.storefrontFilters[0].id, "filter-under-600");

    // 3) Create & delete a manual custom shelf
    const manualShelf = await api("/api/admin/storefront-filters", {
      method: "POST",
      admin: true,
      body: {
        label: "Staff Picks",
        slug: "staff-picks",
        type: "manual",
        placement: "home_shelf",
        config: { productIds: ["lovable-pro-3m-nw", "be-topups-pubg-mobile-auto"] },
        visible: true
      }
    });
    assert.equal(manualShelf.status, 201);

    const pubShelves = await api("/api/products");
    assert.deepEqual(
      pubShelves.data.storefrontFilters.map((f) => f.slug),
      ["under-600-etb", "popular", "staff-picks"]
    );
    assert.deepEqual(
      pubShelves.data.storefrontFilters[0].config.includeProductIds,
      ["lovable-pro-3m-nw", "canva-pro-2-years"]
    );

    const delManual = await api(
      `/api/admin/storefront-filters/${encodeURIComponent(manualShelf.data.filter.id)}`,
      { method: "DELETE", admin: true }
    );
    assert.equal(delManual.status, 200);

    // CRITICAL ASSERTION: ZERO writes ever touched birrdrop:db:v1, backup, or ver!
    assert.equal(
      stateWrites.length,
      0,
      `Storefront edits must NEVER touch birrdrop:db:v1, got: ${JSON.stringify(stateWrites)}`
    );
    assert.equal(store.get(REDIS_VERSION_KEY), "5");
  } finally {
    globalThis.fetch = origFetch;
    invalidateDbCache();
    await new Promise((resolve) => server.close(resolve));
  }
});
