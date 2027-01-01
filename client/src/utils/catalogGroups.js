// UI-only 7-category reorganization and grouped service cards for the BirrDrop storefront.
// Each grouped card bundles multiple supplier SKUs/packs of the same game or service
// while keeping every option mapped 1-to-1 to its exact underlying { sourceProduct, sourcePkg }
// so checkout, pricing, Player ID lookup, stock, and supplier IDs remain 100% untouched.

import {
  extractDuration,
  formatCardDisplay,
  formatOrderDisplayName,
  isCardOutOfStock,
  isRecentlyAdded,
  normalizeDisplayTitle
} from "./cardFormat.js";
import { resolveCustomerSellingPrice } from "./pricing.js";

export const STOREFRONT_CATEGORIES = [
  { id: "game-topups", slug: "game-topups", name: "Game Top-Ups", label: "Game Top-Ups", shortLabel: "Game Top-Ups", icon: "gamepad" },
  { id: "gift-cards", slug: "gift-cards", name: "Gift Cards", label: "Gift Cards", shortLabel: "Gift Cards", icon: "gift" },
  { id: "ai-tools", slug: "ai-tools", name: "AI Tools", label: "AI Tools", shortLabel: "AI Tools", icon: "sparkles" },
  { id: "streaming-music", slug: "streaming-music", name: "Streaming & Music", label: "Streaming & Music", shortLabel: "Streaming", icon: "tv" },
  { id: "design-video", slug: "design-video", name: "Design & Video", label: "Design & Video", shortLabel: "Design & Video", icon: "palette" },
  { id: "social", slug: "social", name: "Social", label: "Social", shortLabel: "Social", icon: "users" },
  { id: "vpn-software", slug: "vpn-software", name: "VPN & Software", label: "VPN & Software", shortLabel: "VPN & Software", icon: "shield" }
];

