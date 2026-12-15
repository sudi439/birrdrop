// Hand-picked marks, tile colours and artwork per product. The artwork lives in
// client/public/images/products/<id>.jpg; if a file is missing the UI falls back
// to the coloured mark.
const BRAND = {
  "pubg-uc": { mark: "UC", badge: "PUBG", bg: "#d9a21b", fg: "#1c1a16" },
  "ff-diamonds": { mark: "FF", badge: "FREE FIRE", bg: "#b8361b", fg: "#fbf8f1" },
  "xbox-gpu": { mark: "XB", badge: "XBOX", bg: "#2f6b3f", fg: "#fbf8f1" },
  "psn-10": { mark: "PS", badge: "PSN", bg: "#2b4a7a", fg: "#fbf8f1" },
  "steam-10": { mark: "ST", badge: "STEAM", bg: "#1c1a16", fg: "#f3ede2" },
  "canva-pro": { mark: "Cv", badge: "CANVA", bg: "#3a8584", fg: "#fbf8f1" },
  "gemini-pro-3m": { mark: "Gm", badge: "GEMINI", bg: "#1d4ed8", fg: "#ffffff" },
  "chatgpt-plus": { mark: "GP", badge: "CHATGPT", bg: "#7b8f5a", fg: "#1c1a16" },
  "netflix-4k": { mark: "N", badge: "NETFLIX", bg: "#6e1d1d", fg: "#fbf8f1" }
};

const KEYWORD_BRANDS = [
  { match: /\b(chatgpt|openai|codex|sora)\b/i, mark: "GP", badge: "OPENAI", bg: "#10a37f", fg: "#ffffff", image: "/images/products/chatgpt-plus.jpg" },
  { match: /\b(gemini|google\s*ai|google\s*one)\b/i, mark: "Gm", badge: "GEMINI", bg: "#1d4ed8", fg: "#ffffff", image: "/images/products/gemini-pro-3m.jpg" },
  { match: /\bcanva\b/i, mark: "Cv", badge: "CANVA", bg: "#00c4cc", fg: "#0d0d10", image: "/images/products/canva-pro.jpg" },
  { match: /\bnetflix\b/i, mark: "N", badge: "NETFLIX", bg: "#b91c1c", fg: "#ffffff", image: "/images/products/netflix-4k.jpg" },
  { match: /\bxbox\b/i, mark: "XB", badge: "XBOX", bg: "#15803d", fg: "#ffffff", image: "/images/products/xbox-gpu.jpg" },
  { match: /\b(psn|playstation)\b/i, mark: "PS", badge: "PSN", bg: "#1d4ed8", fg: "#ffffff", image: "/images/products/psn-10.jpg" },
  { match: /\bsteam\b/i, mark: "ST", badge: "STEAM", bg: "#1e293b", fg: "#f8fafc", image: "/images/products/steam-10.jpg" },
  { match: /\bpubg\b/i, mark: "UC", badge: "PUBG", bg: "#d9a21b", fg: "#1c1a16", image: "/images/products/pubg-uc.jpg" },
  { match: /\bfree\s*fire\b/i, mark: "FF", badge: "FREE FIRE", bg: "#b8361b", fg: "#fbf8f1", image: "/images/products/ff-diamonds.jpg" },
  { match: /\bclaude\b/i, mark: "CL", badge: "CLAUDE", bg: "#c2643d", fg: "#ffffff" },
  { match: /\bcursor\b/i, mark: "CU", badge: "CURSOR", bg: "#2563eb", fg: "#ffffff" },
  { match: /\bperplexity\b/i, mark: "PX", badge: "PERPLEXITY", bg: "#0f766e", fg: "#ffffff" },
  { match: /\b(grok|supergrok|xai)\b/i, mark: "GK", badge: "GROK", bg: "#18181b", fg: "#ffffff" },
  { match: /\b(deepseek|kimi|glm)\b/i, mark: "AI", badge: "AI API", bg: "#4f46e5", fg: "#ffffff" },
  { match: /\bqwen\b/i, mark: "QW", badge: "QWEN", bg: "#6d28d9", fg: "#ffffff" },
  { match: /\bmuse\b/i, mark: "MS", badge: "MUSE AI", bg: "#7c3aed", fg: "#ffffff" },
  { match: /\bmidjourney\b/i, mark: "MJ", badge: "MIDJOURNEY", bg: "#312e81", fg: "#ffffff" },
  { match: /\brunway\b/i, mark: "RW", badge: "RUNWAY", bg: "#0f172a", fg: "#38bdf8" },
  { match: /\belevenlabs\b/i, mark: "11", badge: "ELEVENLABS", bg: "#1e1b4b", fg: "#ffffff" },
  { match: /\bzoom\b/i, mark: "ZM", badge: "ZOOM", bg: "#2563eb", fg: "#ffffff" },
  { match: /\bspotify\b/i, mark: "SP", badge: "SPOTIFY", bg: "#16a34a", fg: "#ffffff" },
  { match: /\bcapcut\b/i, mark: "CC", badge: "CAPCUT", bg: "#18181b", fg: "#f8fafc" },
  { match: /\byoutube\b/i, mark: "YT", badge: "YOUTUBE", bg: "#dc2626", fg: "#ffffff" },
  { match: /\badobe\b/i, mark: "AD", badge: "ADOBE", bg: "#dc2626", fg: "#ffffff" },
  { match: /\b(vpn|nord|express|surfshark|mullvad|proton)\b/i, mark: "VP", badge: "VPN", bg: "#0284c7", fg: "#ffffff" },
  { match: /\b(microsoft|office|365|windows|copilot)\b/i, mark: "MS", badge: "MICROSOFT", bg: "#0369a1", fg: "#ffffff" },
  { match: /\b(discord|nitro)\b/i, mark: "DC", badge: "DISCORD", bg: "#5865f2", fg: "#ffffff" },
  { match: /\btelegram\b/i, mark: "TG", badge: "TELEGRAM", bg: "#0ea5e9", fg: "#ffffff" },
  { match: /\bduolingo\b/i, mark: "DU", badge: "DUOLINGO", bg: "#22c55e", fg: "#0d0d10" },
  { match: /\bcrunchyroll\b/i, mark: "CR", badge: "CRUNCHYROLL", bg: "#ea580c", fg: "#ffffff" },
  { match: /\blinkedin\b/i, mark: "in", badge: "LINKEDIN", bg: "#0a66c2", fg: "#ffffff" }
];

