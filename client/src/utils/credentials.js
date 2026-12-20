const EMAIL_RE = /^[^\s@:|;,]+@[^\s@:|;,]+\.[^\s@:|;,]{2,}$/i;

function cleanVal(val) {
  if (val === undefined || val === null) return "";
  return String(val).trim();
}

function isUrlOnly(str) {
  return /^https?:\/\/\S+$/i.test(cleanVal(str));
}

function tryParseJsonObject(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function buildResult(fields) {
  const email = cleanVal(fields.email);
  const password = cleanVal(fields.password);
  if (!email || !password) return null;

  const profile = cleanVal(fields.profile) || null;
  const pin = cleanVal(fields.pin) || null;
  const twoFactor = cleanVal(fields.twoFactor) || null;
  const note = cleanVal(fields.note) || null;
  const isEmailAddress = EMAIL_RE.test(email);
  const emailLabel = isEmailAddress ? "EMAIL" : "LOGIN";

  const copyLines = [
    `${isEmailAddress ? "Email" : "Login"}: ${email}`,
    `Password: ${password}`
  ];
  if (profile) copyLines.push(`Profile: ${profile}`);
  if (pin) copyLines.push(`PIN: ${pin}`);
  if (twoFactor) copyLines.push(`2FA: ${twoFactor}`);
  if (note) copyLines.push(`Note: ${note}`);

  return {
    isCredentials: true,
    emailLabel,
    email,
    password,
    profile,
    pin,
    twoFactor,
    note,
    copyAllText: copyLines.join("\n")
  };
}

function extractFromObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;

  const pick = (keys) => {
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim()) {
        return String(obj[k]).trim();
      }
    }
    return "";
  };

  const email = pick(["email", "e_mail", "mail", "login", "username", "user", "account"]);
  const password = pick(["password", "pass", "pwd", "pw", "passcode"]);
  if (!email || !password) return null;

  return buildResult({
    email,
    password,
    profile: pick(["profile", "profile_name", "profileName", "slot", "screen"]),
    pin: pick(["pin", "profile_pin", "profilePin", "lock_pin", "pinCode"]),
    twoFactor: pick([
      "twoFactor",
      "two_factor",
      "2fa",
      "otp",
      "totp",
      "auth_code",
      "authKey",
      "authenticator",
      "backup_code",
      "recovery"
    ]),
    note: pick(["note", "notes", "instructions", "info", "extra"])
  });
}

