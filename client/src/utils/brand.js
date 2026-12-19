// Hand-picked marks, tile colours and 800x600 WebP artwork per product.
// All assets live in client/public/images/products/*.webp.
const BRAND = {
  "pubg-uc": { mark: "UC", badge: "PUBG", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/pubg-uc.webp" },
  "ff-diamonds": { mark: "FF", badge: "FREE FIRE", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/ff-diamonds.webp" },
  "xbox-gpu": { mark: "XB", badge: "XBOX", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/xbox-gpu.webp" },
  "psn-10": { mark: "PS", badge: "PSN", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/psn-10.webp" },
  "steam-10": { mark: "ST", badge: "STEAM", bg: "#14161d", fg: "#f3ede2", image: "/images/products/steam.webp" },
  "canva-pro": { mark: "Cv", badge: "CANVA", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/canva-pro.webp" },
  "gemini-pro-3m": { mark: "Gm", badge: "GEMINI", bg: "#14161d", fg: "#ffffff", image: "/images/products/gemini-pro.webp" },
  "chatgpt-plus": { mark: "GP", badge: "CHATGPT", bg: "#14161d", fg: "#ffffff", image: "/images/products/chatgpt.webp" },
  "netflix-4k": { mark: "N", badge: "NETFLIX", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/netflix-4k.webp" }
};

const KEYWORD_BRANDS = [
  // Games & Passes
  { match: /\bpubg\b/i, mark: "UC", badge: "PUBG", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/pubg-uc.webp" },
  { match: /\bfree\s*fire\b/i, mark: "FF", badge: "FREE FIRE", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/ff-diamonds.webp" },
  { match: /\bmobile\s*legends\b/i, mark: "ML", badge: "MLBB", bg: "#14161d", fg: "#ffffff", image: "/images/products/mobile-legends.webp" },
  { match: /\bgenshin\b/i, mark: "GI", badge: "GENSHIN", bg: "#14161d", fg: "#ffffff", image: "/images/products/genshin-impact.webp" },
  { match: /\bhonkai\b/i, mark: "SR", badge: "STAR RAIL", bg: "#14161d", fg: "#ffffff", image: "/images/products/honkai-star-rail.webp" },
  { match: /\bzenless\b/i, mark: "ZZ", badge: "ZZZ", bg: "#14161d", fg: "#ffffff", image: "/images/products/zenless-zone-zero.webp" },
  { match: /\bwuthering\b/i, mark: "WW", badge: "WUWA", bg: "#14161d", fg: "#ffffff", image: "/images/products/wuthering-waves.webp" },
  { match: /\bdelta\s*force\b/i, mark: "DF", badge: "DELTA", bg: "#14161d", fg: "#ffffff", image: "/images/products/delta-force.webp" },
  { match: /\barena\s*breakout\b/i, mark: "AB", badge: "ARENA", bg: "#14161d", fg: "#ffffff", image: "/images/products/arena-breakout.webp" },
  { match: /\bblood\s*strike\b/i, mark: "BS", badge: "STRIKE", bg: "#14161d", fg: "#ffffff", image: "/images/products/blood-strike.webp" },
  { match: /\bhonor\s*of\s*kings\b/i, mark: "HK", badge: "HOK", bg: "#14161d", fg: "#ffffff", image: "/images/products/honor-of-kings.webp" },
  { match: /\b8\s*ball\s*pool\b/i, mark: "8B", badge: "8 BALL", bg: "#14161d", fg: "#ffffff", image: "/images/products/8-ball-pool.webp" },
  { match: /\bbigo\s*live\b/i, mark: "BG", badge: "BIGO", bg: "#14161d", fg: "#ffffff", image: "/images/products/bigo-live.webp" },
  { match: /\broblox\b/i, mark: "RB", badge: "ROBLOX", bg: "#14161d", fg: "#ffffff", image: "/images/products/roblox.webp" },
  { match: /\bvalorant\b/i, mark: "VL", badge: "VALORANT", bg: "#14161d", fg: "#ffffff", image: "/images/products/valorant.webp" },
  { match: /\bxbox\b/i, mark: "XB", badge: "XBOX", bg: "#14161d", fg: "#ffffff", image: "/images/products/xbox-gpu.webp" },
  { match: /\b(psn|playstation)\b/i, mark: "PS", badge: "PSN", bg: "#14161d", fg: "#ffffff", image: "/images/products/psn-10.webp" },
  { match: /\bsteam\b/i, mark: "ST", badge: "STEAM", bg: "#14161d", fg: "#f8fafc", image: "/images/products/steam.webp" },
  { match: /\bnintendo\b/i, mark: "NT", badge: "NINTENDO", bg: "#14161d", fg: "#ffffff", image: "/images/products/nintendo.webp" },
  { match: /\brazer\s*gold\b/i, mark: "RZ", badge: "RAZER", bg: "#14161d", fg: "#ffffff", image: "/images/products/razer-gold.webp" },
  { match: /\bgoogle\s*play\b/i, mark: "GP", badge: "PLAY", bg: "#14161d", fg: "#ffffff", image: "/images/products/google-play.webp" },
  { match: /\b(app\s*store|itunes)\b/i, mark: "AP", badge: "APPLE", bg: "#14161d", fg: "#ffffff", image: "/images/products/apple-itunes.webp" },
  { match: /\bamazon\b/i, mark: "AZ", badge: "AMAZON", bg: "#14161d", fg: "#ffffff", image: "/images/products/amazon.webp" },
  { match: /\bfortnite\b/i, mark: "FN", badge: "FORTNITE", bg: "#14161d", fg: "#ffffff", image: "/images/products/fortnite.webp" },
  { match: /\bminecraft\b/i, mark: "MC", badge: "MINECRAFT", bg: "#14161d", fg: "#ffffff", image: "/images/products/minecraft.webp" },
  { match: /\b(ea\s*sports|fc\s*2[456])\b/i, mark: "FC", badge: "EA FC", bg: "#14161d", fg: "#ffffff", image: "/images/products/ea-fc-26.webp" },
  { match: /\bapex\s*legends\b/i, mark: "AP", badge: "APEX", bg: "#14161d", fg: "#ffffff", image: "/images/products/apex-legends.webp" },
  { match: /\byalla\s*ludo\b/i, mark: "YL", badge: "YALLA LUDO", bg: "#14161d", fg: "#ffffff", image: "/images/products/yalla-ludo.webp" },
  { match: /\bfarlight\s*84\b/i, mark: "F8", badge: "FARLIGHT", bg: "#14161d", fg: "#ffffff", image: null },
  { match: /\b(nikke|goddess\s*of\s*victory)\b/i, mark: "NK", badge: "NIKKE", bg: "#14161d", fg: "#ffffff", image: null },
  { match: /\bmagic\s*chess\b/i, mark: "MC", badge: "MAGIC CHESS", bg: "#14161d", fg: "#ffffff", image: null },
  { match: /\bnew\s*state\b/i, mark: "NS", badge: "NEW STATE", bg: "#14161d", fg: "#ffffff", image: "/images/products/pubg-uc.webp" },
  { match: /\bmarvel\s*rivals\b/i, mark: "MR", badge: "RIVALS", bg: "#14161d", fg: "#ffffff", image: null },
  { match: /\boverwatch\b/i, mark: "OW", badge: "OVERWATCH", bg: "#14161d", fg: "#ffffff", image: null },
  { match: /\bexitlag\b/i, mark: "EL", badge: "EXITLAG", bg: "#14161d", fg: "#ffffff", image: null },
  { match: /\bgearup\b/i, mark: "GU", badge: "GEARUP", bg: "#14161d", fg: "#ffffff", image: null },

  // AI Models & Platforms (Lobe Icons + Custom)
  { match: /\b(gemini|google\s*ai|google\s*one)\b/i, mark: "Gm", badge: "GEMINI", bg: "#14161d", fg: "#ffffff", image: "/images/products/gemini-pro.webp" },
  { match: /\bcodex\b/i, mark: ">_", badge: "CODEX", bg: "#14161d", fg: "#ffffff", image: "/images/products/codex-api.webp" },
  { match: /\b(chatgpt|openai|sora)\b/i, mark: "GP", badge: "OPENAI", bg: "#14161d", fg: "#ffffff", image: "/images/products/chatgpt.webp" },
  { match: /\bclaude\b/i, mark: "CL", badge: "CLAUDE", bg: "#14161d", fg: "#ffffff", image: "/images/products/claude-ai.webp" },
  { match: /\bkimi\b/i, mark: "KM", badge: "KIMI", bg: "#14161d", fg: "#ffffff", image: "/images/products/kimi-ai.webp" },
  { match: /\bdeepseek\b/i, mark: "DS", badge: "DEEPSEEK", bg: "#14161d", fg: "#ffffff", image: "/images/products/deepseek-ai.webp" },
  { match: /\b(grok|supergrok|xai)\b/i, mark: "GK", badge: "GROK", bg: "#14161d", fg: "#ffffff", image: "/images/products/grok-ai.webp" },
  { match: /\bqwen\b/i, mark: "QW", badge: "QWEN", bg: "#14161d", fg: "#ffffff", image: "/images/products/qwen-ai.webp" },
  { match: /\bmuse\b/i, mark: "MS", badge: "MUSE AI", bg: "#14161d", fg: "#ffffff", image: "/images/products/muse-ai.webp" },
  { match: /\b(elevenlabs|elevenreader)\b/i, mark: "11", badge: "ELEVENLABS", bg: "#14161d", fg: "#ffffff", image: "/images/products/elevenlabs.webp" },
  { match: /\bminimax\b/i, mark: "MM", badge: "MINIMAX", bg: "#14161d", fg: "#ffffff", image: "/images/products/minimax-ai.webp" },
  { match: /\bsuno\b/i, mark: "SN", badge: "SUNO", bg: "#14161d", fg: "#ffffff", image: "/images/products/suno-ai.webp" },
  { match: /\bkling\b/i, mark: "KL", badge: "KLING AI", bg: "#14161d", fg: "#ffffff", image: "/images/products/kling-ai.webp" },
  { match: /\bmeta\s*ai\b/i, mark: "MA", badge: "META AI", bg: "#14161d", fg: "#ffffff", image: "/images/products/meta-ai.webp" },
  { match: /\barize\b/i, mark: "AZ", badge: "ARIZE", bg: "#14161d", fg: "#ffffff", image: "/images/products/arize-ai.webp" },

  // Streaming, Creative & Video
  { match: /\bcanva\b/i, mark: "Cv", badge: "CANVA", bg: "#14161d", fg: "#ffffff", image: "/images/products/canva-pro.webp" },
  { match: /\bcapcut\b/i, mark: "CC", badge: "CAPCUT", bg: "#14161d", fg: "#f8fafc", image: "/images/products/capcut-pro.webp" },
  { match: /\bnetflix\b/i, mark: "N", badge: "NETFLIX", bg: "#14161d", fg: "#ffffff", image: "/images/products/netflix-4k.webp" },
  { match: /\bspotify\b/i, mark: "SP", badge: "SPOTIFY", bg: "#14161d", fg: "#ffffff", image: "/images/products/spotify-premium.webp" },
  { match: /\b(prime\s*video|amazon\s*prime)\b/i, mark: "PV", badge: "PRIME", bg: "#14161d", fg: "#ffffff", image: "/images/products/prime-video.webp" },
  { match: /\bapple\s*music\b/i, mark: "AM", badge: "APPLE MUSIC", bg: "#14161d", fg: "#ffffff", image: "/images/products/apple-music.webp" },

  // VPN Services
  { match: /\bsurfshark\b/i, mark: "SS", badge: "SURFSHARK", bg: "#14161d", fg: "#ffffff", image: "/images/products/surfshark-vpn.webp" },
  { match: /\bexpressvpn\b/i, mark: "EX", badge: "EXPRESSVPN", bg: "#14161d", fg: "#ffffff", image: "/images/products/expressvpn.webp" },
  { match: /\bproton\s*vpn\b/i, mark: "PV", badge: "PROTON VPN", bg: "#14161d", fg: "#ffffff", image: "/images/products/proton-vpn.webp" },
  { match: /\bnordvpn\b/i, mark: "NV", badge: "NORDVPN", bg: "#14161d", fg: "#ffffff", image: "/images/products/nordvpn.webp" },
  { match: /\bhma\b/i, mark: "HM", badge: "HMA VPN", bg: "#14161d", fg: "#ffffff", image: "/images/products/hma-vpn.webp" },
  { match: /\bv2ray\b/i, mark: "V2", badge: "V2RAY", bg: "#14161d", fg: "#ffffff", image: "/images/products/v2ray-vpn.webp" },

  // Productivity, Work & Social
  { match: /\bzoom\b/i, mark: "ZM", badge: "ZOOM", bg: "#14161d", fg: "#ffffff", image: "/images/products/zoom-pro.webp" },
  { match: /\bnotion\b/i, mark: "NT", badge: "NOTION", bg: "#14161d", fg: "#ffffff", image: "/images/products/notion.webp" },
  { match: /\b(microsoft|office|365|windows|copilot)\b/i, mark: "MS", badge: "MICROSOFT", bg: "#14161d", fg: "#ffffff", image: "/images/products/microsoft-365.webp" },
  { match: /\b(discord|nitro)\b/i, mark: "DC", badge: "DISCORD", bg: "#14161d", fg: "#ffffff", image: "/images/products/discord-nitro.webp" },
  { match: /\blinkedin\b/i, mark: "in", badge: "LINKEDIN", bg: "#14161d", fg: "#ffffff", image: "/images/products/linkedin-premium.webp" },
  { match: /\bgrammarly\b/i, mark: "GR", badge: "GRAMMARLY", bg: "#14161d", fg: "#ffffff", image: "/images/products/grammarly.webp" },
  { match: /\breadwise\b/i, mark: "RW", badge: "READWISE", bg: "#14161d", fg: "#ffffff", image: "/images/products/readwise.webp" },
  { match: /\bairtable\b/i, mark: "AT", badge: "AIRTABLE", bg: "#14161d", fg: "#ffffff", image: "/images/products/airtable.webp" },
  { match: /\bintercom\b/i, mark: "IC", badge: "INTERCOM", bg: "#14161d", fg: "#ffffff", image: "/images/products/intercom.webp" },
  { match: /\bcustomer\.?io\b/i, mark: "CI", badge: "CUSTOMER.IO", bg: "#14161d", fg: "#ffffff", image: "/images/products/customerio.webp" },
  { match: /\bilovepdf\b/i, mark: "IP", badge: "ILOVEPDF", bg: "#14161d", fg: "#ffffff", image: "/images/products/ilovepdf.webp" },
  { match: /\bpdf2go\b/i, mark: "P2", badge: "PDF2GO", bg: "#14161d", fg: "#ffffff", image: "/images/products/pdf2go.webp" },

  // Design & Developer Tools
  { match: /\badobe\b/i, mark: "AD", badge: "ADOBE", bg: "#14161d", fg: "#ffffff", image: "/images/products/adobe-creative.webp" },
  { match: /\b(autodesk|autocad)\b/i, mark: "AD", badge: "AUTODESK", bg: "#14161d", fg: "#ffffff", image: "/images/products/autodesk.webp" },
  { match: /\bsolidworks\b/i, mark: "SW", badge: "SOLIDWORKS", bg: "#14161d", fg: "#ffffff", image: "/images/products/solidworks.webp" },
  { match: /\bfigma\b/i, mark: "FG", badge: "FIGMA", bg: "#14161d", fg: "#ffffff", image: "/images/products/figma-pro.webp" },
  { match: /\bjetbrains\b/i, mark: "JB", badge: "JETBRAINS", bg: "#14161d", fg: "#ffffff", image: "/images/products/jetbrains.webp" },
  { match: /\blinear\b/i, mark: "LN", badge: "LINEAR", bg: "#14161d", fg: "#ffffff", image: "/images/products/linear.webp" },
  { match: /\bframer\b/i, mark: "FR", badge: "FRAMER", bg: "#14161d", fg: "#ffffff", image: "/images/products/framer-pro.webp" },
  { match: /\bbolt\b/i, mark: "BT", badge: "BOLT", bg: "#14161d", fg: "#ffffff", image: "/images/products/bolt-new.webp" },
  { match: /\bmobbin\b/i, mark: "MB", badge: "MOBBIN", bg: "#14161d", fg: "#ffffff", image: "/images/products/mobbin.webp" },
  { match: /\bunity\b/i, mark: "UN", badge: "UNITY", bg: "#14161d", fg: "#ffffff", image: "/images/products/unity.webp" },
  { match: /\bpicsart\b/i, mark: "PA", badge: "PICSART", bg: "#14161d", fg: "#ffffff", image: "/images/products/picsart-pro.webp" },
  { match: /\bsupercut\b/i, mark: "SC", badge: "SUPERCUT", bg: "#14161d", fg: "#ffffff", image: "/images/products/supercut-pro.webp" },
  { match: /\bmagic\s*patterns\b/i, mark: "MP", badge: "MAGIC", bg: "#14161d", fg: "#ffffff", image: "/images/products/magic-patterns.webp" },
  { match: /\bwarp\b/i, mark: "WP", badge: "WARP", bg: "#14161d", fg: "#ffffff", image: "/images/products/warp-dev.webp" },

  // Learning & Courses
  { match: /\bcoursera\b/i, mark: "CR", badge: "COURSERA", bg: "#14161d", fg: "#ffffff", image: "/images/products/coursera.webp" },
  { match: /\budemy\b/i, mark: "UD", badge: "UDEMY", bg: "#14161d", fg: "#ffffff", image: "/images/products/udemy.webp" },
  { match: /\bedx\b/i, mark: "eX", badge: "EDX", bg: "#14161d", fg: "#ffffff", image: "/images/products/edx.webp" },
  { match: /\bquizlet\b/i, mark: "QZ", badge: "QUIZLET", bg: "#14161d", fg: "#ffffff", image: "/images/products/quizlet-plus.webp" },
  { match: /\bwordwall\b/i, mark: "WW", badge: "WORDWALL", bg: "#14161d", fg: "#ffffff", image: "/images/products/wordwall-pro.webp" },
  { match: /\bwaking\s*up\b/i, mark: "WU", badge: "WAKING UP", bg: "#14161d", fg: "#ffffff", image: "/images/products/waking-up.webp" }
];

const FALLBACK_PALETTE = [
  { bg: "#2563eb", fg: "#ffffff" },
  { bg: "#7c3aed", fg: "#ffffff" },
  { bg: "#0f766e", fg: "#ffffff" },
  { bg: "#b45309", fg: "#ffffff" },
  { bg: "#be123c", fg: "#ffffff" },
  { bg: "#334155", fg: "#f8fafc" }
];

function toSquarePath(imgPath) {
  if (!imgPath || !imgPath.startsWith("/images/products/") || !imgPath.endsWith(".webp")) {
    return imgPath || null;
  }
  if (imgPath.endsWith("-square.webp")) return imgPath;
  return imgPath.replace(/\.webp$/, "-square.webp");
}

export function brandFor(product) {
  const known = BRAND[product.id];
  if (known) {
    const image = product.imageUrl || known.image;
    const squareImage = product.imageUrl || toSquarePath(known.image);
    return { ...known, image, squareImage };
  }

  const name = String(product.name || "");
  const matched = KEYWORD_BRANDS.find((b) => b.match.test(name));
  if (matched) {
    const image = product.imageUrl || matched.image || null;
    const squareImage = product.imageUrl || toSquarePath(matched.image);
    return {
      mark: matched.mark,
      badge: matched.badge,
      bg: matched.bg,
      fg: matched.fg,
      image,
      squareImage
    };
  }

  const words = name.replace(/[^a-zA-Z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  const mark = (words.slice(0, 2).map((w) => w[0]).join("") || "BD").toUpperCase();
  const badge = (words[0] || "PRO").slice(0, 10).toUpperCase();
  const hash = name.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tone = FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length];
  return {
    mark,
    badge,
    bg: tone.bg,
    fg: tone.fg,
    image: product.imageUrl || null,
    squareImage: product.imageUrl || null
  };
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

// Curated Ethiopia demand order: Tier 1 (Top Priority) -> Tier 2 (Secondary Popular)
const GAME_GROUPS = [
  // Tier 1 — Featured & Top Priority
  { key: "pubg", title: "PUBG Mobile", tier: 1, match: /^(?!.*\bnew\s*state\b).*\bpubg\b/i },
  { key: "free-fire", title: "Free Fire", tier: 1, match: /\bfree\s*fire\b/i },
  { key: "mobile-legends", title: "Mobile Legends", tier: 1, match: /\bmobile\s*legends\b/i },
  { key: "blood-strike", title: "Blood Strike", tier: 1, match: /\bblood\s*strike\b/i },
  { key: "roblox", title: "Roblox", tier: 1, match: /\broblox\b/i },
  { key: "valorant", title: "Valorant VP", tier: 1, match: /\bvalorant\b/i },
  { key: "genshin", title: "Genshin Impact", tier: 1, match: /\bgenshin\b/i },
  { key: "steam", title: "Steam Wallet", tier: 1, match: /^(?!.*\bdelta\s*force\b).*\bsteam\b/i },
  { key: "ea-fc", title: "EA SPORTS FC 26", tier: 1, match: /\b(ea\s*sports|fc\s*26)\b/i },
  { key: "minecraft", title: "Minecraft", tier: 1, match: /\bminecraft\b/i },
  { key: "razer-gold", title: "Razer Gold", tier: 1, match: /\brazer\s*gold\b/i },
  { key: "xbox", title: "Xbox Game Pass", tier: 1, match: /\bxbox\b/i },

  // Tier 2 — Secondary Popular Titles
  { key: "8-ball-pool", title: "8 Ball Pool", tier: 2, match: /\b8\s*ball\s*pool\b/i },
  { key: "arena-breakout", title: "Arena Breakout", tier: 2, match: /\barena\s*breakout\b/i },
  { key: "delta-force", title: "Delta Force", tier: 2, match: /\bdelta\s*force\b/i },
  { key: "honor-of-kings", title: "Honor of Kings", tier: 2, match: /\bhonor\s*of\s*kings\b/i },
  { key: "farlight-84", title: "Farlight 84", tier: 2, match: /\bfarlight\s*84\b/i },
  { key: "honkai", title: "Honkai: Star Rail", tier: 2, match: /\bhonkai\b/i },
  { key: "zenless", title: "Zenless Zone Zero", tier: 2, match: /\bzenless\b/i },
  { key: "wuthering", title: "Wuthering Waves", tier: 2, match: /\bwuthering\b/i },
  { key: "nikke", title: "Goddess of Victory: NIKKE", tier: 2, match: /\b(nikke|goddess\s*of\s*victory)\b/i },
  { key: "magic-chess", title: "Magic Chess Go Go", tier: 2, match: /\bmagic\s*chess\b/i },
  { key: "yalla-ludo", title: "Yalla Ludo", tier: 2, match: /\byalla\s*ludo\b/i },
  { key: "pubg-new-state", title: "PUBG: New State", tier: 2, match: /\bnew\s*state\b/i },
  { key: "marvel-rivals", title: "Marvel Rivals", tier: 2, match: /\bmarvel\s*rivals\b/i },
  { key: "overwatch", title: "Overwatch Coins", tier: 2, match: /\boverwatch\b/i },
  { key: "game-boosters", title: "ExitLag & GearUP Booster", tier: 2, match: /\b(exitlag|gearup)\b/i }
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
  { key: "vpn", title: "VPN Services", match: /\b(vpn|surfshark|expressvpn|nordvpn|proton|hma|v2ray|mullvad)\b/i },
  { key: "zoom", title: "Zoom", match: /\bzoom\b/i },
  { key: "notion", title: "Notion", match: /\bnotion\b/i },
  { key: "microsoft", title: "Microsoft & Office", match: /\b(microsoft|office|windows|copilot)\b/i },
  { key: "discord", title: "Discord & Social", match: /\b(discord|telegram|linkedin)\b/i },
  { key: "design-dev", title: "Design & Dev Tools", match: /\b(adobe|autocad|autodesk|solidworks|picsart|mobbin|unity|warp|magic\s*patterns|supercut|grammarly|readwise)\b/i },
  { key: "learning", title: "Learning & Courses", match: /\b(coursera|udemy|edx|quizlet|duolingo|wordwall|waking\s*up)\b/i }
];

// Curated flagship picks pinned to the "Popular packages" shelf (Tier 1 games first + flagship subs).
const POPULAR_PICKS = [
  { slug: "pubg_mobile_auto", productId: "pubg-uc", labelMatch: /\b325\b/i },
  { slug: "garena_free_fire_global", productId: "ff-diamonds", labelMatch: /\b(210|231|310|341)\b/i },
  { slug: "mobile_legends_global", productId: "mobile-legends", labelMatch: /\b(250|275|500|weekly)\b/i },
  { slug: "blood_strike", labelMatch: /\b(300|500|gold)\b/i },
  { slug: "roblox_global", productId: "roblox-global", labelMatch: /\b(400|800|10)\b/i },
  { slug: "valorant_bh", labelMatch: /\b(475|500|1000)\b/i },
  { slug: "genshin_impact_global", labelMatch: /\b(welkin|300|980)\b/i },
  { slug: "steam_wallet_global", productId: "steam-10", labelMatch: /\b(5|10)\s*usd\b|\$(5|10)\b/i },
  { slug: "ea_sports_fctm_26_ea_points", labelMatch: /\b(500|1050)\b/i },
  { slug: "minecraft_minecoins", labelMatch: /\b(1720|3500)\b/i },
  { slug: "razer_gold_global", labelMatch: /\b(5|10)\s*usd\b|\$(5|10)\b/i },
  { slug: "xbox_game_pass_mena", productId: "xbox-gpu", labelMatch: /1\s*month/i },
  { productId: "gemini-pro-3m", labelMatch: /3\s*month/i },
  { productId: "chatgpt-plus", labelMatch: /plus/i },
  { productId: "netflix-4k", labelMatch: /4k/i },
  { productId: "canva-pro", labelMatch: /pro/i }
];
const BUDGET_LIMIT_ETB = 600;

function isGameCategory(category) {
  return category === "Game Currencies" || category === "Game Passes";
}

function sortRowItems(items) {
  return [...items].sort((a, b) => {
    const aIn = (a.product.stock ?? 0) > 0 && a.product.supplierInStock !== false ? 0 : 1;
    const bIn = (b.product.stock ?? 0) > 0 && b.product.supplierInStock !== false ? 0 : 1;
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
  const popular = [];
  for (const spec of POPULAR_PICKS) {
    const prod = products.find(
      (p) =>
        (spec.slug && String(p.fazercardsCategoryId || "").toLowerCase() === spec.slug) ||
        (spec.productId && p.id === spec.productId)
    );
    if (!prod || !prod.packages?.length) continue;
    const pkg =
      prod.packages.find((k) => spec.labelMatch && spec.labelMatch.test(k.label || "")) ||
      prod.packages[Math.min(1, prod.packages.length - 1)] ||
      prod.packages[0];
    if (pkg && !popular.some((x) => x.pkg.id === pkg.id)) {
      popular.push({ product: prod, pkg });
    }
  }

  // Diverse "Under 600 ETB" shelf — at most 1 item per product so it showcases many brands
  const seenBudgetProd = new Set();
  const budget = [];
  for (const x of flat
    .filter((item) => item.pkg.priceEtb <= BUDGET_LIMIT_ETB && (item.product.stock ?? 0) > 0)
    .sort((a, b) => a.pkg.priceEtb - b.pkg.priceEtb)) {
    if (seenBudgetProd.has(x.product.id)) continue;
    seenBudgetProd.add(x.product.id);
    budget.push(x);
    if (budget.length >= 12) break;
  }

  // Curated highlights: Tier 1 games first (up to 12 flagship titles), full Tier 1 + Tier 2 under "See all"
  const gameGroups = buildGroupedRows(products, "Games & Passes");
  const gameHighlights = [];
  for (const group of gameGroups) {
    if (gameHighlights.length >= 12) break;
    const pick =
      group.items.find((x) => (x.product.stock ?? 0) > 0 && x.pkg.priceEtb >= 200) ||
      group.items.find((x) => (x.product.stock ?? 0) > 0) ||
      group.items[0];
    if (pick && !gameHighlights.some((h) => h.pkg.id === pick.pkg.id)) {
      gameHighlights.push(pick);
    }
  }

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
