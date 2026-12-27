// Lightweight server-side storefront category classifier & summary builder.
// Mirrors client/src/utils/catalogGroups.js so GET /api/categories returns
// exact grouped item counts and GET /api/products?categoryId=<slug> fetches
// only the selected category's packages on demand.

export const STOREFRONT_CATEGORY_DEFS = [
  { id: "game-topups", name: "Game Top-Ups", shortLabel: "Game Top-Ups", icon: "gamepad" },
  { id: "gift-cards", name: "Gift Cards", shortLabel: "Gift Cards", icon: "gift" },
  { id: "ai-tools", name: "AI Tools", shortLabel: "AI Tools", icon: "sparkles" },
  { id: "streaming-music", name: "Streaming & Music", shortLabel: "Streaming", icon: "tv" },
  { id: "design-video", name: "Design & Video", shortLabel: "Design & Video", icon: "palette" },
  { id: "social", name: "Social", shortLabel: "Social", icon: "users" },
  { id: "vpn-software", name: "VPN & Software", shortLabel: "VPN & Software", icon: "shield" }
];

const HIDDEN_GROUP_KEYS = new Set([
  "pubg-mobile-gift-card",
  "free-fire-gift-card",
  "mobile-legends-gift-card"
]);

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
  if (/\bmidjourney\b/i.test(name)) return { categoryId: "ai-tools", groupKey: "midjourney-ai" };
  if (/\b(manus|heygen|github\s*copilot|copilot)\b/i.test(name)) {
    const first = name.trim().split(/\s+/)[0] || "ai";
    return { categoryId: "ai-tools", groupKey: `ai-${first.toLowerCase()}` };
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

  const isGame =
    product?.category === "Game Currencies" ||
    product?.category === "Game Passes" ||
    product?.category === "Games & Passes";
  return {
    categoryId: isGame ? (isGiftCode ? "gift-cards" : "game-topups") : "vpn-software",
    groupKey: `other-${id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
  };
}

export function buildStorefrontCategorySummaries(visibleProducts = []) {
  const groupsByCat = new Map();
  const packagesByCat = new Map();

  for (const def of STOREFRONT_CATEGORY_DEFS) {
    groupsByCat.set(def.id, new Set());
    packagesByCat.set(def.id, 0);
  }

  for (const product of visibleProducts) {
    const activePkgs = (product.packages || []).filter((p) => p && p.active !== false);
    if (activePkgs.length === 0) continue;
    const { categoryId, groupKey } = classifyStorefrontProduct(product);
    if (HIDDEN_GROUP_KEYS.has(groupKey)) continue;
    if (!groupsByCat.has(categoryId)) continue;
    groupsByCat.get(categoryId).add(groupKey);
    packagesByCat.set(categoryId, (packagesByCat.get(categoryId) || 0) + activePkgs.length);
  }

  return STOREFRONT_CATEGORY_DEFS.map((def) => ({
    id: def.id,
    name: def.name,
    shortLabel: def.shortLabel,
    icon: def.icon,
    itemCount: groupsByCat.get(def.id)?.size || 0,
    packageCount: packagesByCat.get(def.id) || 0
  }));
}

export function filterProductsByStorefrontCategory(visibleProducts = [], categoryId = "") {
  const target = String(categoryId || "").trim().toLowerCase();
  if (!target || target === "all") return visibleProducts;
  return visibleProducts.filter((product) => {
    const { categoryId: mapped, groupKey } = classifyStorefrontProduct(product);
    if (HIDDEN_GROUP_KEYS.has(groupKey)) return false;
    return mapped === target;
  });
}