function applyLabeledSegment(segment, target, extraNotes) {
  const raw = cleanVal(segment).replace(/^[-•*]\s*/, "");
  if (!raw) return false;

  // Don't treat bare URLs as key:value labels
  if (/^https?:\/\//i.test(raw)) return false;

  // Match "Label: Value", "Label = Value", or "PIN 1234" / "Profile 2"
  const labeled = raw.match(
    /^(email(?:\s*address)?|e-mail|mail|login(?:\s*id)?|account(?:\s*email)?|username|user(?:\s*id)?|password|pass(?:word)?|pwd|pw|profile(?:\s*name)?|slot|screen|pin(?:\s*code)?|profile\s*pin|lock\s*pin|2fa(?:\s*(?:key|code|secret))?|otp|totp|auth(?:enticator)?(?:\s*key)?|backup\s*codes?|recovery(?:\s*code)?|notes?|instructions?|info|warning|valid\s*until|expir(?:es|y))\s*(?:[:=–—-]|\s+(?=[0-9A-Za-z]))\s*(.+)$/i
  );

  if (!labeled) return false;

  const key = labeled[1].toLowerCase().replace(/\s+/g, " ").trim();
  const value = cleanVal(labeled[2]);
  if (!value) return false;

  if (/^(email|e-mail|mail|login|account|username|user)/.test(key)) {
    if (!target.email) target.email = value;
    return true;
  }
  if (/^(password|pass|pwd|pw)$/.test(key)) {
    if (!target.password) target.password = value;
    return true;
  }
  if (/^(profile|slot|screen)/.test(key) && !/pin/.test(key)) {
    if (!target.profile) target.profile = value;
    return true;
  }
  if (/pin/.test(key)) {
    if (!target.pin) target.pin = value;
    return true;
  }
  if (/^(2fa|otp|totp|auth|backup|recovery)/.test(key)) {
    if (!target.twoFactor) target.twoFactor = value;
    return true;
  }
  if (/^(notes?|instructions?|info|warning|valid|expir)/.test(key)) {
    extraNotes.push(raw);
    return true;
  }
  return false;
}

function parseTextPayload(rawText) {
  const text = cleanVal(rawText);
  if (!text) return null;

  // Check if the text is a JSON object string
  const jsonObj = tryParseJsonObject(text);
  if (jsonObj) {
    const fromJson = extractFromObject(jsonObj);
    if (fromJson) return fromJson;
  }

  const target = {
    email: "",
    password: "",
    profile: "",
    pin: "",
    twoFactor: ""
  };
  const extraNotes = [];
  const unmatchedSegments = [];

  // Split by newlines first, and also split inline multi-label segments like "Email: a@b.com Password: xyz PIN: 1234"
  const rawLines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const lines = [];
  for (const rawLine of rawLines) {
    if (!rawLine.includes("|") && !rawLine.includes(";")) {
      const splitInline = rawLine
        .split(
          /\s+(?=(?:email(?:\s*address)?|e-mail|mail|login(?:\s*id)?|account(?:\s*email)?|username|password|pass|pwd|pw|profile(?:\s*name)?|slot|pin(?:\s*code)?|profile\s*pin|2fa(?:\s*(?:key|code))?|otp|totp|notes?)\s*[:=])/i
        )
        .map((s) => s.trim())
        .filter(Boolean);
      if (splitInline.length > 1) {
        lines.push(...splitInline);
        continue;
      }
    }
    lines.push(rawLine);
  }

  for (const line of lines) {
    // Handle pipe-delimited lines: "user@example.com | Pass1234 | PIN 1234"
    // or "Email: user@example.com | Password: Pass1234 | Profile: Slot 1"
    if (line.includes("|")) {
      const parts = line
        .split("|")
        .map((p) => p.trim())
        .filter(Boolean);

      // Check if first two pipe parts are unlabeled "email | password"
      if (parts.length >= 2 && !target.email && !target.password && EMAIL_RE.test(parts[0])) {
        target.email = parts[0];
        // Second part might be labeled "Pass: xyz" or raw "xyz"
        if (!applyLabeledSegment(parts[1], target, extraNotes)) {
          target.password = parts[1];
        }
        for (let i = 2; i < parts.length; i++) {
          if (!applyLabeledSegment(parts[i], target, extraNotes)) {
            const p = parts[i];
            if (!target.pin && /^\d{4,6}$/.test(p)) {
              target.pin = p;
            } else if (!isUrlOnly(p)) {
              extraNotes.push(p);
            }
          }
        }
        continue;
      }

      for (const part of parts) {
        if (!applyLabeledSegment(part, target, extraNotes)) {
          unmatchedSegments.push(part);
        }
      }
      continue;
    }

    // Try labeled line first ("Email: ...", "Password: ...", "PIN: ...")
    if (applyLabeledSegment(line, target, extraNotes)) {
      continue;
    }

    // Try bare colon-delimited credential line: "user@example.com:Pass1234" or "user@example.com:Pass1234:Profile:1234"
    if (!target.email && !target.password && !/^https?:\/\//i.test(line) && line.includes(":")) {
      const colonParts = line.split(":").map((p) => p.trim());
      if (colonParts.length >= 2 && EMAIL_RE.test(colonParts[0]) && colonParts[1]) {
        target.email = colonParts[0];
        // If there are only 2 parts, keep everything after the first colon as password (in case password has no colons)
        if (colonParts.length === 2) {
          target.password = colonParts[1];
        } else {
          target.password = colonParts[1];
          for (let i = 2; i < colonParts.length; i++) {
            const seg = colonParts[i];
            if (!seg) continue;
            // Handle paired label:value like "user@mail.com:Pass123:PIN:4321"
            if (
              i + 1 < colonParts.length &&
              /^(profile|slot|screen|pin|profile\s*pin|2fa|otp|note|notes)$/i.test(seg) &&
              applyLabeledSegment(`${seg}: ${colonParts[i + 1]}`, target, extraNotes)
            ) {
              i++;
              continue;
            }
            if (!applyLabeledSegment(seg, target, extraNotes)) {
              if (!target.pin && /^\d{4,6}$/.test(seg)) {
                target.pin = seg;
              } else if (!target.profile) {
                target.profile = seg;
              } else if (!isUrlOnly(seg)) {
                extraNotes.push(seg);
              }
            }
          }
        }
        continue;
      }
    }

    // Try semicolon-delimited labeled segments: "Email: a@b.com; Password: xyz"
    if (line.includes(";")) {
      const semiParts = line
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean);
      let anyMatched = false;
      for (const sp of semiParts) {
        if (applyLabeledSegment(sp, target, extraNotes)) {
          anyMatched = true;
        } else if (!isUrlOnly(sp)) {
          unmatchedSegments.push(sp);
        }
      }
      if (anyMatched) continue;
    }

    if (!isUrlOnly(line)) {
      unmatchedSegments.push(line);
    }
  }

  // Fallback for unmatched colon pair inside pipe/semicolon segments
  if (!target.email && !target.password) {
    for (const seg of unmatchedSegments) {
      if (!/^https?:\/\//i.test(seg) && seg.includes(":")) {
        const idx = seg.indexOf(":");
        const left = seg.slice(0, idx).trim();
        const right = seg.slice(idx + 1).trim();
        if (EMAIL_RE.test(left) && right && !/\s/.test(right)) {
          target.email = left;
          target.password = right;
          break;
        }
      }
    }
  }

  if (!target.email || !target.password) return null;

  // Attach any remaining meaningful non-empty note lines (skipping duplicates of email/password)
  const cleanNotes = [
    ...extraNotes,
    ...unmatchedSegments.filter(
      (s) =>
        s &&
        s !== target.email &&
        s !== target.password &&
        !s.includes(`${target.email}:${target.password}`)
    )
  ];

  return buildResult({
    ...target,
    note: cleanNotes.length ? cleanNotes.join(" · ") : null
  });
}

