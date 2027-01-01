// Player ID / UID verification service for BirrDrop Game Top-Ups.
// Supports per-game validation rules, live FazerCards /topups/validate-id lookup
// (PUBG Mobile, Free Fire, Mobile Legends), optional ACCOUNT_LOOKUP_URL, and
// honest format-only fallback for games whose supplier does not expose live lookup
// (e.g. Genshin Impact, Blood Strike) — never fabricating fake nicknames.

import { checkTopixPlayerId, resolveTopixGameCode } from "./topix-checkid.js";

const GENSHIN_SERVERS = new Set([
  "Europe", "America", "Asia", "TW, HK, MO",
  "europe", "america", "asia", "tw_hk_mo",
  "os_euro", "os_usa", "os_asia", "os_cht"
]);

function extractExternalNickname(payload) {
  if (!payload || typeof payload !== "object") return null;
  const candidates = [
    payload.username,
    payload.nickname,
    payload.player_name,
    payload.playerName,
    payload.ign,
    payload.name,
    payload.data?.username,
    payload.data?.nickname,
    payload.data?.player_name,
    payload.data?.playerName,
    payload.data?.ign,
    payload.data?.name,
    payload.result?.username,
    payload.result?.nickname,
    payload.result?.player_name,
    payload.result?.ign,
    payload.account?.username,
    payload.account?.nickname
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim().length > 0 && val.trim().length <= 64) {
      return val.trim();
    }
  }
  return null;
}

/**
 * External Blood Strike nickname lookup helper.
 * Queries BLOOD_STRIKE_LOOKUP_URL (supports `{playerId}` / `{region}` placeholders or appends `?userId=...`)
 * with a short timeout (~4.5s). Falls back gracefully to `{ ok: true, username: null, verified: false }`
 * whenever the endpoint is unconfigured, unreachable, or times out so checkout is never blocked.
 */
