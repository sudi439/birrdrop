import { isCardOutOfStock, sortOutOfStockLast } from "./cardFormat.js";

// Hand-picked marks, tile colours and artwork per product.
// Game artwork lives in client/public/images/games/*.webp;
// AI & Subscription official full-color vector logos live in client/public/images/brands/*.svg.
const BRAND = {
  "pubg-uc": { mark: "UC", badge: "PUBG MOBILE", bg: "#0c1320", fg: "#fbf8f1", image: "/images/games/pubg-mobile.webp?v=2", squareImage: "/images/games/pubg-mobile-square.webp?v=2", bannerImage: "/images/games/banners/pubg-mobile.webp" },
  "ff-diamonds": { mark: "FF", badge: "FREE FIRE", bg: "#0d0d0f", fg: "#fbf8f1", image: "/images/games/banners/free-fire.webp?v=2", squareImage: "/images/games/banners/free-fire.webp?v=2", bannerImage: "/images/games/banners/free-fire.webp?v=2" },
  "xbox-gpu": { mark: "XB", badge: "XBOX", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/xbox-gpu.webp" },
  "psn-10": { mark: "PS", badge: "PSN", bg: "#14161d", fg: "#fbf8f1", image: "/images/products/psn-10.webp" },
  "steam-10": { mark: "ST", badge: "STEAM", bg: "#141414", fg: "#f3ede2", image: "/images/games/steam-wallet.webp", bannerImage: "/images/games/banners/steam-wallet.webp" },
  "canva-pro": { mark: "Cv", badge: "CANVA", bg: "#151920", fg: "#fbf8f1", image: "/images/brands/canva.svg", isBrandLogo: true },
  "gemini-pro-3m": { mark: "Gm", badge: "GEMINI", bg: "#161820", fg: "#ffffff", image: "/images/brands/gemini.svg", isBrandLogo: true },
  "chatgpt-plus": { mark: "GP", badge: "OPENAI", bg: "#151b19", fg: "#ffffff", image: "/images/brands/openai.svg", isBrandLogo: true },
  "netflix-4k": { mark: "N", badge: "NETFLIX", bg: "#1c1415", fg: "#fbf8f1", image: "/images/brands/netflix.svg", isBrandLogo: true }
};

const KEYWORD_BRANDS = [
  // Curated Top 10 Games & Passes (card thumbnails in /images/games/, 16:9 PDP banners in /images/games/banners/)
  // Note: New State & Delta Force checked before PUBG / Steam so they never inherit the wrong game's artwork
  { match: /\bnew\s*state\b/i, mark: "NS", badge: "NEW STATE", bg: "#141414", fg: "#ffffff", image: "/images/games/new-state-mobile.webp", squareImage: "/images/games/new-state-mobile.webp", bannerImage: "/images/games/new-state-mobile.webp" },
  { match: /\bpubg\b/i, mark: "UC", badge: "PUBG MOBILE", bg: "#0c1320", fg: "#fbf8f1", image: "/images/games/pubg-mobile.webp?v=2", squareImage: "/images/games/pubg-mobile-square.webp?v=2", bannerImage: "/images/games/banners/pubg-mobile.webp" },
  { match: /\bfree\s*fire\b/i, mark: "FF", badge: "FREE FIRE", bg: "#0d0d0f", fg: "#fbf8f1", image: "/images/games/banners/free-fire.webp?v=2", squareImage: "/images/games/banners/free-fire.webp?v=2", bannerImage: "/images/games/banners/free-fire.webp?v=2" },
  { match: /\bmobile\s*legends\b/i, mark: "ML", badge: "MLBB", bg: "#141414", fg: "#ffffff", image: "/images/games/mobile-legends.webp?v=2", squareImage: "/images/games/mobile-legends-square.webp?v=2", bannerImage: "/images/games/banners/mobile-legends.webp?v=2" },
  { match: /\bblood\s*strike\b/i, mark: "BS", badge: "STRIKE", bg: "#141414", fg: "#ffffff", image: "/images/games/blood-strike.webp", bannerImage: "/images/games/banners/blood-strike.webp" },
  { match: /\broblox\b/i, mark: "RB", badge: "ROBLOX", bg: "#141414", fg: "#ffffff", image: "/images/games/roblox.webp", bannerImage: "/images/games/banners/roblox.webp" },
  { match: /\bvalorant\b/i, mark: "VL", badge: "VALORANT", bg: "#141414", fg: "#ffffff", image: "/images/games/valorant.webp", bannerImage: "/images/games/banners/valorant.webp" },
  { match: /\bgenshin\b/i, mark: "GI", badge: "GENSHIN", bg: "#141414", fg: "#ffffff", image: "/images/games/genshin-impact.webp", bannerImage: "/images/games/banners/genshin-impact.webp" },
  { match: /\bdelta\s*force\b/i, mark: "DF", badge: "DELTA FORCE", bg: "#141414", fg: "#ffffff", image: "/images/games/delta-force.webp", squareImage: "/images/games/delta-force.webp", bannerImage: "/images/games/delta-force.webp" },
  { match: /\bsteam\b/i, mark: "ST", badge: "STEAM", bg: "#141414", fg: "#f8fafc", image: "/images/games/steam-wallet.webp", bannerImage: "/images/games/banners/steam-wallet.webp" },
  { match: /\b(ea\s*sports|fc\s*2[456])\b/i, mark: "FC", badge: "EA FC 26", bg: "#141414", fg: "#ffffff", image: "/images/games/ea-fc-26.webp", bannerImage: "/images/games/banners/ea-fc-26.webp" },
  { match: /\bminecraft\b/i, mark: "MC", badge: "MINECRAFT", bg: "#141414", fg: "#ffffff", image: "/images/games/minecraft.webp", bannerImage: "/images/games/banners/minecraft.webp" },

  // Newly Restored Games, Passes & Boosters (official icons/artwork)
  { match: /\b8\s*ball\s*pool\b/i, mark: "8B", badge: "8 BALL POOL", bg: "#141414", fg: "#ffffff", image: "/images/games/8-ball-pool.webp", squareImage: "/images/games/8-ball-pool.webp", bannerImage: "/images/games/8-ball-pool.webp" },
  { match: /\barena\s*breakout\s*:?\s*infinite\b/i, mark: "AB", badge: "ARENA INF", bg: "#141414", fg: "#ffffff", image: "/images/games/arena-breakout-infinite.webp", squareImage: "/images/games/arena-breakout-infinite.webp", bannerImage: "/images/games/arena-breakout-infinite.webp" },
  { match: /\barena\s*breakout\b/i, mark: "AB", badge: "ARENA", bg: "#141414", fg: "#ffffff", image: "/images/games/arena-breakout.webp", squareImage: "/images/games/arena-breakout.webp", bannerImage: "/images/games/arena-breakout.webp" },
  { match: /\bfarlight\s*84\b/i, mark: "F84", badge: "FARLIGHT 84", bg: "#141414", fg: "#ffffff", image: "/images/games/farlight-84.webp", squareImage: "/images/games/farlight-84.webp", bannerImage: "/images/games/farlight-84.webp" },
  { match: /\bnikke\b/i, mark: "NK", badge: "NIKKE", bg: "#141414", fg: "#ffffff", image: "/images/games/nikke.webp", squareImage: "/images/games/nikke.webp", bannerImage: "/images/games/nikke.webp" },
  { match: /\bhonkai\b/i, mark: "HSR", badge: "HONKAI", bg: "#141414", fg: "#ffffff", image: "/images/games/honkai-star-rail.webp", squareImage: "/images/games/honkai-star-rail.webp", bannerImage: "/images/games/honkai-star-rail.webp" },
  { match: /\bhonor\s*of\s*kings\b/i, mark: "HK", badge: "HOK", bg: "#141414", fg: "#ffffff", image: "/images/games/honor-of-kings.webp", squareImage: "/images/games/honor-of-kings.webp", bannerImage: "/images/games/honor-of-kings.webp" },
  { match: /\bmagic\s*chess\b/i, mark: "MC", badge: "MAGIC CHESS", bg: "#141414", fg: "#ffffff", image: "/images/games/magic-chess-gogo.webp", squareImage: "/images/games/magic-chess-gogo.webp", bannerImage: "/images/games/magic-chess-gogo.webp" },
  { match: /\bmarvel\s*rivals\b/i, mark: "MR", badge: "RIVALS", bg: "#141414", fg: "#ffffff", image: "/images/games/marvel-rivals.webp", squareImage: "/images/games/marvel-rivals.webp", bannerImage: "/images/games/marvel-rivals.webp" },
  { match: /\bwuthering\s*waves\b/i, mark: "WW", badge: "WUTHERING", bg: "#141414", fg: "#ffffff", image: "/images/games/wuthering-waves.webp", squareImage: "/images/games/wuthering-waves.webp", bannerImage: "/images/games/wuthering-waves.webp" },
  { match: /\byalla\s*ludo\b/i, mark: "YL", badge: "YALLA LUDO", bg: "#141414", fg: "#ffffff", image: "/images/games/yalla-ludo.webp", squareImage: "/images/games/yalla-ludo.webp", bannerImage: "/images/games/yalla-ludo.webp" },
  { match: /\bzenless\s*zone\s*zero\b/i, mark: "ZZZ", badge: "ZZZ", bg: "#141414", fg: "#ffffff", image: "/images/games/zenless-zone-zero.webp", squareImage: "/images/games/zenless-zone-zero.webp", bannerImage: "/images/games/zenless-zone-zero.webp" },
  { match: /\bexit\s*lag\b/i, mark: "EL", badge: "EXITLAG", bg: "#141414", fg: "#ffffff", image: "/images/games/exitlag.webp", squareImage: "/images/games/exitlag.webp", bannerImage: "/images/games/exitlag.webp" },
  { match: /\bgear\s*up\b/i, mark: "GU", badge: "GEARUP", bg: "#141414", fg: "#ffffff", image: "/images/games/gearup-booster.webp", squareImage: "/images/games/gearup-booster.webp", bannerImage: "/images/games/gearup-booster.webp" },
  { match: /\boverwatch\b/i, mark: "OW", badge: "OVERWATCH", bg: "#141414", fg: "#ffffff", image: "/images/games/overwatch.webp", squareImage: "/images/games/overwatch.webp", bannerImage: "/images/games/overwatch.webp" },
  { match: /\brazer\s*gold\b/i, mark: "RG", badge: "RAZER GOLD", bg: "#18181b", fg: "#ffffff", image: "/images/brands/razer-gold.svg", isBrandLogo: true },
  { match: /\bxbox\b/i, mark: "XB", badge: "XBOX", bg: "#141414", fg: "#ffffff", image: "/images/games/xbox-game-pass.webp", squareImage: "/images/games/xbox-game-pass.webp", bannerImage: "/images/games/xbox-game-pass.webp" },

  // AI Models & Platforms — crisp full-color SVGs in /images/brands/
  { match: /\b(gemini|google\s*ai|google\s*one|veo\s*3|veo3)\b/i, mark: "Gm", badge: "GEMINI", bg: "#161820", fg: "#ffffff", image: "/images/brands/gemini.svg", isBrandLogo: true },
  { match: /\blovable\b/i, mark: "LV", badge: "LOVABLE", bg: "#1a141d", fg: "#ffffff", image: "/images/brands/lovable.svg", isBrandLogo: true },
  { match: /\bgithub\s*copilot\b|\bcopilot\b/i, mark: "CP", badge: "COPILOT", bg: "#18181b", fg: "#ffffff", image: "/images/brands/github-copilot.svg", isBrandLogo: true },
  { match: /\bcodex\b/i, mark: ">_", badge: "OPENAI", bg: "#151b19", fg: "#ffffff", image: "/images/brands/openai.svg", isBrandLogo: true },
  { match: /\b(chat\s*gpt|openai|sora|gpt[\s-]?[345o])\b/i, mark: "GP", badge: "OPENAI", bg: "#151b19", fg: "#ffffff", image: "/images/brands/openai.svg", isBrandLogo: true },
  { match: /\b(claude|anthropic)\b/i, mark: "CL", badge: "CLAUDE", bg: "#1c1715", fg: "#ffffff", image: "/images/brands/claude.svg", isBrandLogo: true },
  { match: /\bperplexity\b/i, mark: "PX", badge: "PERPLEXITY", bg: "#141b1d", fg: "#ffffff", image: "/images/brands/perplexity.svg", isBrandLogo: true },
  { match: /\bdeepseek\b/i, mark: "DS", badge: "DEEPSEEK", bg: "#151822", fg: "#ffffff", image: "/images/brands/deepseek.svg", isBrandLogo: true },
  { match: /\b(grok|supergrok|xai)\b/i, mark: "GK", badge: "GROK", bg: "#18181b", fg: "#ffffff", image: "/images/brands/grok.svg", isBrandLogo: true },
  { match: /\bcursor\b/i, mark: "CR", badge: "CURSOR", bg: "#18181b", fg: "#ffffff", image: "/images/brands/cursor.svg", isBrandLogo: true },
  { match: /\breplit\b/i, mark: "RP", badge: "REPLIT", bg: "#1c1614", fg: "#ffffff", image: "/images/brands/replit.svg", isBrandLogo: true },
  { match: /\bmidjourney\b/i, mark: "MJ", badge: "MIDJOURNEY", bg: "#161922", fg: "#ffffff", image: "/images/brands/midjourney.svg", isBrandLogo: true },
  { match: /\b(eleven\s*labs|elevenreader)\b/i, mark: "11", badge: "ELEVENLABS", bg: "#18181b", fg: "#ffffff", image: "/images/brands/elevenlabs.svg", isBrandLogo: true },
  { match: /\bmanus\b/i, mark: "MN", badge: "MANUS", bg: "#18181b", fg: "#ffffff", image: "/images/brands/manus.svg", isBrandLogo: true },
  { match: /\bheygen\b/i, mark: "HG", badge: "HEYGEN", bg: "#171722", fg: "#ffffff", image: "/images/brands/heygen.svg", isBrandLogo: true },
  { match: /\bn8n\b/i, mark: "n8n", badge: "N8N", bg: "#1c1518", fg: "#ffffff", image: "/images/brands/n8n.svg", isBrandLogo: true },
  { match: /\bmuse\b/i, mark: "MS", badge: "MUSE AI", bg: "#1b1620", fg: "#ffffff", image: "/images/brands/muse.svg", isBrandLogo: true },
  { match: /\bwispr\s*flow\b/i, mark: "WF", badge: "WISPR", bg: "#18181b", fg: "#ffffff", image: "/images/brands/wispr-flow.svg", isBrandLogo: true },
  { match: /\bgranola\b/i, mark: "GN", badge: "GRANOLA", bg: "#151c17", fg: "#ffffff", image: "/images/brands/granola.svg", isBrandLogo: true },
  { match: /\bkimi\b/i, mark: "KM", badge: "KIMI", bg: "#14161d", fg: "#ffffff", image: "/images/products/kimi-ai.webp" },
  { match: /\bqwen\b/i, mark: "QW", badge: "QWEN", bg: "#14161d", fg: "#ffffff", image: "/images/products/qwen-ai.webp" },
  { match: /\bminimax\b/i, mark: "MM", badge: "MINIMAX", bg: "#14161d", fg: "#ffffff", image: "/images/products/minimax-ai.webp" },
  { match: /\bsuno\b/i, mark: "SN", badge: "SUNO", bg: "#14161d", fg: "#ffffff", image: "/images/products/suno-ai.webp" },
  { match: /\bkling\b/i, mark: "KL", badge: "KLING AI", bg: "#14161d", fg: "#ffffff", image: "/images/products/kling-ai.webp" },
  { match: /\bmeta\s*ai\b/i, mark: "MA", badge: "META AI", bg: "#14161d", fg: "#ffffff", image: "/images/products/meta-ai.webp" },
  { match: /\barize\b/i, mark: "AZ", badge: "ARIZE", bg: "#14161d", fg: "#ffffff", image: "/images/products/arize-ai.webp" },

  // Streaming, Creative & Video — crisp full-color SVGs in /images/brands/
  { match: /\bnetflix\b/i, mark: "N", badge: "NETFLIX", bg: "#1c1415", fg: "#ffffff", image: "/images/brands/netflix.svg", isBrandLogo: true },
  { match: /\bspotify\b/i, mark: "SP", badge: "SPOTIFY", bg: "#141b16", fg: "#ffffff", image: "/images/brands/spotify.svg", isBrandLogo: true },
  { match: /\byoutube\b/i, mark: "YT", badge: "YOUTUBE", bg: "#1d1415", fg: "#ffffff", image: "/images/brands/youtube.svg", isBrandLogo: true },
  { match: /\b(prime\s*video|amazon\s*prime)\b/i, mark: "PV", badge: "PRIME", bg: "#141920", fg: "#ffffff", image: "/images/brands/prime-video.svg", isBrandLogo: true },
  { match: /\bcanva\b/i, mark: "Cv", badge: "CANVA", bg: "#151920", fg: "#ffffff", image: "/images/brands/canva.svg", isBrandLogo: true },
  { match: /\bcapcut\b/i, mark: "CC", badge: "CAPCUT", bg: "#18181b", fg: "#f8fafc", image: "/images/brands/capcut.svg", isBrandLogo: true },
  { match: /\bcrunchyroll\b/i, mark: "CR", badge: "CRUNCHYROLL", bg: "#1c1714", fg: "#ffffff", image: "/images/brands/crunchyroll.svg", isBrandLogo: true },
  { match: /\bapple\s*music\b/i, mark: "AM", badge: "APPLE MUSIC", bg: "#1c1417", fg: "#ffffff", image: "/images/brands/apple-music.svg", isBrandLogo: true },

  // VPN Services — crisp full-color SVGs in /images/brands/
  { match: /\bexpress\s*vpn\b/i, mark: "EX", badge: "EXPRESSVPN", bg: "#1c1516", fg: "#ffffff", image: "/images/brands/expressvpn.svg", isBrandLogo: true },
  { match: /\bnord\s*vpn\b/i, mark: "NV", badge: "NORDVPN", bg: "#141822", fg: "#ffffff", image: "/images/brands/nordvpn.svg", isBrandLogo: true },
  { match: /\bsurf\s*shark\b/i, mark: "SS", badge: "SURFSHARK", bg: "#141a1c", fg: "#ffffff", image: "/images/brands/surfshark.svg", isBrandLogo: true },
  { match: /\bproton\b/i, mark: "PR", badge: "PROTON", bg: "#181622", fg: "#ffffff", image: "/images/brands/proton.svg", isBrandLogo: true },
  { match: /\bhma\b/i, mark: "HM", badge: "HMA VPN", bg: "#14161d", fg: "#ffffff", image: "/images/products/hma-vpn.webp" },
  { match: /\bv2ray\b/i, mark: "V2", badge: "V2RAY", bg: "#14161d", fg: "#ffffff", image: "/images/products/v2ray-vpn.webp" },

  // Productivity, Work & Social — crisp full-color SVGs in /images/brands/
  { match: /\b(discord|nitro)\b/i, mark: "DC", badge: "DISCORD", bg: "#161722", fg: "#ffffff", image: "/images/brands/discord.svg", isBrandLogo: true },
  { match: /\btelegram\b/i, mark: "TG", badge: "TELEGRAM", bg: "#141a20", fg: "#ffffff", image: "/images/brands/telegram.svg", isBrandLogo: true },
  { match: /\bduolingo\b/i, mark: "DL", badge: "DUOLINGO", bg: "#151c14", fg: "#ffffff", image: "/images/brands/duolingo.svg", isBrandLogo: true },
  { match: /\bgrammarly\b/i, mark: "GR", badge: "GRAMMARLY", bg: "#141b19", fg: "#ffffff", image: "/images/brands/grammarly.svg", isBrandLogo: true },
  { match: /\bgmail\b/i, mark: "GM", badge: "GMAIL", bg: "#1b1616", fg: "#ffffff", image: "/images/brands/gmail.svg", isBrandLogo: true },
  { match: /\bzoom\b/i, mark: "ZM", badge: "ZOOM", bg: "#141922", fg: "#ffffff", image: "/images/brands/zoom.svg", isBrandLogo: true },
  { match: /\bnotion\b/i, mark: "NT", badge: "NOTION", bg: "#18181b", fg: "#ffffff", image: "/images/brands/notion.svg", isBrandLogo: true },
  { match: /\b(microsoft|office|365|windows)\b/i, mark: "MS", badge: "MICROSOFT", bg: "#16181e", fg: "#ffffff", image: "/images/brands/microsoft.svg", isBrandLogo: true },
  { match: /\blinkedin\b/i, mark: "in", badge: "LINKEDIN", bg: "#141922", fg: "#ffffff", image: "/images/brands/linkedin.svg", isBrandLogo: true },
  { match: /\bilovepdf\b/i, mark: "IP", badge: "ILOVEPDF", bg: "#1c1515", fg: "#ffffff", image: "/images/brands/ilovepdf.svg", isBrandLogo: true },
  { match: /\breadwise\b/i, mark: "RW", badge: "READWISE", bg: "#14161d", fg: "#ffffff", image: "/images/products/readwise.webp" },
  { match: /\bairtable\b/i, mark: "AT", badge: "AIRTABLE", bg: "#14161d", fg: "#ffffff", image: "/images/products/airtable.webp" },
  { match: /\bintercom\b/i, mark: "IC", badge: "INTERCOM", bg: "#14161d", fg: "#ffffff", image: "/images/products/intercom.webp" },
  { match: /\bcustomer\.?io\b/i, mark: "CI", badge: "CUSTOMER.IO", bg: "#14161d", fg: "#ffffff", image: "/images/products/customerio.webp" },
  { match: /\bpdf2go\b/i, mark: "P2", badge: "PDF2GO", bg: "#14161d", fg: "#ffffff", image: "/images/products/pdf2go.webp" },

  // Design & Developer Tools
  { match: /\badobe\b/i, mark: "AD", badge: "ADOBE", bg: "#1d1414", fg: "#ffffff", image: "/images/brands/adobe.svg", isBrandLogo: true },
  { match: /\b(autodesk|autocad)\b/i, mark: "AD", badge: "AUTODESK", bg: "#14191e", fg: "#ffffff", image: "/images/brands/autodesk.svg", isBrandLogo: true },
  { match: /\bfigma\b/i, mark: "FG", badge: "FIGMA", bg: "#18181b", fg: "#ffffff", image: "/images/brands/figma.svg", isBrandLogo: true },
  { match: /\bjetbrains\b/i, mark: "JB", badge: "JETBRAINS", bg: "#18181b", fg: "#ffffff", image: "/images/brands/jetbrains.svg", isBrandLogo: true },
  { match: /\blinear\b/i, mark: "LN", badge: "LINEAR", bg: "#161722", fg: "#ffffff", image: "/images/brands/linear.svg", isBrandLogo: true },
  { match: /\bframer\b/i, mark: "FR", badge: "FRAMER", bg: "#18181b", fg: "#ffffff", image: "/images/brands/framer.svg", isBrandLogo: true },
  { match: /\bbolt\b/i, mark: "BT", badge: "BOLT", bg: "#141922", fg: "#ffffff", image: "/images/brands/bolt.svg", isBrandLogo: true },
  { match: /\brailway\b/i, mark: "RW", badge: "RAILWAY", bg: "#18181b", fg: "#ffffff", image: "/images/brands/railway.svg", isBrandLogo: true },
  { match: /\bpicsart\b/i, mark: "PA", badge: "PICSART", bg: "#1b1620", fg: "#ffffff", image: "/images/brands/picsart.svg", isBrandLogo: true },
  { match: /\bjam\b/i, mark: "JM", badge: "JAM", bg: "#1c1518", fg: "#ffffff", image: "/images/brands/jam.svg", isBrandLogo: true },
  { match: /\bsolidworks\b/i, mark: "SW", badge: "SOLIDWORKS", bg: "#14161d", fg: "#ffffff", image: "/images/products/solidworks.webp" },
  { match: /\bmobbin\b/i, mark: "MB", badge: "MOBBIN", bg: "#14161d", fg: "#ffffff", image: "/images/products/mobbin.webp" },
  { match: /\bunity\b/i, mark: "UN", badge: "UNITY", bg: "#14161d", fg: "#ffffff", image: "/images/products/unity.webp" },
  { match: /\bsupercut\b/i, mark: "SC", badge: "SUPERCUT", bg: "#14161d", fg: "#ffffff", image: "/images/products/supercut-pro.webp" },
  { match: /\bmagic\s*patterns\b/i, mark: "MP", badge: "MAGIC", bg: "#14161d", fg: "#ffffff", image: "/images/products/magic-patterns.webp" },
  { match: /\bwarp\b/i, mark: "WP", badge: "WARP", bg: "#14161d", fg: "#ffffff", image: "/images/products/warp-dev.webp" },

  // Learning & Courses
  { match: /\bcoursera\b/i, mark: "CR", badge: "COURSERA", bg: "#141822", fg: "#ffffff", image: "/images/brands/coursera.svg", isBrandLogo: true },
  { match: /\budemy\b/i, mark: "UD", badge: "UDEMY", bg: "#191522", fg: "#ffffff", image: "/images/brands/udemy.svg", isBrandLogo: true },
  { match: /\bedx\b/i, mark: "eX", badge: "EDX", bg: "#141b1c", fg: "#ffffff", image: "/images/brands/edx.svg", isBrandLogo: true },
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
  if (!imgPath) return null;
  const [basePath, query = ""] = String(imgPath).split("?");
  if (
    (!basePath.startsWith("/images/products/") && !basePath.startsWith("/images/games/")) ||
    (!basePath.endsWith(".webp") && !basePath.endsWith(".jpg"))
  ) {
    return imgPath;
  }
  if (basePath.endsWith("-square.webp") || basePath.endsWith("-square.jpg")) return imgPath;
  const sq = basePath.replace(/\.(webp|jpg)$/, "-square.$1");
  return query ? `${sq}?${query}` : sq;
}

export function optimizeImageSrc(src) {
  if (!src || typeof src !== "string") return null;
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^https:\/\//i.test(trimmed)) {
    return `/api/img?url=${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}

export function brandFor(product = {}) {
  const customImage = optimizeImageSrc(product?.imageUrl);
  const customBanner = optimizeImageSrc(product?.bannerImage);

  const known = BRAND[product?.id];
  if (known) {
    const image = customImage || known.image;
    const squareImage = customImage || toSquarePath(known.image);
    const bannerImage = customBanner || (!customImage ? known.bannerImage || null : null);
    const isBrandLogo = !customImage && Boolean(known.isBrandLogo);
    return { ...known, image, squareImage, bannerImage, isBrandLogo };
  }

  const hay = `${product?.name || ""} ${product?.slug || ""} ${product?.id || ""}`;
  const matched = KEYWORD_BRANDS.find((b) => b.match.test(hay));
  if (matched) {
    const image = customImage || matched.image || null;
    const squareImage = customImage || matched.squareImage || toSquarePath(matched.image);
    const bannerImage = customBanner || (!customImage ? matched.bannerImage || null : null);
    const isBrandLogo = !customImage && Boolean(matched.isBrandLogo);
    return {
      mark: matched.mark,
      badge: matched.badge,
      bg: matched.bg,
      fg: matched.fg,
      image,
      squareImage,
      bannerImage,
      isBrandLogo
    };
  }

  const name = String(product?.name || "");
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
    image: customImage || null,
    squareImage: customImage || null,
    bannerImage: customBanner || null,
    isBrandLogo: false
  };
}

// Hero banner slides. `category` is the catalog filter the button jumps to.
export const HERO_SLIDES = [
  {
    id: "games",
    image: "/images/hero/hero-games.webp",
    bg: "#161820",
    accent: "#ffb300",
    kicker: "Game Top-Ups",
    title: "Top up with just a Player ID",
    cta: "Shop Game Top-Ups",
    category: "game-topups",
    desktopKicker: "Game Top-Ups · ETB",
    desktopTitle: "PUBG Mobile, Free Fire & MLBB in ETB",
    desktopSub: "Pay with Telebirr. Top up with just a Player ID — auto-delivered in minutes.",
    desktopCta: "Shop Game Top-Ups",
    desktopCategory: "game-topups",
    desktopTrust: "Auto-delivered · Instant UID verify"
  },
  {
    id: "cards",
    image: "/images/hero/hero-cards.webp",
    bg: "#16191e",
    accent: "#24b456",
    kicker: "Gift Cards",
    title: "Codes land in your Orders tab",
    cta: "Shop Gift Cards",
    category: "gift-cards",
    desktopKicker: "Gift Cards · ETB",
    desktopTitle: "Steam, Roblox & Razer Gold gift cards",
    desktopSub: "Pay with Telebirr. Instant codes delivered straight to your Orders tab.",
    desktopCta: "Shop Gift Cards",
    desktopCategory: "gift-cards",
    desktopTrust: "Auto-delivered · Codes in Orders"
  },
  {
    id: "subs",
    image: "/images/hero/hero-subs.webp",
    bg: "#181822",
    accent: "#ff4d30",
    kicker: "AI Tools & Subscriptions",
    title: "Gemini, ChatGPT, Claude & more",
    cta: "Shop AI Tools",
    category: "ai-tools",
    desktopKicker: "Streaming & Pro Subscriptions",
    desktopTitle: "Prime Video, Gemini, Figma & Framer",
    desktopSub: "Pay with Telebirr. Verified streaming, AI & design plans delivered to Orders.",
    desktopCta: "Shop Streaming & Music",
    desktopCategory: "streaming-music",
    desktopTrust: "In stock now · Instant delivery"
  }
];

export const STORE_CATEGORIES = [
  "All",
  "Game Top-Ups",
  "Gift Cards",
  "AI Tools",
  "Streaming & Music",
  "Design & Video",
  "Social",
  "VPN & Software"
];

// Curated TOP 10 Ethiopia demand order (Games & Passes ONLY)
const GAME_GROUPS = [
  { key: "pubg", title: "PUBG Mobile", tier: 1, match: /\bpubg\b/i },
  { key: "free-fire", title: "Free Fire", tier: 1, match: /\bfree\s*fire\b/i },
  { key: "mobile-legends", title: "Mobile Legends: Bang Bang", tier: 1, match: /\bmobile\s*legends\b/i },
  { key: "blood-strike", title: "Blood Strike", tier: 1, match: /\bblood\s*strike\b/i },
  { key: "roblox", title: "Roblox", tier: 1, match: /\broblox\b/i },
  { key: "valorant", title: "Valorant VP", tier: 1, match: /\bvalorant\b/i },
  { key: "genshin", title: "Genshin Impact", tier: 1, match: /\bgenshin\b/i },
  { key: "steam", title: "Steam Wallet", tier: 1, match: /\bsteam\b/i },
  { key: "ea-fc", title: "EA SPORTS FC 26", tier: 1, match: /\b(ea\s*sports|fc\s*26)\b/i },
  { key: "minecraft", title: "Minecraft", tier: 1, match: /\bminecraft\b/i }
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

// Curated flagship picks pinned to the "Popular" shelf — interleaved mix of Games & AI/Subscriptions.
const POPULAR_PICKS = [
  { slug: "pubg_mobile_auto", productId: "pubg-mobile-auto", labelMatch: /\b325\b/i },
  { productId: "cdk-gemini-pro-3m", nameMatch: /\bgemini\s*pro\b/i },
  { slug: "free_fire_mena", productId: "free-fire-mena", labelMatch: /\b(210|231|310|341)\b/i },
  { productId: "chat-gpt-plus-pix-1m-nw", nameMatch: /\bchat\s*gpt\s*plus\b/i },
  { slug: "mobile_legends_global", productId: "mobile-legends-global", labelMatch: /\b(250|275|500|weekly)\b/i },
  { productId: "netflix-premium-4k-uhd-1m", nameMatch: /\bnetflix\b/i },
  { slug: "roblox_global", productId: "roblox-global", labelMatch: /\b(400|800|10)\b/i },
  { productId: "spotify-3m-redeem-link", nameMatch: /\bspotify\b/i },
  { slug: "blood_strike", productId: "blood-strike", labelMatch: /\b(300|500|gold)\b/i },
  { productId: "capcut-pro-1m", nameMatch: /\bcapcut\b/i },
  { slug: "genshin_impact_global", productId: "genshin-impact-global", labelMatch: /\b(welkin|300|980)\b/i },
  { productId: "100-api-claude-30d-fw-ct-556", nameMatch: /\bclaude\b/i },
  { slug: "steam_wallet_global", productId: "steam-10", labelMatch: /\b(5|10)\s*usd\b|\$(5|10)\b/i },
  { productId: "canva-business-individual-3m", nameMatch: /\bcanva\b/i }
];
const BUDGET_LIMIT_ETB = 600;

function isGameCategory(category) {
  return (
    category === "Game Top-Ups" ||
    category === "Gift Cards" ||
    category === "Game Currencies" ||
    category === "Game Passes"
  );
}

function sortRowItems(items) {
  return [...items].sort((a, b) => {
    const aIn = isCardOutOfStock(a.product, a.pkg) ? 1 : 0;
    const bIn = isCardOutOfStock(b.product, b.pkg) ? 1 : 0;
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
  // Surface admin-featured products first in Popular packages
  for (const prod of products) {
    if (!prod?.featured || !prod.packages?.length) continue;
    const pkg = prod.packages.find((k) => k.popular) || prod.packages[0];
    if (pkg && !popular.some((x) => x.pkg.id === pkg.id)) {
      popular.push({ product: prod, pkg });
    }
  }
  for (const spec of POPULAR_PICKS) {
    const prod = products.find(
      (p) =>
        (spec.slug && String(p.fazercardsCategoryId || "").toLowerCase() === spec.slug) ||
        (spec.productId && p.id === spec.productId) ||
        (spec.nameMatch && spec.nameMatch.test(String(p.name || "")))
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

  // Diverse "Under 600 ETB" shelf — at most 1 item per product so it showcases many brands (in-stock first, OOS still visible)
  const seenBudgetProd = new Set();
  const budget = [];
  for (const x of sortRowItems(
    flat.filter((item) => item.pkg.priceEtb <= BUDGET_LIMIT_ETB)
  )) {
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
    popular: sortOutOfStockLast(popular),
    budget: sortOutOfStockLast(budget),
    budgetLimit: BUDGET_LIMIT_ETB,
    gameHighlights: sortOutOfStockLast(gameHighlights),
    subHighlights: sortOutOfStockLast(subHighlights)
  };
}

export function buildGroupedRows(products, activeCategory) {
  const isAllTab = !activeCategory || activeCategory === "All";
  const isGamesTab = activeCategory === "Games & Passes";
  const isSubsTab = activeCategory === "Subscriptions";
  const isCustomTab = !isAllTab && !isGamesTab && !isSubsTab;

  const scoped = products.filter((p) => {
    if (isGamesTab) return isGameCategory(p.category) || p.category === "Games & Passes";
    if (isSubsTab) return p.category === "Subscriptions";
    if (isCustomTab) return p.category === activeCategory;
    return true;
  });

  if (isCustomTab) {
    const entries = [];
    for (const product of scoped) {
      for (const pkg of product.packages || []) {
        entries.push({ product, pkg });
      }
    }
    return entries.length
      ? [{ key: `cat-${activeCategory}`, title: activeCategory, items: entries }]
      : [];
  }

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

export const DEFAULT_STOREFRONT_FILTERS = [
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

function slugifyStr(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

export function getProductStartingPrice(product) {
  const prices = (product?.packages || [])
    .filter((pkg) => pkg?.active !== false)
    .map((pkg) => Number(pkg.priceEtb))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return prices.length > 0 ? Math.min(...prices) : Infinity;
}

function matchesPopularProduct(product) {
  if (!product) return false;
  if (product.featured === true) return true;
  if (/\bpopular\b/i.test(String(product.badge || ""))) return true;
  if ((product.packages || []).some((pkg) => pkg?.popular === true)) return true;
  return POPULAR_PICKS.some(
    (spec) =>
      (spec.slug && String(product.fazercardsCategoryId || "").toLowerCase() === spec.slug) ||
      (spec.productId && product.id === spec.productId) ||
      (spec.nameMatch && (product.stock ?? 0) > 0 && spec.nameMatch.test(String(product.name || "")))
  );
}

export function matchStorefrontFilterProducts(products, filter, categoriesList = []) {
  if (!filter || !Array.isArray(products)) return [];
  const cfg = filter.config || {};
  const byId = new Map(products.map((p) => [p.id, p]));

  if (filter.type === "manual") {
    const ids = Array.isArray(cfg.productIds) ? [...new Set(cfg.productIds)] : [];
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  const includeIds = Array.isArray(cfg.includeProductIds)
    ? [...new Set(cfg.includeProductIds.map((x) => String(x || "").trim()).filter(Boolean))]
    : [];
  const excludeSet = new Set(
    Array.isArray(cfg.excludeProductIds)
      ? cfg.excludeProductIds.map((x) => String(x || "").trim()).filter(Boolean)
      : []
  );

  let autoMatched = [];
  if (filter.type === "max_price") {
    const cap = Number(cfg.maxPrice || 0);
    if (Number.isFinite(cap) && cap > 0) {
      autoMatched = products.filter((p) => getProductStartingPrice(p) <= cap);
    }
  } else if (filter.type === "flag") {
    const flag = String(cfg.flag || "popular").toLowerCase();
    if (flag === "popular") {
      autoMatched = products.filter((p) => matchesPopularProduct(p));
    } else if (flag === "in_stock") {
      autoMatched = products.filter((p) => !isCardOutOfStock(p));
    } else if (flag === "auto_delivery") {
      autoMatched = products.filter(
        (p) =>
          p.fulfillmentType === "auto_cheaptools" ||
          p.fulfillmentType === "auto_bulkepin" ||
          p.fulfillmentType === "auto_fazercards" ||
          p.deliveryType === "Instant Code" ||
          p.deliveryType === "UID Top-Up" ||
          p.deliveryType === "Automated Activation" ||
          /\b(auto|instant)\b/i.test(String(p.badge || ""))
      );
    } else if (flag === "new") {
      autoMatched = products.filter(
        (p) => /\bnew\b/i.test(String(p.badge || "")) || p.isNew === true
      );
    }
  } else if (filter.type === "category") {
    const targetSlug = slugifyStr(cfg.categorySlug || cfg.categoryName || "");
    const matchedCat = categoriesList.find(
      (c) => slugifyStr(c.slug) === targetSlug || slugifyStr(c.name) === targetSlug
    );
    const targetName = matchedCat?.name || cfg.categoryName || "";
    const isGamesTarget =
      targetSlug === "games-passes" || targetName.toLowerCase() === "games & passes";

    autoMatched = products.filter((p) => {
      if (isGamesTarget) return isGameCategory(p.category) || p.category === "Games & Passes";
      if (targetName && String(p.category || "").toLowerCase() === targetName.toLowerCase()) {
        return true;
      }
      return slugifyStr(p.category) === targetSlug;
    });
  }

  // Merge: pinned includeProductIds first, then auto matches, excluding excludeProductIds (deduplicated)
  const seen = new Set();
  const merged = [];
  for (const id of includeIds) {
    if (excludeSet.has(id) || seen.has(id)) continue;
    const prod = byId.get(id);
    if (prod) {
      seen.add(id);
      merged.push(prod);
    }
  }
  for (const prod of autoMatched) {
    if (excludeSet.has(prod.id) || seen.has(prod.id)) continue;
    seen.add(prod.id);
    merged.push(prod);
  }
  return merged;
}

/**
 * Builds package cards ({ product, pkg }) for either a homepage shelf (compact=true,
 * up to 12 diverse items) or the active filter view (compact=false, all matching items).
 */
export function buildFilterShelfItems(products, filter, categoriesList = [], { compact = false } = {}) {
  if (!filter || !Array.isArray(products)) return [];
  const cfg = filter.config || {};
  const byId = new Map(products.map((p) => [p.id, p]));
  const includeIds = Array.isArray(cfg.includeProductIds)
    ? [...new Set(cfg.includeProductIds.map((x) => String(x || "").trim()).filter(Boolean))]
    : [];
  const excludeSet = new Set(
    Array.isArray(cfg.excludeProductIds)
      ? cfg.excludeProductIds.map((x) => String(x || "").trim()).filter(Boolean)
      : []
  );

  if (filter.type === "max_price") {
    const cap = Number(cfg.maxPrice || 0);
    if (!Number.isFinite(cap) || cap <= 0) return [];

    // Pinned items appear first (even if their packages exceed cap)
    const pinnedItems = [];
    const pinnedProdSet = new Set();
    const seenPkg = new Set();
    for (const id of includeIds) {
      if (excludeSet.has(id) || pinnedProdSet.has(id)) continue;
      const prod = byId.get(id);
      if (!prod || !prod.packages?.length) continue;
      pinnedProdSet.add(id);
      if (compact) {
        const pkg = prod.packages.find((k) => Number(k.priceEtb) <= cap) || prod.packages.find((k) => k.popular) || prod.packages[0];
        if (pkg && !seenPkg.has(pkg.id)) {
          seenPkg.add(pkg.id);
          pinnedItems.push({ product: prod, pkg });
        }
      } else {
        for (const pkg of prod.packages) {
          if (!seenPkg.has(pkg.id)) {
            seenPkg.add(pkg.id);
            pinnedItems.push({ product: prod, pkg });
          }
        }
      }
    }

    const autoFlat = flattenProducts(products)
      .filter(
        (item) =>
          !excludeSet.has(item.product.id) &&
          !seenPkg.has(item.pkg.id) &&
          Number(item.pkg.priceEtb) <= cap
      )
      .sort((a, b) => {
        const aIn = isCardOutOfStock(a.product, a.pkg) ? 1 : 0;
        const bIn = isCardOutOfStock(b.product, b.pkg) ? 1 : 0;
        if (aIn !== bIn) return aIn - bIn;
        return (a.pkg.priceEtb || 0) - (b.pkg.priceEtb || 0);
      });

    if (!compact) return sortOutOfStockLast([...pinnedItems, ...autoFlat]);
    const out = [...pinnedItems];
    const seenProd = new Set(pinnedItems.map((x) => x.product.id));
    for (const item of autoFlat) {
      if (out.length >= 12) break;
      if (seenProd.has(item.product.id)) continue;
      seenProd.add(item.product.id);
      out.push(item);
    }
    return sortOutOfStockLast(out.slice(0, 12));
  }

  if (filter.type === "flag" && String(cfg.flag || "").toLowerCase() === "popular") {
    const items = [];
    const seenPkg = new Set();
    const seenProd = new Set();
    const pushProd = (prod, preferredPkg = null) => {
      if (!prod || excludeSet.has(prod.id) || !prod.packages?.length) return;
      const pkg = preferredPkg || prod.packages.find((k) => k.popular) || prod.packages[0];
      if (pkg && !seenPkg.has(pkg.id)) {
        seenPkg.add(pkg.id);
        seenProd.add(prod.id);
        items.push({ product: prod, pkg });
      }
    };

    // 0. Manually pinned items first
    for (const id of includeIds) {
      pushProd(byId.get(id));
    }
    // 1. Admin-featured products
    for (const prod of products) {
      if (prod?.featured && !seenProd.has(prod.id)) pushProd(prod);
    }
    // 2. Curated flagship picks
    for (const spec of POPULAR_PICKS) {
      const prod = products.find(
        (p) =>
          (spec.slug && String(p.fazercardsCategoryId || "").toLowerCase() === spec.slug) ||
          (spec.productId && p.id === spec.productId) ||
          (spec.nameMatch && spec.nameMatch.test(String(p.name || "")))
      );
      if (!prod || excludeSet.has(prod.id) || seenProd.has(prod.id) || !prod.packages?.length) continue;
      const pkg =
        prod.packages.find((k) => spec.labelMatch && spec.labelMatch.test(k.label || "")) ||
        prod.packages[Math.min(1, prod.packages.length - 1)] ||
        prod.packages[0];
      pushProd(prod, pkg);
    }
    // 3. Any other products with a popular package or Popular badge
    for (const prod of products) {
      if (seenProd.has(prod.id) || !prod.packages?.length) continue;
      const isPop =
        /\bpopular\b/i.test(String(prod.badge || "")) ||
        prod.packages.some((k) => k.popular);
      if (isPop) pushProd(prod);
    }
    const sortedPop = sortOutOfStockLast(items);
    return compact ? sortedPop.slice(0, 12) : sortedPop;
  }

  const matched = sortOutOfStockLast(matchStorefrontFilterProducts(products, filter, categoriesList));
  if (compact) {
    const out = [];
    for (const prod of matched) {
      if (!prod.packages?.length) continue;
      const pkg = prod.packages.find((k) => k.popular) || prod.packages[0];
      if (pkg) out.push({ product: prod, pkg });
      if (out.length >= 12) break;
    }
    return sortOutOfStockLast(out);
  }

  const entries = [];
  for (const prod of matched) {
    for (const pkg of prod.packages || []) {
      entries.push({ product: prod, pkg });
    }
  }
  return filter.type === "manual" ? sortOutOfStockLast(entries) : sortRowItems(entries);
}