/**
 * Inspect a delivered BirrDrop order payload (structured fields or raw text)
 * and detect account credentials (email/login + password + optional profile/PIN/2FA/note).
 * Returns null for standard single codes, CDKs, vouchers, and direct UID top-ups.
 */
export function parseDeliveredCredentials(order) {
  if (!order) return null;

  // Support passing a raw string directly in tests or helpers
  if (typeof order === "string") {
    return parseTextPayload(order);
  }

  if (typeof order !== "object") return null;

  // 1. Check structured credential objects first
  const structuredCandidates = [
    order.credentials,
    order.deliveryData,
    order.cheaptools?.credentials,
    Array.isArray(order.cheaptools?.deliveries) ? order.cheaptools.deliveries[0] : null
  ];
  for (const candidate of structuredCandidates) {
    if (!candidate) continue;
    if (typeof candidate === "object") {
      const parsed = extractFromObject(candidate);
      if (parsed) return parsed;
    } else if (typeof candidate === "string") {
      const parsed = parseTextPayload(candidate);
      if (parsed) return parsed;
    }
  }

  // 2. Inspect delivered code / payload strings
  const textCandidates = [
    order.voucherCode,
    order.cheaptools?.deliveredCode,
    order.code,
    order.sdkCode,
    order.instructions
  ];
  for (const text of textCandidates) {
    if (typeof text !== "string" || !text.trim()) continue;
    const parsed = parseTextPayload(text);
    if (parsed) return parsed;
  }

  return null;
}