function slugifyCat(val) {
  return String(val || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

// Redundant game gift cards hidden on the storefront UI (these 3 games already support direct UID top-ups)
export const HIDDEN_STOREFRONT_GROUP_KEYS = new Set([
  "pubg-mobile-gift-card",
  "free-fire-gift-card",
  "mobile-legends-gift-card"
]);

// Curated mixed Popular shelf priority (keeps OOS items visible, sorted after in-stock)
const POPULAR_GROUP_PRIORITY = [
  "pubg-mobile-topup",
  "gemini-ai",
  "roblox-gift-card",
  "chatgpt-ai",
  "free-fire-topup",
  "spotify-sub",
  "capcut-design",
  "surfshark-vpn",
  "claude-ai",
  "steam-wallet-gift-card",
  "mobile-legends-topup",
  "canva-design",
  "discord-social",
  "youtube-sub",
  "valorant-gift-card",
  "windows-soft"
];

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

/**
 * Classify any active product into one of the 7 storefront categories + a canonical
 * grouped card key & clean display title (UI-only).
 */
export function classifyProductGroup(product = {}) {
  const id = String(product?.id || "").toLowerCase();
  const name = String(product?.name || "");
  const isGiftCode = isCodeLikeGame(product);

  // 1. Game Top-Ups vs Gift Cards
  // Check New State BEFORE PUBG Mobile so "PUBG: New State" never merges into PUBG Mobile
  if (/\bnew\s*state\b/i.test(name) || id.includes("new-state")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "new-state-gift-card", title: "New State Mobile" }
      : { categoryId: "game-topups", groupKey: "pubg-new-state-topup", title: "PUBG: New State" };
  }
  if (/\bpubg\b/i.test(name) || id.startsWith("pubg")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "pubg-mobile-gift-card", title: "PUBG Mobile Gift Card" }
      : { categoryId: "game-topups", groupKey: "pubg-mobile-topup", title: "PUBG Mobile" };
  }
  if (/\bfree\s*fire\b/i.test(name) || id.includes("free-fire") || id === "ff-diamonds") {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "free-fire-gift-card", title: "Free Fire Gift Card" }
      : { categoryId: "game-topups", groupKey: "free-fire-topup", title: "Free Fire" };
  }
  if (/\bmobile\s*legends\b|\bmlbb\b/i.test(name) || id.includes("mobile-legends")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "mobile-legends-gift-card", title: "Mobile Legends Gift Card" }
      : { categoryId: "game-topups", groupKey: "mobile-legends-topup", title: "Mobile Legends" };
  }
  if (/\bblood\s*strike\b/i.test(name) || id.includes("blood-strike")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "blood-strike-gift-card", title: "Blood Strike Gift Card" }
      : { categoryId: "game-topups", groupKey: "blood-strike-topup", title: "Blood Strike" };
  }
  if (/\bgenshin\b/i.test(name) || id.includes("genshin")) {
    return { categoryId: "game-topups", groupKey: "genshin-impact-topup", title: "Genshin Impact" };
  }
  if (/\bhonkai\b/i.test(name) || id.includes("honkai")) {
    return { categoryId: "game-topups", groupKey: "honkai-star-rail-topup", title: "Honkai: Star Rail" };
  }
  if (/\bmarvel\s*rivals\b/i.test(name) || id.includes("marvel-rivals")) {
    return { categoryId: "game-topups", groupKey: "marvel-rivals-topup", title: "Marvel Rivals" };
  }
  if (/\bwuthering\s*waves\b/i.test(name) || id.includes("wuthering-waves")) {
    return { categoryId: "game-topups", groupKey: "wuthering-waves-topup", title: "Wuthering Waves" };
  }
  if (/\bzenless\s*zone\s*zero\b/i.test(name) || id.includes("zenless")) {
    return { categoryId: "game-topups", groupKey: "zenless-zone-zero-topup", title: "Zenless Zone Zero" };
  }
  if (/\bfarlight\s*84\b/i.test(name) || id.includes("farlight")) {
    return { categoryId: "game-topups", groupKey: "farlight-84-topup", title: "Farlight 84" };
  }
  if (/\bnikke\b/i.test(name) || id.includes("nikke")) {
    return { categoryId: "game-topups", groupKey: "nikke-topup", title: "NIKKE" };
  }
  if (/\bmagic\s*chess\b/i.test(name) || id.includes("magic-chess")) {
    return { categoryId: "game-topups", groupKey: "magic-chess-topup", title: "Magic Chess: Go Go" };
  }
  if (/\b8\s*ball\s*pool\b/i.test(name) || id.includes("8-ball-pool")) {
    return { categoryId: "game-topups", groupKey: "8-ball-pool-topup", title: "8 Ball Pool" };
  }
  if (/\bclash\s*royale\b/i.test(name) || id.includes("clash-royale")) {
    return { categoryId: "game-topups", groupKey: "clash-royale-topup", title: "Clash Royale" };
  }
  if (/\byalla\s*ludo\b/i.test(name) || id.includes("yalla-ludo")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "yalla-ludo-gift-card", title: "Yalla Ludo" }
      : { categoryId: "game-topups", groupKey: "yalla-ludo-topup", title: "Yalla Ludo" };
  }
  if (/\bhonor\s*of\s*kings\b/i.test(name) || id.includes("honor-of-kings")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "honor-of-kings-gift-card", title: "Honor of Kings" }
      : { categoryId: "game-topups", groupKey: "honor-of-kings-topup", title: "Honor of Kings" };
  }
  if (/\bdelta\s*force\b/i.test(name) || id.includes("delta-force")) {
    return isGiftCode
      ? { categoryId: "gift-cards", groupKey: "delta-force-gift-card", title: "Delta Force" }
      : { categoryId: "game-topups", groupKey: "delta-force-topup", title: "Delta Force" };
  }
  if (/\barena\s*breakout\b/i.test(name) || id.includes("arena-breakout")) {
    const isInf = /infinite/i.test(name) || id.includes("infinite");
    return isInf
      ? { categoryId: "game-topups", groupKey: "arena-breakout-infinite-topup", title: "Arena Breakout: Infinite" }
      : { categoryId: "game-topups", groupKey: "arena-breakout-topup", title: "Arena Breakout" };
  }
  if (/\bexit\s*lag\b/i.test(name) || id.includes("exitlag")) {
    return { categoryId: "gift-cards", groupKey: "exitlag-gift-card", title: "ExitLag" };
  }
  if (/\bgear\s*up\b/i.test(name) || id.includes("gearup")) {
    return { categoryId: "gift-cards", groupKey: "gearup-booster-gift-card", title: "GearUP Booster" };
  }
  if (/\boverwatch\b/i.test(name) || id.includes("overwatch")) {
    return { categoryId: "gift-cards", groupKey: "overwatch-gift-card", title: "Overwatch Coins" };
  }

  // 2. Dedicated Gift Cards
  if (/\broblox\b/i.test(name)) {
    return { categoryId: "gift-cards", groupKey: "roblox-gift-card", title: "Roblox" };
  }
  if (/\bvalorant\b/i.test(name)) {
    return { categoryId: "gift-cards", groupKey: "valorant-gift-card", title: "Valorant" };
  }
  if (/\bsteam\b/i.test(name)) {
    return { categoryId: "gift-cards", groupKey: "steam-wallet-gift-card", title: "Steam Wallet" };
  }
  if (/\b(ea\s*sports|fc\s*2[456])\b/i.test(name)) {
    return { categoryId: "gift-cards", groupKey: "ea-fc-26-gift-card", title: "EA SPORTS FC 26" };
  }
  if (/\bminecraft\b/i.test(name)) {
    return { categoryId: "gift-cards", groupKey: "minecraft-gift-card", title: "Minecraft" };
  }
  if (/\b(xbox|playstation|psn|itunes|apple\s*gift|google\s*play|razer\s*gold)\b/i.test(name)) {
    const clean = normalizeDisplayTitle(name);
    return {
      categoryId: "gift-cards",
      groupKey: `gift-${clean.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      title: clean
    };
  }

  // 3. AI Tools
  if (/\blovable\b/i.test(name) || id.includes("lovable")) {
    return { categoryId: "ai-tools", groupKey: "lovable-ai", title: "Lovable" };
  }
  if (/\bcodex\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "openai-codex-api", title: "OpenAI Codex API" };
  }
  if (/\b(gemini|google\s*ai|google\s*one|veo\s*3|veo3)\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "gemini-ai", title: "Gemini" };
  }
  if (/\b(chat\s*gpt|openai|sora)\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "chatgpt-ai", title: "ChatGPT" };
  }
  if (/\b(claude|anthropic)\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "claude-ai", title: "Claude" };
  }
  if (/\b(eleven\s*labs|elevenreader)\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "elevenlabs-ai", title: "ElevenLabs" };
  }
  if (/\bmuse\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "muse-ai", title: "Muse AI" };
  }
  if (/\bperplexity\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "perplexity-ai", title: "Perplexity" };
  }
  if (/\bdeepseek\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "deepseek-ai", title: "DeepSeek" };
  }
  if (/\b(grok|supergrok|xai)\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "grok-ai", title: "Grok" };
  }
  if (/\bcursor\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "cursor-ai", title: "Cursor" };
  }
  if (/\breplit\b/i.test(name) || id.includes("replit")) {
    return { categoryId: "ai-tools", groupKey: "replit-ai", title: "Replit" };
  }
  if (/\bmidjourney\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "midjourney-ai", title: "Midjourney" };
  }
  if (
    /\b(manus|heygen|github\s*copilot|copilot|bolt|v0|replit|windsurf|suno|kling|kimi|qwen|minimax|wispr|granola|meta\s*ai|arize)\b/i.test(
      name
    )
  ) {
    const clean = normalizeDisplayTitle(name).split(/\s+/)[0] || "AI Tool";
    return {
      categoryId: "ai-tools",
      groupKey: `ai-${slugifyCat(clean)}`,
      title: clean
    };
  }

  // 4. Streaming & Music
  if (/\bnetflix\b/i.test(name)) {
    return { categoryId: "streaming-music", groupKey: "netflix-sub", title: "Netflix" };
  }
  if (/\bspotify\b/i.test(name)) {
    return { categoryId: "streaming-music", groupKey: "spotify-sub", title: "Spotify" };
  }
  if (/\byoutube\b/i.test(name)) {
    return { categoryId: "streaming-music", groupKey: "youtube-sub", title: "YouTube Premium" };
  }
  if (/\bcrunchyroll\b/i.test(name)) {
    return { categoryId: "streaming-music", groupKey: "crunchyroll-sub", title: "Crunchyroll" };
  }
  if (/\b(prime\s*video|amazon\s*prime)\b/i.test(name)) {
    return { categoryId: "streaming-music", groupKey: "prime-video-sub", title: "Prime Video" };
  }
  if (/\bapple\s*music\b/i.test(name)) {
    return { categoryId: "streaming-music", groupKey: "apple-music-sub", title: "Apple Music" };
  }

  // 5. Design & Video
  if (/\bcap\s*cut\b/i.test(name)) {
    return { categoryId: "design-video", groupKey: "capcut-design", title: "CapCut" };
  }
  if (/\bcanva\b/i.test(name)) {
    return { categoryId: "design-video", groupKey: "canva-design", title: "Canva" };
  }
  if (/\badobe\b/i.test(name)) {
    return { categoryId: "design-video", groupKey: "adobe-design", title: "Adobe" };
  }
  if (/\bpicsart\b/i.test(name)) {
    return { categoryId: "design-video", groupKey: "picsart-design", title: "Picsart" };
  }
  if (/\bfigma\b/i.test(name)) {
    return { categoryId: "design-video", groupKey: "figma-design", title: "Figma" };
  }
  if (/\bframer\b/i.test(name)) {
    return { categoryId: "design-video", groupKey: "framer-design", title: "Framer" };
  }

  // 6. Social
  if (/\btelegram\b/i.test(name)) {
    return { categoryId: "social", groupKey: "telegram-social", title: "Telegram" };
  }
  if (/\b(discord|nitro)\b/i.test(name)) {
    return { categoryId: "social", groupKey: "discord-social", title: "Discord" };
  }
  if (/\blinked\s*in\b/i.test(name)) {
    return { categoryId: "social", groupKey: "linkedin-social", title: "LinkedIn" };
  }

  // 7. VPN & Software (includes Microsoft 365 & Windows as 2 separate cards, plus iLovePDF, Railway, Coursera, edX)
  if (/\bsurf\s*shark\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "surfshark-vpn", title: "Surfshark" };
  }
  if (/\bnord\s*vpn\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "nordvpn-vpn", title: "NordVPN" };
  }
  if (/\bexpress\s*vpn\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "expressvpn-vpn", title: "ExpressVPN" };
  }
  if (/\bproton\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "proton-vpn", title: "Proton" };
  }
  if (/\bwindows\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "windows-soft", title: "Windows" };
  }
  if (/\b(office\s*365|microsoft\s*365|microsoft\s*office)\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "microsoft-365-soft", title: "Microsoft 365" };
  }
  if (/\bi\s*love\s*pdf\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "ilovepdf-soft", title: "iLovePDF" };
  }
  if (/\brailway\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "railway-soft", title: "Railway" };
  }
  if (/\bcoursera\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "coursera-soft", title: "Coursera" };
  }
  if (/\bedx\b/i.test(name)) {
    return { categoryId: "vpn-software", groupKey: "edx-soft", title: "edX" };
  }

  // Fallback for any other product
  const cleanTitle = normalizeDisplayTitle(name) || name || "Product";
  const catLower = String(product?.category || "").trim().toLowerCase();
  const isGame =
    catLower === "game top-ups" ||
    catLower === "gift cards" ||
    catLower === "game currencies" ||
    catLower === "game passes" ||
    catLower === "games & passes";
  return {
    categoryId: isGame ? (isGiftCode || catLower === "gift cards" ? "gift-cards" : "game-topups") : "vpn-software",
    groupKey: `other-${product.id || cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    title: cleanTitle
  };
}

/**
 * Resolve a product's authoritative storefront category slug from live `categoryRecords`
 * (saved in `birrdrop:catalog`), falling back to `classifyProductGroup` only when
 * `product.category` is blank/legacy or no live category list is available.
 */
export function resolveProductCategorySlug(product = {}, categoryRecords = null) {
  const rawCat = String(product?.category || "").trim();
  const rawLower = rawCat.toLowerCase();
  const rawSlug = slugifyCat(rawCat);

  if (Array.isArray(categoryRecords) && categoryRecords.length > 0 && rawCat) {
    const matched = categoryRecords.find((c) => {
      if (!c) return false;
      const cName = String(c.name || c.label || "").trim().toLowerCase();
      const cSlug = String(c.slug || c.id || "").trim().toLowerCase();
      const cId = String(c.id || "").trim().toLowerCase();
      return (
        (cName && cName === rawLower) ||
        (cSlug && (cSlug === rawLower || cSlug === rawSlug)) ||
        (cId && cId === rawLower)
      );
    });
    if (matched) {
      return String(matched.slug || matched.id || slugifyCat(matched.name || matched.label));
    }
  }
  return classifyProductGroup(product).categoryId;
}

function expandRegionLabel(regionRaw, productName = "") {
  const fromField = String(regionRaw || "").trim();
  const fromParen = (String(productName || "").match(/\(\s*(bh|by|kw|mena|global|us|eu|tr)(?:\s+region)?\s*\)/i) || [])[1];
  const raw = (fromParen || fromField || "").trim();
  if (!raw) return null;
  const up = raw.toUpperCase();
  if (up === "GLOBAL" || up === "WORLDWIDE") return null; // omit region when Global
  if (up === "BH" || up === "BAHRAIN") return "Bahrain";
  if (up === "BY" || up === "BELARUS") return "Belarus";
  if (up === "KW" || up === "KUWAIT") return "Kuwait";
  if (up === "MENA") return "MENA";
  return raw;
}

function getGameOptionTierRank(product) {
  const rawName = String(product?.name || "");
  if (/\(\s*auto\s*\)/i.test(rawName)) return 1;
  if (/\(\s*manual\s*\)/i.test(rawName)) return 2;
  if (/\(\s*(reserve|queued|exclusive|special)\s*\)/i.test(rawName)) return 3;
  // Standard / Global top-ups without supplier tier tags rank highest (1)
  return 1;
}

function normalizeGameOptionKey(opt) {
  const base = String(opt?.primary || opt?.label || "")
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/\s*\+\s*/g, "+")
    .replace(/\bdiamond\b/g, "diamonds")
    .replace(/\bcoin\b/g, "coins")
    .replace(/\bcrystal\b/g, "crystals")
    .replace(/[^a-z0-9+]+/g, " ")
    .trim();
  const reg = String(opt?.region || "global").trim().toLowerCase();
  return `${base}::${reg}`;
}

