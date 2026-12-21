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

export const STOREFRONT_CATEGORIES = [
  { id: "game-topups", label: "Game Top-Ups", shortLabel: "Game Top-Ups" },
  { id: "gift-cards", label: "Gift Cards", shortLabel: "Gift Cards" },
  { id: "ai-tools", label: "AI Tools", shortLabel: "AI Tools" },
  { id: "streaming-music", label: "Streaming & Music", shortLabel: "Streaming" },
  { id: "design-video", label: "Design & Video", shortLabel: "Design & Video" },
  { id: "social", label: "Social", shortLabel: "Social" },
  { id: "vpn-software", label: "VPN & Software", shortLabel: "VPN & Software" }
];

// Curated mixed Popular shelf priority (max 8 in-stock grouped cards across categories)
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
  if (/\bmidjourney\b/i.test(name)) {
    return { categoryId: "ai-tools", groupKey: "midjourney-ai", title: "Midjourney" };
  }
  if (/\b(manus|heygen|github\s*copilot|copilot)\b/i.test(name)) {
    const clean = normalizeDisplayTitle(name).split(/\s+/)[0] || "AI Tool";
    return {
      categoryId: "ai-tools",
      groupKey: `ai-${clean.toLowerCase()}`,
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
  const isGame =
    product?.category === "Game Currencies" ||
    product?.category === "Game Passes" ||
    product?.category === "Games & Passes";
  return {
    categoryId: isGame ? (isGiftCode ? "gift-cards" : "game-topups") : "vpn-software",
    groupKey: `other-${product.id || cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    title: cleanTitle
  };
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

/**
 * Format a selectable option label on the grouped PDP strictly as:
 *   `Amount or duration · Delivery type · Region` (region omitted when Global).
 */
export function formatGroupedOptionLabel(product, pkg, groupTitle = "") {
  const rawName = String(product?.name || "");
  const rawPkg = String(pkg?.label || "");
  const cardFmt = formatCardDisplay(product, pkg);
  const duration = extractDuration(rawPkg) || extractDuration(rawName);
  const limitedRegion = expandRegionLabel(product?.region, rawName);
  const isGiftCard = classifyProductGroup(product).categoryId === "gift-cards";

  // Determine precise delivery label (NEVER "Instant")
  let delivery = "Digital Code";
  if (/\bpubg\b/i.test(rawName) && !isGiftCard) {
    if (/\(\s*auto\s*\)/i.test(rawName)) delivery = "Standard UID Top-Up";
    else if (/\(\s*manual\s*\)/i.test(rawName)) delivery = "Manual UID Top-Up";
    else if (/\(\s*reserve\s*\)/i.test(rawName)) delivery = "Queued UID Top-Up";
    else delivery = "UID Top-Up";
  } else if (/\bmobile\s*legends\b/i.test(rawName) && !isGiftCard) {
    if (/\(\s*exclusive\s*\)/i.test(rawName)) delivery = "Exclusive UID Top-Up";
    else if (/\(\s*special\s*\)/i.test(rawName)) delivery = "Special UID Top-Up";
    else delivery = "UID Top-Up";
  } else if (isGiftCard) {
    delivery = /\bjava\s*&\s*bedrock\b/i.test(rawName) ? "Redeem Code" : "Gift Card Code";
  } else if (
    String(product?.deliveryType || "").toLowerCase().includes("uid") ||
    product?.fazercardsKind === "topup"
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

  // Build concise primary amount/plan/duration prefix without repeating groupTitle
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

    // Special cleanup for Minecraft PC packages ("Java & Bedrock (PC)")
    if (/\bminecraft\b/i.test(groupTitle) && /^minecraft\s+/i.test(planOrAmt)) {
      planOrAmt = planOrAmt.replace(/^minecraft\s+/i, "").trim();
    }

    // For PUBG Prime (12 Months) etc., attach duration cleanly in parentheses or separator
    if (planOrAmt && duration) {
      primary = `${planOrAmt} · ${duration.label}`;
    } else if (planOrAmt) {
      primary = planOrAmt;
    } else if (duration) {
      primary = duration.label;
    } else {
      primary = formatOrderDisplayName(rawPkg) || rawPkg;
    }
  }

  const parts = [primary, delivery, limitedRegion].filter(Boolean);
  return {
    label: parts.join(" · "),
    primary,
    delivery,
    region: limitedRegion,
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
 */
export function buildGroupedCatalog(products = [], nowMs = Date.now()) {
  const byKey = new Map();

  for (const product of products || []) {
    if (!product || product.visible === false) continue;
    const pkgs = Array.isArray(product.packages)
      ? product.packages.filter((k) => k && k.active !== false)
      : [];
    if (!pkgs.length) continue;

    const { categoryId, groupKey, title } = classifyProductGroup(product);
    if (!byKey.has(groupKey)) {
      byKey.set(groupKey, {
        groupKey,
        categoryId,
        title,
        members: [],
        options: []
      });
    }
    const group = byKey.get(groupKey);
    group.members.push(product);

    for (const pkg of pkgs) {
      const outOfStock = isCardOutOfStock(product, pkg);
      const stock = outOfStock ? 0 : getEffectivePkgStock(product, pkg);
      const formatted = formatGroupedOptionLabel(product, pkg, title);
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
        durationLabel: formatted.durationLabel,
        priceEtb: Number(pkg.priceEtb || 0),
        stock,
        outOfStock,
        popular: Boolean(pkg.popular)
      });
    }
  }

  const groups = [];
  for (const group of byKey.values()) {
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
      if (mStock > 0 && member.inStock !== false && member.supplierInStock !== false) {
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
 * Build the Popular shelf: max 8 IN-STOCK grouped cards mixed across categories.
 */
export function buildPopularGroupedShelf(groups = [], limit = 8) {
  const inStockByKey = new Map();
  const allInStock = [];
  for (const g of groups) {
    if (!g.allOutOfStock) {
      inStockByKey.set(g.groupKey, g);
      allInStock.push(g);
    }
  }

  const picked = [];
  const seen = new Set();

  // 1. Admin-featured in-stock groups first
  for (const g of allInStock) {
    if (picked.length >= limit) break;
    if (g.members.some((m) => m.featured) && !seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      picked.push(g);
    }
  }

  // 2. Curated mixed priority across categories
  for (const key of POPULAR_GROUP_PRIORITY) {
    if (picked.length >= limit) break;
    const g = inStockByKey.get(key);
    if (g && !seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      picked.push(g);
    }
  }

  // 3. Fill any remaining slots up to limit with other in-stock groups
  for (const g of allInStock) {
    if (picked.length >= limit) break;
    if (!seen.has(g.groupKey)) {
      seen.add(g.groupKey);
      picked.push(g);
    }
  }

  return picked.slice(0, limit);
}

/**
 * Build one horizontal row per category (only non-empty categories), OOS sorted last.
 */
export function buildCategoryRows(groups = []) {
  const rows = [];
  for (const cat of STOREFRONT_CATEGORIES) {
    const items = sortGroupsOutOfStockLast(groups.filter((g) => g.categoryId === cat.id));
    if (items.length > 0) {
      rows.push({
        id: cat.id,
        title: cat.label,
        shortLabel: cat.shortLabel,
        items
      });
    }
  }
  return rows;
}
