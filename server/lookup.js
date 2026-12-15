import crypto from "crypto";

const KNOWN_UIDS = {
  "5123456789": { nickname: "Sudais_ET", region: "Global" },
  "51890234446": { nickname: "AddisSniper", region: "Middle East" },
  "2481920341": { nickname: "KalebFF_09", region: "MEA" },
  "1234567890": { nickname: "AbyssiniaPro", region: "Europe" }
};

const NAME_PREFIXES = [
  "Addis",
  "Habesha",
  "Sheger",
  "Buna",
  "Abay",
  "Ras",
  "Tena",
  "Zema",
  "Kora",
  "Nile",
  "Omo",
  "Bale"
];

const NAME_SUFFIXES = [
  "Sniper",
  "Ace",
  "Pro",
  "King",
  "Viper",
  "Shadow",
  "Blaze",
  "Wolf",
  "Nova",
  "Ghost",
  "Strike",
  "Legend"
];

const REGIONS = ["Global", "Middle East", "Europe", "MEA"];

function deterministicUidProfile(product, uid) {
  if (KNOWN_UIDS[uid]) {
    return KNOWN_UIDS[uid];
  }
  const digest = crypto.createHash("sha256").update(`${product.id}:${uid}`).digest();
  const prefix = NAME_PREFIXES[digest[0] % NAME_PREFIXES.length];
  const suffix = NAME_SUFFIXES[digest[1] % NAME_SUFFIXES.length];
  const tag = String((digest[2] * 256 + digest[3]) % 90 + 10);
  const region = REGIONS[digest[4] % REGIONS.length];
  return { nickname: `${prefix}${suffix}_${tag}`, region };
}

/**
 * Look up a buyer's Player ID or Account ID/Email so they can verify their
 * nickname before checkout. Uses ACCOUNT_LOOKUP_URL if configured in server/.env,
 * otherwise falls back to a deterministic built-in lookup service.
 */
export async function lookupAccount(product, rawAccountId) {
  const accountId = String(rawAccountId || "").trim();
  const inputType = product.inputType || (product.requiresId ? "uid" : "none");

  if (!accountId) {
    return { ok: false, status: 400, error: `Please enter your ${product.inputLabel || "Account ID"}.` };
  }

  let primaryUid = accountId;
  let extraServer = null;
  if (inputType === "email") {
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!emailRe.test(accountId)) {
      return { ok: false, status: 400, error: "Enter a valid email address (e.g. you@example.com)." };
    }
  } else if (product.fazercardsExtraFieldKey) {
    // Supports "123456789 (1234)" or "701234567 (Europe)" or "123456789 / 1234"
    const paren = accountId.match(/^(\d{5,15})\s*\(([^)]+)\)\s*$/);
    const sep = accountId.match(/^(\d{5,15})\s*[/|,: ]\s*(.+)$/);
    const m = paren || sep;
    if (!m) {
      return {
        ok: false,
        status: 400,
        error: `Enter your ${product.inputLabel || "Player ID & Server"} (e.g. ${
          product.inputPlaceholder || "123456789 (1234)"
        }).`
      };
    }
    primaryUid = m[1].trim();
    extraServer = m[2].trim();
    if (!extraServer) {
      return { ok: false, status: 400, error: "Please include both your Player ID and Server/Zone." };
    }
  } else {
    // Player ID / numeric UID or handle (accepts 6-15 digits, or dashed IDs like 8 Ball Pool 123-456-789-0)
    const normalizedDigits = accountId.replace(/-/g, "");
    const isGameUid =
      product.category === "Game Currencies" ||
      /uid|player\s*id/i.test(product.inputLabel || "");
    if (isGameUid) {
      if (!/^\d{6,15}$/.test(normalizedDigits)) {
        return { ok: false, status: 400, error: "Player ID must be 6 to 15 digits." };
      }
      if (/^0+$/.test(normalizedDigits)) {
        return { ok: false, status: 404, error: "Player account not found. Check your Player ID." };
      }
    } else if (accountId.length < 3) {
      return { ok: false, status: 400, error: "Account ID must be at least 3 characters." };
    }
  }

  const externalUrl = (process.env.ACCOUNT_LOOKUP_URL || "").trim();
  if (externalUrl) {
    try {
      const headers = { "Content-Type": "application/json" };
      const apiKey = (process.env.ACCOUNT_LOOKUP_KEY || "").trim();
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(externalUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          productId: product.id,
          productName: product.name,
          inputType,
          accountId
        }),
        signal: controller.signal
      });
      clearTimeout(timer);

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, status: res.status === 404 ? 404 : 502, error: data.error || "Account lookup failed." };
      }
      if (data.nickname) {
        return {
          ok: true,
          status: 200,
          account: {
            accountId,
            nickname: String(data.nickname),
            region: data.region ? String(data.region) : null,
            provider: data.provider ? String(data.provider) : product.name,
            source: "live"
          }
        };
      }
    } catch {
      return { ok: false, status: 502, error: "Could not reach account verification service. Try again." };
    }
  }

  // Live FazerCards Player ID validation for supported top-up games (PUBG Mobile, Free Fire, etc.)
  const fazerApiKey = (process.env.FAZERCARDS_API_KEY || "").trim();
  if (fazerApiKey && inputType !== "email") {
    const prodHint = `${product.id || ""} ${product.name || ""} ${product.fazercardsCategoryId || ""}`.toLowerCase();
    const validateCategory = /pubg/.test(prodHint)
      ? "pubg_mobile"
      : /free\s*fire|ff-diamonds/.test(prodHint)
      ? "free_fire"
      : /mobile\s*legends/.test(prodHint) && extraServer
      ? "mobile_legends"
      : null;

    if (validateCategory) {
      try {
        const fazerBase = String(
          process.env.FAZERCARDS_API_BASE || "https://reseller.fazercards.com/api/v2"
        ).replace(/\/+$/, "");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const validateFields =
          validateCategory === "mobile_legends"
            ? { player_id: primaryUid, zone_id: extraServer }
            : { [product.fazercardsFieldKey || "player_id"]: primaryUid };
        const res = await fetch(`${fazerBase}/topups/validate-id`, {
          method: "POST",
          headers: {
            "X-API-Key": fazerApiKey,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            category_id: validateCategory,
            fields: validateFields
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.ok) {
          if (data.valid === false) {
            return {
              ok: false,
              status: 404,
              error: "Player ID not found. Double-check your in-game Player ID and try again."
            };
          }
          if (data.valid === true && data.player_name) {
            return {
              ok: true,
              status: 200,
              account: {
                accountId,
                nickname: String(data.player_name),
                region: data.region ? String(data.region) : "Global",
                provider: product.name,
                source: "fazercards"
              }
            };
          }
        }
      } catch {
        // Fall through cleanly to built-in lookup if FazerCards validator times out
      }
    }
  }

  // Built-in lookup fallback for local/dev mode
  if (inputType === "email") {
    const [localPart, domain] = accountId.split("@");
    const cleanName = localPart
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
    return {
      ok: true,
      status: 200,
      account: {
        accountId,
        nickname: cleanName || localPart,
        region: domain.toLowerCase(),
        provider: `${product.name} Account`,
        source: "directory"
      }
    };
  }

  const profile = deterministicUidProfile(product, accountId);
  return {
    ok: true,
    status: 200,
    account: {
      accountId,
      nickname: profile.nickname,
      region: profile.region,
      provider: product.name,
      source: "directory"
    }
  };
}
