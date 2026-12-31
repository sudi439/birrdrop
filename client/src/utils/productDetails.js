// Product-specific specs, smart fallbacks, description formatting, and real DB stats
// for the BirrDrop Product Detail Page (PDP). Zero fake reviews or placeholder filler.

export const DELIVERY_MODE_LABELS = {
  uid_topup: "Automatic",
  redeem_code: "Digital Redeem Code",
  subscription: "Subscription Activation",
  manual: "Manual Delivery"
};

export function inferDeliveryMode(product = {}) {
  const explicitMode = String(product.deliveryMode || "").trim().toLowerCase();
  if (DELIVERY_MODE_LABELS[explicitMode]) return explicitMode;

  const rawType = String(product.deliveryType || "").trim().toLowerCase();
  if (rawType === "uid_topup" || rawType.includes("uid") || rawType.includes("top-up") || rawType.includes("topup")) {
    return "uid_topup";
  }
  if (rawType === "redeem_code") return "redeem_code";
  if (rawType === "manual" || rawType === "manual delivery") return "manual";
  if (
    rawType === "subscription" ||
    rawType.includes("activation") ||
    rawType.includes("invite") ||
    rawType.includes("subscription")
  ) {
    return "subscription";
  }

  const name = String(product.name || "");
  const isSdk =
    product.productType === "gemini-3m" ||
    product.id === "gemini-pro-3m" ||
    product.inputType === "gemini_account" ||
    /\b(sdk|cdk)\b/i.test(name);
  if (isSdk) return "subscription";

  if (product.fazercardsKind === "topup") return "uid_topup";
  if (product.fazercardsKind === "gift_card") return "redeem_code";

  const needsId = Boolean(product.requiresId ?? product.inputType !== "none");
  if (needsId) {
    return product.inputType === "email" || product.category === "Subscriptions"
      ? "subscription"
      : "uid_topup";
  }

  if (rawType.includes("instant") || rawType.includes("code")) {
    if (
      product.category === "Subscriptions" &&
      /\b(account|slot|invite|plan|pro|plus|premium|team|business|starter|hobby|ultra)\b/i.test(name) &&
      !/\b(coupon|voucher|gift|redeem\s*link|key|code|pin|api|token)\b/i.test(name)
    ) {
      return "subscription";
    }
    return "redeem_code";
  }

  return product.category === "Subscriptions" ? "subscription" : "redeem_code";
}

function inferRegion(product = {}) {
  const explicit = String(product.region || "").trim();
  if (explicit) return explicit;

  const name = String(product.name || "");
  const match = name.match(/\(([^)]+)\)/);
  if (match) {
    const inside = match[1].trim();
    if (/^(global|mena|bh|by|kw|us|eu|tr|ethiopia)/i.test(inside)) {
      return inside.replace(/\s*region$/i, "").trim();
    }
  }
  return "Global";
}

function inferDeliveryTime(product = {}, mode = "redeem_code") {
  const explicit = String(product.deliveryTime || "").trim();
  if (mode === "uid_topup") {
    if (explicit && !/^(?:instant|5[–-]15\s*mins?)$/i.test(explicit)) return explicit;
    return "Automatic";
  }
  // Mandatory Admin Approval Gate: never claim "Instant" when orders wait for admin approval
  if (explicit && !/^instant$/i.test(explicit)) return explicit;
  return "5–15 mins";
}

function inferInputHint(product = {}, mode = "uid_topup") {
  const name = String(product.name || "").toLowerCase();
  if (product.inputType === "email" || (mode === "subscription" && product.inputType !== "uid")) {
    return "Enter the exact email address where you want activation or invite sent.";
  }
  if (name.includes("pubg")) {
    return "Find your Character ID in PUBG Mobile under Profile (top-left avatar).";
  }
  if (name.includes("free fire")) {
    return "Find your Player UID in Free Fire under your top-left Profile banner.";
  }
  if (name.includes("mobile legends") || name.includes("mlbb")) {
    return "Find your User ID & Zone ID in MLBB under Profile (e.g. 12345678 (1234)).";
  }
  if (name.includes("genshin")) {
    return "Find your 9-digit UID in the bottom-right corner of the game screen.";
  }
  if (name.includes("blood strike")) {
    return "Find your Player ID in Blood Strike under Profile (top-left corner).";
  }
  if (name.includes("8 ball")) {
    return "Find your Unique ID in 8 Ball Pool under Profile (top-left).";
  }
  return "Find your Player ID (UID) in-game under Profile.";
}

