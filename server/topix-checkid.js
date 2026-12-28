// Topix player-ID verification helper (POST https://api.topix.one/checkid).
// Maps BirrDrop / Bulk Epin game keys and titles to Topix game codes and returns
// normalized { ok, nickname, region } with graceful non-blocking fallback on
// unmapped games or timeouts.

const TOPIX_CHECKID_URL = "https://api.topix.one/checkid";
const TOPIX_ORIGIN = "https://birrdrop.com";

const EXACT_GAME_MAP = {
  pubg: "pubgm",
  pubgm: "pubgm",
  pubg_mobile: "pubgm",
  pubg_mobile_auto: "pubgm",
  pubg_mobile_global: "pubgm",
  free_fire: "freefire_me",
  free_fire_auto: "freefire_me",
  free_fire_mena: "freefire_me",
  freefire: "freefire_me",
  freefire_me: "freefire_me",
  blood_strike: "bloodstrikeme",
  blood_strike_mena: "bloodstrikeme",
  bloodstrike: "bloodstrikeme",
  bloodstrikeme: "bloodstrikeme",
  mobile_legends: "mlbb",
  mobile_legends_auto: "mlbb",
  mlbb: "mlbb",
  roblox: "robux_viaid",
  robux: "robux_viaid",
  robux_viaid: "robux_viaid",
  honor_of_kings: "hok",
  hok: "hok",
  genshin_impact: "genshin",
  genshin: "genshin",
  honkai_star_rail: "hsr",
  hsr: "hsr",
  call_of_duty_mobile: "codm",
  codm: "codm",
  valorant: "valorant",
  arena_breakout: "arenabreakout",
  delta_force: "deltaforce",
  fc_mobile: "fcmobile",
  efootball: "efootball",
  "8_ball_pool": "8ballpool",
  brawl_stars: "brawlstars",
  clash_of_clans: "coc",
  clash_royale: "clashroyale",
  whiteout_survival: "whiteoutsurvival",
  last_war: "lastwar",
  wuthering_waves: "wuwa",
  zenless_zone_zero: "zzz"
};

const PATTERN_GAME_MAP = [
  { re: /pubg/i, code: "pubgm" },
  { re: /free\s*fire/i, code: "freefire_me" },
  { re: /blood\s*strike/i, code: "bloodstrikeme" },
  { re: /mobile\s*legends|\bmlbb\b/i, code: "mlbb" },
  { re: /roblox|robux/i, code: "robux_viaid" },
  { re: /honor\s*of\s*kings|\bhok\b/i, code: "hok" },
  { re: /genshin/i, code: "genshin" },
  { re: /honkai.*star\s*rail|\bhsr\b/i, code: "hsr" },
  { re: /call\s*of\s*duty|\bcodm\b/i, code: "codm" },
  { re: /valorant/i, code: "valorant" },
  { re: /arena\s*breakout/i, code: "arenabreakout" },
  { re: /delta\s*force/i, code: "deltaforce" },
  { re: /fc\s*mobile|fifa\s*mobile/i, code: "fcmobile" },
  { re: /efootball/i, code: "efootball" },
  { re: /8\s*ball\s*pool/i, code: "8ballpool" },
  { re: /brawl\s*stars/i, code: "brawlstars" },
  { re: /clash\s*of\s*clans/i, code: "coc" },
  { re: /clash\s*royale/i, code: "clashroyale" },
  { re: /whiteout\s*survival/i, code: "whiteoutsurvival" },
  { re: /last\s*war/i, code: "lastwar" },
  { re: /wuthering\s*waves/i, code: "wuwa" },
  { re: /zenless\s*zone\s*zero/i, code: "zzz" }
];

