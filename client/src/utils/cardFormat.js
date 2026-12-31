// UI-only storefront card display normalization, duration extraction,
// stock/New badge rules, and stable out-of-stock-last sorting.
// Never mutates stored product records, supplier IDs, or pricing.

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

const BRAND_NORMALIZATIONS = [
  [/\bchat\s*gpt\b/gi, "ChatGPT"],
  [/\bcap\s*cut\b/gi, "CapCut"],
  [/\bexpress\s*vpn\b/gi, "ExpressVPN"],
  [/\bnord\s*vpn\b/gi, "NordVPN"],
  [/\bsurf\s*shark\b/gi, "Surfshark"],
  [/\byou\s*tube\b/gi, "YouTube"],
  [/\bi\s*love\s*pdf\b/gi, "iLovePDF"],
  [/\blinked\s*in\b/gi, "LinkedIn"],
  [/\beleven\s*labs\b/gi, "ElevenLabs"],
  [/\beleven\s*reader\b/gi, "ElevenReader"],
  [/\bedx\b/gi, "edX"],
  [/\bopenai\b/gi, "OpenAI"],
  [/\bclaude\b/gi, "Claude"],
  [/\bcodex\b/gi, "Codex"],
  [/\bgemini\b/gi, "Gemini"],
  [/\bcanva\b/gi, "Canva"],
  [/\bfigma\b/gi, "Figma"],
  [/\bframer\b/gi, "Framer"],
  [/\bspotify\b/gi, "Spotify"],
  [/\bnetflix\b/gi, "Netflix"],
  [/\bcrunchyroll\b/gi, "Crunchyroll"],
  [/\bcoursera\b/gi, "Coursera"],
  [/\bpicsart\b/gi, "Picsart"],
  [/\badobe\b/gi, "Adobe"],
  [/\bmicrosoft\b/gi, "Microsoft"],
  [/\brailway\b/gi, "Railway"],
  [/\bdiscord\b/gi, "Discord"],
  [/\bgrammarly\b/gi, "Grammarly"],
  [/\bduolingo\b/gi, "Duolingo"],
  [/\bproton\b/gi, "Proton"],
  [/\bheygen\b/gi, "HeyGen"],
  [/\bjetbrains\b/gi, "JetBrains"],
  [/\bn8n\b/gi, "n8n"],
  [/\bpubg\b/gi, "PUBG"],
  [/\bfree\s*fire\b/gi, "Free Fire"],
  [/\bmobile\s*legends\b/gi, "Mobile Legends"],
  [/\bblood\s*strike\b/gi, "Blood Strike"],
  [/\bvalorant\b/gi, "Valorant"],
  [/\bgenshin\s*impact\b/gi, "Genshin Impact"],
  [/\broblox\b/gi, "Roblox"],
  [/\bminecraft\b/gi, "Minecraft"],
  [/\bsteam\b/gi, "Steam"],
  [/\bea\s*sports\s*fc\s*26\b/gi, "EA SPORTS FC 26"],
  [/\bplus\b/gi, "Plus"],
  [/\bpro\b/gi, "Pro"],
  [/\bpremium\b/gi, "Premium"],
  [/\bhobby\b/gi, "Hobby"],
  [/\bcreator\b/gi, "Creator"],
  [/\bbusiness\b/gi, "Business"],
  [/\bindividual\b/gi, "Individual"],
  [/\beducation\b/gi, "Education"],
  [/\bcareer\b/gi, "Career"],
  [/\bexpress\b/gi, "Express"],
  [/\blite\b/gi, "Lite"],
  [/\bwindows\b/gi, "Windows"],
  [/\boffice\b/gi, "Office"],
  [/\bhome\b/gi, "Home"],
  [/\boem\b/gi, "OEM"],
  [/\bwow\s*coins\b/gi, "WOW Coins"],
  [/\buc\b/gi, "UC"],
  [/\bvp\b/gi, "VP"],
  [/\bbc\b/gi, "BC"],
  [/\bgold\b/gi, "Gold"],
  [/\bdeal\b/gi, "Deal"],
  [/\bpack\b/gi, "Pack"],
  [/\bweekly\b/gi, "Weekly"],
  [/\bprime\b/gi, "Prime"]
];