export async function lookupBloodStrikePlayer(playerId, { region = null, timeoutMs = 4500 } = {}) {
  const cleanId = String(playerId || "").replace(/[\s-]+/g, "").trim();
  const rawUrl = String(process.env.BLOOD_STRIKE_LOOKUP_URL || "").trim();
  if (!cleanId || !rawUrl) {
    return { ok: true, username: null, verified: false };
  }

  let targetUrl = rawUrl;
  if (/\{(?:playerId|userId|uid|id)\}/i.test(targetUrl)) {
    targetUrl = targetUrl.replace(/\{(?:playerId|userId|uid|id)\}/gi, encodeURIComponent(cleanId));
  } else {
    const sep = targetUrl.includes("?") ? "&" : "?";
    targetUrl = `${targetUrl}${sep}userId=${encodeURIComponent(cleanId)}`;
  }
  if (/\{region\}/i.test(targetUrl)) {
    targetUrl = targetUrl.replace(/\{region\}/gi, encodeURIComponent(String(region || "Global")));
  }

  const headers = { Accept: "application/json" };
  const apiKey = String(process.env.BLOOD_STRIKE_LOOKUP_KEY || "").trim();
  if (apiKey) {
    try {
      const host = new URL(targetUrl).hostname;
      if (host.endsWith("rapidapi.com")) {
        headers["X-RapidAPI-Key"] = apiKey;
        headers["X-RapidAPI-Host"] = String(process.env.BLOOD_STRIKE_LOOKUP_HOST || host).trim();
      } else {
        headers["X-API-Key"] = apiKey;
        headers.Authorization = `Bearer ${apiKey}`;
      }
    } catch {
      headers["X-API-Key"] = apiKey;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      headers,
      signal: controller.signal
    });
    const rawText = await res.text().catch(() => "");
    console.log(
      `[bloodstrike-lookup] status=${res.status} body=${rawText.slice(0, 300)}`
    );
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = {};
    }

    if (res.status === 404 || data?.valid === false || data?.found === false) {
      return {
        ok: false,
        notFound: true,
        username: null,
        verified: false,
        error: "Blood Strike player not found. Double-check your User ID and try again."
      };
    }

    if (res.ok) {
      const username = extractExternalNickname(data);
      if (username) {
        return {
          ok: true,
          username,
          verified: true,
          region: data?.region || data?.data?.region || region || "Global"
        };
      }
    }

    // Unreachable/unexpected response — graceful format-only fallback
    return { ok: true, username: null, verified: false };
  } catch (err) {
    console.warn(
      `[bloodstrike-lookup] fallback_format_only error=${err?.message || "timeout"}`
    );
    return { ok: true, username: null, verified: false };
  } finally {
    clearTimeout(timer);
  }
}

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
    const cleanBsUid = userId.replace(/[\s-]+/g, "");
    if (!/^\d{6,15}$/.test(cleanBsUid) || /^0+$/.test(cleanBsUid)) {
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
      product.category === "Game Top-Ups" ||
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

  // 0. Topix live player-ID nickname verification (primary for Bulk Epin top-ups & mapped games)
  const isBulkEpinProduct = Boolean(
    String(product.supplier || "").toLowerCase() === "bulkepin" ||
      product.fulfillmentType === "auto_bulkepin" ||
      String(product.bulkepinProductKey || product.bulkepinCategoryId || "").trim()
  );
  const topixGame = resolveTopixGameCode(product);
  if (topixGame && (isBulkEpinProduct || process.env.FAZERCARDS_ENABLED === "false" || gameType !== "generic")) {
    const cleanUidForTopix = userId.replace(/[\s-]+/g, "");
    const topixServer = zoneId || server || "";
    const topixRes = await checkTopixPlayerId({
      game: topixGame,
      userid: cleanUidForTopix,
      serverid: topixServer,
      timeoutMs: 5000
    });
    if (topixRes.ok && topixRes.nickname) {
      return {
        ok: true,
        status: 200,
        account: {
          accountId: canonicalAccountId,
          userId: cleanUidForTopix,
          zoneId: zoneId || null,
          server: server || null,
          nickname: topixRes.nickname,
          region: topixRes.region || server || region || "Global",
          provider: product.name,
          source: "topix",
          verified: true,
          formatOnly: false
        }
      };
    }
    if (topixRes.notFound && topixRes.authoritative && gameType !== "blood_strike") {
      return {
        ok: false,
        status: 404,
        error: topixRes.error || "Player not found. Double-check your in-game ID and try again."
      };
    }
    // On timeout, transient error, non-authoritative Topix slug, or Blood Strike (which has its own
    // BLOOD_STRIKE_LOOKUP_URL secondary lookup below), fall through cleanly!
  }

  // For Blood Strike (including Bulk Epin Blood Strike), try dedicated BLOOD_STRIKE_LOOKUP_URL before format fallback
  if (isBulkEpinProduct && gameType === "blood_strike") {
    const cleanBsId = userId.replace(/[\s-]+/g, "");
    const bsRes = await lookupBloodStrikePlayer(cleanBsId, { region });
    if (!bsRes.ok && bsRes.notFound) {
      return {
        ok: false,
        status: 404,
        error: bsRes.error || "Blood Strike player not found. Double-check your User ID."
      };
    }
    if (bsRes.verified && bsRes.username) {
      return {
        ok: true,
        status: 200,
        account: {
          accountId: cleanBsId,
          userId: cleanBsId,
          zoneId: null,
          server: null,
          nickname: bsRes.username,
          region: bsRes.region || region || "Global",
          provider: product.name,
          source: "bloodstrike_external",
          verified: true,
          formatOnly: false
        }
      };
    }
  }

  if (isBulkEpinProduct) {
    // Non-blocking fallback for unmapped Bulk Epin games or Topix timeout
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
        verified: false,
        formatOnly: true,
        note: "ID format valid — double-check before buying"
      }
    };
  }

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

  // 2. Live FazerCards Player ID lookup (/topups/validate-id) for supported games.
  // NEVER silently fall back to "ID format valid" when FazerCards returns an error or key is missing.
  const LIVE_VALIDATE_CATEGORY = {
    pubg_mobile: "pubg_mobile",
    free_fire: "free_fire",
    mobile_legends: "mobile_legends"
  };
  const validateCategory = LIVE_VALIDATE_CATEGORY[gameType] || null;

  if (validateCategory) {
    const fazerApiKey = (process.env.FAZERCARDS_API_KEY || "").trim();
    if (!fazerApiKey) {
      console.error(
        `[fazercards-lookup] category=${validateCategory} error="FAZERCARDS_API_KEY is not set"`
      );
      return {
        ok: false,
        status: 503,
        error: "Live player verification is unavailable (FazerCards API key not configured)."
      };
    }

    try {
      const fazerBase = String(
        process.env.FAZERCARDS_API_BASE || "https://reseller.fazercards.com/api/v2"
      ).replace(/\/+$/, "");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);

      const validateFields =
        validateCategory === "mobile_legends"
          ? { player_id: userId, zone_id: zoneId }
          : { [product.fazercardsFieldKey || "player_id"]: userId };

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

      const rawText = await res.text().catch(() => "");
      console.log(
        `[fazercards-lookup] category=${validateCategory} status=${res.status} body=${rawText.slice(0, 400)}`
      );
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }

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
              note: "ID verified — double-check before buying"
            }
          };
        }
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: 502,
          error:
            data?.error ||
            "Player verification failed — supplier API key is invalid, expired, or quota exceeded."
        };
      }

      if (res.status === 429) {
        return {
          ok: false,
          status: 503,
          error: "Verification rate limit reached — please wait a moment and try again."
        };
      }

      if (
        res.status === 400 &&
        /not\s+available\s+for\s+this\s+category/i.test(String(data?.error || rawText || ""))
      ) {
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

      if (res.status === 404 || res.status === 422) {
        return {
          ok: false,
          status: 404,
          error:
            data?.error ||
            (validateCategory === "mobile_legends"
              ? "Invalid Player ID or Zone ID."
              : "Player not found. Double-check your in-game ID and try again.")
        };
      }

      if (res.status >= 500) {
        return {
          ok: false,
          status: 503,
          error: data?.error || "Verification service busy — please try again."
        };
      }

      return {
        ok: false,
        status: 502,
        error: data?.error || `Player verification failed (HTTP ${res.status}). Please try again.`
      };
    } catch (err) {
      console.error(
        `[fazercards-lookup] category=${validateCategory} network_error=${err?.message || "unknown"}`
      );
      return {
        ok: false,
        status: 503,
        error: "Verification service busy — please try again."
      };
    }
  }

  // 2b. External Blood Strike live nickname lookup (with graceful format-only fallback)
  if (gameType === "blood_strike") {
    const cleanBsId = userId.replace(/[\s-]+/g, "");
    const bsRes = await lookupBloodStrikePlayer(cleanBsId, { region });
    if (!bsRes.ok && bsRes.notFound) {
      return {
        ok: false,
        status: 404,
        error: bsRes.error || "Blood Strike player not found. Double-check your User ID."
      };
    }
    if (bsRes.verified && bsRes.username) {
      return {
        ok: true,
        status: 200,
        account: {
          accountId: cleanBsId,
          userId: cleanBsId,
          zoneId: null,
          server: null,
          nickname: bsRes.username,
          region: bsRes.region || region || "Global",
          provider: product.name,
          source: "bloodstrike_external",
          verified: true,
          formatOnly: false
        }
      };
    }
    return {
      ok: true,
      status: 200,
      account: {
        accountId: cleanBsId,
        userId: cleanBsId,
        zoneId: null,
        server: null,
        nickname: null,
        region: region || "Global",
        provider: product.name,
        source: "format",
        verified: false,
        formatOnly: true,
        note: "ID format valid — double-check before buying"
      }
    };
  }

  // 3. Honest format-only validation ONLY for games where FazerCards genuinely does not offer
  // a live player-lookup endpoint (Genshin Impact, Blood Strike, HSR, ZZZ, Wuthering Waves, etc.).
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