function inferRedeemPlatform(product = {}) {
  const name = String(product.name || "").toLowerCase();
  if (name.includes("steam")) return "Steam (Games → Redeem a Steam Wallet Code)";
  if (name.includes("roblox")) return "roblox.com/redeem";
  if (name.includes("xbox")) return "redeem.microsoft.com or the Xbox Store";
  if (name.includes("valorant")) return "the Valorant in-game Store → Prepaid Cards & Codes";
  if (name.includes("minecraft")) return "minecraft.net/redeem or the Microsoft Store";
  if (name.includes("pubg")) return "Midasbuy (midasbuy.com)";
  if (name.includes("free fire")) return "Garena Top-Up Center (shop.garena.sg)";
  if (name.includes("ea sports") || name.includes("fc 26")) return "the EA App or ea.com/redeem";
  if (name.includes("razer")) return "gold.razer.com";
  if (name.includes("spotify")) return "spotify.com/redeem";
  if (name.includes("adobe")) return "redeem.adobe.com";
  if (name.includes("discord")) return "Discord User Settings → Gift Inventory";
  if (name.includes("microsoft") || name.includes("windows")) return "account.microsoft.com/billing/redeem";
  return "the official platform or app";
}

function inferDefaultHowItWorks(product = {}, mode = "redeem_code", isSdkRedeem = false) {
  if (isSdkRedeem) {
    return [
      "Choose your plan above and complete checkout with your BirrDrop ETB wallet.",
      "Once approved, your unique activation code unlocks inside your Orders tab.",
      "Open the secure /redeem portal link from your order to complete activation cleanly.",
      "Track live activation progress directly in your Orders tab."
    ];
  }

  if (mode === "uid_topup") {
    const label = product.inputLabel || "Player ID (UID)";
    return [
      "Select the top-up package you want above.",
      `Enter your ${label} and tap Verify to confirm your account before paying.`,
      "Complete checkout with your BirrDrop ETB wallet — no account password required.",
      "Once approved, credits are delivered directly to your in-game account."
    ];
  }

  if (mode === "redeem_code") {
    const platform = inferRedeemPlatform(product);
    return [
      "Select your desired package above and check out with your BirrDrop ETB wallet.",
      "Once approved, your digital code or credential appears in your Orders tab.",
      `Tap Copy and redeem it on ${platform}.`
    ];
  }

  if (mode === "subscription") {
    const needsEmail = Boolean(product.requiresId && product.inputType === "email");
    return needsEmail
      ? [
          "Choose your subscription plan above and enter your account email.",
          "Complete checkout using your BirrDrop ETB wallet.",
          "Your invite or activation details arrive in your Orders tab and email once approved."
        ]
      : [
          "Choose your subscription plan above and complete checkout with your ETB wallet.",
          "Once approved, your activation link, voucher, or account details appear in your Orders tab.",
          "Follow the included activation note right inside your order details."
        ];
  }

  return [
    "Choose your package above and fill in any required account details.",
    "Complete checkout using your BirrDrop ETB wallet.",
    "Track live fulfillment status in your Orders tab until delivered."
  ];
}

function inferWarrantyLabel(product = {}) {
  const name = String(product.name || "");
  const desc = String(product.description || "");
  const combined = `${name}\n${desc}`;
  if (product.hasWarranty && Number(product.warrantyDurationDays) > 0) {
    return `${product.warrantyDurationDays}-Day Warranty`;
  }
  if (/\(\s*nw\s*\)|\bnw\b|non[- ]?warr(?:an|na)t/i.test(name)) {
    return "No Warranty";
  }
  // Match explicit day-count warranties such as "29 Day Warranty", "25DW", "W30D", "25 Days Warrnaty"
  const explicitDays =
    name.match(/\b(\d+)\s*[- ]?days?\s+(?:full\s+)?(?:warr(?:an|na)ty|guarantee)\b/i) ||
    name.match(/\bw(\d+)d\b|\b(\d+)dw\b/i) ||
    desc.match(/\bwarranty\s*:\s*(\d+)\s*[- ]?days?\b/i) ||
    desc.match(/\b(\d+)\s*[- ]?days?\s+(?:full\s+)?(?:warr(?:an|na)ty|guarantee)\b/i);
  if (explicitDays) {
    const days = explicitDays[1] || explicitDays[2];
    if (Number(days) > 0) return `${days}-Day Warranty`;
  }
  // Match explicit month warranties/guarantees such as "1 month guarantee", "3 Month Warranty"
  const explicitMonths =
    name.match(/\b(\d+)\s*[- ]?months?\s+(?:full\s+)?(?:warr(?:an|na)ty|guarantee)\b/i) ||
    desc.match(/\bwarranty\s*:\s*(?:full\s+)?(\d+)\s*[- ]?months?\b/i) ||
    desc.match(/\b(\d+)\s*[- ]?months?\s+(?:full\s+)?(?:warr(?:an|na)ty|guarantee)\b/i);
  if (explicitMonths && Number(explicitMonths[1]) > 0) {
    return `${explicitMonths[1]}-Month Warranty`;
  }
  if (/\(\s*fw\s*\)|\bfw\b|full\s+warr(?:an|na)t/i.test(combined)) {
    return "Full Warranty";
  }
  if (/\bno\s+warr(?:an|na)ty\b/i.test(desc)) {
    return "No Warranty";
  }
  return "BirrDrop delivery guarantee";
}