const FALLBACK_PALETTE = [
  { bg: "#2563eb", fg: "#ffffff" },
  { bg: "#7c3aed", fg: "#ffffff" },
  { bg: "#0f766e", fg: "#ffffff" },
  { bg: "#b45309", fg: "#ffffff" },
  { bg: "#be123c", fg: "#ffffff" },
  { bg: "#334155", fg: "#f8fafc" }
];

export function brandFor(product) {
  const known = BRAND[product.id];
  if (known) {
    return { ...known, image: product.imageUrl || `/images/products/${product.id}.jpg` };
  }

  const name = String(product.name || "");
  const matched = KEYWORD_BRANDS.find((b) => b.match.test(name));
  if (matched) {
    return {
      mark: matched.mark,
      badge: matched.badge,
      bg: matched.bg,
      fg: matched.fg,
      image: product.imageUrl || matched.image || null
    };
  }

  const words = name.replace(/[^a-zA-Z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  const mark = (words.slice(0, 2).map((w) => w[0]).join("") || "BD").toUpperCase();
  const badge = (words[0] || "PRO").slice(0, 10).toUpperCase();
  const hash = name.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tone = FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length];
  return { mark, badge, bg: tone.bg, fg: tone.fg, image: product.imageUrl || null };
}

// Hero banner slides. `category` is the catalog filter the button jumps to.
export const HERO_SLIDES = [
  {
    id: "games",
    image: "/images/hero/hero-games.jpg",
    bg: "#161820",
    accent: "#ffb300",
    kicker: "Game credit",
    title: "Top up with just a Player ID",
    cta: "Shop games & passes",
    category: "Games & Passes"
  },
  {
    id: "cards",
    image: "/images/hero/hero-cards.jpg",
    bg: "#16191e",
    accent: "#24b456",
    kicker: "Gift cards & passes",
    title: "Codes land in your Orders tab",
    cta: "Shop gift cards",
    category: "Games & Passes"
  },
  {
    id: "subs",
    image: "/images/hero/hero-subs.jpg",
    bg: "#181822",
    accent: "#ff4d30",
    kicker: "Subscriptions",
    title: "Gemini, ChatGPT, Claude & more",
    cta: "Shop subscriptions",
    category: "Subscriptions"
  }
];

export const STORE_CATEGORIES = ["All", "Games & Passes", "Subscriptions"];

const GAME_GROUPS = [
  { key: "pubg", title: "PUBG Mobile", match: /\bpubg\b/i },
  { key: "free-fire", title: "Free Fire", match: /\bfree\s*fire\b/i },
  { key: "xbox", title: "Xbox Game Pass", match: /\bxbox\b/i },
  { key: "playstation", title: "PlayStation", match: /\b(psn|playstation)\b/i },
  { key: "steam", title: "Steam", match: /\bsteam\b/i }
];

const SUBSCRIPTION_GROUPS = [
  { key: "gemini", title: "Gemini", match: /\b(gemini|google\s*ai|google\s*one)\b/i },
  { key: "chatgpt", title: "ChatGPT & OpenAI", match: /\b(chatgpt|openai|codex|sora)\b/i },
  { key: "claude", title: "Claude", match: /\bclaude\b/i },
  { key: "kimi", title: "Kimi", match: /\bkimi\b/i },
  { key: "deepseek", title: "DeepSeek", match: /\bdeepseek\b/i },
  { key: "grok", title: "Grok", match: /\b(grok|supergrok|xai)\b/i },
  { key: "cursor", title: "Cursor", match: /\bcursor\b/i },
  { key: "qwen", title: "Qwen", match: /\bqwen\b/i },
  { key: "muse-ai", title: "Muse AI", match: /\bmuse\b/i },
  { key: "perplexity", title: "Perplexity", match: /\bperplexity\b/i },
  { key: "canva", title: "Canva", match: /\bcanva\b/i },
  { key: "capcut", title: "CapCut", match: /\bcapcut\b/i },
  { key: "netflix", title: "Netflix", match: /\bnetflix\b/i },
  { key: "spotify", title: "Spotify", match: /\bspotify\b/i },
  { key: "streaming", title: "Streaming & Music", match: /\b(prime\s*video|amazon\s*prime|apple\s*music|youtube|crunchyroll)\b/i },
  { key: "audio-ai", title: "ElevenLabs & MiniMax", match: /\b(elevenlabs|elevenreader|minimax|midjourney|runway)\b/i },
  { key: "vpn", title: "VPN Services", match: /\b(vpn|surfshark|expressvpn|proton|hma|v2ray|nord|mullvad)\b/i },
  { key: "zoom", title: "Zoom", match: /\bzoom\b/i },
  { key: "notion", title: "Notion", match: /\bnotion\b/i },
  { key: "microsoft", title: "Microsoft & Office", match: /\b(microsoft|office|windows|copilot)\b/i },
  { key: "discord", title: "Discord & Social", match: /\b(discord|telegram|linkedin)\b/i },
  { key: "design-dev", title: "Design & Dev Tools", match: /\b(adobe|autocad|autodesk|solidworks|picsart|mobbin|unity|warp|magic\s*patterns|supercut|grammarly|readwise)\b/i },
  { key: "learning", title: "Learning & Courses", match: /\b(coursera|udemy|edx|quizlet|duolingo|wordwall|waking\s*up)\b/i }
];

// Packages pinned to the "Popular" shelf (matched by package id).
const POPULAR_PACKAGE_IDS = [
  "gemini-3m-plan",
  "pubg-325",
  "ff-310",
  "xbox-1m",
  "gpt-1m",
  "nf-1m",
  "canva-1m"
];
const BUDGET_LIMIT_ETB = 600;

function isGameCategory(category) {
  return category === "Game Currencies" || category === "Game Passes";
}

function sortRowItems(items) {
  return [...items].sort((a, b) => {
    const aIn = (a.product.stock ?? 0) > 0 && a.product.prostoreInStock !== false ? 0 : 1;
    const bIn = (b.product.stock ?? 0) > 0 && b.product.prostoreInStock !== false ? 0 : 1;
    if (aIn !== bIn) return aIn - bIn;
    return (a.pkg.priceEtb || 0) - (b.pkg.priceEtb || 0);
  });
}

function flattenProducts(products) {
  return products.flatMap((product) =>
    (product.packages || []).map((pkg) => ({ product, pkg }))
  );
}

export function buildShelves(products) {
  const flat = flattenProducts(products);
  const popular = POPULAR_PACKAGE_IDS.map((id) => flat.find((x) => x.pkg.id === id)).filter(Boolean);
  const budget = flat
    .filter((x) => x.pkg.priceEtb <= BUDGET_LIMIT_ETB && (x.product.stock ?? 0) > 0)
    .sort((a, b) => a.pkg.priceEtb - b.pkg.priceEtb)
    .slice(0, 10);

  // Curated highlights for Games & Passes and Top AI & Subscriptions on the All tab
  const gameHighlights = sortRowItems(
    flat.filter((x) => isGameCategory(x.product.category))
  ).slice(0, 10);

  const subGroups = buildGroupedRows(products, "Subscriptions");
  const subHighlights = [];
  for (const group of subGroups) {
    if (subHighlights.length >= 12) break;
    const pick = group.items.find((x) => (x.product.stock ?? 0) > 0) || group.items[0];
    if (pick && !subHighlights.some((h) => h.pkg.id === pick.pkg.id)) {
      subHighlights.push(pick);
    }
  }

  return {
    popular,
    budget,
    budgetLimit: BUDGET_LIMIT_ETB,
    gameHighlights,
    subHighlights
  };
}

export function buildGroupedRows(products, activeCategory) {
  const isGamesTab = activeCategory === "Games & Passes";
  const isSubsTab = activeCategory === "Subscriptions";

  const scoped = products.filter((p) => {
    if (isGamesTab) return isGameCategory(p.category);
    if (isSubsTab) return p.category === "Subscriptions";
    return true;
  });

  const rules = isGamesTab
    ? GAME_GROUPS
    : isSubsTab
    ? SUBSCRIPTION_GROUPS
    : [...GAME_GROUPS, ...SUBSCRIPTION_GROUPS];

  const buckets = new Map();
  const dynamicBuckets = new Map();

  for (const product of scoped) {
    const entries = (product.packages || []).map((pkg) => ({ product, pkg }));
    if (!entries.length) continue;

    const matchedRule = rules.find((r) => r.match.test(product.name || ""));
    if (matchedRule) {
      if (!buckets.has(matchedRule.key)) {
        buckets.set(matchedRule.key, {
          key: matchedRule.key,
          title: matchedRule.title,
          items: []
        });
      }
      buckets.get(matchedRule.key).items.push(...entries);
    } else if (isGamesTab) {
      const dynKey = `other-${product.id}`;
      dynamicBuckets.set(dynKey, {
        key: dynKey,
        title: product.name,
        items: entries
      });
    } else {
      const fallbackKey = "more-subscriptions";
      if (!dynamicBuckets.has(fallbackKey)) {
        dynamicBuckets.set(fallbackKey, {
          key: fallbackKey,
          title: "More Subscriptions",
          items: []
        });
      }
      dynamicBuckets.get(fallbackKey).items.push(...entries);
    }
  }

  const ordered = [];
  for (const rule of rules) {
    const b = buckets.get(rule.key);
    if (b && b.items.length > 0) {
      ordered.push({
        key: b.key,
        title: b.title,
        items: sortRowItems(b.items)
      });
    }
  }
  for (const b of dynamicBuckets.values()) {
    if (b.items.length > 0) {
      ordered.push({
        key: b.key,
        title: b.title,
        items: sortRowItems(b.items)
      });
    }
  }

  return ordered;
}