export function resolveTopixGameCode(product) {
  if (!product || typeof product !== "object") return null;
  const candidates = [
    product.topixGameCode,
    product.bulkepinProductKey,
    product.bulkepinCategoryId,
    product.fazercardsCategoryId,
    product.id,
    product.name
  ];

  for (const raw of candidates) {
    const clean = String(raw || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (clean && EXACT_GAME_MAP[clean]) {
      return EXACT_GAME_MAP[clean];
    }
  }

  const combined = candidates.filter(Boolean).join(" ");
  for (const entry of PATTERN_GAME_MAP) {
    if (entry.re.test(combined)) {
      return entry.code;
    }
  }
  return null;
}

// Games whose Topix /checkid slug is live-confirmed active and authoritative for 404s.
// Other games (including Free Fire MENA, MLBB, Blood Strike, Delta Force, Arena Breakout)
// will still show verified nicknames on HTTP 200, but fall back gracefully on 404 so we
// never falsely reject a valid buyer UID.
export const TOPIX_AUTHORITATIVE_GAMES = new Set([
  "pubgm",
  "genshin"
]);

const GENSHIN_SERVER_MAP = {
  europe: "os_euro",
  eu: "os_euro",
  os_euro: "os_euro",
  america: "os_usa",
  us: "os_usa",
  usa: "os_usa",
  na: "os_usa",
  os_usa: "os_usa",
  asia: "os_asia",
  os_asia: "os_asia",
  tw_hk_mo: "os_cht",
  "tw, hk, mo": "os_cht",
  "tw hk mo": "os_cht",
  sar: "os_cht",
  cht: "os_cht",
  os_cht: "os_cht"
};

export function normalizeTopixServerId(game, serverid = "") {
  const cleanGame = String(game || "").trim().toLowerCase();
  const raw = String(serverid || "").trim();

  if (cleanGame === "genshin") {
    if (!raw) return "";
    const key = raw.toLowerCase().replace(/\s+/g, " ");
    return GENSHIN_SERVER_MAP[key] || raw;
  }

  if (cleanGame === "bloodstrikeme" || cleanGame === "bloodstrike") {
    return raw || "-1";
  }

  return raw;
}

export async function checkTopixPlayerId({
  game,
  userid,
  serverid = "",
  timeoutMs = 5000
} = {}) {
  const cleanGame = String(game || "").trim();
  const cleanUserId = String(userid || "").trim();
  const cleanServerId = normalizeTopixServerId(cleanGame, serverid);

  if (!cleanGame || !cleanUserId) {
    return { ok: false, fallback: true, nickname: null, region: null, error: "Game or user ID missing." };
  }

  const runOnce = async (targetGame, targetServerId) => {
    const apiKey = String(process.env.TOPIX_API_KEY || "").trim();
    const payload = {
      game: targetGame,
      userid: cleanUserId,
      ...(targetServerId ? { serverid: targetServerId } : {}),
      ...(apiKey ? { api_key: apiKey } : {})
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(TOPIX_CHECKID_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: TOPIX_ORIGIN
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      const rawText = await res.text().catch(() => "");
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }

      const codeStr = String(data?.code ?? "").trim();
      const message = String(data?.message || data?.error || "").trim();
      const nicknameRaw =
        data?.username ||
        data?.nickname ||
        data?.data?.username ||
        data?.data?.nickname ||
        data?.player_name ||
        "";
      const nickname =
        typeof nicknameRaw === "string" && nicknameRaw.trim()
          ? nicknameRaw.trim().slice(0, 64)
          : null;
      const regionRaw = data?.region || data?.server || data?.data?.region || null;
      const region =
        typeof regionRaw === "string" && regionRaw.trim() ? regionRaw.trim() : null;

      if (res.ok && (codeStr === "200" || Boolean(nickname))) {
        if (nickname) {
          return { ok: true, nickname, region, game: targetGame };
        }
        return { ok: false, fallback: true, nickname: null, region, error: message || "No nickname returned." };
      }

      if (
        res.status === 404 ||
        codeStr === "404" ||
        /not\s+found|invalid\s+(?:user|player|account|zone|server)\s*id/i.test(message)
      ) {
        return {
          ok: false,
          notFound: true,
          authoritative: TOPIX_AUTHORITATIVE_GAMES.has(targetGame),
          nickname: null,
          region: null,
          error: message || "Player not found. Double-check your in-game ID and try again."
        };
      }

      return {
        ok: false,
        fallback: true,
        nickname: null,
        region: null,
        error: message || `Topix checkid returned HTTP ${res.status}`
      };
    } catch (err) {
      const isAbort = err?.name === "AbortError";
      return {
        ok: false,
        fallback: true,
        nickname: null,
        region: null,
        error: isAbort ? "Topix checkid timed out" : err?.message || "Topix checkid network error"
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await runOnce(cleanGame, cleanServerId);
  if (first.ok) return first;

  // Secondary slug fallback for Free Fire (freefire_me -> freefire) and Blood Strike (bloodstrikeme -> bloodstrike)
  if (first.notFound && cleanGame === "freefire_me") {
    const second = await runOnce("freefire", cleanServerId);
    if (second.ok) return second;
  } else if (first.notFound && cleanGame === "bloodstrikeme") {
    const second = await runOnce("bloodstrike", cleanServerId);
    if (second.ok) return second;
  }

  return first;
}