function inferDefaultImportantNotes(product = {}, mode = "redeem_code", region = "Global", warranty = "") {
  const notes = [];
  const name = String(product.name || "");

  if (/\(\s*nw\s*\)|\bnw\b|non[- ]?warr/i.test(name)) {
    notes.push("No Warranty — verified working at delivery time; no replacements after delivery.");
  } else if (/\(\s*fw\s*\)|\bfw\b|full\s+warr/i.test(name)) {
    notes.push("Full Warranty — covered for the full duration of the plan.");
  } else if (product.hasWarranty && Number(product.warrantyDurationDays) > 0) {
    notes.push(`${product.warrantyDurationDays}-Day Warranty — replacement covered if delivered access stops working.`);
  } else if (warranty && warranty !== "BirrDrop delivery guarantee") {
    notes.push(`Coverage: ${warranty}.`);
  }

  if (/\bxiaomi\b/i.test(name)) {
    notes.push("Xiaomi Promo Batch — follow the included activation link instructions carefully.");
  }

  if (/\(\s*exclusive\s*\)/i.test(name)) {
    notes.push("Exclusive Server / Tier — verify your account matches this edition before checkout.");
  } else if (/\(\s*special\s*\)/i.test(name)) {
    notes.push("Special Edition / Tier — verify your account matches this edition before checkout.");
  }

  if (/\(\s*manual\s*\)/i.test(name)) {
    notes.push("Manual UID Top-Up — fulfilled directly to your Player ID after admin approval.");
  } else if (/\(\s*reserve\s*\)/i.test(name)) {
    notes.push("Queued UID Top-Up — processed in queue order after admin approval.");
  }

  if (/^(global|worldwide)/i.test(region)) {
    notes.push("Region: Global — compatible with accounts in Ethiopia.");
  } else {
    notes.push(`Region-specific (${region}) — confirm your account region matches before checkout.`);
  }

  if (mode === "uid_topup") {
    notes.push("Double-check your Player ID before paying. Completed UID top-ups cannot be reversed.");
  } else if (mode === "redeem_code") {
    notes.push("Digital codes are final once revealed. If fulfillment fails before delivery, 100% of your ETB is refunded to your wallet.");
  } else {
    notes.push("If BirrDrop cannot fulfill your order, 100% of your ETB payment is automatically refunded to your wallet.");
  }

  return notes;
}

