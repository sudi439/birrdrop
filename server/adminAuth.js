import crypto from "crypto";
import { parseCookies } from "./auth.js";
import {
  deleteAdminRedisValue,
  getAdminRedisValue,
  incrementRateLimitCounter,
  setAdminRedisValue,
  withRedisLock
} from "./db.js";

export const ADMIN_SESSION_COOKIE_NAME = "birrdrop_admin_session";
export const ADMIN_SESSION_TTL_SEC = 12 * 60 * 60; // 12 hours
const TOTP_PERIOD_SEC = 30;
const TOTP_DIGITS = 6;
const AUTH_IP_FAIL_LIMIT = 5;
const AUTH_GLOBAL_FAIL_LIMIT = 20;
const AUTH_FAIL_WINDOW_SEC = 15 * 60; // 15 minutes
const TOTP_LAST_STEP_KEY = "birrdrop:admin:totp:last_step";
const ADMIN_SESS_PREFIX = "birrdrop:admin:sess:";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * Decode an RFC 4648 Base32 secret (case-insensitive, ignores spaces & '=' padding).
 */
export function decodeBase32(input) {
  const cleaned = String(input || "")
    .toUpperCase()
    .replace(/[\s=-]+/g, "");
  if (!cleaned) return null;

  let bits = 0;
  let value = 0;
  const out = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out.length > 0 ? Buffer.from(out) : null;
}

/**
 * Generate a 6-digit RFC 6238 / RFC 4226 TOTP code for a given 30s time step (HMAC-SHA1).
 */
export function generateTotpCode(secretBuffer, step) {
  const counterBuf = Buffer.alloc(8);
  const bigStep = BigInt(step);
  counterBuf.writeBigUInt64BE(bigStep, 0);

  const hmac = crypto.createHmac("sha1", secretBuffer).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** TOTP_DIGITS;
  return String(binary % mod).padStart(TOTP_DIGITS, "0");
}

/**
 * Verify a 6-digit TOTP code across window [-1, 0, +1] using constant-time comparison
 * without short-circuiting across offsets.
 */
export function verifyTotpCode(secretBase32, rawCode, { nowMs = Date.now(), window = 1 } = {}) {
  const secretBuf = decodeBase32(secretBase32);
  if (!secretBuf) return { ok: false, step: null };

  const code = String(rawCode || "").replace(/\D+/g, "");
  if (code.length !== TOTP_DIGITS) return { ok: false, step: null };

  const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SEC);
  const givenBuf = Buffer.from(code, "utf8");

  let matchedStep = null;
  for (let offset = -window; offset <= window; offset++) {
    const candidateStep = currentStep + offset;
    if (candidateStep < 0) continue;
    const expected = generateTotpCode(secretBuf, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");
    const isMatch =
      givenBuf.length === expectedBuf.length && crypto.timingSafeEqual(givenBuf, expectedBuf);
    if (isMatch && matchedStep === null) {
      matchedStep = candidateStep;
    }
  }

  return matchedStep !== null ? { ok: true, step: matchedStep } : { ok: false, step: null };
}

export function getAdminTotpSecret() {
  return String(process.env.ADMIN_TOTP_SECRET || "").trim();
}

export function isAdminTotpConfigured() {
  const s = getAdminTotpSecret();
  return Boolean(s && decodeBase32(s));
}

function getAdminSessionSigningSecret(getAdminToken) {
  const explicit = String(process.env.ADMIN_SESSION_SECRET || "").trim();
  if (explicit) return explicit;
  const totp = getAdminTotpSecret();
  const tok = typeof getAdminToken === "function" ? String(getAdminToken() || "").trim() : "";
  if (!totp && !tok) return "";
  return crypto
    .createHash("sha256")
    .update(`birrdrop-admin-session:${totp}:${tok}`, "utf8")
    .digest("hex");
}

function isSecureCookieContext(req) {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    Boolean(process.env.VERCEL)
  ) {
    return true;
  }
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || Boolean(req?.secure);
}

