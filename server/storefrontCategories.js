// Canonical server-side storefront category definitions, legacy migration,
// and product-to-category resolver. Uses saved `birrdrop:catalog` categories
// (`settings.categories`) and each product's explicit `product.category` as the
// single source of truth, with deterministic fallback only for legacy/unmigrated records.

export const STOREFRONT_CATEGORY_DEFS = [
  {
    id: "cat-game-topups",
    slug: "game-topups",
    name: "Game Top-Ups",
    shortLabel: "Game Top-Ups",
    icon: "gamepad",
    description: "Direct UID top-ups and in-game currencies",
    sortOrder: 0,
    visible: true,
    featured: true
  },
  {
    id: "cat-gift-cards",
    slug: "gift-cards",
    name: "Gift Cards",
    shortLabel: "Gift Cards",
    icon: "gift",
    description: "Digital gift cards, store wallets, and game keys",
    sortOrder: 1,
    visible: true,
    featured: true
  },
  {
    id: "cat-ai-tools",
    slug: "ai-tools",
    name: "AI Tools",
    shortLabel: "AI Tools",
    icon: "sparkles",
    description: "AI assistants, coding tools, and creative models",
    sortOrder: 2,
    visible: true,
    featured: true
  },
  {
    id: "cat-streaming-music",
    slug: "streaming-music",
    name: "Streaming & Music",
    shortLabel: "Streaming",
    icon: "tv",
    description: "Movies, series, video, and music subscriptions",
    sortOrder: 3,
    visible: true,
    featured: true
  },
  {
    id: "cat-design-video",
    slug: "design-video",
    name: "Design & Video",
    shortLabel: "Design & Video",
    icon: "palette",
    description: "Design suites, video editors, and creative apps",
    sortOrder: 4,
    visible: true,
    featured: false
  },
  {
    id: "cat-social",
    slug: "social",
    name: "Social",
    shortLabel: "Social",
    icon: "users",
    description: "Social, messaging, and career memberships",
    sortOrder: 5,
    visible: true,
    featured: false
  },
  {
    id: "cat-vpn-software",
    slug: "vpn-software",
    name: "VPN & Software",
    shortLabel: "VPN & Software",
    icon: "shield",
    description: "VPNs, productivity software, and learning platforms",
    sortOrder: 6,
    visible: true,
    featured: false
  }
];

export const LEGACY_CATEGORY_SLUGS = new Set([
  "games-passes",
  "subscriptions",
  "game-currencies",
  "game-passes"
]);

export const LEGACY_CATEGORY_NAMES_LOWER = new Set([
  "games & passes",
  "subscriptions",
  "game currencies",
  "game passes"
]);

const DEFAULT_CATEGORY_BY_SLUG = new Map(
  STOREFRONT_CATEGORY_DEFS.map((def) => [def.slug, def])
);

const HIDDEN_GROUP_KEYS = new Set([
  "pubg-mobile-gift-card",
  "free-fire-gift-card",
  "mobile-legends-gift-card"
]);