export function sanitizeCustomerDescription(raw) {
  if (!raw || typeof raw !== "string") return "";
  let text = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/\r\n/g, "\n");

  // Never expose upstream supplier names or domains to customers
  text = text
    .replace(/https?:\/\/(?:www\.|reseller\.)?(?:cheaptools\.shop|fazercards\.com)[^\s)"]*/gi, "")
    .replace(/\bvia\s+(?:CheapTools|FazerCards)\b/gi, "by BirrDrop")
    .replace(/\b(?:CheapTools|FazerCards)\b/gi, "BirrDrop");

  // Fix missing spaces after sentence-ending punctuation (e.g., "purchase.Under" -> "purchase. Under")
  // while leaving URLs, domains (2fa.live), emails, and decimals untouched.
  text = text
    .split("\n")
    .map((line) =>
      line
        .split(/(\s+)/)
        .map((tok) => {
          if (!tok || /^\s+$/.test(tok)) return tok;
          if (/^https?:\/\//i.test(tok) || tok.includes("@") || /\.[a-z]{2,4}(?:\/|$)/i.test(tok)) {
            return tok;
          }
          return tok.replace(/([a-z0-9])([.!?])([A-Z])/g, "$1$2 $3");
        })
        .join("")
        .replace(/[ \t]{2,}/g, " ")
        .trimEnd()
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
}

function inferDefaultOverview(
  product = {},
  mode = "redeem_code",
  region = "Global",
  speed = "5–15 mins",
  warranty = "Fulfillment guarantee"
) {
  const raw = sanitizeCustomerDescription(String(product.description || ""));
  const normRaw = raw.toLowerCase();
  const normName = String(product.name || "").trim().toLowerCase();
  const isGenericBoilerplate =
    !raw ||
    (Boolean(normName) && normRaw === normName) ||
    /^.+\s+delivered\s+via\s+.+\.?$/i.test(raw) ||
    /^.+\s+[—–-]\s+automated\s+(?:instant\s+)?(?:(?:fazercards|birrdrop|bulk\s*epin)\s+)?delivery(?:\s+via\s+birrdrop)?\.?$/i.test(
      raw
    ) ||
    /^.+\s+[—–-]\s+instant\s+automated\s+digital\s+delivery/i.test(raw);
  if (!isGenericBoilerplate) return raw;

  const categoryLine = product.category ? `Category: ${product.category}` : null;
  const deliveryLabel = DELIVERY_MODE_LABELS[mode] || "Digital Delivery";
  const deliveryLine =
    mode === "uid_topup"
      ? `Delivery Type: ${deliveryLabel}`
      : `Delivery Type: ${deliveryLabel} (${speed})`;
  const metaLines = [
    categoryLine,
    deliveryLine,
    `Region: ${region}`,
    `Warranty: ${warranty}`
  ]
    .filter(Boolean)
    .join("\n");

  if (mode === "uid_topup") {
    return `${product.name} direct UID top-up (${region}). Enter your Player ID, verify your nickname, and receive credits straight to your account with no password needed.\n\n${metaLines}`;
  }
  if (mode === "redeem_code") {
    return `${product.name} digital redeem code (${region}). Delivered directly to your BirrDrop Orders tab ready to copy and redeem.\n\n${metaLines}`;
  }
  if (mode === "subscription") {
    return `${product.name} (${region}) delivered cleanly in Ethiopian Birr with live status tracking in your BirrDrop Orders tab.\n\n${metaLines}`;
  }
  return `${product.name} (${region}) fulfilled directly through BirrDrop with live order tracking.\n\n${metaLines}`;
}

const SECTION_HEADING_EXACT = new Set([
  "activation instructions",
  "delivery and activation",
  "links",
  "base url",
  "features",
  "benefits",
  "requirements",
  "important",
  "important information",
  "how to log in",
  "how to activate",
  "delivery format",
  "account requirement",
  "check the remaining quota and expiration date"
]);

function isHeadingLine(line) {
  const clean = line.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "").trim();
  if (!clean || clean.length > 72) return false;
  if (/^https?:\/\//i.test(clean)) return false;
  if (/^[•\-*]\s+/.test(clean) || /^(\d+[.)]|[\d]\uFE0F?\u20E3)\s+/.test(clean)) return false;
  if (clean.endsWith(":") && clean.length <= 52 && !/^https?:/i.test(clean)) return true;
  if (SECTION_HEADING_EXACT.has(clean.toLowerCase())) return true;
  if (clean.length >= 6 && clean.length <= 44 && clean === clean.toUpperCase() && /[A-Z]/.test(clean)) {
    return true;
  }
  return false;
}

function isCalloutLine(line) {
  return /^(⚠️|⚠|no warranty\b|do not change\b|important:|⚠️\s*important)/i.test(line.trim());
}

/**
 * Turn raw multi-line descriptions into structured headings, bullet lists,
 * numbered steps, key-value specs, callouts, and paragraphs.
 */