function normalizeBrandText(text) {
  let out = String(text || "");
  for (const [pattern, replacement] of BRAND_NORMALIZATIONS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function cleanSpaces(text) {
  return String(text || "")
    .replace(/\(\s*\)/g, " ")
    .replace(/\[\s*\]/g, " ")
    .replace(/[-–—:|/]+$/g, " ")
    .replace(/^[-–—:|/]+/g, " ")
    .replace(/\s*[-–—]\s*[-–—]\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Remove internal supplier/warranty tags (NW, FW, PIX, W10D, 10DW, Non Warrnaty, etc.)
 * strictly for card display.
 */
function stripInternalTags(raw) {
  return String(raw || "")
    .replace(/\(\s*(?:nw|fw|pix|full|card\s*needed)\s*\)/gi, " ")
    .replace(/\(\s*(?:w\d+d|\d+dw)\s*\)/gi, " ")
    .replace(/\b(?:w\d+d|\d+dw)\b/gi, " ")
    .replace(/\b\d+\s*days?\s*warr\w*\b/gi, " ")
    .replace(/\b(?:1|2)\s*years?\s*warr\w*\b/gi, " ")
    .replace(/\b(?:non[- ]?warr\w*|no\s+warr\w*|full\s+warr\w*)\b/gi, " ")
    .replace(/[-–—]?\s*unlimited\s+devices\b/gi, " ")
    .replace(/\b(?:nw|fw|pix)\b/gi, " ")
    .replace(/\blocal\s+stock\b/gi, " ");
}

/**
 * Extract duration from text (after stripping warranty codes) for both
 * the top-left image pill ("1 month", "3 months", "1 year") and subtitle ("1 Month", "3 Months", "1 Year").
 */
export function extractDuration(rawText) {
  const safe = stripInternalTags(rawText);

  // Match years first (e.g. "2 year", "1 year", "1Yr", "12m", "12Months", "24m")
  const yearMatch = safe.match(/(?:\(\s*)?\b(1|2)\s*(?:years?|yrs?|yr)\b(?:\s*\))?/i);
  if (yearMatch) {
    const n = Number(yearMatch[1]);
    return {
      pill: n === 1 ? "1 year" : `${n} years`,
      label: n === 1 ? "1 Year" : `${n} Years`,
      matched: yearMatch[0]
    };
  }

  // Match months (e.g. "12m", "12Months", "3M", "6 Months", "2 month", "1m")
  // Guard against token counts like "10M Token" / "50M Token" / "100M Token"
  const monthMatch = safe.match(
    /(?:\(\s*)?\b(1|2|3|4|6|9|12|18|24)\s*(?:months?|mos?|m)\b(?!\s*tokens?\b)(?:\s*\))?/i
  );
  if (monthMatch) {
    const n = Number(monthMatch[1]);
    if (n === 12) {
      return { pill: "1 year", label: "1 Year", matched: monthMatch[0] };
    }
    if (n === 24) {
      return { pill: "2 years", label: "2 Years", matched: monthMatch[0] };
    }
    return {
      pill: n === 1 ? "1 month" : `${n} months`,
      label: n === 1 ? "1 Month" : `${n} Months`,
      matched: monthMatch[0]
    };
  }

  // Match days (e.g. "1Day", "2Day", "3day", "5Day", "6day", "14Day", "30D", "30 days")
  const dayMatch = safe.match(/(?:\(\s*)?\b(\d{1,3})\s*(?:days?|d)\b(?:\s*\))?/i);
  if (dayMatch) {
    const n = Number(dayMatch[1]);
    if (n >= 1 && n <= 365) {
      return {
        pill: n === 1 ? "1 day" : `${n} days`,
        label: n === 1 ? "1 Day" : `${n} Days`,
        matched: dayMatch[0]
      };
    }
  }

  return null;
}

function removeDuration(text, durationObj) {
  if (!durationObj?.matched) return text;
  const escaped = durationObj.matched.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return String(text || "").replace(new RegExp(escaped, "i"), " ");
}

function expandRegionCode(code) {
  const up = String(code || "").trim().toUpperCase();
  if (up === "BH") return "Bahrain";
  if (up === "BY") return "Belarus";
  if (up === "KW") return "Kuwait";
  if (up === "MENA") return "MENA";
  if (up === "GLOBAL") return "Global";
  return code ? String(code).trim() : null;
}

function extractRegionAndTags(rawName) {
  let text = String(rawName || "");
  let regionTag = null;
  let fulfillmentTag = null;
  let tierTag = null;
  let formatTag = null;

  // Rule 3: CDK prefix -> Redeem Code
  if (/^\s*cdk\b/i.test(text)) {
    formatTag = "Redeem Code";
    text = text.replace(/^\s*cdk\b[\s:-]*/i, " ");
  }

  // Rule 12: Slot- prefix -> Account Slot
  if (/^\s*slot\s*[-–—:]/i.test(text)) {
    formatTag = "Account Slot";
    text = text.replace(/^\s*slot\s*[-–—:]\s*/i, " ");
  }

  // Rule 5: Promo prefix -> remove
  text = text.replace(/^\s*promo\b[\s:-]*/i, " ");

  // Rule 7: Game fulfillment / tier tags
  if (/\(\s*auto\s*\)/i.test(text)) {
    fulfillmentTag = "Standard UID Top-Up";
    text = text.replace(/\(\s*auto\s*\)/gi, " ");
  }
  if (/\(\s*manual\s*\)/i.test(text)) {
    fulfillmentTag = "Manual UID Top-Up";
    text = text.replace(/\(\s*manual\s*\)/gi, " ");
  }
  if (/\(\s*reserve\s*\)/i.test(text)) {
    fulfillmentTag = "Queued UID Top-Up";
    text = text.replace(/\(\s*reserve\s*\)/gi, " ");
  }
  if (/\(\s*exclusive\s*\)/i.test(text)) {
    tierTag = "Exclusive";
    text = text.replace(/\(\s*exclusive\s*\)/gi, " ");
  }
  if (/\(\s*special\s*\)/i.test(text)) {
    tierTag = "Special";
    text = text.replace(/\(\s*special\s*\)/gi, " ");
  }

  // Rule 8: Region codes
  const regMatch = text.match(/\(\s*(bh|by|kw|mena|global)(?:\s+region)?\s*\)/i);
  if (regMatch) {
    regionTag = expandRegionCode(regMatch[1]);
    text = text.replace(regMatch[0], " ");
  }

  // Rule 6: Delivery/format words moved out of title into subtitle
  if (/\bredeem\s+links?\b/i.test(text)) {
    formatTag = formatTag || "Redeem Link";
    text = text.replace(/\bredeem\s+links?\b/gi, " ");
  } else if (/\blinks?\b/i.test(text)) {
    formatTag = formatTag || "Redeem Link";
    text = text.replace(/\blinks?\b/gi, " ");
  }

  if (/\bprivate\s+account\b/i.test(text)) {
    formatTag = formatTag || "Private Account";
    text = text.replace(/\bprivate\s+account\b/gi, " ");
  }

  if (/\bcoupon\b/i.test(text)) {
    formatTag = formatTag || "Coupon Code";
    text = text.replace(/\bcoupon\b/gi, " ");
  }

  if (/\bdigital\s+code\b/i.test(text)) {
    formatTag = formatTag || "Digital Code";
    text = text.replace(/\bdigital\s+code\b/gi, " ");
  }

  if (/\bgift\s+code\b/i.test(text)) {
    formatTag = formatTag || "Gift Card Code";
    text = text.replace(/\bgift\s+code\b/gi, " ");
  }

  if (/\bvoucher\b/i.test(text)) {
    formatTag = formatTag || "Gift Card Code";
    text = text.replace(/\bvoucher\b/gi, " ");
  }

  return { text, regionTag, fulfillmentTag, tierTag, formatTag };
}

function defaultDeliveryLabel(product) {
  const raw = String(product?.deliveryType || "").trim();
  const lower = raw.toLowerCase();
  if (lower.includes("uid") || lower.includes("top-up") || lower.includes("topup")) {
    return "UID Top-Up";
  }
  if (lower.includes("instant") || lower.includes("code") || lower === "redeem_code") {
    return "Digital Code";
  }
  if (lower.includes("invite")) return "Account Invite";
  if (lower.includes("activation") || lower === "subscription") return "Activation";
  if (lower.includes("manual")) return "Manual Delivery";
  return raw || "Digital Code";
}

function formatSpecialApiProduct(rawName) {
  // Rule 4: "100$ API Claude 30D (FW)" / "500$ API CLAUDE 30D (FW)"
  const claudeDollar = rawName.match(/(?:\$?\s*(\d+)\s*\$|\$\s*(\d+))\s*api\s*claude/i);
  if (claudeDollar) {
    const amount = claudeDollar[1] || claudeDollar[2];
    return {
      title: `Claude API $${amount}`,
      formatTag: "API Credit"
    };
  }

  // Rule 4: "API CODEX-10M Token-1Day" / "API 10M Token codex (1Day)"
  if (/\bcodex\b/i.test(rawName) && /\bapi\b/i.test(rawName)) {
    const tokMatch = rawName.match(/\b(\d+\s*[KMB])\s*tokens?\b/i);
    const tokLabel = tokMatch ? tokMatch[1].replace(/\s+/g, "").toUpperCase() : null;
    return {
      title: tokLabel ? `OpenAI Codex API (${tokLabel} Tokens)` : "OpenAI Codex API",
      formatTag: "API Key"
    };
  }

  // Claude Token API (e.g., "API CLAUDE -10M Token- 1Day")
  if (/\bclaude\b/i.test(rawName) && /\bapi\b/i.test(rawName)) {
    const tokMatch = rawName.match(/\b(\d+\s*[KMB])\s*tokens?\b/i);
    const tokLabel = tokMatch ? tokMatch[1].replace(/\s+/g, "").toUpperCase() : null;
    return {
      title: tokLabel ? `Claude API (${tokLabel} Tokens)` : "Claude API",
      formatTag: "API Key"
    };
  }

  return null;
}

function cleanPackageLabel(rawPkgLabel, cleanBaseTitle, durationObj) {
  let lbl = stripInternalTags(rawPkgLabel);
  lbl = extractRegionAndTags(lbl).text;
  if (durationObj) {
    lbl = removeDuration(lbl, durationObj);
  }
  const pkgDur = extractDuration(lbl);
  if (pkgDur) {
    lbl = removeDuration(lbl, pkgDur);
  }
  lbl = lbl.replace(/\bsubscription\b/gi, " ");
  lbl = lbl.replace(/\bedition\b/gi, " ");
  lbl = cleanSpaces(normalizeBrandText(lbl));

  // Normalize "10 USD" -> "$10" when base is Steam Wallet
  if (/^steam\s+wallet$/i.test(cleanBaseTitle) && /^\d+\s*usd$/i.test(lbl)) {
    lbl = `$${lbl.replace(/\s*usd$/i, "").trim()}`;
  }

  // Normalize "1 USD (100 + 10 Diamonds)" -> "100 + 10 Diamonds"
  const usdParen = lbl.match(/^\d+(?:\.\d+)?\s*usd\s*\(([^)]+)\)$/i);
  if (usdParen) {
    lbl = cleanSpaces(normalizeBrandText(usdParen[1]));
  }

  // Strip redundant leading brand/product name from pkg label
  if (cleanBaseTitle && lbl.toLowerCase().startsWith(cleanBaseTitle.toLowerCase())) {
    const rest = cleanSpaces(lbl.slice(cleanBaseTitle.length));
    if (rest) return rest;
    return "";
  }
  // Also strip leading brand word (e.g. "Minecraft: Java & Bedrock (PC)" under "Minecraft Java & Bedrock")
  const colonIdx = lbl.indexOf(":");
  if (colonIdx > 0) {
    const beforeColon = lbl.slice(0, colonIdx).trim();
    const afterColon = cleanSpaces(lbl.slice(colonIdx + 1));
    if (beforeColon && cleanBaseTitle.toLowerCase().includes(beforeColon.toLowerCase()) && afterColon) {
      return `${beforeColon} ${afterColon}`;
    }
  }

  return lbl;
}

function buildSubtitleParts(parts, titleLower) {
  const out = [];
  const seen = new Set();
  for (const raw of parts) {
    const val = cleanSpaces(raw);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    // Never repeat the product title inside the subtitle
    if (titleLower && (key === titleLower || titleLower.includes(key) && key.length > 4 && !/^(instant|manual|reserved|redeem|private|coupon|api|account|bahrain|belarus|kuwait|mena|global|exclusive|special|\d)/.test(key))) {
      continue;
    }
    seen.add(key);
    out.push(val);
  }
  return out.join(" · ");
}

/**
 * Returns normalized UI-only card fields for either a package card ({ product, pkg })
 * or a product-level card (product only).
 */
export function formatCardDisplay(product = {}, pkg = null) {
  const rawName = String(product?.name || "");
  const rawPkgLabel = pkg ? String(pkg.label || "") : "";
  const isSingleSamePkg =
    !pkg ||
    (product?.packages?.length === 1 &&
      (rawPkgLabel.toLowerCase() === rawName.toLowerCase() ||
        stripInternalTags(rawPkgLabel).toLowerCase() === stripInternalTags(rawName).toLowerCase()));

  // Duration: check package label first (e.g. "Prime (12 Months)", "Discord Nitro: 12 Months"), then product name
  const duration = extractDuration(rawPkgLabel) || extractDuration(rawName);

  // Extract region, fulfillment, tier, and format tags from product name
  const { text: afterTags, regionTag, fulfillmentTag, tierTag, formatTag } =
    extractRegionAndTags(rawName);

  // Check special API formatting (Rule 4)
  const specialApi = formatSpecialApiProduct(rawName);

  let baseTitle = "";
  let effectiveFormat = formatTag;

  if (specialApi) {
    baseTitle = specialApi.title;
    effectiveFormat = specialApi.formatTag;
  } else {
    let cleaned = stripInternalTags(afterTags);
    cleaned = removeDuration(cleaned, duration);
    // Clean trailing generic words like "Plan" if already clean, e.g. "Figma Pro Education Plan" -> "Figma Pro Education"
    cleaned = cleaned.replace(/\bplan\b/gi, " ");
    // Strip redundant currency/unit words from base title when the package label itself already specifies them
    if (pkg && !isSingleSamePkg) {
      if (/\buc\b/i.test(rawPkgLabel)) cleaned = cleaned.replace(/\buc\b/gi, " ");
      if (/\bdiamonds?\b/i.test(rawPkgLabel)) cleaned = cleaned.replace(/\bdiamonds?\b/gi, " ");
      if (/\bvp\b/i.test(rawPkgLabel)) cleaned = cleaned.replace(/\bvp\b/gi, " ");
      if (/\bfc\s*points\b/i.test(rawPkgLabel)) cleaned = cleaned.replace(/\bpoints\b/gi, " ");
      if (/\bminecoins\b/i.test(rawPkgLabel)) cleaned = cleaned.replace(/\bminecoins\b/gi, " ");
    }
    baseTitle = cleanSpaces(normalizeBrandText(cleaned));
  }

  let title = baseTitle;

  if (pkg && !isSingleSamePkg && !specialApi) {
    const cleanPkg = cleanPackageLabel(rawPkgLabel, baseTitle, duration);
    if (cleanPkg) {
      // If pkg label already contains the brand (e.g. "Adobe Acrobat AI Assistant", "Discord Basic",
      // "Windows 10 OEM Home", "Minecraft Java & Bedrock (PC)"), use it directly as the crisp 2-line title!
      const brandWord = baseTitle.split(/\s+/)[0] || "";
      const pkgHasBrand =
        brandWord.length >= 3 && cleanPkg.toLowerCase().includes(brandWord.toLowerCase());
      const pkgIsStandaloneOs = /^windows\s+\d+/i.test(cleanPkg);
      if (pkgHasBrand || pkgIsStandaloneOs) {
        title = cleanPkg;
      } else if (baseTitle) {
        title = `${baseTitle} · ${cleanPkg}`;
      } else {
        title = cleanPkg;
      }
    }
  }

  if (!title) {
    title = cleanSpaces(normalizeBrandText(stripInternalTags(rawName))) || rawName;
  }

  // Delivery label: prioritize explicit fulfillmentTag (Rule 7) -> formatTag (Rules 3,4,6,12) -> defaultDeliveryLabel
  const deliveryLabel = fulfillmentTag || effectiveFormat || defaultDeliveryLabel(product);

  // Region: show expanded non-Global regions always; for Global show only on multi-region games if helpful, omit on subs to keep "Duration · Delivery" crisp
  const isSub = product?.category === "Subscriptions";
  const subtitleRegion =
    regionTag && (regionTag !== "Global" || (!isSub && !duration && !tierTag)) ? regionTag : null;

  const optionHint =
    !pkg && Array.isArray(product?.packages) && product.packages.length > 1 && !duration
      ? `${product.packages.length} options`
      : null;

  const subtitle = buildSubtitleParts(
    [duration?.label, tierTag, subtitleRegion, optionHint, deliveryLabel],
    title.toLowerCase()
  );

  return {
    title,
    subtitle,
    durationPill: duration ? duration.pill : null
  };
}

/**
 * Determine whether a product/package is out of stock (including manual OOS overrides).
 */
export function isCardOutOfStock(product = {}, pkg = null) {
  if (product?.manualOutOfStock === true || product?.outOfStock === true) {
    return true;
  }
  const stock = Math.max(
    0,
    Math.floor(Number(product?.availableStock ?? product?.stock ?? 0) || 0)
  );
  if (stock <= 0 || product?.inStock === false || product?.supplierInStock === false) {
    return true;
  }
  if (pkg) {
    if (
      pkg.active === false ||
      pkg.manualOutOfStock === true ||
      pkg.outOfStock === true ||
      pkg.inStock === false
    ) {
      return true;
    }
    if (
      pkg.stock !== undefined &&
      pkg.stock !== null &&
      pkg.stock !== "" &&
      Number.isFinite(Number(pkg.stock)) &&
      Number(pkg.stock) <= 0
    ) {
      return true;
    }
    if (/^out\s+of\s+stock$/i.test(String(pkg.tag || "").trim())) {
      return true;
    }
  }
  return false;
}

/**
 * Stock badge rule:
 * - Out of Stock when availableStock === 0 or manualOutOfStock === true
 * - Low stock pill ("X left") ONLY when availableStock > 0 && availableStock <= 10
 * - Hidden (null) when stock > 10
 */
export function getCardStockState(product = {}, pkg = null) {
  const pkgHasExplicitStock =
    pkg &&
    pkg.stock !== undefined &&
    pkg.stock !== null &&
    pkg.stock !== "" &&
    Number.isFinite(Number(pkg.stock));
  const stock = Math.max(
    0,
    Math.floor(
      Number(pkgHasExplicitStock ? pkg.stock : product?.availableStock ?? product?.stock ?? 0) || 0
    )
  );
  const outOfStock = isCardOutOfStock(product, pkg);
  if (outOfStock) {
    return { outOfStock: true, stock: 0, badgeText: "Out of Stock", showLowStock: false };
  }
  if (stock > 0 && stock <= 10) {
    return {
      outOfStock: false,
      stock,
      badgeText: `${stock.toLocaleString("en-US")} left`,
      showLowStock: true
    };
  }
  return { outOfStock: false, stock, badgeText: null, showLowStock: false };
}

/**
 * "New" badge rule: ONLY show on items created/added within the last 14 days.
 * If createdAt is missing or invalid, returns false.
 */
export function isRecentlyAdded(product = {}, nowMs = Date.now()) {
  const raw = product?.createdAt;
  if (!raw) return false;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return false;
  const age = nowMs - ts;
  return age >= 0 && age <= FOURTEEN_DAYS_MS;
}

/**
 * Stable sort that pushes out-of-stock items to the end while preserving
 * exact relative order among in-stock items.
 * Accepts either [{ product, pkg }, ...] or [product, ...].
 */
export function sortOutOfStockLast(items = []) {
  if (!Array.isArray(items) || items.length <= 1) return items || [];
  const inStock = [];
  const outOfStock = [];
  for (const entry of items) {
    const isWrapped = entry && typeof entry === "object" && "product" in entry;
    const oos = isWrapped
      ? isCardOutOfStock(entry.product, entry.pkg)
      : isCardOutOfStock(entry, null);
    if (oos) outOfStock.push(entry);
    else inStock.push(entry);
  }
  return [...inStock, ...outOfStock];
}

/**
 * UI-only clean brand/product name normalizer used on both Storefront and Orders page
 * (fixes CapCut, ChatGPT, ExpressVPN, Surfshark, iLovePDF, LinkedIn, Warrnaty typo, etc.).
 */
export function normalizeDisplayTitle(rawName) {
  const raw = String(rawName || "").trim();
  if (!raw) return "";
  const specialApi = formatSpecialApiProduct(raw);
  if (specialApi) return specialApi.title;
  const { text } = extractRegionAndTags(raw);
  const dur = extractDuration(text);
  let cleaned = stripInternalTags(text);
  cleaned = removeDuration(cleaned, dur);
  cleaned = cleaned.replace(/\bplan\b/gi, " ");
  return cleanSpaces(normalizeBrandText(cleaned)) || cleanSpaces(normalizeBrandText(raw));
}

export function formatOrderDisplayName(rawText) {
  const raw = String(rawText || "").trim();
  if (!raw) return "";
  const specialApi = formatSpecialApiProduct(raw);
  if (specialApi) {
    const dur = extractDuration(raw);
    return dur ? `${specialApi.title} · ${dur.label}` : specialApi.title;
  }
  let cleaned = stripInternalTags(raw);
  cleaned = cleaned.replace(/^\s*(?:cdk|promo)\b[\s:-]*/i, "");
  cleaned = cleaned.replace(/^\s*slot\s*[-–—:]\s*/i, "");
  cleaned = cleaned.replace(/\bnon[- ]?warr\w*\b/gi, "");
  return cleanSpaces(normalizeBrandText(cleaned)) || raw;
}
