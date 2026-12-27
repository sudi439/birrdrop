// Per-game Player ID / UID input configuration, sanitization, auto-server detection,
// and validation rules for BirrDrop Game Top-Ups.

export const GENSHIN_SERVERS = ["Europe", "America", "Asia", "TW, HK, MO"];

export function sanitizeZoneId(raw = "") {
  return String(raw || "")
    .replace(/[()\s]/g, "")
    .trim();
}

export function detectGenshinServer(rawUid = "") {
  const uid = String(rawUid || "").trim();
  if (!uid) return null;
  if (uid.startsWith("18") || uid.startsWith("8")) return "Asia";
  if (uid.startsWith("6")) return "America";
  if (uid.startsWith("7")) return "Europe";
  if (uid.startsWith("9")) return "TW, HK, MO";
  return null;
}

export function getGameUidConfig(product = {}) {
  const inputType = product?.inputType || (product?.requiresId ? "uid" : "none");
  if (inputType === "email") {
    return {
      gameKey: "email",
      mode: "email",
      shortLabel: "Email",
      primaryLabel: product?.inputLabel || "Account Email",
      primaryPlaceholder: product?.inputPlaceholder || "you@example.com",
      numericOnly: false,
      helperText: "Enter the email address linked to your account."
    };
  }

  const hint = `${product?.id || ""} ${product?.name || ""} ${product?.fazercardsCategoryId || ""}`.toLowerCase();
  const extraKey = String(product?.fazercardsExtraFieldKey || "").toLowerCase();

  if (/\bpubg\b/.test(hint)) {
    return {
      gameKey: "pubg_mobile",
      mode: "single",
      supportsLiveLookup: true,
      shortLabel: "Character ID",
      primaryLabel: "Character ID",
      primaryPlaceholder: "e.g. 5123456789",
      numericOnly: true,
      minDigits: 8,
      maxDigits: 12,
      helperText: "Find your Character ID in PUBG Mobile under your top-left avatar."
    };
  }

  if (/\bfree\s*fire\b|ff-diamonds/.test(hint)) {
    return {
      gameKey: "free_fire",
      mode: "single",
      supportsLiveLookup: true,
      shortLabel: "Player UID",
      primaryLabel: "Player UID",
      primaryPlaceholder: "e.g. 2481920341",
      numericOnly: true,
      minDigits: 8,
      maxDigits: 12,
      helperText: "Find your Player UID in Free Fire under your top-left Profile banner."
    };
  }

  if (/\bmobile\s*legends\b|\bmlbb\b/.test(hint)) {
    return {
      gameKey: "mobile_legends",
      mode: "uid_zone",
      supportsLiveLookup: true,
      shortLabel: "Player ID",
      primaryLabel: "User ID",
      primaryPlaceholder: "e.g. 123456789",
      zoneLabel: "Zone ID",
      zonePlaceholder: "1234",
      numericOnly: true,
      minDigits: 6,
      maxDigits: 15,
      zoneMinDigits: 4,
      zoneMaxDigits: 5,
      helperText: "Enter your User ID and the 4–5 digit Zone ID shown in parentheses on your profile."
    };
  }

  if (/\bgenshin\b/.test(hint)) {
    return {
      gameKey: "genshin_impact",
      mode: "uid_server",
      shortLabel: "UID",
      primaryLabel: "UID",
      primaryPlaceholder: "e.g. 701234567",
      serverLabel: "Server",
      servers: GENSHIN_SERVERS,
      autoDetectServer: detectGenshinServer,
      numericOnly: true,
      minDigits: 9,
      maxDigits: 10,
      helperText: "Enter your 9–10 digit UID and choose your Genshin Impact server."
    };
  }

  if (/\bblood\s*strike\b/.test(hint)) {
    return {
      gameKey: "blood_strike",
      mode: "single",
      supportsLiveLookup: true,
      allowFormatFallback: true,
      shortLabel: "User ID",
      primaryLabel: "User ID",
      primaryPlaceholder: "e.g. 1234567890",
      numericOnly: true,
      minDigits: 6,
      maxDigits: 15,
      helperText: "Find your User ID in Blood Strike under your in-game Profile."
    };
  }

  if (extraKey === "server") {
    return {
      gameKey: "uid_server_generic",
      mode: "uid_server",
      shortLabel: "UID",
      primaryLabel: "UID",
      primaryPlaceholder: "e.g. 701234567",
      serverLabel: "Server",
      servers: GENSHIN_SERVERS,
      autoDetectServer: null,
      numericOnly: true,
      minDigits: 6,
      maxDigits: 15,
      helperText: "Enter your in-game UID and select your server region."
    };
  }

  if (extraKey === "server_id" || extraKey === "zone_id") {
    return {
      gameKey: "uid_zone_generic",
      mode: "uid_zone",
      shortLabel: "Player ID",
      primaryLabel: "User ID",
      primaryPlaceholder: "e.g. 123456789",
      zoneLabel: "Zone ID",
      zonePlaceholder: "1234",
      numericOnly: true,
      minDigits: 6,
      maxDigits: 15,
      zoneMinDigits: 3,
      zoneMaxDigits: 6,
      helperText: "Enter your User ID and Zone/Server ID from your in-game profile."
    };
  }

  return {
    gameKey: "generic",
    mode: "single",
    shortLabel: "Player ID",
    primaryLabel: product?.inputLabel || "Player ID (UID)",
    primaryPlaceholder: product?.inputPlaceholder || "e.g. 5123456789",
    numericOnly:
      product?.category === "Game Currencies" ||
      /uid|player\s*id|character\s*id/i.test(product?.inputLabel || ""),
    minDigits: 6,
    maxDigits: 15,
    helperText: "Enter your in-game Player ID carefully before verifying."
  };
}

