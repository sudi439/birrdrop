// Player ID / UID verification service for BirrDrop Game Top-Ups.
// Supports per-game validation rules, live FazerCards /topups/validate-id lookup
// (PUBG Mobile, Free Fire, Mobile Legends), optional ACCOUNT_LOOKUP_URL, and
// honest format-only fallback for games whose supplier does not expose live lookup
// (e.g. Genshin Impact, Blood Strike) — never fabricating fake nicknames.

const GENSHIN_SERVERS = new Set(["Europe", "America", "Asia", "TW, HK, MO"]);

function detectGameType(product = {}) {
  const hint = `${product.id || ""} ${product.name || ""} ${product.fazercardsCategoryId || ""}`.toLowerCase();
  if (/\bpubg\b/.test(hint)) return "pubg_mobile";
  if (/\bfree\s*fire\b|ff-diamonds/.test(hint)) return "free_fire";
  if (/\bmobile\s*legends\b|\bmlbb\b/.test(hint)) return "mobile_legends";
  if (/\bgenshin\b/.test(hint)) return "genshin_impact";
  if (/\bblood\s*strike\b/.test(hint)) return "blood_strike";
  if (/\bhonkai\b/.test(hint)) return "honkai_star_rail";
  if (/\bzenless\b/.test(hint)) return "zenless_zone_zero";
  if (/\bwuthering\b/.test(hint)) return "wuthering_waves";
  return "generic";
}

function normalizeServerName(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower === "eu" || lower === "europe" || lower === "os_euro") return "Europe";
  if (lower === "na" || lower === "us" || lower === "america" || lower === "americas" || lower === "os_usa") return "America";
  if (lower === "asia" || lower === "os_asia") return "Asia";
  if (lower.includes("tw") || lower.includes("hk") || lower.includes("mo") || lower === "os_cht") return "TW, HK, MO";
  return s;
}

function parseCombinedInput(rawAccountId, rawUserId, rawZoneId, rawServer) {
  let userId = String(rawUserId || "").trim();
  let zoneId = String(rawZoneId || "").replace(/[()\s]/g, "").trim();
  let server = normalizeServerName(rawServer);
  const rawAccount = String(rawAccountId || "").trim();

  if (!userId && rawAccount) {
    // Support combined formats like "123456789 (1234)", "701234567 (Europe)", "123456789 / 1234"
    const paren = rawAccount.match(/^([^\s(/|,]+)\s*\(([^)]+)\)\s*$/);
    const sep = rawAccount.match(/^([^\s/|,:]+)\s*[/|,: ]\s*(.+)$/);
    const m = paren || sep;
    if (m) {
      userId = m[1].trim();
      const extra = m[2].trim();
      if (/^\d{3,6}$/.test(extra.replace(/[()\s]/g, ""))) {
        if (!zoneId) zoneId = extra.replace(/[()\s]/g, "");
      } else if (!server) {
        server = normalizeServerName(extra);
      }
    } else {
      userId = rawAccount;
    }
  }

  return { userId, zoneId, server };
}

function buildCanonicalAccountId(gameType, userId, zoneId, server, extraFieldKey) {
  if (gameType === "mobile_legends" || extraFieldKey === "server_id" || extraFieldKey === "zone_id") {
    return zoneId ? `${userId} (${zoneId})` : userId;
  }
  if (
    gameType === "genshin_impact" ||
    gameType === "honkai_star_rail" ||
    gameType === "zenless_zone_zero" ||
    gameType === "wuthering_waves" ||
    extraFieldKey === "server"
  ) {
    return server ? `${userId} (${server})` : userId;
  }
  return userId;
}

/**
 * Look up & validate a buyer's Player ID / UID / Zone / Server before checkout.
 * Accepts either legacy `(product, rawAccountId)` or `(product, { accountId, userId, zoneId, server, region })`.
 */