/**
 * Deduplicate grouped game options so only ONE winning tier appears per normalized amount/item:
 *   1. In-stock always beats out-of-stock (fall back to OOS only if all variants are sold out)
 *   2. Tier priority: Auto/Standard (1) > Manual (2) > Queued/Reserve/Exclusive/Special (3)
 *   3. Cheapest ETB price breaks ties
 */
export function deduplicateGameOptions(options = []) {
  if (!Array.isArray(options) || options.length <= 1) return options || [];
  const winners = new Map();

  for (const opt of options) {
    const key = normalizeGameOptionKey(opt);
    const existing = winners.get(key);
    if (!existing) {
      winners.set(key, opt);
      continue;
    }

    const optOos = Boolean(opt.outOfStock);
    const exOos = Boolean(existing.outOfStock);
    if (optOos !== exOos) {
      if (!optOos) winners.set(key, opt);
      continue;
    }

    const optRank = opt.tierRank ?? getGameOptionTierRank(opt.sourceProduct);
    const exRank = existing.tierRank ?? getGameOptionTierRank(existing.sourceProduct);
    if (optRank !== exRank) {
      if (optRank < exRank) winners.set(key, opt);
      continue;
    }

    if ((Number(opt.priceEtb) || 0) < (Number(existing.priceEtb) || 0)) {
      winners.set(key, opt);
    }
  }

  return [...winners.values()];
}