export function buildUidCompositeKey(config, userId, zoneId, server) {
  const uid = String(userId || "").trim();
  const zone = sanitizeZoneId(zoneId);
  const srv = String(server || "").trim();
  if (config.mode === "uid_zone") return `${uid}|z:${zone}`;
  if (config.mode === "uid_server") return `${uid}|s:${srv}`;
  return uid;
}

export function buildCanonicalTargetAccount(config, userId, zoneId, server) {
  const uid = String(userId || "").trim();
  const zone = sanitizeZoneId(zoneId);
  const srv = String(server || "").trim();
  if (config.mode === "uid_zone") return zone ? `${uid} (${zone})` : uid;
  if (config.mode === "uid_server") return srv ? `${uid} (${srv})` : uid;
  return uid;
}

export function validateUidInputs(config, userId, zoneId, server) {
  const uid = String(userId || "").trim();
  const zone = sanitizeZoneId(zoneId);
  const srv = String(server || "").trim();

  if (config.mode === "email") {
    if (!uid) return { ok: false, error: `Please enter your ${config.primaryLabel}.` };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(uid)) {
      return { ok: false, error: "Enter a valid email address (e.g. you@example.com)." };
    }
    return { ok: true, uid, zone: "", server: "" };
  }

  if (!uid) {
    return { ok: false, error: `Please enter your ${config.primaryLabel}.` };
  }

  let normalizedUid = uid;
  if (config.numericOnly) {
    const cleanDigits = uid.replace(/[\s-]+/g, "");
    const min = config.minDigits || 6;
    const max = config.maxDigits || 15;
    if (!new RegExp(`^\\d{${min},${max}}$`).test(cleanDigits) || /^0+$/.test(cleanDigits)) {
      return {
        ok: false,
        error:
          config.mode === "uid_zone"
            ? `Invalid Player ID or Zone ID. ${config.primaryLabel} must be ${min}–${max} digits.`
            : `${config.primaryLabel} must be ${min} to ${max} digits.`
      };
    }
    normalizedUid = cleanDigits;
  } else if (uid.length < 3) {
    return { ok: false, error: `${config.primaryLabel} must be at least 3 characters.` };
  }

  if (config.mode === "uid_zone") {
    const zMin = config.zoneMinDigits || 4;
    const zMax = config.zoneMaxDigits || 5;
    if (!new RegExp(`^\\d{${zMin},${zMax}}$`).test(zone) || /^0+$/.test(zone)) {
      return {
        ok: false,
        error: `Invalid Player ID or Zone ID. Zone ID must be ${zMin}–${zMax} digits.`
      };
    }
  }

  if (config.mode === "uid_server" && !srv) {
    return { ok: false, error: "Please select your game server." };
  }

  return { ok: true, uid: normalizedUid, zone, server: srv };
}