export function parseDescriptionBlocks(rawText, productName = "") {
  const text = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!text) return { blocks: [], hasSteps: false };

  const rawLines = text.split("\n").map((l) => l.trim());
  const normalizedName = String(productName || "").trim().toLowerCase();

  let start = 0;
  while (start < rawLines.length && !rawLines[start]) start++;
  if (
    start < rawLines.length &&
    normalizedName &&
    rawLines[start].toLowerCase() === normalizedName
  ) {
    // Only strip a redundant leading title line if actual content follows it
    let nextNonEmpty = start + 1;
    while (nextNonEmpty < rawLines.length && !rawLines[nextNonEmpty]) nextNonEmpty++;
    if (nextNonEmpty < rawLines.length) {
      start = nextNonEmpty;
    }
  }

  const blocks = [];
  let hasSteps = false;
  let i = start;

  while (i < rawLines.length) {
    const line = rawLines[i];
    if (!line) {
      i++;
      continue;
    }

    if (/^[•\-*]\s+/.test(line)) {
      const items = [];
      while (i < rawLines.length && /^[•\-*]\s+/.test(rawLines[i])) {
        items.push(rawLines[i].replace(/^[•\-*]\s+/, "").trim());
        i++;
      }
      blocks.push({ type: "bullets", items });
      continue;
    }

    if (/^(\d+[.)]|[1-9]\uFE0F?\u20E3)\s+/.test(line)) {
      const items = [];
      while (i < rawLines.length && /^(\d+[.)]|[1-9]\uFE0F?\u20E3)\s+/.test(rawLines[i])) {
        items.push(rawLines[i].replace(/^(\d+[.)]|[1-9]\uFE0F?\u20E3)\s+/, "").trim());
        i++;
      }
      hasSteps = true;
      blocks.push({ type: "steps", items });
      continue;
    }

    if (isCalloutLine(line) && !line.trim().endsWith(":")) {
      blocks.push({ type: "callout", text: line.replace(/^⚠️?\s*/, "").trim() });
      i++;
      continue;
    }

    if (isHeadingLine(line)) {
      const cleanHeading = line.replace(/:$/, "").trim();
      const isWarnHeading = /^⚠️?\s*important/i.test(cleanHeading) || /^only for new/i.test(cleanHeading);
      blocks.push({ type: "heading", text: cleanHeading, warn: isWarnHeading });
      i++;
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z][A-Za-z0-9 /&-]{1,26}):\s+(.+)$/);
    if (kvMatch && !/^https?$/i.test(kvMatch[1])) {
      const pairs = [];
      while (i < rawLines.length) {
        const m = rawLines[i].match(/^([A-Za-z][A-Za-z0-9 /&-]{1,26}):\s+(.+)$/);
        if (!m || /^https?$/i.test(m[1])) break;
        pairs.push({ label: m[1].trim(), value: m[2].trim() });
        i++;
      }
      blocks.push({ type: "kv", pairs });
      continue;
    }

    blocks.push({ type: "paragraph", text: line });
    i++;
  }

  return { blocks, hasSteps };
}

export function getProductDetails(product = {}) {
  const deliveryMode = inferDeliveryMode(product);
  const deliveryTypeLabel = DELIVERY_MODE_LABELS[deliveryMode] || "Digital Delivery";
  const region = inferRegion(product);
  const deliveryTime = inferDeliveryTime(product, deliveryMode);
  const warranty = inferWarrantyLabel(product);
  const isSdkRedeem = Boolean(
    product.productType === "gemini-3m" ||
      product.id === "gemini-pro-3m" ||
      product.inputType === "gemini_account" ||
      /\b(sdk|cdk)\b/i.test(`${product.name || ""} ${product.description || ""}`)
  );

  const customSteps = Array.isArray(product.howItWorks)
    ? product.howItWorks.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const steps =
    customSteps.length > 0
      ? customSteps
      : inferDefaultHowItWorks(product, deliveryMode, isSdkRedeem);

  const customNotes = String(product.importantNotes || "").trim();
  const noteLines = customNotes
    ? customNotes
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.replace(/^[•\-*]\s*/, "").trim())
        .filter(Boolean)
    : inferDefaultImportantNotes(product, deliveryMode, region, warranty);

  const overview = inferDefaultOverview(product, deliveryMode, region, deliveryTime, warranty);
  const inputHint = inferInputHint(product, deliveryMode);

  const liveStats = product?.stats || null;

  return {
    deliveryMode,
    deliveryTypeLabel,
    region,
    deliveryTime,
    warranty,
    inputHint,
    overview,
    steps,
    hasCustomSteps: customSteps.length > 0,
    importantNotes: noteLines,
    useRealStats: true,
    views: String(Number(liveStats?.views ?? 0)),
    sold: String(Number(liveStats?.sold ?? 0)),
    specs: [
      { label: "Delivery", value: deliveryTypeLabel },
      { label: "Region", value: region },
      { label: "Speed", value: deliveryTime }
    ]
  };
}

export const DEFAULT_GEMINI_CDK_REDEEM_URL = "https://redeem.serviceactivation.id/";