function slugifyStr(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function isCodeLikeGame(product) {
  const name = String(product?.name || "");
  const delivery = String(product?.deliveryType || "").toLowerCase();
  const fcKind = String(product?.fazercardsKind || "").toLowerCase();
  if (fcKind === "gift_card") return true;
  if (/\b(gift\s*code|voucher|gift\s*card)\b/i.test(name)) return true;
  if (delivery.includes("code") && !delivery.includes("uid") && !delivery.includes("top-up")) {
    return true;
  }
  return false;
}

export function classifyStorefrontProduct(product = {}) {
  const id = String(product?.id || "").toLowerCase();
  const name = String(product?.name || "");
  const isGiftCode = isCodeLikeGame(product);

  // 1. Game Top-Ups vs Gift Cards
  if (/\bnew\s*state\b/i.test(name) || id.includes("new-state")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "new-state-gift-card" }
      : { categoryId: "game-topups", groupKey: "pubg-new-state-topup" };
  }
  if (/\bpubg\b/i.test(name) || id.startsWith("pubg")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "pubg-mobile-gift-card" }
      : { categoryId: "game-topups", groupKey: "pubg-mobile-topup" };
  }
  if (/\bfree\s*fire\b/i.test(name) || id.includes("free-fire") || id === "ff-diamonds") {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "free-fire-gift-card" }
      : { categoryId: "game-topups", groupKey: "free-fire-topup" };
  }
  if (/\bmobile\s*legends\b|\bmlbb\b/i.test(name) || id.includes("mobile-legends")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "mobile-legends-gift-card" }
      : { categoryId: "game-topups", groupKey: "mobile-legends-topup" };
  }
  if (/\bblood\s*strike\b/i.test(name) || id.includes("blood-strike")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "blood-strike-gift-card" }
      : { categoryId: "game-topups", groupKey: "blood-strike-topup" };
  }
  if (/\bgenshin\b/i.test(name) || id.includes("genshin")) {
    return { categoryId: "game-topups", groupKey: "genshin-impact-topup" };
  }
  if (/\bhonkai\b/i.test(name) || id.includes("honkai")) {
    return { categoryId: "game-topups", groupKey: "honkai-star-rail-topup" };
  }
  if (/\bmarvel\s*rivals\b/i.test(name) || id.includes("marvel-rivals")) {
    return { categoryId: "game-topups", groupKey: "marvel-rivals-topup" };
  }
  if (/\bwuthering\s*waves\b/i.test(name) || id.includes("wuthering-waves")) {
    return { categoryId: "game-topups", groupKey: "wuthering-waves-topup" };
  }
  if (/\bzenless\s*zone\s*zero\b/i.test(name) || id.includes("zenless")) {
    return { categoryId: "game-topups", groupKey: "zenless-zone-zero-topup" };
  }
  if (/\bfarlight\s*84\b/i.test(name) || id.includes("farlight")) {
    return { categoryId: "game-topups", groupKey: "farlight-84-topup" };
  }
  if (/\bnikke\b/i.test(name) || id.includes("nikke")) {
    return { categoryId: "game-topups", groupKey: "nikke-topup" };
  }
  if (/\bmagic\s*chess\b/i.test(name) || id.includes("magic-chess")) {
    return { categoryId: "game-topups", groupKey: "magic-chess-topup" };
  }
  if (/\b8\s*ball\s*pool\b/i.test(name) || id.includes("8-ball-pool")) {
    return { categoryId: "game-topups", groupKey: "8-ball-pool-topup" };
  }
  if (/\bclash\s*royale\b/i.test(name) || id.includes("clash-royale")) {
    return { categoryId: "game-topups", groupKey: "clash-royale-topup" };
  }
  if (/\byalla\s*ludo\b/i.test(name) || id.includes("yalla-ludo")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "yalla-ludo-gift-card" }
      : { categoryId: "game-topups", groupKey: "yalla-ludo-topup" };
  }
  if (/\bhonor\s*of\s*kings\b/i.test(name) || id.includes("honor-of-kings")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "honor-of-kings-gift-card" }
      : { categoryId: "game-topups", groupKey: "honor-of-kings-topup" };
  }
  if (/\bdelta\s*force\b/i.test(name) || id.includes("delta-force")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "delta-force-gift-card" }
      : { categoryId: "game-topups", groupKey: "delta-force-topup" };
  }
  if (/\barena\s*breakout\b/i.test(name) || id.includes("arena-breakout")) {
    const isInf = /infinite/i.test(name) || id.includes("infinite");
    return isInf
      ? { categoryId: "game-topups", groupKey: "arena-breakout-infinite-topup" }
      : { categoryId: "game-topups", groupKey: "arena-breakout-topup" };
  }
  if (/\bexit\s*lag\b/i.test(name) || id.includes("exitlag")) {
    return { categoryId: "gift-cards", groupKey: "exitlag-gift-card" };
  }
  if (/\bgear\s*up\b/i.test(name) || id.includes("gearup")) {
    return { categoryId: "gift-cards", groupKey: "gearup-booster-gift-card" };
  }
  if (/\boverwatch\b/i.test(name) || id.includes("overwatch")) {
    return { categoryId: "gift-cards", groupKey: "overwatch-gift-card" };
  }

  // 2. Dedicated Gift Cards
  if (/\broblox\b/i.test(name)) return { categoryId: "gift-cards", groupKey: "roblox-gift-card" };
  if (/\bvalorant\b/i.test(name)) return { categoryId: "gift-cards", groupKey: "valorant-gift-card" };
  if (/\bsteam\b/i.test(name)) return { categoryId: "gift-cards", groupKey: "steam-wallet-gift-card" };
  if (/\b(ea\s*sports|fc\s*2[456])\b/i.test(name)) return { categoryId: "gift-cards", groupKey: "ea-fc-26-gift-card" };
  if (/\bminecraft\b/i.test(name)) return { categoryId: "gift-cards", groupKey: "minecraft-gift-card" };
  if (/\b(xbox|playstation|psn|itunes|apple\s*gift|google\s*play|razer\s*gold)\b/i.test(name)) {
    return {
      categoryId: "gift-cards",
      groupKey: `gift-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
    };
  }

  // 3. AI Tools
  if (/\blovable\b/i.test(name) || id.includes("lovable")) {
    return { categoryId: "ai-tools", groupKey: "lovable-ai" };
  }
  if (/\bcodex\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "openai-codex-api" };
  if (/\b(gemini|google\s*ai|google\s*one|veo\s*3|veo3)\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "gemini-ai" };
  if (/\b(chat\s*gpt|openai|sora)\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "chatgpt-ai" };
  if (/\b(claude|anthropic)\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "claude-ai" };
  if (/\b(eleven\s*labs|elevenreader)\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "elevenlabs-ai" };
  if (/\bmuse\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "muse-ai" };
  if (/\bperplexity\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "perplexity-ai" };
  if (/\bdeepseek\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "deepseek-ai" };
  if (/\b(grok|supergrok|xai)\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "grok-ai" };
  if (/\bcursor\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "cursor-ai" };
  if (/\breplit\b/i.test(name) || id.includes("replit")) return { categoryId: "ai-tools", groupKey: "replit-ai" };
  if (/\bmidjourney\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "midjourney-ai" };
  if (
    /\b(manus|heygen|github\s*copilot|copilot|bolt|v0|replit|windsurf|suno|kling|kimi|qwen|minimax|wispr|granola|meta\s*ai|arize)\b/i.test(
      name
    )
  ) {
    const first = name.trim().split(/\s+/)[0] || "ai";
    return { categoryId: "ai-tools", groupKey: `ai-${slugifyStr(first)}` };
  }

  // 4. Streaming & Music
  if (/\bnetflix\b/i.test(name)) return { categoryId: "streaming-music", groupKey: "netflix-sub" };
  if (/\bspotify\b/i.test(name)) return { categoryId: "streaming-music", groupKey: "spotify-sub" };
  if (/\byoutube\b/i.test(name)) return { categoryId: "streaming-music", groupKey: "youtube-sub" };
  if (/\bcrunchyroll\b/i.test(name)) return { categoryId: "streaming-music", groupKey: "crunchyroll-sub" };
  if (/\b(prime\s*video|amazon\s*prime)\b/i.test(name)) return { categoryId: "streaming-music", groupKey: "prime-video-sub" };
  if (/\bapple\s*music\b/i.test(name)) return { categoryId: "streaming-music", groupKey: "apple-music-sub" };

  // 5. Design & Video
  if (/\bcap\s*cut\b/i.test(name)) return { categoryId: "design-video", groupKey: "capcut-design" };
  if (/\bcanva\b/i.test(name)) return { categoryId: "design-video", groupKey: "canva-design" };
  if (/\badobe\b/i.test(name)) return { categoryId: "design-video", groupKey: "adobe-design" };
  if (/\bpicsart\b/i.test(name)) return { categoryId: "design-video", groupKey: "picsart-design" };
  if (/\bfigma\b/i.test(name)) return { categoryId: "design-video", groupKey: "figma-design" };
  if (/\bframer\b/i.test(name)) return { categoryId: "design-video", groupKey: "framer-design" };

  // 6. Social
  if (/\btelegram\b/i.test(name)) return { categoryId: "social", groupKey: "telegram-social" };
  if (/\b(discord|nitro)\b/i.test(name)) return { categoryId: "social", groupKey: "discord-social" };
  if (/\blinked\s*in\b/i.test(name)) return { categoryId: "social", groupKey: "linkedin-social" };

  // 7. VPN & Software
  if (/\bsurf\s*shark\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "surfshark-vpn" };
  if (/\bnord\s*vpn\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "nordvpn-vpn" };
  if (/\bexpress\s*vpn\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "expressvpn-vpn" };
  if (/\bproton\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "proton-vpn" };
  if (/\bwindows\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "windows-soft" };
  if (/\b(office\s*365|microsoft\s*365|microsoft\s*office)\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "microsoft-365-soft" };
  }
  if (/\bi\s*love\s*pdf\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "ilovepdf-soft" };
  if (/\brailway\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "railway-soft" };
  if (/\bcoursera\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "coursera-soft" };
  if (/\bedx\b/i.test(name)) return { categoryId: "vpn-software", groupKey: "edx-soft" };

  const catLower = String(product?.category || "").trim().toLowerCase();
  const isGame =
    catLower === "game currencies" ||
    catLower === "game passes" ||
    catLower === "games & passes" ||
    catLower === "game top-ups" ||
    catLower === "gift cards" ||
    String(product?.bulkepinKind || "").toLowerCase() === "topups";
  return {
    categoryId: isGame ? (isGiftCode || catLower === "gift cards" ? "gift-cards" : "game-topups") : "vpn-software",
    groupKey: `other-${id || slugifyStr(name) || "product"}`
  };
}

export function getCanonicalCategoryNameForProduct(product = {}) {
  const { categoryId } = classifyStorefrontProduct(product);
  return DEFAULT_CATEGORY_BY_SLUG.get(categoryId)?.name || "VPN & Software";
}

/**
 * Resolve a product's storefront category slug using the saved `categoryRecords`
 * from `birrdrop:catalog` as the single source of truth, falling back to the
 * classifier only for legacy/unassigned records.
 */
export function resolveStorefrontProductCategory(product = {}, categoryRecords = null) {
  const base = classifyStorefrontProduct(product);
  const rawCat = String(product?.category || "").trim();
  const rawCatLower = rawCat.toLowerCase();
  const rawCatSlug = slugifyStr(rawCat);

  if (Array.isArray(categoryRecords) && categoryRecords.length > 0 && rawCat) {
    const matched = categoryRecords.find((c) => {
      if (!c) return false;
      const cName = String(c.name || "").trim().toLowerCase();
      const cSlug = String(c.slug || "").trim().toLowerCase();
      const cId = String(c.id || "").trim().toLowerCase();
      return (
        (cName && cName === rawCatLower) ||
        (cSlug && (cSlug === rawCatLower || cSlug === rawCatSlug)) ||
        (cId && cId === rawCatLower)
      );
    });
    if (matched) {
      return {
        categoryId: String(matched.slug || slugifyStr(matched.name)),
        categoryName: String(matched.name || rawCat),
        groupKey: base.groupKey,
        explicit: true
      };
    }
  }

  return {
    categoryId: base.categoryId,
    categoryName: DEFAULT_CATEGORY_BY_SLUG.get(base.categoryId)?.name || rawCat || "VPN & Software",
    groupKey: base.groupKey,
    explicit: false
  };
}

/**
 * Idempotent one-time migration from the legacy 4 categories (`Games & Passes`,
 * `Subscriptions`, `Game Currencies`, `Game Passes`) to the 7 live storefront
 * categories in `birrdrop:catalog`.
 *
 * - Safe to call inside `normalizeDb()` / `loadCatalogOnly()` (in-memory on reads,
 *   persisted automatically on the next `mutateCatalog()` write).
 * - Preserves any custom non-legacy categories Admin already created.
 * - Re-maps every product with a legacy/empty category (and moves `Lovable Pro`
 *   to `AI Tools`) so zero products disappear.
 * - Once `settings.storefrontCategoriesMigratedV2 === true`, Admin owns 100% of
 *   category edits and this function is a strict no-op.
 */
export function migrateStorefrontCategoriesAndProducts(catalog) {
  if (!catalog || typeof catalog !== "object") return false;
  if (!catalog.settings || typeof catalog.settings !== "object" || Array.isArray(catalog.settings)) {
    catalog.settings = {};
  }
  if (catalog.settings.storefrontCategoriesMigratedV2 === true) {
    return false;
  }

  const existingCats = Array.isArray(catalog.settings.categories)
    ? catalog.settings.categories
    : Array.isArray(catalog.categories)
    ? catalog.categories
    : [];

  const existingBySlug = new Map();
  const customCategories = [];
  for (const cat of existingCats) {
    if (!cat || typeof cat !== "object") continue;
    const name = String(cat.name || "").trim();
    const slug = slugifyStr(cat.slug || name);
    if (!name && !slug) continue;
    const isLegacy =
      LEGACY_CATEGORY_SLUGS.has(slug) || LEGACY_CATEGORY_NAMES_LOWER.has(name.toLowerCase());
    if (isLegacy) continue;
    if (DEFAULT_CATEGORY_BY_SLUG.has(slug)) {
      existingBySlug.set(slug, cat);
    } else {
      customCategories.push({ ...cat, slug, name: name || slug });
    }
  }

  // Build the 7 canonical categories in exact order 0..6, preserving any matching
  // non-legacy metadata already customized on those slugs, then append custom categories.
  const nextCategories = STOREFRONT_CATEGORY_DEFS.map((def, idx) => {
    const prev = existingBySlug.get(def.slug);
    if (!prev) return { ...def, sortOrder: idx };
    return {
      ...def,
      id: String(prev.id || def.id),
      name: String(prev.name || def.name).trim() || def.name,
      shortLabel: String(prev.shortLabel || def.shortLabel || def.name).trim(),
      icon: String(prev.icon || def.icon || "folder").trim(),
      description:
        prev.description !== undefined ? String(prev.description || "").trim() : def.description,
      visible: prev.visible !== false,
      featured: prev.featured !== undefined ? Boolean(prev.featured) : def.featured,
      sortOrder: idx
    };
  });

  const knownSlugSet = new Set(nextCategories.map((c) => c.slug));
  const knownNameByLower = new Map(nextCategories.map((c) => [c.name.toLowerCase(), c.name]));

  for (const custom of customCategories) {
    if (knownSlugSet.has(custom.slug) || knownNameByLower.has(custom.name.toLowerCase())) continue;
    const sortOrder = nextCategories.length;
    nextCategories.push({
      id: String(custom.id || `cat-${custom.slug}`),
      slug: custom.slug,
      name: custom.name,
      shortLabel: String(custom.shortLabel || custom.name).trim(),
      icon: String(custom.icon || "folder").trim(),
      description: String(custom.description || "").trim(),
      sortOrder,
      visible: custom.visible !== false,
      featured: Boolean(custom.featured)
    });
    knownSlugSet.add(custom.slug);
    knownNameByLower.set(custom.name.toLowerCase(), custom.name);
  }

  // Map every product with a legacy/empty/unmatched category (and ensure Lovable Pro -> AI Tools)
  if (Array.isArray(catalog.products)) {
    for (const p of catalog.products) {
      if (!p || typeof p !== "object") continue;
      const rawCat = String(p.category || "").trim();
      const rawLower = rawCat.toLowerCase();
      const rawSlug = slugifyStr(rawCat);
      const isLovable = /\blovable\b/i.test(`${p.name || ""} ${p.id || ""}`);

      if (isLovable) {
        p.category = "AI Tools";
        continue;
      }

      if (
        !rawCat ||
        rawLower === "uncategorized" ||
        LEGACY_CATEGORY_NAMES_LOWER.has(rawLower) ||
        LEGACY_CATEGORY_SLUGS.has(rawSlug)
      ) {
        p.category = getCanonicalCategoryNameForProduct(p);
        continue;
      }

      if (knownNameByLower.has(rawLower)) {
        p.category = knownNameByLower.get(rawLower);
        continue;
      }

      const bySlug = nextCategories.find((c) => c.slug === rawSlug);
      if (bySlug) {
        p.category = bySlug.name;
        continue;
      }

      // Unknown orphan category string: classify cleanly so zero products disappear
      p.category = getCanonicalCategoryNameForProduct(p);
    }
  }

  // Remap any legacy category filter references cleanly
  if (Array.isArray(catalog.settings.storefrontFilters)) {
    for (const f of catalog.settings.storefrontFilters) {
      if (!f || f.type !== "category" || !f.config) continue;
      const targetSlug = slugifyStr(f.config.categorySlug || f.config.categoryName || "");
      if (targetSlug === "games-passes" || targetSlug === "game-currencies" || targetSlug === "game-passes") {
        f.config.categorySlug = "game-topups";
        f.config.categoryName = "Game Top-Ups";
      } else if (targetSlug === "subscriptions") {
        f.config.categorySlug = "ai-tools";
        f.config.categoryName = "AI Tools";
      }
    }
  }

  catalog.settings.categories = nextCategories;
  catalog.settings.storefrontCategoriesMigratedV2 = true;
  if ("categories" in catalog) delete catalog.categories;
  return true;
}

export function buildStorefrontCategorySummaries(visibleProducts = [], categoryRecords = null) {
  const sourceCategories =
    Array.isArray(categoryRecords) && categoryRecords.length > 0
      ? categoryRecords
          .filter((c) => c && c.visible !== false)
          .map((c, idx) => ({
            id: String(c.slug || slugifyStr(c.name)),
            categoryId: String(c.id || `cat-${slugifyStr(c.name)}`),
            slug: String(c.slug || slugifyStr(c.name)),
            name: String(c.name || "").trim() || "Category",
            shortLabel: String(c.shortLabel || c.name || "").trim(),
            description: String(c.description || "").trim(),
            icon: String(c.icon || DEFAULT_CATEGORY_BY_SLUG.get(c.slug)?.icon || "folder").trim(),
            sortOrder: Number.isFinite(Number(c.sortOrder)) ? Number(c.sortOrder) : idx,
            visible: c.visible !== false,
            featured: Boolean(c.featured)
          }))
          .sort((a, b) => a.sortOrder - b.sortOrder)
      : STOREFRONT_CATEGORY_DEFS.map((def) => ({
          id: def.slug,
          categoryId: def.id,
          slug: def.slug,
          name: def.name,
          shortLabel: def.shortLabel,
          description: def.description,
          icon: def.icon,
          sortOrder: def.sortOrder,
          visible: true,
          featured: Boolean(def.featured)
        }));

  const groupsByCat = new Map();
  const packagesByCat = new Map();
  const productsByCat = new Map();

  for (const def of sourceCategories) {
    groupsByCat.set(def.slug, new Set());
    packagesByCat.set(def.slug, 0);
    productsByCat.set(def.slug, 0);
  }

  for (const product of visibleProducts) {
    const activePkgs = (product.packages || []).filter((p) => p && p.active !== false);
    if (activePkgs.length === 0) continue;
    const { categoryId, groupKey } = resolveStorefrontProductCategory(product, sourceCategories);
    if (HIDDEN_GROUP_KEYS.has(groupKey)) continue;
    if (!groupsByCat.has(categoryId)) continue;
    groupsByCat.get(categoryId).add(groupKey);
    packagesByCat.set(categoryId, (packagesByCat.get(categoryId) || 0) + activePkgs.length);
    productsByCat.set(categoryId, (productsByCat.get(categoryId) || 0) + 1);
  }

  return sourceCategories.map((def) => ({
    id: def.slug,
    categoryId: def.categoryId,
    slug: def.slug,
    name: def.name,
    shortLabel: def.shortLabel || def.name,
    description: def.description || "",
    icon: def.icon || "folder",
    sortOrder: def.sortOrder,
    visible: def.visible !== false,
    featured: Boolean(def.featured),
    itemCount: groupsByCat.get(def.slug)?.size || 0,
    packageCount: packagesByCat.get(def.slug) || 0,
    productCount: productsByCat.get(def.slug) || 0
  }));
}

export function filterProductsByStorefrontCategory(
  visibleProducts = [],
  categoryId = "",
  categoryRecords = null
) {
  const target = String(categoryId || "").trim().toLowerCase();
  if (!target || target === "all") return visibleProducts;
  return visibleProducts.filter((product) => {
    const { categoryId: mapped, groupKey } = resolveStorefrontProductCategory(
      product,
      categoryRecords
    );
    if (HIDDEN_GROUP_KEYS.has(groupKey)) return false;
    return mapped.toLowerCase() === target;
  });
}
