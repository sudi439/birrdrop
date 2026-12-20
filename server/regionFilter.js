/**
 * Strict Regional SKU Filtering for BirrDrop (Ethiopia / Africa / MENA / Global).
 * Shared across FazerCards, CheapTools, storefront catalog listing, admin ingestion,
 * and server-side order checkout validation so region-locked SKUs that cannot be
 * redeemed in Ethiopia are automatically discarded/hidden and blocked at checkout.
 */

const ALLOWED_REGION_TOKENS = new Set([
  "global",
  "worldwide",
  "ww",
  "international",
  "intl",
  "all",
  "all_regions",
  "region_free",
  "region-free",
  "multi",
  "multi-region",
  "ethiopia",
  "et",
  "eth",
  "africa",
  "af",
  "mea",
  "mena",
  "middle_east",
  "middle east",
  "middle east & africa",
  "middle east and africa",
  "east africa"
]);

// Non-Ethiopia single-country or foreign-region codes/names that cannot be redeemed in Ethiopia.
const BLOCKED_REGION_CODES = new Set([
  "in",
  "ind",
  "india",
  "upi",
  "jio",
  "rupay",
  "paytm",
  "inr",
  "us",
  "usa",
  "united_states",
  "united states",
  "na",
  "north_america",
  "north america",
  "americas",
  "eu",
  "eur",
  "europe",
  "uk",
  "gb",
  "united_kingdom",
  "united kingdom",
  "br",
  "brazil",
  "ru",
  "rus",
  "russia",
  "cis",
  "tr",
  "turkey",
  "turkiye",
  "id",
  "indonesia",
  "vn",
  "vietnam",
  "ph",
  "philippines",
  "th",
  "thailand",
  "my",
  "malaysia",
  "sg",
  "singapore",
  "my_sg",
  "my/sg",
  "bd",
  "bangladesh",
  "pk",
  "pakistan",
  "kh",
  "cambodia",
  "tw",
  "taiwan",
  "hk",
  "hong_kong",
  "hong kong",
  "cn",
  "china",
  "jp",
  "japan",
  "kr",
  "korea",
  "south korea",
  "au",
  "australia",
  "nz",
  "new zealand",
  "ca",
  "canada",
  "de",
  "germany",
  "fr",
  "france",
  "es",
  "spain",
  "it",
  "italy",
  "nl",
  "netherlands",
  "pl",
  "poland",
  "be",
  "belgium",
  "at",
  "austria",
  "ch",
  "switzerland",
  "ie",
  "ireland",
  "lu",
  "luxembourg",
  "no",
  "norway",
  "pt",
  "portugal",
  "se",
  "sweden",
  "mx",
  "mexico",
  "ar",
  "argentina",
  "cl",
  "chile",
  "co",
  "colombia",
  "latam",
  "sea",
  "asia",
  "ae",
  "uae",
  "sa",
  "saudi",
  "eg",
  "egypt",
  "za",
  "south africa",
  "ng",
  "nigeria",
  "ua",
  "ukraine",
  "kz",
  "kazakhstan"
]);

const NON_REGION_PARENS = new Set([
  "auto",
  "manual",
  "reserve",
  "instant",
  "instant use",
  "pc",
  "mobile",
  "xbox",
  "steam",
  "ea",
  "ea, points",
  "minecoins",
  "diamond",
  "diamonds",
  "gold",
  "auto via login",
  "exclusive",
  "special",
  "1 month",
  "3 months",
  "6 months",
  "12 months",
  "monthly",
  "yearly",
  "annual",
  "pro",
  "plus",
  "vip",
  "basic",
  "standard",
  "ultimate",
  "starter"
]);