function extractLeadingNumericAmount(text = "") {
  const m = String(text || "")
    .replace(/(\d),(\d)/g, "$1$2")
    .match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
}

function classifyGameOptionSection(opt) {
  const text = String(opt?.primary || opt?.sourcePkg?.label || opt?.label || "");
  if (
    /\b(weekly|monthly|deal\s*pack|level\s*up|elite\s*pack|strike\s*pass|pass\b|membership|welkin|blessing|prime|subscription|starter|growth\s*fund|twilight)\b/i.test(
      text
    )
  ) {
    return "passes";
  }
  if (/\b(wow\s*coins?|popularity|rename|crate|chest|skin)\b/i.test(text)) {
    return "other";
  }
  return "currency";
}

function getCurrencySectionTitle(options = [], groupTitle = "") {
  const joined = options.map((o) => String(o.primary || "")).join(" ");
  if (/\buc\b/i.test(joined) || /\bpubg\b/i.test(groupTitle)) return "UC Top-Up";
  if (/\bdiamonds?\b/i.test(joined)) return "Diamonds Top-Up";
  if (/\bgenesis\s*crystals?\b/i.test(joined)) return "Genesis Crystals";
  if (/\bgold\b/i.test(joined) && !/\bbc\b/i.test(joined)) return "Gold Top-Up";
  return "Currency Top-Up";
}

function getOtherSectionTitle(options = []) {
  if (
    options.length > 0 &&
    options.every((o) => /\bwow\s*coins?\b/i.test(String(o.primary || "")))
  ) {
    return "WOW Coins";
  }
  return "Other Items";
}

/**
 * Group PDP options into clean section buckets for multi-type games (e.g., UC Top-Up,
 * Passes & Deals, WOW Coins). Returns a single untitled section when only one type exists
 * or for non-game categories so no redundant sub-headers are rendered.
 */