export function setAdminSessionCookie(req, res, cookieValue) {
  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(String(cookieValue || ""))}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${ADMIN_SESSION_TTL_SEC}`
  ];
  if (isSecureCookieContext(req)) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function clearAdminSessionCookie(req, res) {
  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=0"
  ];
  if (isSecureCookieContext(req)) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

function signSessionPayload(payloadObj, secret) {
  const encoded = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url");
  return `${encoded}.${sig}`;
}

function verifySignedSessionCookieFormat(rawCookie, secret) {
  if (!rawCookie || !secret) return null;
  const dotIdx = rawCookie.indexOf(".");
  if (dotIdx <= 0 || dotIdx === rawCookie.length - 1) return null;
  const encoded = rawCookie.slice(0, dotIdx);
  const sig = rawCookie.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url");

  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || !parsed.jti || !parsed.exp) return null;
    if (Date.now() >= Number(parsed.exp) * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function createAdminSession(req, res, { method = "totp", getAdminToken }) {
  const secret = getAdminSessionSigningSecret(getAdminToken);
  if (!secret) {
    return { ok: false, status: 503, error: "Admin session signing is not configured." };
  }
  const jti = crypto.randomBytes(24).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + ADMIN_SESSION_TTL_SEC;
  const payload = { jti, method, iat: nowSec, exp };

  const stored = await setAdminRedisValue(
    `${ADMIN_SESS_PREFIX}${jti}`,
    JSON.stringify({ method, iat: nowSec, exp }),
    ADMIN_SESSION_TTL_SEC
  );
  if (!stored.ok) {
    return { ok: false, status: 503, error: "Session storage unavailable. Please retry." };
  }

  const signed = signSessionPayload(payload, secret);
  setAdminSessionCookie(req, res, signed);
  return { ok: true, jti, method };
}

export async function verifyAdminSessionCookie(req, { getAdminToken }) {
  const cookies = parseCookies(req?.headers?.cookie || "");
  const raw = String(cookies[ADMIN_SESSION_COOKIE_NAME] || "").trim();
  if (!raw) return { valid: false, method: null, jti: null };

  const secret = getAdminSessionSigningSecret(getAdminToken);
  const parsed = verifySignedSessionCookieFormat(raw, secret);
  if (!parsed) return { valid: false, method: null, jti: null };

  // Fail closed if Redis is unavailable or jti has been revoked
  const rec = await getAdminRedisValue(`${ADMIN_SESS_PREFIX}${parsed.jti}`);
  if (!rec.ok || !rec.value) {
    return { valid: false, method: null, jti: null };
  }
  return {
    valid: true,
    method: parsed.method === "token" ? "token" : "totp",
    jti: String(parsed.jti)
  };
}

export async function revokeAdminSessionCookie(req, res, { getAdminToken }) {
  const cookies = parseCookies(req?.headers?.cookie || "");
  const raw = String(cookies[ADMIN_SESSION_COOKIE_NAME] || "").trim();
  const secret = getAdminSessionSigningSecret(getAdminToken);
  const parsed = verifySignedSessionCookieFormat(raw, secret);
  if (parsed?.jti) {
    await deleteAdminRedisValue(`${ADMIN_SESS_PREFIX}${parsed.jti}`);
  }
  clearAdminSessionCookie(req, res);
}

function getOwnerAllowlists() {
  const emails = String(process.env.ADMIN_ALLOWED_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const tgIds = String(process.env.ADMIN_ALLOWED_TELEGRAM_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    enabled: emails.length > 0 || tgIds.length > 0,
    emails: new Set(emails),
    tgIds: new Set(tgIds)
  };
}

async function checkOptionalOwnerBinding(req, { resolveRequestTelegramUser, loadDb }) {
  const lists = getOwnerAllowlists();
  if (!lists.enabled) return { ok: true };

  if (typeof resolveRequestTelegramUser !== "function") {
    return { ok: false, status: 403, error: "Verified owner session is required for admin login." };
  }
  const auth = resolveRequestTelegramUser(req, null, null, { allowWebBootstrap: false });
  if (auth.error || !auth.user) {
    return {
      ok: false,
      status: 403,
      error: "Sign in with your authorized Google or Telegram account first, then enter your authenticator code."
    };
  }
  const db = await loadDb({ bypassCache: true });
  const userKey = String(auth.user.id);
  const user = (db.users || []).find(
    (u) => u && (String(u.telegramId) === userKey || String(u.telegram_id || "") === userKey)
  );
  const userEmail = String(user?.email || "").trim().toLowerCase();
  const userTgId = String(user?.telegram_id || user?.telegramId || userKey).trim();

  const emailAllowed = userEmail && lists.emails.has(userEmail);
  const tgAllowed = userTgId && lists.tgIds.has(userTgId);
  if (!emailAllowed && !tgAllowed) {
    return { ok: false, status: 403, error: "This account is not authorized for admin access." };
  }
  return { ok: true };
}

export function registerAdminAuthRoutes(
  app,
  {
    wrap,
    getClientIp,
    getAdminToken,
    isAdminBearerRequest,
    resolveRequestTelegramUser,
    loadDb
  }
) {
  const checkAuthLockout = async (ipKey) => {
    const [ipCheck, globalCheck] = await Promise.all([
      incrementRateLimitCounter(`birrdrop:rl:admin:auth:ip:${ipKey}`, AUTH_FAIL_WINDOW_SEC, {
        readOnly: true
      }),
      incrementRateLimitCounter("birrdrop:rl:admin:auth:global", AUTH_FAIL_WINDOW_SEC, {
        readOnly: true
      })
    ]);
    if (ipCheck.count >= AUTH_IP_FAIL_LIMIT || globalCheck.count >= AUTH_GLOBAL_FAIL_LIMIT) {
      return { locked: true, retryAfterSec: AUTH_FAIL_WINDOW_SEC };
    }
    return { locked: false, retryAfterSec: 0 };
  };

  const recordAuthFailure = async (ipKey) => {
    const [ipInc, globalInc] = await Promise.all([
      incrementRateLimitCounter(`birrdrop:rl:admin:auth:ip:${ipKey}`, AUTH_FAIL_WINDOW_SEC),
      incrementRateLimitCounter("birrdrop:rl:admin:auth:global", AUTH_FAIL_WINDOW_SEC)
    ]);
    return {
      lockedNow: ipInc.count >= AUTH_IP_FAIL_LIMIT || globalInc.count >= AUTH_GLOBAL_FAIL_LIMIT,
      retryAfterSec: AUTH_FAIL_WINDOW_SEC
    };
  };

  // GET /api/admin/auth/session -> current admin session status (never leaks secrets)
  app.get(
    "/api/admin/auth/session",
    wrap(async (req, res) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      const totpConfigured = isAdminTotpConfigured();

      if (req.__adminSession?.valid) {
        return res.json({
          authenticated: true,
          totpConfigured,
          method: req.__adminSession.method
        });
      }
      if (isAdminBearerRequest(req)) {
        return res.json({
          authenticated: true,
          totpConfigured,
          method: "token"
        });
      }
      return res.json({
        authenticated: false,
        totpConfigured,
        method: null
      });
    })
  );

  // POST /api/admin/auth/totp -> verify 6-digit RFC 6238 code with replay protection + lockout
  app.post(
    "/api/admin/auth/totp",
    wrap(async (req, res) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      if (!isAdminTotpConfigured()) {
        return res.status(503).json({
          ok: false,
          error: "Authenticator login is not configured yet."
        });
      }

      const ipKey = crypto.createHash("sha256").update(getClientIp(req)).digest("hex").slice(0, 24);
      const preLock = await checkAuthLockout(ipKey);
      if (preLock.locked) {
        res.set("Retry-After", String(preLock.retryAfterSec));
        return res.status(429).json({
          ok: false,
          retryAfterSec: preLock.retryAfterSec,
          error: "Too many failed sign-in attempts. Please wait 15 minutes and try again."
        });
      }

      const ownerCheck = await checkOptionalOwnerBinding(req, {
        resolveRequestTelegramUser,
        loadDb
      });
      if (!ownerCheck.ok) {
        return res.status(ownerCheck.status || 403).json({ ok: false, error: ownerCheck.error });
      }

      const rawCode = String(req.body?.code || "").replace(/\D+/g, "");
      if (rawCode.length !== TOTP_DIGITS) {
        const fail = await recordAuthFailure(ipKey);
        if (fail.lockedNow) {
          res.set("Retry-After", String(fail.retryAfterSec));
          return res.status(429).json({
            ok: false,
            retryAfterSec: fail.retryAfterSec,
            error: "Too many failed sign-in attempts. Please wait 15 minutes and try again."
          });
        }
        return res.status(401).json({ ok: false, error: "Enter a valid 6-digit authenticator code." });
      }

      const secret = getAdminTotpSecret();
      const verified = verifyTotpCode(secret, rawCode);
      if (!verified.ok) {
        const fail = await recordAuthFailure(ipKey);
        if (fail.lockedNow) {
          res.set("Retry-After", String(fail.retryAfterSec));
          return res.status(429).json({
            ok: false,
            retryAfterSec: fail.retryAfterSec,
            error: "Too many failed sign-in attempts. Please wait 15 minutes and try again."
          });
        }
        return res.status(401).json({ ok: false, error: "Invalid authenticator code. Please try again." });
      }

      // Replay protection inside short Redis lock: matchedStep must be strictly > lastUsedStep
      const replayRes = await withRedisLock("admin:totp", 5, async () => {
        const lastRes = await getAdminRedisValue(TOTP_LAST_STEP_KEY);
        if (!lastRes.ok) {
          return { status: 503, error: "Session storage unavailable. Please retry." };
        }
        const lastStep = lastRes.value !== null ? Number(lastRes.value) : -1;
        if (Number.isFinite(lastStep) && verified.step <= lastStep) {
          return {
            status: 401,
            replayed: true,
            error: "This code was already used. Wait for the next 30-second code and try again."
          };
        }
        const saved = await setAdminRedisValue(TOTP_LAST_STEP_KEY, String(verified.step), 120);
        if (!saved.ok) {
          return { status: 503, error: "Session storage unavailable. Please retry." };
        }
        return { ok: true };
      });

      if (!replayRes.locked) {
        return res.status(503).json({ ok: false, error: "Authentication busy, please retry." });
      }
      if (!replayRes.value?.ok) {
        if (replayRes.value?.replayed) {
          await recordAuthFailure(ipKey);
        }
        return res.status(replayRes.value?.status || 401).json({
          ok: false,
          error: replayRes.value?.error || "Could not verify code."
        });
      }

      const session = await createAdminSession(req, res, { method: "totp", getAdminToken });
      if (!session.ok) {
        return res.status(session.status || 503).json({ ok: false, error: session.error });
      }

      return res.json({ ok: true, authenticated: true, method: "totp" });
    })
  );

  // POST /api/admin/auth/token -> recovery login with ADMIN_TOKEN, minting same HttpOnly cookie
  app.post(
    "/api/admin/auth/token",
    wrap(async (req, res) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      const ipKey = crypto.createHash("sha256").update(getClientIp(req)).digest("hex").slice(0, 24);
      const preLock = await checkAuthLockout(ipKey);
      if (preLock.locked) {
        res.set("Retry-After", String(preLock.retryAfterSec));
        return res.status(429).json({
          ok: false,
          retryAfterSec: preLock.retryAfterSec,
          error: "Too many failed sign-in attempts. Please wait 15 minutes and try again."
        });
      }

      const given = String(req.body?.token || "").trim();
      const expected = String(getAdminToken() || "").trim();
      let match = false;
      if (given && expected) {
        const a = crypto.createHash("sha256").update(given).digest();
        const b = crypto.createHash("sha256").update(expected).digest();
        match = crypto.timingSafeEqual(a, b);
      }
      if (!match) {
        const fail = await recordAuthFailure(ipKey);
        if (fail.lockedNow) {
          res.set("Retry-After", String(fail.retryAfterSec));
          return res.status(429).json({
            ok: false,
            retryAfterSec: fail.retryAfterSec,
            error: "Too many failed sign-in attempts. Please wait 15 minutes and try again."
          });
        }
        return res.status(401).json({ ok: false, error: "Invalid recovery token." });
      }

      const session = await createAdminSession(req, res, { method: "token", getAdminToken });
      if (!session.ok) {
        return res.status(session.status || 503).json({ ok: false, error: session.error });
      }

      return res.json({ ok: true, authenticated: true, method: "token" });
    })
  );

  // POST /api/admin/auth/logout -> revoke jti in Redis and clear HttpOnly cookie
  app.post(
    "/api/admin/auth/logout",
    wrap(async (req, res) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      await revokeAdminSessionCookie(req, res, { getAdminToken });
      return res.json({ ok: true, authenticated: false });
    })
  );
}