export async function lookupAccount(product, inputOrAccountId) {
  const opts =
    inputOrAccountId && typeof inputOrAccountId === "object"
      ? inputOrAccountId
      : { accountId: inputOrAccountId };

  const inputType = product.inputType || (product.requiresId ? "uid" : "none");
  const gameType = detectGameType(product);
  const extraFieldKey = product.fazercardsExtraFieldKey || null;

  const { userId, zoneId, server } = parseCombinedInput(
    opts.accountId,
    opts.userId,
    opts.zoneId,
    opts.server
  );
  const region = String(opts.region || product.region || "").trim() || null;

  if (inputType === "email") {
    const email = String(opts.accountId || userId || "").trim();
    if (!email) {
      return { ok: false, status: 400, error: `Please enter your ${product.inputLabel || "Account Email"}.` };
    }
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!emailRe.test(email)) {
      return { ok: false, status: 400, error: "Enter a valid email address (e.g. you@example.com)." };
    }
    const [localPart, domain] = email.split("@");
    const cleanName = localPart
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
    return {
      ok: true,
      status: 200,
      account: {
        accountId: email,
        userId: email,
        nickname: cleanName || localPart,
        region: domain.toLowerCase(),
        provider: `${product.name} Account`,
        source: "format",
        formatOnly: true,
        note: "Email format valid — double-check before buying"
      }
    };
  }

  // Per-game strict input validation
  if (!userId) {
    const label =
      gameType === "pubg_mobile"
        ? "Character ID"
        : gameType === "free_fire"
        ? "Player UID"
        : gameType === "genshin_impact"
        ? "Genshin UID"
        : "Player ID";
    return { ok: false, status: 400, error: `Please enter your ${label}.` };
  }

  const digitsOnly = userId.replace(/-/g, "");
  if (gameType === "pubg_mobile") {
    if (!/^\d{8,12}$/.test(userId) || /^0+$/.test(userId)) {
      return { ok: false, status: 400, error: "Character ID must be 8 to 12 digits." };
    }
  } else if (gameType === "free_fire") {
    if (!/^\d{8,12}$/.test(userId) || /^0+$/.test(userId)) {
      return { ok: false, status: 400, error: "Player UID must be 8 to 12 digits." };
    }
  } else if (gameType === "mobile_legends") {
    if (!/^\d{6,15}$/.test(userId) || /^0+$/.test(userId)) {
      return { ok: false, status: 400, error: "Invalid Player ID or Zone ID. User ID must be 6 to 15 digits." };
    }
    if (!/^\d{4,5}$/.test(zoneId) || /^0+$/.test(zoneId)) {
      return { ok: false, status: 400, error: "Invalid Player ID or Zone ID. Zone ID must be 4 to 5 digits." };
    }
  } else if (gameType === "genshin_impact") {
    if (!/^\d{9,10}$/.test(userId) || /^0+$/.test(userId)) {
      return { ok: false, status: 400, error: "Genshin UID must be 9 to 10 digits." };
    }
    if (!server || !GENSHIN_SERVERS.has(server)) {
      return { ok: false, status: 400, error: "Please select your Genshin Impact server (Europe, America, Asia, or TW, HK, MO)." };
    }
  } else if (gameType === "blood_strike") {
    if (!/^\d{6,15}$/.test(userId) || /^0+$/.test(userId)) {
      return { ok: false, status: 400, error: "User ID must be 6 to 15 digits." };
    }
  } else if (extraFieldKey === "server") {
    if (!/^\d{6,15}$/.test(digitsOnly) || /^0+$/.test(digitsOnly)) {
      return { ok: false, status: 400, error: "Player UID must be 6 to 15 digits." };
    }
    if (!server) {
      return { ok: false, status: 400, error: "Please select your game server." };
    }
  } else if (extraFieldKey === "server_id" || extraFieldKey === "zone_id") {
    if (!/^\d{6,15}$/.test(digitsOnly) || /^0+$/.test(digitsOnly)) {
      return { ok: false, status: 400, error: "Invalid Player ID or Zone ID." };
    }
    if (!zoneId) {
      return { ok: false, status: 400, error: "Please enter both your User ID and Zone ID." };
    }
  } else {
    const isGameUid =
      product.category === "Game Currencies" ||
      /uid|player\s*id|character\s*id|user\s*id/i.test(product.inputLabel || "");
    if (isGameUid) {
      if (!/^\d{6,15}$/.test(digitsOnly)) {
        return { ok: false, status: 400, error: "Player ID must be 6 to 15 digits." };
      }
      if (/^0+$/.test(digitsOnly)) {
        return { ok: false, status: 404, error: "Player account not found. Check your Player ID." };
      }
    } else if (userId.length < 3) {
      return { ok: false, status: 400, error: "Account ID must be at least 3 characters." };
    }
  }

  const canonicalAccountId = buildCanonicalAccountId(gameType, userId, zoneId, server, extraFieldKey);

  // 1. Optional custom ACCOUNT_LOOKUP_URL integration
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
          gameType,
          inputType,
          accountId: canonicalAccountId,
          userId,
          zoneId: zoneId || undefined,
          server: server || undefined,
          region: region || undefined
        }),
        signal: controller.signal
      });
      clearTimeout(timer);

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          status: res.status === 404 ? 404 : 502,
          error:
            data.error ||
            (res.status === 404
              ? server
                ? "Player not found on selected server."
                : "Invalid Player ID or Zone ID."
              : "Verification service busy — please try again.")
        };
      }
      if (data.nickname) {
        return {
          ok: true,
          status: 200,
          account: {
            accountId: canonicalAccountId,
            userId,
            zoneId: zoneId || null,
            server: server || null,
            nickname: String(data.nickname),
            region: data.region ? String(data.region) : server || region || "Global",
            provider: data.provider ? String(data.provider) : product.name,
            source: "live",
            formatOnly: false
          }
        };
      }
    } catch {
      return {
        ok: false,
        status: 502,
        error: "Verification service busy — please try again."
      };
    }
  }

  // 2. Live FazerCards Player ID lookup (/topups/validate-id) for supported games
  const fazerApiKey = (process.env.FAZERCARDS_API_KEY || "").trim();
  const LIVE_VALIDATE_CATEGORY = {
    pubg_mobile: "pubg_mobile",
    free_fire: "free_fire",
    mobile_legends: "mobile_legends"
  };
  const validateCategory = LIVE_VALIDATE_CATEGORY[gameType] || null;

  if (fazerApiKey && validateCategory) {
    try {
      const fazerBase = String(
        process.env.FAZERCARDS_API_BASE || "https://reseller.fazercards.com/api/v2"
      ).replace(/\/+$/, "");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);

      let validateFields;
      if (validateCategory === "mobile_legends") {
        // Send both zone_id and server_id so FazerCards matches regardless of variant schema
        validateFields = {
          player_id: userId,
          zone_id: zoneId,
          ...(extraFieldKey && extraFieldKey !== "zone_id" ? { [extraFieldKey]: zoneId } : {})
        };
      } else if (validateCategory === "free_fire") {
        validateFields = {
          [product.fazercardsFieldKey || "player_id"]: userId,
          ...(region && region.toLowerCase() !== "global" ? { region } : {})
        };
      } else {
        validateFields = {
          [product.fazercardsFieldKey || "player_id"]: userId
        };
      }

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
            error:
              validateCategory === "mobile_legends"
                ? "Invalid Player ID or Zone ID. Check both numbers on your MLBB profile."
                : "Player not found. Double-check your in-game ID and try again."
          };
        }
        if (data.valid === true && data.player_name) {
          return {
            ok: true,
            status: 200,
            account: {
              accountId: canonicalAccountId,
              userId,
              zoneId: zoneId || null,
              server: server || null,
              nickname: String(data.player_name),
              region: data.region ? String(data.region) : region || "Global",
              provider: product.name,
              source: "fazercards",
              formatOnly: false
            }
          };
        }
        // Supplier confirmed valid without returning a nickname
        if (data.valid === true) {
          return {
            ok: true,
            status: 200,
            account: {
              accountId: canonicalAccountId,
              userId,
              zoneId: zoneId || null,
              server: server || null,
              nickname: null,
              region: data.region ? String(data.region) : region || "Global",
              provider: product.name,
              source: "fazercards",
              formatOnly: true,
              note: "ID format valid — double-check before buying"
            }
          };
        }
      }

      if (res.status === 404 || res.status === 422) {
        return {
          ok: false,
          status: 404,
          error:
            validateCategory === "mobile_legends"
              ? "Invalid Player ID or Zone ID."
              : "Player not found. Double-check your in-game ID and try again."
        };
      }

      if (res.status >= 500 || res.status === 429) {
        return {
          ok: false,
          status: 503,
          error: "Verification service busy — please try again."
        };
      }
    } catch {
      return {
        ok: false,
        status: 503,
        error: "Verification service busy — please try again."
      };
    }
  }

  // 3. Honest format-only validation for games without live nickname lookup
  // (Genshin Impact, Blood Strike, HSR, ZZZ, Wuthering Waves, or local dev when FAZERCARDS_API_KEY is unset).
  return {
    ok: true,
    status: 200,
    account: {
      accountId: canonicalAccountId,
      userId,
      zoneId: zoneId || null,
      server: server || null,
      nickname: null,
      region: server || region || "Global",
      provider: product.name,
      source: "format",
      formatOnly: true,
      note: "ID format valid — double-check before buying"
    }
  };
}