export function groupPdpOptions(options = [], groupInfo = {}) {
  if (!Array.isArray(options) || options.length === 0) return [];
  if (groupInfo?.categoryId !== "game-topups") {
    return [{ key: "all", title: null, options }];
  }

  const currency = [];
  const passes = [];
  const other = [];

  for (const opt of options) {
    const bucket = classifyGameOptionSection(opt);
    if (bucket === "passes") passes.push(opt);
    else if (bucket === "other") other.push(opt);
    else currency.push(opt);
  }

  const sortByAmountThenPrice = (a, b) => {
    if (a.outOfStock !== b.outOfStock) return a.outOfStock ? 1 : -1;
    const amtDiff =
      extractLeadingNumericAmount(a.primary) - extractLeadingNumericAmount(b.primary);
    if (Number.isFinite(amtDiff) && amtDiff !== 0) return amtDiff;
    return (Number(a.priceEtb) || 0) - (Number(b.priceEtb) || 0);
  };

  const sortByPrice = (a, b) => {
    if (a.outOfStock !== b.outOfStock) return a.outOfStock ? 1 : -1;
    return (Number(a.priceEtb) || 0) - (Number(b.priceEtb) || 0);
  };

  currency.sort(sortByAmountThenPrice);
  passes.sort(sortByPrice);
  other.sort(sortByAmountThenPrice);

  const rawSections = [];
  if (currency.length > 0) {
    rawSections.push({
      key: "currency",
      title: getCurrencySectionTitle(currency, groupInfo?.title),
      options: currency
    });
  }
  if (passes.length > 0) {
    rawSections.push({
      key: "passes",
      title: "Passes & Deals",
      options: passes
    });
  }
  if (other.length > 0) {
    rawSections.push({
      key: "other",
      title: getOtherSectionTitle(other),
      options: other
    });
  }

  if (rawSections.length <= 1) {
    return rawSections.map((s) => ({ ...s, title: null }));
  }
  return rawSections;
}

/**
 * Format a selectable option label on the grouped PDP cleanly without internal supplier
 * jargon (`Manual`, `Queued`, `Reserve`, `Standard`):
 *   - `primary`: clean package name only (e.g. `60 UC`, `325 UC`, `Weekly Deal Pack 1`)
 *   - `metaLabel`: clean delivery & region tag (e.g. `UID Top-Up` or `UID Top-Up · MENA`)
 *   - `label`: compact combined summary for selected pill / aria
 */
