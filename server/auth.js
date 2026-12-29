import crypto from "crypto";
import { OAuth2Client } from "google-auth-library";
import { createRemoteJWKSet, jwtVerify } from "jose";

const SESSION_COOKIE_NAME = "birrdrop_session";
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60; // 30 days
const STATE_TTL_SEC = 10 * 60; // 10 minutes
const LINK_TTL_SEC = 10 * 60; // 10 minutes

const TELEGRAM_OIDC_ISSUER = "https://oauth.telegram.org";
const TELEGRAM_OIDC_AUTH_URL = "https://oauth.telegram.org/auth";
const TELEGRAM_OIDC_TOKEN_URL = "https://oauth.telegram.org/token";
const TELEGRAM_OIDC_JWKS_URL = "https://oauth.telegram.org/.well-known/jwks.json";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://birrdrop.com",
  "https://www.birrdrop.com",
  "https://birrdrop.vercel.app"
];

let cachedTelegramJwks = null;
function getTelegramJwks() {
  if (!cachedTelegramJwks) {
    cachedTelegramJwks = createRemoteJWKSet(new URL(TELEGRAM_OIDC_JWKS_URL));
  }
  return cachedTelegramJwks;
}

const localEphemeralStore = new Map();

function getUpstashRestConfig() {
  const directUrl = String(process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const directToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (directUrl && directToken) return { url: directUrl, token: directToken };
  const kvUrl = String(process.env.KV_REST_API_URL || "").trim().replace(/\/+$/, "");
  const kvToken = String(process.env.KV_REST_API_TOKEN || "").trim();
  if (kvUrl && kvToken) return { url: kvUrl, token: kvToken };
  return null;
}

async function redisCommand(commandArray) {
  const cfg = getUpstashRestConfig();
  if (!cfg) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(commandArray),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data ? data.result : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function storeSingleUseRecord(key, valueObj, ttlSec = STATE_TTL_SEC) {
  const payloadStr = JSON.stringify(valueObj);
  const cfg = getUpstashRestConfig();
  if (cfg) {
    const ok = await redisCommand(["SET", key, payloadStr, "EX", String(ttlSec)]);
    if (ok === "OK") return true;
  }
  localEphemeralStore.set(key, {
    value: payloadStr,
    expiresAt: Date.now() + ttlSec * 1000
  });
  return true;
}

async function consumeSingleUseRecord(key) {
  const cfg = getUpstashRestConfig();
  if (cfg) {
    // Atomic read-and-delete so replayed state/link tokens are strictly rejected
    const raw = await redisCommand(["GETDEL", key]);
    if (typeof raw === "string" && raw) {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    }
    return null;
  }
  const entry = localEphemeralStore.get(key);
  localEphemeralStore.delete(key);
  if (!entry || entry.expiresAt < Date.now()) return null;
  try {
    return JSON.parse(entry.value);
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = "") {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function getSessionCookieToken(req) {
  const cookies = parseCookies(req?.headers?.cookie || "");
  return String(cookies[SESSION_COOKIE_NAME] || "").trim();
}

export function setSessionCookie(res, token) {
  const isProd =
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    Boolean(process.env.VERCEL);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(String(token || ""))}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SEC}`
  ];
  if (isProd) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(res) {
  const isProd =
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    Boolean(process.env.VERCEL);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=0"
  ];
  if (isProd) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function sanitizeNextPath(rawNext, fallback = "/?tab=account") {
  const s = String(rawNext || "").trim();
  if (!s || !s.startsWith("/") || s.startsWith("//") || s.includes("\\")) {
    return fallback;
  }
  return s;
}

export function resolveAllowedOrigin(req) {
  const configured = String(process.env.PUBLIC_APP_URL || process.env.MINI_APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const allowed = new Set(DEFAULT_ALLOWED_ORIGINS);
  if (configured && /^https?:\/\//i.test(configured)) {
    allowed.add(configured);
  }

  const proto = String(req?.headers?.["x-forwarded-proto"] || "https").split(",")[0].trim();
  const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "")
    .split(",")[0]
    .trim();
  const reqOrigin = host ? `${proto}://${host}` : "";

  if (reqOrigin && allowed.has(reqOrigin)) {
    return reqOrigin;
  }
  const isProd =
    process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
  if (!isProd && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(reqOrigin)) {
    return reqOrigin;
  }
  return configured || "https://birrdrop.vercel.app";
}

export function getGoogleClientId() {
  return String(process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || "").trim();
}

export function getTelegramOidcConfig() {
  const clientId = String(process.env.TELEGRAM_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.TELEGRAM_CLIENT_SECRET || "").trim();
  return {
    clientId,
    clientSecret,
    enabled: Boolean(clientId && clientSecret)
  };
}

export function findUserByTelegramId(db, telegramNumericId) {
  const cleanId = String(telegramNumericId ?? "").trim();
  if (!cleanId) return null;
  return (
    (db?.users || []).find(
      (u) =>
        u &&
        (String(u.telegram_id ?? "") === cleanId || String(u.telegramId ?? "") === cleanId)
    ) || null
  );
}

export function findUserByGoogleSub(db, googleSub) {
  const cleanSub = String(googleSub ?? "").trim();
  if (!cleanSub) return null;
  return (db?.users || []).find((u) => u && String(u.google_sub ?? "") === cleanSub) || null;
}

export function sanitizeUserProfile(user) {
  if (!user || typeof user !== "object") return null;
  const rawTgId =
    user.telegram_id !== undefined && user.telegram_id !== null
      ? String(user.telegram_id).trim()
      : /^\d+$/.test(String(user.telegramId || ""))
      ? String(user.telegramId).trim()
      : null;
  const firstName = String(user.firstName || user.first_name || "").trim();
  const lastName = String(user.lastName || user.last_name || "").trim();
  const name =
    String(user.name || "").trim() ||
    [firstName, lastName].filter(Boolean).join(" ") ||
    "Buyer";

  return {
    id: String(user.telegramId || user.id || ""),
    telegramId: String(user.telegramId || ""),
    telegram_id: rawTgId,
    name,
    firstName: firstName || name,
    first_name: firstName || name,
    lastName,
    last_name: lastName,
    username: String(user.username || "").trim(),
    email: user.email || null,
    avatar: user.avatar || user.photo_url || null,
    photo_url: user.avatar || user.photo_url || null,
    googleLinked: Boolean(user.google_sub),
    telegramLinked: Boolean(rawTgId),
    walletBalance: Number(user.walletBalance || 0),
    createdAt: user.createdAt || null
  };
}

export async function createOidcStateRecord(payload) {
  const state = crypto.randomBytes(24).toString("base64url");
  await storeSingleUseRecord(`birrdrop:oidc:state:${state}`, { ...payload, state }, STATE_TTL_SEC);
  return state;
}

export async function consumeOidcStateRecord(state) {
  const cleanState = String(state || "").trim();
  if (!cleanState) return null;
  return consumeSingleUseRecord(`birrdrop:oidc:state:${cleanState}`);
}

function hashOpaqueToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

export async function createGoogleLinkToken(userKey) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashOpaqueToken(token);
  await storeSingleUseRecord(
    `birrdrop:link:google:${tokenHash}`,
    { userKey: String(userKey), createdAt: new Date().toISOString() },
    LINK_TTL_SEC
  );
  return token;
}

export async function consumeGoogleLinkToken(token) {
  const clean = String(token || "").trim();
  if (!clean) return null;
  const tokenHash = hashOpaqueToken(clean);
  return consumeSingleUseRecord(`birrdrop:link:google:${tokenHash}`);
}

let cachedGoogleClient = null;
function getGoogleOAuthClient(clientId) {
  if (!cachedGoogleClient) {
    cachedGoogleClient = new OAuth2Client(clientId);
  }
  return cachedGoogleClient;
}

export async function verifyGoogleIdToken(credential) {
  const clientId = getGoogleClientId();
  if (!clientId) {
    return { ok: false, status: 503, error: "Google Sign-In is not configured." };
  }
  const cleanCred = String(credential || "").trim();
  if (!cleanCred) {
    return { ok: false, status: 400, error: "Missing Google credential token." };
  }
  try {
    const client = getGoogleOAuthClient(clientId);
    const ticket = await client.verifyIdToken({
      idToken: cleanCred,
      audience: clientId
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.sub) {
      return { ok: false, status: 401, error: "Invalid Google ID token payload." };
    }
    const validIss =
      payload.iss === "accounts.google.com" || payload.iss === "https://accounts.google.com";
    if (!validIss || payload.aud !== clientId) {
      return { ok: false, status: 401, error: "Google ID token issuer or audience mismatch." };
    }
    return {
      ok: true,
      claims: {
        sub: String(payload.sub),
        email: payload.email ? String(payload.email).trim().toLowerCase() : null,
        emailVerified: Boolean(payload.email_verified),
        name: String(payload.name || payload.given_name || "Buyer").trim().slice(0, 80),
        firstName: String(payload.given_name || payload.name || "Buyer").trim().slice(0, 80),
        lastName: String(payload.family_name || "").trim().slice(0, 80),
        avatar: payload.picture ? String(payload.picture).trim() : null
      }
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err?.message || "Invalid or expired Google ID token."
    };
  }
}

export function registerWebAuthRoutes(
  app,
  {
    wrap,
    loadDb,
    mutateDb,
    issueBuyerSessionToken,
    resolveRequestTelegramUser,
    getUserOrders,
    getUserDeposits
  }
) {
  // Safe public provider availability for browser Sign-In UI
  app.get(
    "/api/auth/providers",
    wrap(async (_req, res) => {
      const googleClientId = getGoogleClientId();
      const tgOidc = getTelegramOidcConfig();
      res.setHeader("Cache-Control", "no-store");
      return res.json({
        googleEnabled: Boolean(googleClientId),
        googleClientId: googleClientId || null,
        telegramOidcEnabled: tgOidc.enabled
      });
    })
  );

  // Current authenticated session profile (cookie, X-Buyer-Session, or Telegram initData)
  app.get(
    "/api/auth/me",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const auth = resolveRequestTelegramUser(req, null, null, { allowWebBootstrap: false });
      if (auth.error || !auth.user) {
        return res.json({ authenticated: false, user: null, orders: [], deposits: [] });
      }
      const db = await loadDb({ bypassCache: true });
      const userKey = String(auth.user.id);
      const user = (db.users || []).find((u) => u && String(u.telegramId) === userKey) || null;
      if (!user) {
        return res.json({ authenticated: false, user: null, orders: [], deposits: [] });
      }
      return res.json({
        authenticated: true,
        user: sanitizeUserProfile(user),
        orders: getUserOrders(db, user.telegramId),
        deposits: getUserDeposits(db, user.telegramId)
      });
    })
  );

  // Logout clears HttpOnly web session cookie
  app.post(
    "/api/auth/logout",
    wrap(async (_req, res) => {
      clearSessionCookie(res);
      return res.json({ ok: true });
    })
  );

  // Part 2: Google Identity Services Sign-In
  app.post(
    "/api/auth/google",
    wrap(async (req, res) => {
      const verified = await verifyGoogleIdToken(req.body?.credential);
      if (!verified.ok) {
        return res.status(verified.status || 401).json({ ok: false, error: verified.error });
      }
      const { sub, email, name, firstName, lastName, avatar } = verified.claims;
      const nowIso = new Date().toISOString();

      let dbRef = null;
      const result = await mutateDb((db) => {
        if (!Array.isArray(db.users)) db.users = [];
        let user = findUserByGoogleSub(db, sub);
        if (!user) {
          const canonicalKey = `google_${crypto
            .createHash("sha256")
            .update(sub, "utf8")
            .digest("hex")
            .slice(0, 20)}`;
          user = {
            telegramId: canonicalKey,
            telegram_id: null,
            google_sub: sub,
            email,
            name,
            firstName,
            lastName,
            username: "",
            avatar,
            walletBalance: 0,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          db.users.push(user);
        } else {
          user.google_sub = sub;
          if (email) user.email = email;
          if (avatar) user.avatar = avatar;
          if (!user.firstName && firstName) user.firstName = firstName;
          if (!user.name && name) user.name = name;
          user.updatedAt = nowIso;
        }
        dbRef = db;
        return { save: true, user };
      });

      const sessionUser = {
        id: String(result.user.telegramId),
        first_name: result.user.firstName || name,
        last_name: result.user.lastName || "",
        username: result.user.username || ""
      };
      const sessionToken = issueBuyerSessionToken(sessionUser, true);
      setSessionCookie(res, sessionToken);

      return res.json({
        ok: true,
        user: sanitizeUserProfile(result.user),
        orders: getUserOrders(dbRef, result.user.telegramId),
        deposits: getUserDeposits(dbRef, result.user.telegramId),
        sessionToken
      });
    })
  );

  // Part 2b: Start Telegram Mini App -> External Browser Google Link handoff
  app.post(
    "/api/auth/link/google/start",
    wrap(async (req, res) => {
      if (!getGoogleClientId()) {
        return res.status(503).json({ ok: false, error: "Google linking is not configured." });
      }
      const auth = resolveRequestTelegramUser(req, null, null, { allowWebBootstrap: false });
      if (auth.error || !auth.user) {
        return res.status(401).json({ ok: false, error: "Authentication required to link Google." });
      }
      const linkToken = await createGoogleLinkToken(String(auth.user.id));
      const origin = resolveAllowedOrigin(req);
      return res.json({
        ok: true,
        linkToken,
        url: `${origin}/?tab=account&link_token=${encodeURIComponent(linkToken)}`
      });
    })
  );

  // Part 2c: Complete Google Account Linking (either via one-time linkToken or active browser session)
  app.post(
    "/api/auth/link/google/complete",
    wrap(async (req, res) => {
      const verified = await verifyGoogleIdToken(req.body?.credential);
      if (!verified.ok) {
        return res.status(verified.status || 401).json({ ok: false, error: verified.error });
      }

      let targetUserKey = "";
      const rawLinkToken = String(req.body?.linkToken || "").trim();
      if (rawLinkToken) {
        const record = await consumeGoogleLinkToken(rawLinkToken);
        if (!record || !record.userKey) {
          return res.status(400).json({
            ok: false,
            code: "INVALID_LINK_TOKEN",
            error: "Link session expired or already used. Please start linking again from Telegram."
          });
        }
        targetUserKey = String(record.userKey);
      } else {
        const auth = resolveRequestTelegramUser(req, null, null, { allowWebBootstrap: false });
        if (auth.error || !auth.user) {
          return res.status(401).json({ ok: false, error: "Sign in first to link Google." });
        }
        targetUserKey = String(auth.user.id);
      }

      const { sub, email, avatar } = verified.claims;
      const nowIso = new Date().toISOString();

      let dbRef = null;
      const result = await mutateDb((db) => {
        const targetUser = (db.users || []).find(
          (u) => u && String(u.telegramId) === targetUserKey
        );
        if (!targetUser) {
          return { save: false, error: "Account not found.", status: 404 };
        }
        const existingGoogleOwner = findUserByGoogleSub(db, sub);
        if (existingGoogleOwner && String(existingGoogleOwner.telegramId) !== targetUserKey) {
          // NEVER silently overwrite or merge balances/orders
          return {
            save: false,
            status: 409,
            code: "GOOGLE_ALREADY_LINKED",
            error: "This Google account is already linked to another BirrDrop account."
          };
        }

        targetUser.google_sub = sub;
        if (email) targetUser.email = email;
        if (avatar && !targetUser.avatar) targetUser.avatar = avatar;
        targetUser.updatedAt = nowIso;
        dbRef = db;
        return { save: true, user: targetUser };
      });

      if (result.error) {
        return res.status(result.status || 400).json({
          ok: false,
          code: result.code || "LINK_FAILED",
          error: result.error
        });
      }

      const sessionUser = {
        id: String(result.user.telegramId),
        first_name: result.user.firstName || "Buyer",
        last_name: result.user.lastName || "",
        username: result.user.username || ""
      };
      const sessionToken = issueBuyerSessionToken(sessionUser, true);
      setSessionCookie(res, sessionToken);

      return res.json({
        ok: true,
        linked: true,
        user: sanitizeUserProfile(result.user),
        orders: getUserOrders(dbRef, result.user.telegramId),
        deposits: getUserDeposits(dbRef, result.user.telegramId),
        sessionToken
      });
    })
  );

  // Part 3a: Browser Sign-In with Telegram (OIDC Authorization Code + PKCE S256)
  app.get(
    "/api/auth/telegram/start",
    wrap(async (req, res) => {
      const tgOidc = getTelegramOidcConfig();
      if (!tgOidc.enabled) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_not_configured");
      }

      const nextPath = sanitizeNextPath(req.query?.next, "/?tab=account");
      const intent = String(req.query?.intent || "login").trim().toLowerCase() === "link" ? "link" : "login";

      let linkingUserKey = null;
      if (intent === "link") {
        const auth = resolveRequestTelegramUser(req, null, null, { allowWebBootstrap: false });
        if (auth.error || !auth.user) {
          return res.redirect(302, "/?tab=account&auth_error=sign_in_required");
        }
        linkingUserKey = String(auth.user.id);
      }

      const origin = resolveAllowedOrigin(req);
      const redirectUri = `${origin}/api/auth/telegram/callback`;
      const nonce = crypto.randomBytes(16).toString("base64url");
      const { codeVerifier, codeChallenge } = generatePkcePair();

      const state = await createOidcStateRecord({
        nonce,
        codeVerifier,
        redirectUri,
        next: nextPath,
        intent,
        linkingUserKey
      });

      const params = new URLSearchParams({
        client_id: tgOidc.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid profile telegram:bot_access",
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256"
      });

      return res.redirect(302, `${TELEGRAM_OIDC_AUTH_URL}?${params.toString()}`);
    })
  );

  // Part 3b: Telegram OIDC Callback
  app.get(
    "/api/auth/telegram/callback",
    wrap(async (req, res) => {
      const tgOidc = getTelegramOidcConfig();
      if (!tgOidc.enabled) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_not_configured");
      }

      if (req.query?.error) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_cancelled");
      }

      const code = String(req.query?.code || "").trim();
      const state = String(req.query?.state || "").trim();
      if (!code || !state) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_invalid_callback");
      }

      // Atomic read-and-delete FIRST (rejects missing, expired, or replayed state)
      const stored = await consumeOidcStateRecord(state);
      if (!stored || !stored.codeVerifier || !stored.nonce) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_state_invalid");
      }

      // Exchange authorization code + PKCE code_verifier for tokens
      // Telegram OIDC requires client_id in the form body alongside HTTP Basic Auth.
      const basicAuth = Buffer.from(`${tgOidc.clientId}:${tgOidc.clientSecret}`, "utf8").toString(
        "base64"
      );
      const tokenBody = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: tgOidc.clientId,
        redirect_uri: stored.redirectUri,
        code_verifier: stored.codeVerifier
      });

      let tokenJson;
      try {
        const tokenRes = await fetch(TELEGRAM_OIDC_TOKEN_URL, {
          method: "POST",
          headers: {
            Authorization: `Basic ${basicAuth}`,
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json"
          },
          body: tokenBody.toString()
        });
        tokenJson = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !tokenJson?.id_token) {
          console.error("[auth/telegram/callback] token exchange failed:", {
            status: tokenRes.status,
            error: tokenJson?.error || null,
            error_description: tokenJson?.error_description || null,
            redirectUri: stored.redirectUri
          });
          return res.redirect(302, "/?tab=account&auth_error=telegram_token_exchange_failed");
        }
      } catch (err) {
        console.error("[auth/telegram/callback] token exchange network error:", err?.message || err);
        return res.redirect(302, "/?tab=account&auth_error=telegram_network_error");
      }

      // Cryptographically verify id_token against Telegram JWKS
      let claims;
      try {
        const { payload } = await jwtVerify(tokenJson.id_token, getTelegramJwks(), {
          issuer: TELEGRAM_OIDC_ISSUER,
          audience: String(tgOidc.clientId),
          clockTolerance: 30
        });
        claims = payload;
      } catch (err) {
        console.error("[auth/telegram/callback] id_token verification failed:", err?.code || err?.message || err);
        return res.redirect(302, "/?tab=account&auth_error=telegram_id_token_invalid");
      }

      if (!claims || String(claims.nonce || "") !== String(stored.nonce)) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_nonce_mismatch");
      }

      // CRITICAL: Key on claims.id (Telegram numeric user ID), NEVER claims.sub
      const numericTgId =
        claims.id !== undefined && claims.id !== null ? String(claims.id).trim() : "";
      if (!/^\d+$/.test(numericTgId)) {
        return res.redirect(302, "/?tab=account&auth_error=telegram_missing_id");
      }

      const displayName = String(claims.name || "Buyer").trim().slice(0, 80);
      const username = String(claims.preferred_username || "").trim().slice(0, 80);
      const picture = claims.picture ? String(claims.picture).trim() : null;
      const nowIso = new Date().toISOString();

      if (stored.intent === "link" && stored.linkingUserKey) {
        let linkRes;
        try {
          linkRes = await mutateDb((db) => {
            const currentUser = (db.users || []).find(
              (u) => u && String(u.telegramId) === String(stored.linkingUserKey)
            );
            if (!currentUser) {
              return { save: false, errorCode: "account_not_found" };
            }
            const existingTgOwner = findUserByTelegramId(db, numericTgId);
            if (existingTgOwner && String(existingTgOwner.telegramId) !== String(currentUser.telegramId)) {
              // NEVER silently overwrite or merge balances/orders
              return { save: false, errorCode: "telegram_already_linked" };
            }

            const oldKey = String(currentUser.telegramId);
            currentUser.telegram_id = numericTgId;
            currentUser.telegramId = numericTgId;
            if (username) currentUser.username = username;
            if (picture && !currentUser.avatar) currentUser.avatar = picture;
            currentUser.updatedAt = nowIso;

            // Migrate any orders/deposits owned by the Google-only key to the numeric Telegram ID
            if (oldKey !== numericTgId) {
              for (const ord of db.orders || []) {
                if (ord && String(ord.telegramId) === oldKey) ord.telegramId = numericTgId;
              }
              for (const dep of db.deposits || []) {
                if (dep && String(dep.telegramId) === oldKey) dep.telegramId = numericTgId;
              }
            }

            return { save: true, user: currentUser };
          });
        } catch (err) {
          console.error("[auth/telegram/callback] link mutateDb failed:", err?.code || err?.message || err);
          return res.redirect(302, "/?tab=account&auth_error=storage_busy");
        }

        if (linkRes.errorCode) {
          return res.redirect(302, `/?tab=account&link_error=${encodeURIComponent(linkRes.errorCode)}`);
        }

        const sessionToken = issueBuyerSessionToken(
          {
            id: numericTgId,
            first_name: linkRes.user.firstName || displayName,
            last_name: linkRes.user.lastName || "",
            username: linkRes.user.username || username
          },
          true
        );
        setSessionCookie(res, sessionToken);
        return res.redirect(302, sanitizeNextPath(stored.next, "/?tab=account"));
      }

      // Standard Telegram browser login -> matches existing Mini App user row via claims.id
      let loginRes;
      try {
        loginRes = await mutateDb((db) => {
          if (!Array.isArray(db.users)) db.users = [];
          let user = findUserByTelegramId(db, numericTgId);
          if (!user) {
            user = {
              telegramId: numericTgId,
              telegram_id: numericTgId,
              google_sub: null,
              email: null,
              name: displayName,
              firstName: displayName,
              lastName: "",
              username,
              avatar: picture,
              walletBalance: 0,
              createdAt: nowIso,
              updatedAt: nowIso
            };
            db.users.push(user);
          } else {
            user.telegram_id = numericTgId;
            if (displayName) {
              user.firstName = user.firstName || displayName;
              user.name = displayName;
            }
            if (username) user.username = username;
            if (picture) user.avatar = picture;
            user.updatedAt = nowIso;
          }
          return { save: true, user };
        });
      } catch (err) {
        console.error("[auth/telegram/callback] login mutateDb failed:", err?.code || err?.message || err);
        return res.redirect(302, "/?tab=account&auth_error=storage_busy");
      }

      const sessionToken = issueBuyerSessionToken(
        {
          id: numericTgId,
          first_name: loginRes.user.firstName || displayName,
          last_name: loginRes.user.lastName || "",
          username: loginRes.user.username || username
        },
        true
      );
      setSessionCookie(res, sessionToken);

      return res.redirect(302, sanitizeNextPath(stored.next, "/?tab=account"));
    })
  );
}