function normalizeToken(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function classifyRegionToken(raw) {
  const clean = normalizeToken(raw);
  if (!clean) return { kind: "unknown", label: null };
  if (NON_REGION_PARENS.has(clean)) return { kind: "ignored", label: null };
  if (ALLOWED_REGION_TOKENS.has(clean)) {
    const label =
      clean === "mena" || clean === "mea" || clean.includes("middle east")
        ? "MENA"
        : clean === "ethiopia" || clean === "et" || clean === "eth"
        ? "Ethiopia"
        : clean === "africa" || clean === "af"
        ? "Africa"
        : "Global";
    return { kind: "allowed", label };
  }

  // Handle compound regions like "MY/SG", "EU + TR", "Xbox, AR", "CN / Other / US / VN"
  const parts = clean
    .split(/\s*[/+,|&]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.some((p) => p === "other" || ALLOWED_REGION_TOKENS.has(p))) {
    return { kind: "allowed", label: "Global" };
  }

  for (const part of parts) {
    if (BLOCKED_REGION_CODES.has(part)) {
      return { kind: "blocked", label: part.toUpperCase() };
    }
  }

  if (BLOCKED_REGION_CODES.has(clean)) {
    return { kind: "blocked", label: clean.toUpperCase() };
  }

  return { kind: "unknown", label: null };
}

/**
 * Evaluate whether a vendor catalog entry or BirrDrop product is redeemable in Ethiopia.
 * Accepts FazerCards categories, CheapTools items, or BirrDrop DB product objects.
 */
export function evaluateRegionCompatibility(item = {}) {
  const title = String(item.name || item.title || "").trim();
  const categoryId = String(
    item.category_id || item.fazercardsCategoryId || item.id || ""
  ).trim();
  const rawRegion = String(
    item.region ?? item.country ?? item.region_code ?? item.regionCode ?? ""
  ).trim();
  const noteOrDesc = String(item.note || item.description || "").trim();

  // 0. Explicit Admin-curated region override saved in /#/admin -> Products
  if (item.adminRegionOverride === true && rawRegion) {
    return { allowed: true, region: rawRegion, reason: null };
  }

  // 1. Explicit structured region / country field
  if (rawRegion) {
    const res = classifyRegionToken(rawRegion);
    if (res.kind === "allowed") {
      return { allowed: true, region: res.label, reason: null };
    }
    if (res.kind === "blocked") {
      return {
        allowed: false,
        region: res.label,
        reason: `Region-locked SKU (${res.label}) is not redeemable in Ethiopia.`
      };
    }
  }

  // 2. Explicit parenthetical / bracketed region in title (e.g. "Call of Duty Mobile (IN)", "PlayStation (US)", "Free Fire (MENA)")
  const parenMatches = [...title.matchAll(/\(([^)]+)\)|\[([^\]]+)\]/g)];
  let sawAllowedParen = null;
  for (const m of parenMatches) {
    const inside = (m[1] || m[2] || "").trim();
    const res = classifyRegionToken(inside);
    if (res.kind === "blocked") {
      return {
        allowed: false,
        region: res.label,
        reason: `Region-locked SKU (${res.label}) is not redeemable in Ethiopia.`
      };
    }
    if (res.kind === "allowed") {
      sawAllowedParen = res.label;
    }
  }

  // 3. Explicit trailing suffix in category_id (e.g., codm_activision_in, free_fire_bd, playstation_us, valorant_eu)
  if (categoryId) {
    const idLower = categoryId.toLowerCase();
    // Strip harmless suffix like _instant_use or _auto or _manual or _reserve
    const stripped = idLower.replace(/_(instant_use|auto|manual|reserve|voucher|pins|gift_card)$/i, "");
    const segs = stripped.split(/[_-]+/).filter(Boolean);
    const lastSeg = segs[segs.length - 1] || "";
    const lastTwo = segs.length >= 2 ? `${segs[segs.length - 2]}_${lastSeg}` : "";

    const twoCheck = lastTwo ? classifyRegionToken(lastTwo) : { kind: "unknown" };
    if (twoCheck.kind === "blocked") {
      return {
        allowed: false,
        region: twoCheck.label,
        reason: `Region-locked category (${twoCheck.label}) is not redeemable in Ethiopia.`
      };
    }
    if (twoCheck.kind === "allowed") {
      sawAllowedParen = sawAllowedParen || twoCheck.label;
    } else {
      // Avoid false positives on generic words that aren't region suffixes when part of game titles
      // (e.g., "codm_activision_in" -> "in", "free_fire_id" -> "id", "xbox_us" -> "us")
      const singleCheck = classifyRegionToken(lastSeg);
      if (singleCheck.kind === "blocked") {
        return {
          allowed: false,
          region: singleCheck.label,
          reason: `Region-locked category (${singleCheck.label}) is not redeemable in Ethiopia.`
        };
      }
      if (singleCheck.kind === "allowed") {
        sawAllowedParen = sawAllowedParen || singleCheck.label;
      }
    }
  }

  // 4. Explicit "Region: <value>" line in note / description (standard in FazerCards)
  const regionHeader = noteOrDesc.match(/^\s*Region\s*:\s*([^\n\r]+)/im);
  if (regionHeader) {
    const val = regionHeader[1].trim();
    const res = classifyRegionToken(val);
    if (res.kind === "blocked") {
      return {
        allowed: false,
        region: res.label,
        reason: `Region-locked SKU (Region: ${val}) is not redeemable in Ethiopia.`
      };
    }
    if (res.kind === "allowed") {
      return { allowed: true, region: res.label, reason: null };
    }
  }

  // 5. Explicit India-locked / UPI payment-rail SKUs (e.g. "ChatGPT Plus 1M UPI-NW", "Jio India", "(IN)")
  const combinedText = `${title}\n${noteOrDesc}`;
  if (
    /(?:^|[\s\-_/([|])(upi|jio|rupay|paytm)(?:$|[\s\-_/)\]|,.])/i.test(title) ||
    /\(\s*(?:in|ind|india|upi)\s*\)|\[\s*(?:in|ind|india|upi)\s*\]/i.test(combinedText) ||
    /\b(?:upi\s+(?:only|account|plan|payment)|india\s+(?:only|exclusive|offer|account|region))\b/i.test(combinedText)
  ) {
    return {
      allowed: false,
      region: "IN",
      reason: "India / UPI-locked SKU (IN) is not redeemable in Ethiopia."
    };
  }

  // 6. Explicit foreign-country lock / mandatory foreign VPN wording in description
  const vpnLock = noteOrDesc.match(
    /(?:must\s+connect\s+to\s+a\s+vpn[^.\n]*?(?:united\s+states|usa|india|turkey|brazil|russia|uk|europe|japan|china)|(?:only\s+(?:redeemable|valid|works?)|region[- ]?locked\s+to)\s+(?:in\s+|for\s+)?(?:the\s+)?(united\s+states|usa|us\b|india|turkey|brazil|russia|vietnam|indonesia|philippines|bangladesh|pakistan|europe|eu\b|uk|japan|korea|china|australia|canada|mexico|argentina))/i
  );
  if (vpnLock) {
    const detected = (vpnLock[1] || "FOREIGN").toUpperCase();
    return {
      allowed: false,
      region: detected,
      reason: `Region-locked / foreign VPN required (${detected}) — not redeemable in Ethiopia.`
    };
  }

  return {
    allowed: true,
    region: sawAllowedParen || "Global",
    reason: null
  };
}

export function isEthiopiaCompatible(item) {
  return evaluateRegionCompatibility(item).allowed;
}