export function formatGroupedOptionLabel(product, pkg, groupTitle = "") {
  const rawName = String(product?.name || "");
  const rawPkg = String(pkg?.label || "");
  const cardFmt = formatCardDisplay(product, pkg);
  const duration = extractDuration(rawPkg) || extractDuration(rawName);
  const limitedRegion = expandRegionLabel(product?.region, rawName);
  const isGiftCard = classifyProductGroup(product).categoryId === "gift-cards";

  // Determine clean buyer-facing delivery label (NO "Instant", NO "Manual/Queued/Reserve/Standard")
  let delivery = "Digital Code";
  if (
    isGiftCard
  ) {
    delivery = /\bjava\s*&\s*bedrock\b/i.test(rawName) ? "Redeem Code" : "Gift Card Code";
  } else if (
    String(product?.deliveryType || "").toLowerCase().includes("uid") ||
    product?.fazercardsKind === "topup" ||
    (/\b(pubg|mobile\s*legends|free\s*fire|blood\s*strike|genshin)\b/i.test(rawName) && !isGiftCard)
  ) {
    delivery = "UID Top-Up";
  } else if (/^\s*cdk\b/i.test(rawName)) {
    delivery = "Redeem Code";
  } else if (/^\s*slot\s*[-–—:]/i.test(rawName)) {
    delivery = "Account Slot";
  } else if (/\bapi\b/i.test(rawName)) {
    delivery = "API Key";
  } else if (/\bprivate\s+account\b/i.test(rawName) || /\bprivate\s+account\b/i.test(rawPkg)) {
    delivery = "Private Account";
  } else if (/\bcoupon\b/i.test(rawName)) {
    delivery = "Coupon Code";
  } else if (/\bredeem\s+links?\b|\blinks?\b/i.test(rawName)) {
    delivery = "Redeem Link";
  } else if (/\bwindows\b/i.test(rawName) && /\boem\b/i.test(rawPkg)) {
    delivery = "License Key";
  } else {
    delivery = "Digital Code";
  }

  // Build concise primary amount/plan/duration prefix without repeating groupTitle or supplier jargon
  let primary = "";

  // Special API options
  const claudeAmt = rawName.match(/(?:\$?\s*(\d+)\s*\$|\$\s*(\d+))\s*api\s*claude/i);
  if (claudeAmt) {
    const amt = claudeAmt[1] || claudeAmt[2];
    primary = duration ? `$${amt} API Credit · ${duration.label}` : `$${amt} API Credit`;
  } else if (/\bcodex\b/i.test(rawName) && /\bapi\b/i.test(rawName)) {
    const tok = rawName.match(/\b(\d+\s*[KMB])\s*tokens?\b/i);
    const tokLabel = tok ? `${tok[1].replace(/\s+/g, "").toUpperCase()} Tokens` : "API Access";
    primary = duration ? `${tokLabel} · ${duration.label}` : tokLabel;
  } else if (/\bsteam\s+wallet\b/i.test(rawName) && /^\d+\s*usd$/i.test(rawPkg.trim())) {
    primary = `$${rawPkg.trim().replace(/\s*usd$/i, "")} USD`;
  } else if (/\bfree\s*fire\b/i.test(rawName) && /level\s*up\s*package\s*-\s*level\s*(\d+)/i.test(rawPkg)) {
    const lv = rawPkg.match(/level\s*(\d+)/i)[1];
    primary = `Level Up Pass (Lv ${lv})`;
  } else {
    // Strip group title prefix from formatted card title (e.g. "PUBG Mobile · 325 UC" -> "325 UC", "Gemini Plus" -> "Plus")
    let planOrAmt = cardFmt.title;
    const gLower = String(groupTitle || "").toLowerCase();
    const gBase = gLower.replace(/\s+(gift\s*card|premium)$/i, "").trim();
    if (planOrAmt.includes(" · ")) {
      const [head, ...rest] = planOrAmt.split(" · ");
      if (
        head.toLowerCase() === gLower ||
        head.toLowerCase() === gBase ||
        gLower.startsWith(head.toLowerCase())
      ) {
        planOrAmt = rest.join(" · ").trim();
      }
    } else if (gLower && planOrAmt.toLowerCase() === gLower) {
      planOrAmt = "";
    } else if (gLower && planOrAmt.toLowerCase().startsWith(`${gLower} `)) {
      planOrAmt = planOrAmt.slice(gLower.length).trim();
    } else if (gBase && gBase.length >= 3 && planOrAmt.toLowerCase().startsWith(`${gBase} `)) {
      planOrAmt = planOrAmt.slice(gBase.length).trim();
    }

    // Strip any stray supplier tier tags from primary title
    planOrAmt = planOrAmt
      .replace(/\s*\(\s*(auto|manual|reserve|queued|standard)\s*\)/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    // Special cleanup for Minecraft PC packages ("Java & Bedrock (PC)")
    if (/\bminecraft\b/i.test(groupTitle) && /^minecraft\s+/i.test(planOrAmt)) {
      planOrAmt = planOrAmt.replace(/^minecraft\s+/i, "").trim();
    }

    // For PUBG Prime (12 Months) etc., attach duration cleanly
    if (planOrAmt && duration && !planOrAmt.toLowerCase().includes(duration.label.toLowerCase())) {
      primary = `${planOrAmt} · ${duration.label}`;
    } else if (planOrAmt) {
      primary = planOrAmt;
    } else if (duration) {
      primary = duration.label;
    } else {
      primary = formatOrderDisplayName(rawPkg) || rawPkg;
    }
  }

  const metaParts = [delivery, limitedRegion].filter(Boolean);
  const metaLabel = metaParts.join(" · ");
  const parts = [primary, delivery, limitedRegion].filter(Boolean);
  return {
    label: parts.join(" · "),
    primary,
    delivery,
    region: limitedRegion,
    metaLabel,
    durationLabel: duration?.label || null
  };
}

function getEffectivePkgStock(product, pkg) {
  if (
    pkg &&
    pkg.stock !== undefined &&
    pkg.stock !== null &&
    pkg.stock !== "" &&
    Number.isFinite(Number(pkg.stock))
  ) {
    return Math.max(0, Math.floor(Number(pkg.stock)));
  }
  return Math.max(0, Math.floor(Number(product?.availableStock ?? product?.stock ?? 0) || 0));
}

/**
 * Group an array of raw active products into clean GroupedCard objects
 * (one card per game or service) with all options mapped back to original SKUs.
 * When live `categoryRecords` are provided, each product's explicit `product.category`
 * is the single source of truth for its `categoryId`.
 * Out-of-stock products always remain visible with an "Out of Stock" badge.
 */
export function buildGroupedCatalog(products = [], nowMs = Date.now(), categoryRecords = null) {
  const byKey = new Map();
  const seenBaseKeys = new Map();

  for (const product of products || []) {
    if (!product || product.visible === false) continue;

    const pkgs = Array.isArray(product.packages)
      ? product.packages.filter((k) => Boolean(k) && k.active !== false)
      : [];
    if (!pkgs.length) continue;

    const base = classifyProductGroup(product);
    if (HIDDEN_STOREFRONT_GROUP_KEYS.has(base.groupKey)) continue;
    const categoryId = resolveProductCategorySlug(product, categoryRecords);
    const mapKey = `${categoryId}::${base.groupKey}`;

    if (!byKey.has(mapKey)) {
      const priorCat = seenBaseKeys.get(base.groupKey);
      const uniqueGroupKey =
        priorCat && priorCat !== categoryId ? `${categoryId}--${base.groupKey}` : base.groupKey;
      if (!priorCat) seenBaseKeys.set(base.groupKey, categoryId);
      byKey.set(mapKey, {
        groupKey: uniqueGroupKey,
        categoryId,
        title: base.title,
        members: [],
        options: []
      });
    }
    const group = byKey.get(mapKey);
    group.members.push(product);

    for (const pkg of pkgs) {
      const outOfStock = isCardOutOfStock(product, pkg);
      const stock = outOfStock ? 0 : getEffectivePkgStock(product, pkg);
      const formatted = formatGroupedOptionLabel(product, pkg, base.title);
      const resolvedPrice = resolveCustomerSellingPrice(product, pkg);
      group.options.push({
        optionKey: `${product.id}::${pkg.id}`,
        productId: product.id,
        packageId: pkg.id,
        sourceProduct: product,
        sourcePkg: pkg,
        label: formatted.label,
        primary: formatted.primary,
        delivery: formatted.delivery,
        region: formatted.region,
        metaLabel: formatted.metaLabel,
        durationLabel: formatted.durationLabel,
        tierRank: getGameOptionTierRank(product),
        priceEtb: resolvedPrice.priceEtb,
        compareAtPriceEtb: resolvedPrice.compareAtPriceEtb,
        isOnSale: resolvedPrice.isOnSale,
        stock,
        outOfStock,
        popular: Boolean(pkg.popular)
      });
    }
  }

  const groups = [];
  for (const group of byKey.values()) {
    // Deduplicate overlapping supplier tiers on grouped game top-ups
    // (Auto/Standard > Manual > Queued/Reserve/Exclusive/Special, in-stock first)
    if (group.categoryId === "game-topups") {
      group.options = deduplicateGameOptions(group.options);
    }

    // Sort options: in-stock first, then ascending ETB price
    group.options.sort((a, b) => {
      if (a.outOfStock !== b.outOfStock) return a.outOfStock ? 1 : -1;
      return a.priceEtb - b.priceEtb;
    });

    const inStockOpts = group.options.filter((o) => !o.outOfStock);
    const allOutOfStock = inStockOpts.length === 0;
    const cheapestOpt = inStockOpts[0] || group.options[0];
    const fromPriceEtb = cheapestOpt ? cheapestOpt.priceEtb : 0;

    // Representative product for card artwork/brand: prefer one with custom image, or first in-stock member
    const representativeProduct =
      group.members.find((m) => m.imageUrl) ||
      cheapestOpt?.sourceProduct ||
      group.members[0];

    // Total stock across distinct in-stock members (avoid double-counting shared multi-pkg product stock)
    let totalStock = 0;
    for (const member of group.members) {
      const mStock = Math.max(
        0,
        Math.floor(Number(member.availableStock ?? member.stock ?? 0) || 0)
      );
      if (
        mStock > 0 &&
        member.manualOutOfStock !== true &&
        member.outOfStock !== true &&
        member.inStock !== false &&
        member.supplierInStock !== false
      ) {
        totalStock += mStock;
      }
    }

    const isNew = group.members.some((m) => isRecentlyAdded(m, nowMs));

    // Duration pill ONLY when all options share a single clear duration (never on multi-duration/game cards)
    const distinctDurations = [
      ...new Set(
        group.options
          .map((o) => (o.durationLabel ? o.durationLabel.toLowerCase() : null))
          .filter(Boolean)
      )
    ];
    const allHaveDuration =
      group.options.length > 0 && group.options.every((o) => Boolean(o.durationLabel));
    const durationPill =
      allHaveDuration && distinctDurations.length === 1 ? distinctDurations[0] : null;

    groups.push({
      groupKey: group.groupKey,
      categoryId: group.categoryId,
      title: group.title,
      representativeProduct,
      members: group.members,
      options: group.options,
      fromPriceEtb,
      totalStock: allOutOfStock ? 0 : totalStock,
      allOutOfStock,
      isNew,
      durationPill,
      optionCount: group.options.length
    });
  }

  return groups;
}

/**
 * Push sold-out grouped cards to the end while preserving relative order among in-stock cards.
 */
export function sortGroupsOutOfStockLast(groups = []) {
  if (!Array.isArray(groups) || groups.length <= 1) return groups || [];
  const inStock = [];
  const outOfStock = [];
  for (const g of groups) {
    if (g?.allOutOfStock) outOfStock.push(g);
    else inStock.push(g);
  }
  return [...inStock, ...outOfStock];
}

/**
 * Build the Popular shelf: up to `limit` grouped cards mixed across categories.
 * Out-of-stock products (including manualOutOfStock) stay visible on the storefront
 * instead of being filtered out, sorted after in-stock items.
 */
export function buildPopularGroupedShelf(groups = [], limit = 8) {
  const byKey = new Map();
  for (const g of groups) {
    if (g && g.groupKey) {
      byKey.set(g.groupKey, g);
    }
  }

  const orderedAll = sortGroupsOutOfStockLast(groups);
  const picked = [];
  const seen = new Set();

  // 1. Admin-featured groups first (in-stock first, OOS featured kept visible)
  for (const g of orderedAll) {
    if (picked.length >= limit) break;
    if (g.members.some((m) => m.featured) && !seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      picked.push(g);
    }
  }

  // 2. Curated mixed priority across categories (includes OOS flagship items so they stay visible)
  for (const key of POPULAR_GROUP_PRIORITY) {
    if (picked.length >= limit) break;
    const g = byKey.get(key);
    if (g && !seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      picked.push(g);
    }
  }

  // 3. Fill any remaining slots up to limit with other visible groups (in-stock first, then OOS)
  for (const g of orderedAll) {
    if (picked.length >= limit) break;
    if (!seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      picked.push(g);
    }
  }

  return sortGroupsOutOfStockLast(picked.slice(0, limit));
}

/**
 * Build grouped shelf cards for ANY Admin-configured storefront filter or homepage shelf
 * (`manual`, `max_price`, `flag`, or `category`), honoring pinned items (`includeProductIds`),
 * excluded items (`excludeProductIds`), and exact Admin manual/pinned ordering.
 */
export function buildGroupedShelfForFilter(
  groups = [],
  filter = null,
  categoryRecords = null,
  { limit = 12 } = {}
) {
  if (!filter || !Array.isArray(groups) || groups.length === 0) return [];
  const cfg = filter.config || {};

  // Index groups by each underlying product ID so Admin's product-level pins/exclusions map 1-to-1
  const groupByProductId = new Map();
  for (const g of groups) {
    if (!g) continue;
    for (const m of g.members || []) {
      if (m?.id && !groupByProductId.has(String(m.id))) {
        groupByProductId.set(String(m.id), g);
      }
    }
  }

  if (filter.type === "manual") {
    const ids = Array.isArray(cfg.productIds) ? cfg.productIds : [];
    const picked = [];
    const seen = new Set();
    for (const rawId of ids) {
      const g = groupByProductId.get(String(rawId || "").trim());
      if (g && !seen.has(g.groupKey)) {
        seen.add(g.groupKey);
        picked.push(g);
      }
    }
    return Number.isFinite(limit) ? picked.slice(0, limit) : picked;
  }

  const includeIds = Array.isArray(cfg.includeProductIds)
    ? [...new Set(cfg.includeProductIds.map((x) => String(x || "").trim()).filter(Boolean))]
    : [];
  const excludeSet = new Set(
    Array.isArray(cfg.excludeProductIds)
      ? cfg.excludeProductIds.map((x) => String(x || "").trim()).filter(Boolean)
      : []
  );

  // Exclude any group containing an excluded product (unless explicitly pinned)
  const includeSet = new Set(includeIds);
  const isGroupExcluded = (g) => {
    const members = g?.members || [];
    if (members.some((m) => includeSet.has(String(m?.id || "")))) return false;
    return members.some((m) => excludeSet.has(String(m?.id || "")));
  };

  // 1. Pinned items first in exact Admin order
  const pinned = [];
  const seen = new Set();
  for (const id of includeIds) {
    const g = groupByProductId.get(id);
    if (g && !seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      pinned.push(g);
    }
  }

  const eligible = groups.filter((g) => g && !seen.has(g.groupKey) && !isGroupExcluded(g));
  let autoMatched = [];

  if (filter.type === "max_price") {
    const cap = Number(cfg.maxPrice || 0);
    if (Number.isFinite(cap) && cap > 0) {
      autoMatched = eligible
        .filter(
          (g) =>
            (Number(g.fromPriceEtb) > 0 && Number(g.fromPriceEtb) <= cap) ||
            (g.options || []).some((o) => Number(o.priceEtb) > 0 && Number(o.priceEtb) <= cap)
        )
        .sort((a, b) => {
          if (a.allOutOfStock !== b.allOutOfStock) return a.allOutOfStock ? 1 : -1;
          return (Number(a.fromPriceEtb) || 0) - (Number(b.fromPriceEtb) || 0);
        });
    }
  } else if (filter.type === "flag") {
    const flag = String(cfg.flag || "popular").toLowerCase();
    if (flag === "popular") {
      const remainingLimit = Number.isFinite(limit) ? Math.max(0, limit - pinned.length) : eligible.length;
      autoMatched = buildPopularGroupedShelf(eligible, remainingLimit);
    } else if (flag === "in_stock") {
      autoMatched = eligible.filter((g) => !g.allOutOfStock);
    } else if (flag === "auto_delivery") {
      autoMatched = sortGroupsOutOfStockLast(
        eligible.filter((g) =>
          (g.members || []).some(
            (p) =>
              p.fulfillmentType === "auto_cheaptools" ||
              p.fulfillmentType === "auto_bulkepin" ||
              p.fulfillmentType === "auto_fazercards" ||
              p.deliveryType === "Instant Code" ||
              p.deliveryType === "UID Top-Up" ||
              p.deliveryType === "Automated Activation" ||
              /\b(auto|instant)\b/i.test(String(p.badge || ""))
          )
        )
      );
    } else if (flag === "new") {
      autoMatched = sortGroupsOutOfStockLast(
        eligible.filter(
          (g) =>
            g.isNew ||
            (g.members || []).some(
              (p) => p.isNew === true || /\bnew\b/i.test(String(p.badge || ""))
            )
        )
      );
    }
  } else if (filter.type === "category") {
    const targetSlug = slugifyCat(cfg.categorySlug || cfg.categoryName || "");
    const matchedCat = Array.isArray(categoryRecords)
      ? categoryRecords.find(
          (c) =>
            slugifyCat(c.slug || c.id) === targetSlug ||
            slugifyCat(c.name || c.label) === targetSlug
        )
      : null;
    const resolvedSlug = matchedCat
      ? String(matchedCat.slug || matchedCat.id)
      : targetSlug;
    autoMatched = sortGroupsOutOfStockLast(
      eligible.filter((g) => slugifyCat(g.categoryId) === slugifyCat(resolvedSlug))
    );
  }

  const combined = [...pinned, ...autoMatched];
  return Number.isFinite(limit) ? combined.slice(0, limit) : combined;
}

/**
 * Build one horizontal row per visible category in exact Admin `sortOrder`
 * (only non-empty categories), OOS sorted last. Falls back to `STOREFRONT_CATEGORIES`
 * only when `categoryRecords` is empty or omitted.
 */
export function buildCategoryRows(groups = [], categoryRecords = null) {
  const sourceCategories =
    Array.isArray(categoryRecords) && categoryRecords.length > 0
      ? [...categoryRecords]
          .filter((c) => c && c.visible !== false)
          .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
          .map((c) => ({
            id: String(c.slug || c.id || slugifyCat(c.name || c.label)),
            label: String(c.name || c.label || "").trim(),
            shortLabel: String(c.shortLabel || c.name || c.label || "").trim(),
            description: String(c.description || "").trim()
          }))
      : STOREFRONT_CATEGORIES;

  const rows = [];
  for (const cat of sourceCategories) {
    const items = sortGroupsOutOfStockLast(groups.filter((g) => g.categoryId === cat.id));
    if (items.length > 0) {
      rows.push({
        id: cat.id,
        title: cat.label,
        shortLabel: cat.shortLabel || cat.label,
        description: cat.description || "",
        items
      });
    }
  }
  return rows;
}