const IGNORED_REDEEM_EXT_RE = /\.(?:png|jpe?g|webp|svg|gif|ico|bmp|avif|tiff?|mp4|webm|mp3|wav|woff2?)$/i;
const IGNORED_REDEEM_HOSTS = new Set([
  "birrdrop.vercel.app",
  "birrdrop.com",
  "www.birrdrop.com",
  "birrdrop.app",
  "www.birrdrop.app",
  "localhost",
  "127.0.0.1",
  "cheaptools.shop",
  "www.cheaptools.shop",
  "fazercards.com",
  "www.fazercards.com",
  "reseller.fazercards.com",
  "t.me",
  "telegram.me",
  "telegram.org"
]);
const NON_REDEEM_PATH_RE = /\/(?:docs?|documentation|help|faq|support|privacy|terms|tos|status|blog)(?:\/|$)/i;
const REDEEM_PATH_HINT_RE = /(?:redeem|activate|activation|portal|claim|topup|voucher|code|gift)/i;

function normalizeAutoRedeemCandidate(raw) {
  if (typeof raw !== "string") return null;
  let cleaned = raw.trim();
  while (cleaned.length > 8 && /[.,;:!?'"`>\]}]+$/.test(cleaned)) {
    cleaned = cleaned.replace(/[.,;:!?'"`>\]}]+$/, "");
  }
  while (cleaned.endsWith(")")) {
    const opens = (cleaned.match(/\(/g) || []).length;
    const closes = (cleaned.match(/\)/g) || []).length;
    if (closes > opens) cleaned = cleaned.slice(0, -1);
    else break;
  }
  if (!cleaned || cleaned.length > 500 || !/^https:\/\//i.test(cleaned)) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "https:" || !parsed.hostname || !parsed.hostname.includes(".")) return null;
    const host = parsed.hostname.toLowerCase();
    if (
      IGNORED_REDEEM_HOSTS.has(host) ||
      host.endsWith(".birrdrop.app") ||
      host.endsWith(".birrdrop.com") ||
      host.endsWith(".birrdrop.vercel.app")
    ) {
      return null;
    }
    if (IGNORED_REDEEM_EXT_RE.test(parsed.pathname || "")) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function detectAutoRedeemUrl(product = null) {
  if (!product || typeof product !== "object") return null;

  // Tier 2: Gemini CDK Default
  const hay = `${product.name || ""}`;
  if (
    product.productType === "gemini-3m" ||
    product.id === "gemini-pro-3m" ||
    product.inputType === "gemini_account" ||
    /\b(?:cdk|sdk)\b.*\bgemini\b|\bgemini\b.*\b(?:cdk|sdk)\b|\bgemini[- ]?(?:ai[- ]?)?pro[- ]?3\s*m/i.test(hay)
  ) {
    return DEFAULT_GEMINI_CDK_REDEEM_URL;
  }

  // Tier 3: Supplier API payload URL
  const fromSupplier = normalizeAutoRedeemCandidate(product.supplierRedeemUrl);
  if (fromSupplier) return fromSupplier;

  // Direct UID top-ups do not require external website redemption
  if (inferDeliveryMode(product) === "uid_topup") return null;

  // Tier 4: Scan instructions, howItWorks, description, importantNotes
  const sources = [
    product.instructions,
    product.howItWorks,
    product.description,
    product.importantNotes
  ];
  const candidates = [];
  const seen = new Set();
  const urlRe = /https:\/\/[^\s<>"'`\u200B-\u200F\uFEFF]+/gi;

  const scan = (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      for (const item of val) scan(item);
      return;
    }
    if (typeof val !== "string") return;
    let m;
    urlRe.lastIndex = 0;
    while ((m = urlRe.exec(val)) !== null) {
      const normalized = normalizeAutoRedeemCandidate(m[0]);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        candidates.push(normalized);
      }
    }
  };
  for (const s of sources) scan(s);

  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];

  const explicit = candidates.find((u) => {
    try {
      const p = new URL(u);
      return REDEEM_PATH_HINT_RE.test(p.hostname + p.pathname) && !NON_REDEEM_PATH_RE.test(p.pathname);
    } catch {
      return false;
    }
  });
  if (explicit) return explicit;

  const nonDocs = candidates.find((u) => {
    try {
      return !NON_REDEEM_PATH_RE.test(new URL(u).pathname);
    } catch {
      return true;
    }
  });
  return nonDocs || candidates[0];
}
