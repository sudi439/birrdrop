import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { metric } from "@vercel/functions";
import {
  CATEGORIES_CACHE_KEY,
  PRODUCTS_CACHE_KEY_PREFIX,
  deleteReceiptProofKeys,
  getAllProductViews,
  getAutomationSettingsFromDb,
  getCategoriesFromDb,
  getPaymentAccountsFromDb,
  getRedisDurableJson,
  getRedisJsonCache,
  getStorageStatus,
  getStorefrontFiltersFromDb,
  getSupplierLastSyncedAt,
  getSupplierVisibilityFromDb,
  incrementProductView,
  incrementRateLimitCounter,
  invalidateCatalogCaches,
  invalidateDbCache,
  isFazerCardsEnabledInDb,
  loadCatalogOnly,
  loadDb,
  loadReceiptProofRecord,
  loadStateOnly,
  mutateCatalog,
  mutateDb,
  normalizeStorefrontFilter,
  saveReceiptProofRecord,
  setAutomationSettingsInDb,
  setCategoriesInDb,
  setRedisDurableJson,
  setRedisJsonCache,
  setSupplierLastSyncedAt,
  setSupplierVisibilityInDb,
  withRedisLock,
  withRedisLocks
} from "./db.js";
import {
  STOREFRONT_CATEGORY_DEFS,
  buildStorefrontCategorySummaries,
  filterProductsByStorefrontCategory
} from "./storefrontCategories.js";
import {
  buildTimeBucketDedupId,
  enqueueJob,
  sendTelegramMessageDirect,
  verifyQStashRequest
} from "./queue.js";
import { lookupAccount } from "./lookup.js";
import { evaluateRegionCompatibility } from "./regionFilter.js";
import { curateStorefrontProducts } from "./gamesCurated.js";
import { registerGeminiRoutes, sanitizeOrder } from "./gemini.js";
import { registerRedeemRoutes } from "./redeem.js";
import {
  getSessionCookieToken,
  registerWebAuthRoutes,
  sanitizeUserProfile,
  setSessionCookie
} from "./auth.js";
import {
  ADMIN_SESSION_COOKIE_NAME,
  registerAdminAuthRoutes,
  verifyAdminSessionCookie
} from "./adminAuth.js";
import {
  announceProductToTelegramChannel,
  notifyDepositApproved,
  notifyDepositRejected,
  notifyDepositSubmitted,
  notifyOrderCompleted,
  notifyOrderPlaced,
  notifyOrderRefunded
} from "./telegramNotify.js";
import {
  buildCheapToolsLookupMaps,
  executeCheapToolsFulfillmentForOrder,
  fetchCheapToolsCatalog,
  fetchCheapToolsFullDescription,
  isTruncatedDescription,
  matchLiveCheapToolsProduct,
  registerCheapToolsRoutes,
  resolveFullCheapToolsDescription,
  sanitizeSupplierDescription,
  syncPendingCheapToolsOrders,
  syncSingleCheapToolsOrder
} from "./cheaptools.js";
import {
  checkFazerCardsSkuAvailability,
  executeFazerCardsFulfillmentForOrder,
  fetchCategoryOffers,
  getFazerCardsApiKey,
  registerFazerCardsRoutes,
  resolveFazerCardsMapping,
  syncPendingFazerCardsOrders,
  syncSingleFazerCardsOrder
} from "./fazercards.js";
import {
  buildBulkEpinOrderParams,
  executeBulkEpinFulfillmentForOrder,
  getBalance as getBulkEpinBalance,
  isBulkEpinConfigured,
  quoteOrder as quoteBulkEpinOrder,
  registerBulkEpinRoutes,
  resolveBulkEpinMapping,
  syncImportedBulkEpinStockAndPrices,
  syncPendingBulkEpinOrders,
  syncSingleBulkEpinOrder
} from "./bulkepin.js";
import { FULFILLMENT_STATES, HOLD_REASONS, canTransitionToDispatching } from "./orderDispatch.js";
import {
  extractCanonicalReferenceOffline,
  extractReferenceTokens,
  isLinksEtConfigured,
  normalizeReference,
  verifyDepositWithLinksEt
} from "./linksEt.js";
import { isGeminiAgentConfigured, registerAdminAgentRoutes } from "./adminAgent.js";
import {
  detectAutoRedeemUrlForProduct,
  resolveRedeemUrl,
  validateSafeRedeemUrl
} from "./redeemUrl.js";
import {
  applyProductStockOverride,
  computeProductAvailableStock,
  decorateProductWithStock,
  decrementProductStockOnOrder,
  restoreProductStockOnRefund,
  syncOutOfStockTimestamps
} from "./stock.js";
import {
  applyDynamicSupplierPricing,
  calculateNiceEtbPrice,
  formatCustomerEtb,
  getSupplierPricingConfig,
  resolveCustomerSellingPrice
} from "./pricing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local") });
dotenv.config({ path: path.resolve(__dirname, ".env") });
dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 4000;
function getBotToken() {
  return String(process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || "").trim();
}
// Admin routes are always protected. Without ADMIN_TOKEN we generate a random
// one at startup (printed to the console) instead of leaving them open.
const ADMIN_TOKEN_GENERATED = !(process.env.ADMIN_TOKEN || "").trim();
const FALLBACK_ADMIN_TOKEN = crypto.randomBytes(12).toString("hex");
function getAdminToken() {
  return (process.env.ADMIN_TOKEN || "").trim() || FALLBACK_ADMIN_TOKEN;
}
function getSessionSecret() {
  return String(process.env.SESSION_SECRET || getBotToken() || getAdminToken()).trim();
}

const ADMIN_AUTH_FAIL_LIMIT = 10;
const ADMIN_AUTH_FAIL_WINDOW_SEC = 15 * 60;
const ADMIN_REQ_LIMIT_PER_MIN = 120;
const ADMIN_REQ_WINDOW_SEC = 60;

function getClientIp(req) {
  const xff = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  if (xff) return xff.slice(0, 64);
  const realIp = String(req?.headers?.["x-real-ip"] || "").trim();
  if (realIp) return realIp.slice(0, 64);
  return String(req?.socket?.remoteAddress || req?.ip || "unknown").slice(0, 64);
}

function isAllowedCorsOrigin(origin) {
  if (!origin) return true;
  const clean = String(origin).trim().replace(/\/+$/, "");
  if (!clean) return true;
  const configured = String(process.env.PUBLIC_APP_URL || process.env.MINI_APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const allowlist = new Set([
    "https://birrdrop.vercel.app",
    "https://birrdrop.com",
    "https://www.birrdrop.com"
  ]);
  if (configured && /^https?:\/\//i.test(configured)) {
    allowlist.add(configured);
  }
  if (allowlist.has(clean)) return true;
  if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(clean)) return true;
  return false;
}

function isAdminBearerRequest(req) {
  const header = req.get("authorization") || "";
  const xAdmin = String(req.get("x-admin-token") || "").trim();
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : xAdmin;
  if (!given) return false;
  // Hash both sides so the comparison is constant-time and length-safe.
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(getAdminToken()).digest();
  return crypto.timingSafeEqual(a, b);
}

function isAdminRequest(req) {
  return Boolean(req?.__adminSession?.valid) || isAdminBearerRequest(req);
}

function isMutationMethod(method) {
  const m = String(method || "GET").toUpperCase();
  return m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE";
}

function assertAdminCookieCsrf(req) {
  if (!isMutationMethod(req?.method)) return { ok: true };
  // Only enforce cookie CSRF when request is authenticated via cookie (not explicit Bearer token)
  if (isAdminBearerRequest(req)) return { ok: true };
  const origin = String(req?.headers?.origin || "").trim();
  const secFetchSite = String(req?.headers?.["sec-fetch-site"] || "").trim().toLowerCase();
  if (origin && !isAllowedCorsOrigin(origin)) {
    return { ok: false, error: "Untrusted Origin for cookie-authenticated admin request." };
  }
  if (secFetchSite === "cross-site") {
    return { ok: false, error: "Cross-site admin mutation blocked." };
  }
  return { ok: true };
}

async function requireAdmin(req, res, next) {
  if (req.__adminAuthorized === true) return next();
  const ip = getClientIp(req);
  const ipKey = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 24);

  const hasCookieSession = Boolean(req?.__adminSession?.valid);
  const hasBearer = isAdminBearerRequest(req);

  if (!hasCookieSession && !hasBearer) {
    const failCheck = await incrementRateLimitCounter(
      `birrdrop:rl:admin:fail:${ipKey}`,
      ADMIN_AUTH_FAIL_WINDOW_SEC,
      { readOnly: true }
    );
    if (failCheck.count >= ADMIN_AUTH_FAIL_LIMIT) {
      res.set("Retry-After", String(ADMIN_AUTH_FAIL_WINDOW_SEC));
      return res.status(429).json({
        error: "Too many failed admin authentication attempts. Please try again later."
      });
    }
    const failInc = await incrementRateLimitCounter(
      `birrdrop:rl:admin:fail:${ipKey}`,
      ADMIN_AUTH_FAIL_WINDOW_SEC
    );
    if (failInc.count >= ADMIN_AUTH_FAIL_LIMIT) {
      res.set("Retry-After", String(ADMIN_AUTH_FAIL_WINDOW_SEC));
      return res.status(429).json({
        error: "Too many failed admin authentication attempts. Please try again later."
      });
    }
    return res.status(401).json({ error: "Admin authentication required." });
  }

  if (hasCookieSession && !hasBearer) {
    const csrf = assertAdminCookieCsrf(req);
    if (!csrf.ok) {
      return res.status(403).json({ error: csrf.error });
    }
  }

  const reqRate = await incrementRateLimitCounter(
    `birrdrop:rl:admin:req:${ipKey}`,
    ADMIN_REQ_WINDOW_SEC
  );
  if (reqRate.count > ADMIN_REQ_LIMIT_PER_MIN) {
    res.set("Retry-After", String(ADMIN_REQ_WINDOW_SEC));
    return res.status(429).json({
      error: "Admin rate limit exceeded. Please slow down and try again."
    });
  }

  req.__adminAuthorized = true;
  next();
}

const FORBIDDEN_CLIENT_FINANCIAL_KEYS = new Set([
  "balance",
  "walletbalance",
  "wallet_balance",
  "credit",
  "credits",
  "price",
  "priceetb",
  "price_etb",
  "total",
  "totaletb",
  "total_etb",
  "cost",
  "costetb",
  "unitprice",
  "unit_price",
  "discount",
  "refund",
  "walletrefunded"
]);

/**
 * Reject client-supplied wallet balance or price override fields so balances and
 * checkout totals remain 100% server-authoritative.
 */
function assertNoClientFinancialOverrides(body, { forbidAmount = true } = {}) {
  if (!body || typeof body !== "object") return { ok: true };

  const inspectObject = (obj, prefix = "") => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined) continue;
      const lower = String(key).toLowerCase();
      if (FORBIDDEN_CLIENT_FINANCIAL_KEYS.has(lower)) {
        return prefix ? `${prefix}.${key}` : key;
      }
      if (forbidAmount && lower === "amount") {
        return prefix ? `${prefix}.${key}` : key;
      }
    }
    return null;
  };

  const topHit = inspectObject(body);
  if (topHit) {
    return {
      ok: false,
      field: topHit,
      error: `Client-supplied financial field "${topHit}" is not allowed.`
    };
  }
  if (body.user && typeof body.user === "object") {
    const userHit = inspectObject(body.user, "user");
    if (userHit) {
      return {
        ok: false,
        field: userHit,
        error: `Client-supplied financial field "${userHit}" is not allowed.`
      };
    }
  }
  return { ok: true };
}

function isStrictPositiveFiniteNumber(val, { max = 10_000_000 } = {}) {
  if (typeof val === "boolean" || val === null || val === undefined || val === "") return false;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 && num <= max;
}

const CATEGORIES = ["All", ...STOREFRONT_CATEGORY_DEFS.map((c) => c.name)];
const isOpenOrderStatus = (status) =>
  status === "pending_approval" ||
  status === "approved_failed" ||
  status === "Pending Fulfillment" ||
  status === "Processing" ||
  status === "Manual Review";
const isPendingDepositStatus = (status) => status === "pending" || status === "pending_review";
const newestFirst = (a, b) => new Date(b.createdAt) - new Date(a.createdAt);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.use(
  cors({
    origin(origin, callback) {
      if (isAllowedCorsOrigin(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true
  })
);
app.use(
  express.json({
    limit: "8mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString("utf8");
    }
  })
);
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  const cookieHeader = String(req.headers?.cookie || "");
  if (!cookieHeader.includes(`${ADMIN_SESSION_COOKIE_NAME}=`)) {
    return next();
  }
  verifyAdminSessionCookie(req, { getAdminToken })
    .then((session) => {
      req.__adminSession = session;
      next();
    })
    .catch(() => {
      req.__adminSession = { valid: false, method: null, jti: null };
      next();
    });
});

const TELEGRAM_INITDATA_MAX_AGE_SECONDS = 24 * 60 * 60; // 24h
const BUYER_SESSION_TTL_SECONDS = 24 * 60 * 60; // 24h

/**
 * Verify Telegram WebApp initData HMAC-SHA256 signature using TELEGRAM_BOT_TOKEN / BOT_TOKEN.
 */
function verifyTelegramInitData(initData, botToken) {
  if (!initData || !botToken) return { valid: false, user: null };

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return { valid: false, user: null };

  const pairs = [];
  for (const [key, value] of params.entries()) {
    if (key !== "hash") pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const expectedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  const hashBuf = Buffer.from(hash, "hex");
  const expectedBuf = Buffer.from(expectedHash, "hex");
  if (hashBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(hashBuf, expectedBuf)) {
    return { valid: false, user: null };
  }

  const authDateRaw = params.get("auth_date");
  if (authDateRaw !== null) {
    const authDate = Number(authDateRaw);
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      !Number.isInteger(authDate) ||
      authDate <= 0 ||
      nowSec - authDate > TELEGRAM_INITDATA_MAX_AGE_SECONDS ||
      authDate - nowSec > 300
    ) {
      return { valid: false, user: null, error: "Expired Telegram session. Please reopen the Mini App." };
    }
  }

  let user = null;
  const userRaw = params.get("user");
  if (userRaw) {
    try {
      const parsed = JSON.parse(userRaw);
      if (parsed && (typeof parsed.id === "number" || typeof parsed.id === "string") && String(parsed.id).trim()) {
        user = {
          id: String(parsed.id).trim(),
          first_name: String(parsed.first_name || "Buyer").slice(0, 80),
          last_name: String(parsed.last_name || "").slice(0, 80),
          username: String(parsed.username || "").slice(0, 80)
        };
      }
    } catch {
      user = null;
    }
  }
  return { valid: Boolean(user), user };
}

function issueBuyerSessionToken(user, verified = false) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    id: String(user.id).trim(),
    first_name: String(user.first_name || user.firstName || "Buyer").slice(0, 80),
    last_name: String(user.last_name || user.lastName || "").slice(0, 80),
    username: String(user.username || "").slice(0, 80),
    verified: Boolean(verified),
    iat: nowSec,
    exp: nowSec + BUYER_SESSION_TTL_SECONDS
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(encoded).digest("hex");
  return `${encoded}.${sig}`;
}

function verifyBuyerSessionToken(token) {
  const raw = String(token || "").trim();
  const dot = raw.indexOf(".");
  if (dot <= 0) return { valid: false };
  const encoded = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^[0-9a-f]{64}$/i.test(sig)) return { valid: false };

  const expected = crypto.createHmac("sha256", getSessionSecret()).update(encoded).digest("hex");
  const a = Buffer.from(sig, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || !String(payload.id || "").trim()) return { valid: false };
    if (!Number.isFinite(Number(payload.exp)) || nowSec > Number(payload.exp)) {
      return { valid: false, expired: true };
    }
    return {
      valid: true,
      verified: Boolean(payload.verified),
      user: {
        id: String(payload.id).trim(),
        first_name: String(payload.first_name || "Buyer").slice(0, 80),
        last_name: String(payload.last_name || "").slice(0, 80),
        username: String(payload.username || "").slice(0, 80)
      }
    };
  } catch {
    return { valid: false };
  }
}

/**
 * Generate a realistic mock digital voucher code for instant game passes.
 */
function generateVoucherCode(prefix = "DROP") {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const segment = (len) =>
    Array.from({ length: len }, () => chars[crypto.randomInt(0, chars.length)]).join("");
  return `${prefix}-${segment(4)}-${segment(4)}-${segment(4)}`;
}

/**
 * Find or create a buyer record in db.users without immediately saving to disk.
 */
function upsertUser(db, tgUser) {
  const telegramId = String(tgUser.id);
  let user = db.users.find((u) => String(u.telegramId) === telegramId);
  let changed = false;
  if (!user) {
    user = {
      telegramId,
      firstName: tgUser.first_name || "Buyer",
      lastName: tgUser.last_name || "",
      username: tgUser.username || "",
      walletBalance: 0,
      createdAt: new Date().toISOString()
    };
    db.users.push(user);
    changed = true;
  } else {
    if (tgUser.first_name && user.firstName !== tgUser.first_name) {
      user.firstName = tgUser.first_name;
      changed = true;
    }
    if (tgUser.last_name !== undefined && user.lastName !== tgUser.last_name) {
      user.lastName = tgUser.last_name;
      changed = true;
    }
    if (tgUser.username !== undefined && user.username !== tgUser.username) {
      user.username = tgUser.username;
      changed = true;
    }
  }
  return { user, changed };
}

export function sanitizeCustomerOrderNote(rawNote) {
  if (!rawNote || typeof rawNote !== "string") return rawNote || "";
  let s = rawNote.trim();
  if (!s) return "";

  if (/insufficient[\s_-]*(?:supplier[\s_-]*)?(?:balance|funds)/i.test(s)) {
    return "Order confirmed — preparing your digital item.";
  }
  if (/auto-?buy\s+failed|dispatch\s+failed|supplier\s+(?:issue|error|api)/i.test(s)) {
    return "Unable to complete automatically — our team is reviewing your order.";
  }
  if (
    /order\s+placed\s+with\s+supplier|dispatched\s+to\s+cheaptools|order\s+sent\s+to\s+fazercards|submitting\s+order\s+to\s+(?:cheaptools|fazercards)/i.test(
      s
    )
  ) {
    return "Order confirmed — preparing your digital item.";
  }

  s = s
    .replace(/\bvia\s+CheapTools\s*\(Sandbox\)/gi, "by BirrDrop")
    .replace(/\bvia\s+CheapTools\b/gi, "by BirrDrop")
    .replace(/\bvia\s+FazerCards\b/gi, "by BirrDrop")
    .replace(/\bvia\s+supplier\b/gi, "by BirrDrop")
    .replace(/\b(?:CheapTools|FazerCards)\b/gi, "BirrDrop")
    .replace(/\b(?:CT|SBX|FC)-[A-Z0-9-]{4,}\b/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  return s;
}

function sanitizeOrderForCustomer(order, product = null) {
  const base = sanitizeOrder(order);
  if (!base || typeof base !== "object") return base;
  const {
    cheaptoolsOrderId,
    fazercardsOrderId,
    bulkepinOrderId,
    wholesaleUsd,
    supplierRedeemUrl,
    autoBuyFailed,
    autoBuyError,
    holdReason,
    fulfillmentState,
    dispatchAttempts,
    dispatchClaimedAt,
    dispatchToken,
    dispatchVendor,
    dispatchFailedPreCreation,
    cheaptools,
    fazercards,
    bulkepin,
    ...publicFields
  } = base;

  const canRefreshStatus = Boolean(
    base.status === "Processing" &&
      (bulkepin?.orderId ||
        base.bulkepinOrderId ||
        cheaptoolsOrderId ||
        cheaptools?.orderId ||
        fazercards?.orderId)
  );
  const isUidDirect = Boolean(
    fazercards ||
      (bulkepin && bulkepin.kind === "topups") ||
      base.deliveryType === "UID Top-Up"
  );

  return {
    ...publicFields,
    note: sanitizeCustomerOrderNote(publicFields.note),
    ...(base.refundReason ? { refundReason: sanitizeCustomerOrderNote(base.refundReason) } : {}),
    canRefreshStatus,
    ...(isUidDirect ? { isUidTopUp: true } : {}),
    redeemUrl: resolveRedeemUrl(base, product)
  };
}

const getUserOrders = (db, telegramId) => {
  const productById = new Map((db.products || []).map((p) => [p.id, p]));
  return db.orders
    .filter((o) => String(o.telegramId) === String(telegramId))
    .map((o) => sanitizeOrderForCustomer(o, productById.get(o.productId) || null))
    .sort(newestFirst);
};

const sanitizeDepositForUser = (deposit) => {
  if (!deposit || typeof deposit !== "object") return deposit;
  const { receiptProof, linksEtAudit, submittedReference, ...rest } = deposit;
  const safeRef =
    linksEtAudit?.reference ||
    rest.verifiedReference ||
    (/^https?:\/\//i.test(String(rest.referenceId || ""))
      ? `RECEIPT-${String(rest.id || "").slice(-6)}`
      : rest.referenceId);
  return {
    ...rest,
    referenceId: safeRef,
    hasReceiptProof: Boolean(receiptProof),
    receiptProofName: receiptProof?.fileName || null,
    phase1Passed: Boolean(rest.phase1Passed || rest.verificationStatus === "phase1_passed"),
    verifiedReference: linksEtAudit?.reference || rest.verifiedReference || null
  };
};

const getUserDeposits = (db, telegramId) =>
  db.deposits
    .filter((d) => String(d.telegramId) === String(telegramId))
    .sort(newestFirst)
    .map(sanitizeDepositForUser);

function parseUnverifiedInitDataUser(initData) {
  if (!initData) return null;
  try {
    const params = new URLSearchParams(initData);
    const raw = params.get("user");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.id !== undefined ? parsed : null;
  } catch {
    return null;
  }
}

function resolveRequestTelegramUser(
  req,
  bodyUser = null,
  fallbackTelegramId = null,
  { allowWebBootstrap = false } = {}
) {
  const initData = String(req.body?.initData || req.get("x-telegram-init-data") || "").trim();
  const sessionToken = String(req.get("x-buyer-session") || getSessionCookieToken(req) || "").trim();
  const botToken = getBotToken();
  const claimedId =
    fallbackTelegramId !== null && fallbackTelegramId !== undefined && String(fallbackTelegramId).trim()
      ? String(fallbackTelegramId).trim()
      : null;

  if (botToken) {
    if (initData) {
      const verification = verifyTelegramInitData(initData, botToken);
      if (!verification.valid || !verification.user) {
        return {
          error: verification.error || "Invalid Telegram initData signature.",
          status: 401
        };
      }
      if (claimedId && claimedId !== String(verification.user.id)) {
        return { error: "Authenticated Telegram user mismatch.", status: 403 };
      }
      return { user: verification.user, verified: true };
    }

    if (sessionToken) {
      const session = verifyBuyerSessionToken(sessionToken);
      if (!session.valid || !session.user) {
        return { error: "Invalid or expired buyer session token.", status: 401 };
      }
      if (!session.verified) {
        return { error: "Telegram Mini App authentication is required.", status: 401 };
      }
      if (claimedId && claimedId !== String(session.user.id)) {
        return { error: "Authenticated session user mismatch.", status: 403 };
      }
      return { user: session.user, verified: true, fromSession: true };
    }

    return { error: "Telegram initData is required.", status: 401 };
  }

  // Fail closed in production when TELEGRAM_BOT_TOKEN is missing — never mint
  // sessions from unverified initDataUnsafe / req.body.user in production.
  const isProduction =
    process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
  if (isProduction) {
    return {
      error: "Telegram authentication is unavailable: TELEGRAM_BOT_TOKEN is not configured.",
      status: 503
    };
  }

  // Web-only / dev fallback when TELEGRAM_BOT_TOKEN is not configured:
  // Always verify signed X-Buyer-Session header when present and NEVER allow raw telegramId spoofing.
  if (sessionToken) {
    const session = verifyBuyerSessionToken(sessionToken);
    if (!session.valid || !session.user) {
      return { error: "Invalid or expired buyer session token.", status: 401 };
    }
    if (claimedId && claimedId !== String(session.user.id)) {
      return { error: "Session user mismatch.", status: 403 };
    }
    return { user: session.user, verified: Boolean(session.verified), fromSession: true };
  }

  if (!allowWebBootstrap) {
    return {
      error: "Signed buyer session token is required. Please refresh your session.",
      status: 401
    };
  }

  const fromInitData = parseUnverifiedInitDataUser(initData);
  const candidate =
    (bodyUser && bodyUser.id !== undefined && bodyUser) ||
    fromInitData ||
    (claimedId
      ? { id: claimedId, first_name: "Buyer", last_name: "", username: "" }
      : { id: 1001, first_name: "Sudais", last_name: "", username: "sudais_et" });

  return {
    user: {
      id: String(candidate.id).trim(),
      first_name: String(candidate.first_name || "Buyer").slice(0, 80),
      last_name: String(candidate.last_name || "").slice(0, 80),
      username: String(candidate.username || "").slice(0, 80)
    },
    verified: false
  };
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    mode: getBotToken() ? "verified" : "dev",
    storage: getStorageStatus().mode
  });
});

function isPrivateOrLocalHostname(hostname) {
  const h = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    h === "0.0.0.0"
  ) {
    return true;
  }
  // IPv4 private / loopback / link-local / CGNAT / metadata ranges
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // IPv6 unique local / link-local
  if (/^(fc|fd|fe80):/i.test(h)) return true;
  return false;
}

// Cached external image proxy so any supplier-hosted https:// product image is
// served fast from Vercel Edge CDN (fra1) with strong immutable/SWR caching.
app.get(
  "/api/img",
  wrap(async (req, res) => {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl || rawUrl.length > 2048) {
      return res.status(400).json({ error: "Missing or invalid image url." });
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: "Invalid image url." });
    }
    if (parsed.protocol !== "https:" || isPrivateOrLocalHostname(parsed.hostname)) {
      return res.status(400).json({ error: "Only public https:// image URLs are allowed." });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const upstream = await fetch(parsed.toString(), {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
          "User-Agent": "BirrDrop-ImageProxy/1.0"
        }
      });
      if (!upstream.ok) {
        return res.status(502).json({ error: "Upstream image fetch failed." });
      }
      const contentType = String(upstream.headers.get("content-type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (!contentType.startsWith("image/") || contentType === "image/svg+xml") {
        return res.status(415).json({ error: "Upstream resource is not a supported raster image." });
      }
      const contentLength = Number(upstream.headers.get("content-length") || 0);
      if (contentLength > 5 * 1024 * 1024) {
        return res.status(413).json({ error: "Upstream image exceeds 5 MB limit." });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
        return res.status(413).json({ error: "Upstream image size invalid." });
      }
      res.setHeader("Content-Type", contentType);
      res.setHeader(
        "Cache-Control",
        "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400"
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.status(200).send(buf);
    } catch (err) {
      if (err?.name === "AbortError") {
        return res.status(504).json({ error: "Upstream image fetch timed out." });
      }
      return res.status(502).json({ error: "Upstream image fetch failed." });
    } finally {
      clearTimeout(timer);
    }
  })
);

app.post(
  "/api/auth/telegram",
  wrap(async (req, res) => {
    const guard = assertNoClientFinancialOverrides(req.body, { forbidAmount: true });
    if (!guard.ok) {
      return res.status(403).json({ error: guard.error });
    }

    const auth = resolveRequestTelegramUser(req, req.body?.user, null, { allowWebBootstrap: true });
    if (auth.error) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const resolvedUser = auth.user;

    let db = await loadDb({ bypassCache: true });
    const telegramId = String(resolvedUser.id);
    const existing = db.users.find((u) => String(u.telegramId) === telegramId);
    const needsMutation =
      !existing ||
      Boolean(resolvedUser.first_name && existing.firstName !== resolvedUser.first_name) ||
      (resolvedUser.last_name !== undefined && existing.lastName !== resolvedUser.last_name) ||
      (resolvedUser.username !== undefined && existing.username !== resolvedUser.username);

    let user = existing;
    if (needsMutation) {
      const result = await mutateDb((draft) => {
        const upserted = upsertUser(draft, resolvedUser);
        db = draft;
        return { user: upserted.user, save: upserted.changed };
      });
      user = result.user;
    }

    const sessionToken = issueBuyerSessionToken(resolvedUser, auth.verified);
    setSessionCookie(res, sessionToken);

    return res.json({
      user: sanitizeUserProfile(user),
      orders: getUserOrders(db, user.telegramId),
      deposits: getUserDeposits(db, user.telegramId),
      sessionToken,
      authMode: getBotToken() ? "hmac" : "signed-session"
    });
  })
);

function classifyProductSupplier(product) {
  if (
    product?.supplier === "bulkepin" ||
    product?.fulfillmentType === "auto_bulkepin" ||
    String(product?.bulkepinProductKey || product?.bulkepinCategoryId || "").trim()
  ) {
    return { key: "bulkepin", label: "Bulk Epin" };
  }
  if (product?.fulfillmentType === "auto_cheaptools" || Number(product?.cheaptoolsVariantId) > 0) {
    return { key: "cheaptools", label: "CheapTools" };
  }
  if (product?.fulfillmentType === "auto_fazercards" || String(product?.fazercardsCategoryId || "").trim()) {
    return { key: "fazercards", label: "FazerCards" };
  }
  return { key: "manual", label: "Manual / Gemini" };
}

function hasNonFazerCardsBackupMapping(product) {
  if (!product) return false;
  if (Number(product.cheaptoolsVariantId) > 0) return true;
  if (String(product.bulkepinProductKey || product.bulkepinCategoryId || "").trim()) return true;
  if (Array.isArray(product.packages)) {
    return product.packages.some(
      (pkg) =>
        pkg &&
        pkg.active !== false &&
        Boolean(String(pkg.bulkepinProductKey || pkg.bulkepinCategoryId || "").trim())
    );
  }
  return false;
}

function isProductHiddenBySupplierKillSwitch(product, supplierVisibility, fazercardsEnabled = true) {
  const supplier = classifyProductSupplier(product);
  if (supplier.key === "cheaptools" && supplierVisibility?.hideCheapTools) return true;
  if (supplier.key === "fazercards") {
    if (supplierVisibility?.hideFazerCards) return true;
    if (!fazercardsEnabled && !hasNonFazerCardsBackupMapping(product)) return true;
  }
  return false;
}

function getStorefrontVisibleProducts(db) {
  const supplierVisibility = getSupplierVisibilityFromDb(db);
  const fazercardsEnabled = isFazerCardsEnabledInDb(db);
  const allCategories = getCategoriesFromDb(db);
  const visibleCategories = allCategories.filter((c) => c.visible);
  const catByLower = new Map();
  for (const c of allCategories) {
    if (c.name) catByLower.set(c.name.toLowerCase(), c);
    if (c.slug) catByLower.set(c.slug.toLowerCase(), c);
  }
  const gamesPassesVisible = catByLower.get("games & passes")?.visible !== false;

  let hiddenRegionalCount = 0;
  let products = [];
  for (const p of db.products || []) {
    if (p.visible === false) continue;
    if (isProductHiddenBySupplierKillSwitch(p, supplierVisibility, fazercardsEnabled)) continue;

    const catKey = String(p.category || "").trim().toLowerCase();
    const catSlug = slugify(catKey);
    const catRec = catByLower.get(catKey) || catByLower.get(catSlug);
    const isLegacyGameCat = catKey === "game currencies" || catKey === "game passes";
    if (catRec && !catRec.visible && !(isLegacyGameCat && gamesPassesVisible)) {
      continue;
    }

    const activePkgs = Array.isArray(p.packages)
      ? p.packages.filter((pkg) => pkg && pkg.active !== false)
      : [];
    if (Array.isArray(p.packages) && p.packages.length > 0 && activePkgs.length === 0) {
      continue;
    }

    const regionCheck = evaluateRegionCompatibility(p);
    if (!regionCheck.allowed) {
      hiddenRegionalCount++;
      continue;
    }
    const decorated = decorateProductWithStock(p, db, {
      onlyActivePackages: true
    });
    if (Array.isArray(p.packages) && p.packages.length > 0 && decorated.packages.length === 0) {
      continue;
    }
    const pricedPackages = (decorated.packages || []).map((pkg) => {
      const resolved = resolveCustomerSellingPrice(decorated, pkg, db);
      return {
        ...pkg,
        priceEtb: resolved.priceEtb,
        ...(resolved.compareAtPriceEtb ? { compareAtPriceEtb: resolved.compareAtPriceEtb } : {}),
        isOnSale: resolved.isOnSale
      };
    });
    const prodResolved = resolveCustomerSellingPrice(decorated, pricedPackages[0] || null, db);
    products.push({
      ...decorated,
      priceEtb: prodResolved.priceEtb,
      ...(prodResolved.compareAtPriceEtb
        ? { compareAtPriceEtb: prodResolved.compareAtPriceEtb }
        : {}),
      packages: pricedPackages,
      region: p.region || regionCheck.region
    });
  }

  const curated = curateStorefrontProducts(products);
  return {
    products: curated.products,
    visibleCategories,
    hiddenRegionalCount,
    hiddenGamesCount: curated.hiddenGamesCount
  };
}

function stripWholesaleFieldsForPublic(product) {
  if (!product || typeof product !== "object") return product;
  const {
    baseCostUsd: _bc,
    wholesaleUsd: _w,
    costUsd: _cu,
    costEtb: _ce,
    sourceUsd: _su,
    sourceEtb: _se,
    supplierPriceUsd: _spu,
    ...safeProd
  } = product;
  if (Array.isArray(safeProd.packages)) {
    safeProd.packages = safeProd.packages.map((pkg) => {
      if (!pkg || typeof pkg !== "object") return pkg;
      const {
        baseCostUsd: _pbc,
        wholesaleUsd: _pw,
        costUsd: _pcu,
        costEtb: _pce,
        sourceUsd: _psu,
        sourceEtb: _pse,
        supplierPriceUsd: _pspu,
        ...safePkg
      } = pkg;
      return safePkg;
    });
  }
  return safeProd;
}

function attachProductStats(db, product) {
  const sold = (db.orders || []).filter(
    (o) => o.productId === product.id && o.status === "Delivered"
  ).length;
  const views = Number(db.productViews?.[product.id] || 0);

  return {
    ...product,
    stats: {
      views,
      sold
    }
  };
}

function setNoStoreHeaders(res) {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
}

// Admin TOTP + Recovery Token + HttpOnly Session endpoints (mounted BEFORE requireAdmin)
registerAdminAuthRoutes(app, {
  wrap,
  getClientIp,
  getAdminToken,
  isAdminBearerRequest,
  resolveRequestTelegramUser,
  loadDb
});

// Defense-in-depth: EVERY other /api/admin/* route requires valid admin session cookie or ADMIN_TOKEN.
app.use("/api/admin", (req, res, next) => {
  setNoStoreHeaders(res);
  return requireAdmin(req, res, next);
});

// Lightweight cached storefront category summary (metadata + item counts only;
// does NOT ship all 280+ packages). Cached in Upstash Redis (15m TTL) + Vercel Edge CDN.
app.get(
  "/api/categories",
  wrap(async (req, res) => {
    const forceRefresh = req.query?.refresh === "1";

    if (!forceRefresh) {
      const cached = await getRedisJsonCache(CATEGORIES_CACHE_KEY);
      if (cached && Array.isArray(cached.categories) && cached.categories.length > 0) {
        res.removeHeader("Pragma");
        res.removeHeader("Expires");
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        res.setHeader("X-BirrDrop-Cache", "HIT");
        return res.json(cached);
      }
    }

    const catalogDb = await loadCatalogOnly({ bypassCache: forceRefresh });
    const {
      products: visibleStoreProducts,
      visibleCategories
    } = getStorefrontVisibleProducts(catalogDb);
    const categories = buildStorefrontCategorySummaries(visibleStoreProducts, visibleCategories);
    const storefrontFilters = getStorefrontFiltersFromDb(catalogDb).filter(
      (f) => f.visible !== false
    );
    const payload = {
      categories,
      storefrontFilters,
      totalItems: categories.reduce((sum, c) => sum + c.itemCount, 0),
      totalPackages: categories.reduce((sum, c) => sum + c.packageCount, 0),
      cachedAt: new Date().toISOString()
    };

    if (payload.categories.length > 0 && payload.totalItems > 0) {
      res.removeHeader("Pragma");
      res.removeHeader("Expires");
      res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      await setRedisJsonCache(CATEGORIES_CACHE_KEY, payload, 900);
      res.setHeader("X-BirrDrop-Cache", "MISS");
    } else {
      setNoStoreHeaders(res);
      res.setHeader("X-BirrDrop-Cache", "BYPASS-EMPTY");
    }
    return res.json(payload);
  })
);

app.get(
  "/api/products",
  wrap(async (req, res) => {
    const { category, categoryId, q, fresh } = req.query;
    const cleanQuery = String(q || "").trim();
    const cleanCatId = String(categoryId || "").trim().toLowerCase();
    const cleanLegacyCat = String(category || "").trim();
    const isFreshRequest = fresh === "1" || fresh === "true";
    const isCacheablePublicRead =
      !isFreshRequest &&
      !cleanQuery &&
      (!cleanLegacyCat || cleanLegacyCat === "All");

    // Enqueue TTL-gated supplier stock sync asynchronously via Upstash QStash
    // ONLY on normal storefront browsing — NEVER on pre-checkout `?fresh=1` stock re-checks
    // so checkout never triggers a concurrent inline catalog sync on the same serverless instance.
    if (!isFreshRequest) {
      enqueueJob(
        "sync-suppliers",
        { ttlMs: SUPPLIER_SYNC_TTL_MS },
        {
          deduplicationId: buildTimeBucketDedupId("sync-suppliers", 900, "global"),
          retries: 3,
          fallbackFn: () =>
            ensureFreshSupplierStock({ ttlMs: SUPPLIER_SYNC_TTL_MS, skipUnconfigured: true })
        }
      ).catch(() => {});
    }

    const productCacheKey = isCacheablePublicRead
      ? cleanCatId && cleanCatId !== "all"
        ? `${PRODUCTS_CACHE_KEY_PREFIX}cat:${cleanCatId}`
        : `${PRODUCTS_CACHE_KEY_PREFIX}all`
      : null;

    if (isCacheablePublicRead && productCacheKey) {
      const cached = await getRedisJsonCache(productCacheKey);
      if (cached && Array.isArray(cached.products) && cached.products.length > 0) {
        res.removeHeader("Pragma");
        res.removeHeader("Expires");
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        res.setHeader("X-BirrDrop-Cache", "HIT");
        return res.json(cached);
      }
    }

    const db = await loadDb({ bypassCache: isFreshRequest });
    db.productViews = await getAllProductViews(db.productViews);
    const {
      products: visibleStoreProducts,
      visibleCategories,
      hiddenRegionalCount,
      hiddenGamesCount
    } = getStorefrontVisibleProducts(db);
    let products = visibleStoreProducts;
    if (hiddenRegionalCount > 0) {
      metric("catalog.regional_filtered", hiddenRegionalCount, { vendor: "storefront" });
    }
    if (hiddenGamesCount > 0) {
      metric("catalog.games_curated_hidden", hiddenGamesCount, { vendor: "storefront" });
    }

    // Respect Admin sortOrder (products without explicit sortOrder keep their relative position)
    products = products
      .map((p, idx) => ({ p, idx }))
      .sort((a, b) => {
        const ao = Number.isFinite(Number(a.p.sortOrder)) && a.p.sortOrder !== null ? Number(a.p.sortOrder) : 9999;
        const bo = Number.isFinite(Number(b.p.sortOrder)) && b.p.sortOrder !== null ? Number(b.p.sortOrder) : 9999;
        if (ao !== bo) return ao - bo;
        return a.idx - b.idx;
      })
      .map((x) => x.p);

    if (cleanCatId && cleanCatId !== "all") {
      products = filterProductsByStorefrontCategory(products, cleanCatId, visibleCategories);
    }

    if (cleanLegacyCat && cleanLegacyCat !== "All") {
      if (cleanLegacyCat === "Games & Passes") {
        products = products.filter((p) =>
          ["Games & Passes", "Game Currencies", "Game Passes"].includes(p.category)
        );
      } else {
        products = products.filter((p) => p.category === cleanLegacyCat);
      }
    }
    if (cleanQuery) {
      const query = cleanQuery.toLowerCase();
      products = products.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          p.category.toLowerCase().includes(query) ||
          p.packages.some((pkg) => pkg.label.toLowerCase().includes(query))
      );
    }

    const storefrontCategories = [
      "All",
      ...(visibleCategories.length > 0
        ? visibleCategories.map((c) => c.name)
        : CATEGORIES.filter((c) => c !== "All"))
    ];
    const storefrontFilters = getStorefrontFiltersFromDb(db).filter((f) => f.visible !== false);
    const automation = getAutomationSettingsFromDb(db);

    const payload = {
      products: products.map((p) => stripWholesaleFieldsForPublic(attachProductStats(db, p))),
      categories: storefrontCategories,
      categoryRecords: visibleCategories,
      storefrontFilters,
      launchPromo: {
        enabled: Boolean(automation.launchPromoEnabled),
        text: automation.launchPromoText
      },
      maintenanceMode: Boolean(automation.maintenanceMode),
      stockSyncedAt: db.settings?.stockSync?.lastSyncedAt || null,
      filteredOutCount: hiddenRegionalCount
    };

    if (isCacheablePublicRead && productCacheKey && payload.products.length > 0) {
      res.removeHeader("Pragma");
      res.removeHeader("Expires");
      res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      await setRedisJsonCache(productCacheKey, payload, 600);
      res.setHeader("X-BirrDrop-Cache", "MISS");
    } else {
      setNoStoreHeaders(res);
      if (isCacheablePublicRead && payload.products.length === 0) {
        res.setHeader("X-BirrDrop-Cache", "BYPASS-EMPTY");
      }
    }

    res.json(payload);
  })
);

app.post(
  "/api/products/:id/view",
  wrap(async (req, res) => {
    const productId = String(req.params.id || "").trim();
    if (!productId) return res.status(400).json({ error: "productId is required." });

    const catalog = await loadCatalogOnly();
    const exists = (catalog.products || []).some((p) => p.id === productId);
    if (!exists) return res.status(404).json({ error: "Product not found." });

    const views = await incrementProductView(productId);
    return res.json({ views });
  })
);

app.post(
  "/api/lookup-account",
  wrap(async (req, res) => {
    const { productId, accountId, userId, zoneId, server, region, fields } = req.body || {};
    if (!productId) {
      return res.status(400).json({ error: "productId is required." });
    }
    const catalog = await loadCatalogOnly();
    const product = (catalog.products || []).find((p) => p.id === productId);
    if (!product) {
      return res.status(404).json({ error: "Product not found." });
    }
    const hasRequiredFields =
      Array.isArray(product.requiredFields) && product.requiredFields.length > 0;
    const needsId = Boolean(
      hasRequiredFields || (product.requiresId ?? product.inputType !== "none")
    );
    if (!needsId) {
      return res.status(400).json({ error: "This product does not require an account ID." });
    }

    const fieldsObj =
      fields && typeof fields === "object" && !Array.isArray(fields) ? fields : null;
    const derivedUserId =
      userId ||
      fieldsObj?.player_id ||
      fieldsObj?.user_id ||
      fieldsObj?.uid ||
      fieldsObj?.account_id ||
      fieldsObj?.character_id ||
      "";
    const derivedZoneId =
      zoneId || fieldsObj?.zone_id || fieldsObj?.server_id || "";
    const derivedServer = server || fieldsObj?.server || "";

    const result = await lookupAccount(product, {
      accountId: accountId || derivedUserId,
      userId: derivedUserId,
      zoneId: derivedZoneId,
      server: derivedServer,
      region
    });
    if (!result.ok) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    return res.json({
      ok: true,
      verified: Boolean(result.account?.nickname && !result.account?.formatOnly),
      nickname: result.account?.nickname || null,
      region: result.account?.region || null,
      account: result.account
    });
  })
);

app.post(
  "/api/orders",
  wrap(async (req, res) => {
    const startedAt = performance.now();
    const overrideCheck = assertNoClientFinancialOverrides(req.body, { forbidAmount: true });
    if (!overrideCheck.ok) {
      metric("orders.created", 1, { outcome: "rejected" });
      return res.status(403).json({ error: overrideCheck.error });
    }

    const {
      telegramId: bodyTelegramId,
      user: bodyUser,
      productId,
      packageId,
      quantity,
      targetAccount: rawTargetAccount = "",
      userId: bodyUserId = "",
      zoneId: bodyZoneId = "",
      server: bodyServer = "",
      fields: rawBodyFields = null,
      verifiedNickname = "",
      idempotencyKey: bodyIdempotencyKey = ""
    } = req.body || {};

    const rawCheckoutIdemp = String(
      req.get("idempotency-key") || bodyIdempotencyKey || ""
    ).trim();
    const checkoutIdempotencyKey = /^[a-zA-Z0-9._:-]{8,128}$/.test(rawCheckoutIdemp)
      ? rawCheckoutIdemp
      : null;

    if (rawBodyFields !== null && rawBodyFields !== undefined && (typeof rawBodyFields !== "object" || Array.isArray(rawBodyFields))) {
      metric("orders.created", 1, { outcome: "rejected" });
      return res.status(400).json({ error: "fields must be a key-value object." });
    }
    const cleanOrderFields = {};
    if (rawBodyFields && typeof rawBodyFields === "object") {
      for (const [k, v] of Object.entries(rawBodyFields)) {
        const ck = String(k || "").trim();
        const cv = String(v ?? "").trim();
        if (ck && cv) cleanOrderFields[ck] = cv;
      }
    }
    const hasCleanOrderFields = Object.keys(cleanOrderFields).length > 0;

    const cleanUid = String(bodyUserId || "").trim();
    const cleanZone = String(bodyZoneId || "").replace(/[()\s]/g, "").trim();
    const cleanServer = String(bodyServer || "").trim();
    const targetAccount =
      String(rawTargetAccount || "").trim() ||
      (cleanUid && cleanZone
        ? `${cleanUid} (${cleanZone})`
        : cleanUid && cleanServer
        ? `${cleanUid} (${cleanServer})`
        : cleanUid) ||
      (hasCleanOrderFields ? Object.values(cleanOrderFields).join(" · ") : "");

    if (quantity !== undefined) {
      const qNum = Number(quantity);
      if (typeof quantity === "boolean" || !Number.isInteger(qNum) || qNum !== 1) {
        metric("orders.created", 1, { outcome: "rejected" });
        return res.status(400).json({ error: "Order quantity must be 1." });
      }
    }

    const auth = resolveRequestTelegramUser(req, bodyUser, bodyTelegramId);
    if (auth.error) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const resolvedTelegramId = String(auth.user.id);
    if (!resolvedTelegramId || !productId || !packageId) {
      metric("orders.created", 1, { outcome: "rejected" });
      return res.status(400).json({ error: "telegramId, productId, and packageId are required." });
    }

    // Real-time pre-checkout supplier availability / quote check BEFORE touching wallet or creating an order
    let resolvedSupplierRoute = null;
    let bulkEpinQuoteInsufficientBalance = false;
    try {
      const preCatalog = await loadCatalogOnly({ bypassCache: true });
      const preProduct = (preCatalog.products || []).find((p) => p.id === productId);
      const prePkg = preProduct?.packages?.find((item) => item.id === packageId);
      if (preProduct && prePkg) {
        if (preProduct.visible === false || prePkg.active === false) {
          metric("orders.created", 1, { outcome: "rejected" });
          return res.status(400).json({ error: "This item is currently unavailable." });
        }
        if (preProduct.manualOutOfStock === true) {
          metric("orders.created", 1, { outcome: "out_of_stock" });
          return res.status(400).json({ error: "This item is currently out of stock." });
        }
        if (prePkg.manualOutOfStock === true) {
          metric("orders.created", 1, { outcome: "out_of_stock" });
          return res.status(400).json({ error: "Selected package is currently out of stock." });
        }
        const fazercardsEnabled = isFazerCardsEnabledInDb(preCatalog);
        const preBeMap = resolveBulkEpinMapping(preProduct, prePkg);
        const preFcMap = resolveFazerCardsMapping(preProduct, prePkg);

        const tryBulkEpinQuote = async (mapping) => {
          const quotePayload = buildBulkEpinOrderParams(mapping, {
            targetAccount,
            fields: hasCleanOrderFields ? cleanOrderFields : null,
            quantity: 1
          });
          return quoteBulkEpinOrder(quotePayload);
        };

        // Validate dynamic requiredFields for Bulk Epin products BEFORE quoting or deducting wallet
        if (preBeMap.enabled && Array.isArray(preBeMap.requiredFields) && preBeMap.requiredFields.length > 0) {
          const builtPre = buildBulkEpinOrderParams(preBeMap, {
            targetAccount,
            fields: hasCleanOrderFields ? cleanOrderFields : null,
            quantity: 1
          });
          const effectiveFields = builtPre.params?.fields || builtPre.fields || {};
          for (const rf of preBeMap.requiredFields) {
            if (rf.required !== false && !String(effectiveFields[rf.key] || "").trim()) {
              metric("orders.created", 1, { outcome: "rejected" });
              return res.status(400).json({
                error: `${rf.label || rf.key} is required.`
              });
            }
          }
        }

        if (preBeMap.enabled) {
          const qRes = await tryBulkEpinQuote(preBeMap);
          if (qRes.insufficientBalance && qRes.available !== false) {
            bulkEpinQuoteInsufficientBalance = true;
            resolvedSupplierRoute = "bulkepin";
          } else if (!qRes.ok || !qRes.canPay) {
            metric("orders.created", 1, {
              outcome: qRes.transient ? "bulkepin_transient" : "bulkepin_unavailable"
            });
            metric("orders.duration_ms", performance.now() - startedAt);
            return res.status(qRes.transient ? 503 : 409).json({
              code: qRes.transient ? "SUPPLIER_TEMPORARILY_BUSY" : "SKU_UNAVAILABLE",
              error: qRes.transient
                ? "Supplier temporarily busy — please try again in a moment."
                : "Currently unavailable — please try again later."
            });
          } else {
            resolvedSupplierRoute = "bulkepin";
          }
        } else if (preFcMap.enabled) {
          if (!fazercardsEnabled) {
            // FazerCards Shutdown Toggle is OFF: route straight to Bulk Epin if mapped, else block
            if (preBeMap.failoverReady) {
              const qRes = await tryBulkEpinQuote(preBeMap);
              if (qRes.insufficientBalance && qRes.available !== false) {
                bulkEpinQuoteInsufficientBalance = true;
                resolvedSupplierRoute = "bulkepin";
              } else if (qRes.ok && qRes.canPay) {
                resolvedSupplierRoute = "bulkepin";
              } else {
                metric("orders.created", 1, { outcome: "bulkepin_unavailable" });
                metric("orders.duration_ms", performance.now() - startedAt);
                return res.status(qRes.transient ? 503 : 409).json({
                  code: qRes.transient ? "SUPPLIER_TEMPORARILY_BUSY" : "SKU_UNAVAILABLE",
                  error: "Currently unavailable — please try again later."
                });
              }
            } else {
              metric("orders.created", 1, { outcome: "fazercards_disabled" });
              metric("orders.duration_ms", performance.now() - startedAt);
              return res.status(503).json({
                code: "FAZERCARDS_DISABLED",
                error: "This supplier is temporarily unavailable. Please try again later."
              });
            }
          } else {
            const avail = await checkFazerCardsSkuAvailability(
              preFcMap,
              preCatalog.fazercardsConfig || {}
            ).catch(() => ({ available: false }));
            if (avail.available) {
              resolvedSupplierRoute = "fazercards";
            } else if (preBeMap.failoverReady) {
              // Optional FazerCards -> Bulk Epin failover when FazerCards is OOS or errors
              const qRes = await tryBulkEpinQuote(preBeMap);
              if (qRes.insufficientBalance && qRes.available !== false) {
                bulkEpinQuoteInsufficientBalance = true;
                resolvedSupplierRoute = "bulkepin";
              } else if (qRes.ok && qRes.canPay) {
                resolvedSupplierRoute = "bulkepin";
              } else {
                metric("orders.created", 1, { outcome: "fazercards_unavailable" });
                metric("orders.duration_ms", performance.now() - startedAt);
                return res.status(409).json({
                  code: "SKU_UNAVAILABLE",
                  error: "Currently unavailable — please try again later."
                });
              }
            } else {
              metric("orders.created", 1, { outcome: "fazercards_unavailable" });
              metric("orders.duration_ms", performance.now() - startedAt);
              return res.status(409).json({
                code: "SKU_UNAVAILABLE",
                error: "Currently unavailable — please try again later."
              });
            }
          }
        }
      }
    } catch (availErr) {
      console.warn("[orders] Pre-checkout supplier availability check failed:", availErr?.message || availErr);
      metric("orders.created", 1, { outcome: "supplier_unavailable" });
      metric("orders.duration_ms", performance.now() - startedAt);
      return res.status(503).json({
        code: "SKU_UNAVAILABLE",
        error: "Currently unavailable — please try again later."
      });
    }

    const checkoutRedisKey = checkoutIdempotencyKey
      ? `birrdrop:checkout:${resolvedTelegramId}:${checkoutIdempotencyKey}`
      : null;

    const lockRes = await withRedisLock(`birrdrop:lock:wallet:${resolvedTelegramId}`, 15, async () => {
      // Redis-backed checkout idempotency check (survives transient DB races / retries for 10m)
      if (checkoutRedisKey) {
        const priorReceipt = await getRedisDurableJson(checkoutRedisKey).catch(() => null);
        if (priorReceipt?.orderId) {
          const snap = await loadDb({ bypassCache: true }).catch(() => null);
          const existingDup = (snap?.orders || []).find(
            (o) => o && String(o.id) === String(priorReceipt.orderId)
          );
          if (existingDup) {
            const existingUser = (snap?.users || []).find(
              (u) => String(u.telegramId) === resolvedTelegramId
            );
            const existingProd =
              (snap?.products || []).find((p) => p.id === existingDup.productId) || null;
            return {
              save: false,
              deduplicated: true,
              status: 200,
              fulfillmentType: existingDup.fulfillmentType,
              autoBuyDispatch: null,
              productSnapshot: existingProd,
              body: {
                deduplicated: true,
                order: sanitizeOrderForCustomer(existingDup, existingProd),
                walletBalance: existingUser ? existingUser.walletBalance : null
              }
            };
          }
          return {
            save: false,
            status: 409,
            code: "DUPLICATE_CHECKOUT",
            error: "This checkout request was already submitted. Check your Orders tab before retrying."
          };
        }
      }

      const out = await mutateDb((db) => {
        if (getAutomationSettingsFromDb(db).maintenanceMode) {
          metric("orders.created", 1, { outcome: "maintenance" });
          return {
            save: false,
            status: 503,
            code: "MAINTENANCE_MODE",
            error: "Store is currently in Maintenance Mode. New checkouts are temporarily paused."
          };
        }

        let user = db.users.find((u) => String(u.telegramId) === resolvedTelegramId);
        if (!user && auth.verified) {
          user = upsertUser(db, { ...auth.user, id: resolvedTelegramId }).user;
        }
        if (!user) {
          return { save: false, status: 404, error: "User wallet not found. Please refresh session." };
        }
        if (user.isBlocked) {
          metric("orders.created", 1, { outcome: "blocked_user" });
          return {
            save: false,
            status: 403,
            code: "USER_BLOCKED",
            error: "Your account is currently blocked from placing orders. Please contact support."
          };
        }

        // Client checkout idempotency: if a retry or double-tap submits the exact same checkout
        // idempotencyKey for this buyer, return the existing order with zero second debit or dispatch.
        if (checkoutIdempotencyKey) {
          const existingDup = (db.orders || []).find(
            (o) =>
              o &&
              String(o.telegramId) === resolvedTelegramId &&
              o.checkoutIdempotencyKey === checkoutIdempotencyKey
          );
          if (existingDup) {
            const existingProd = (db.products || []).find((p) => p.id === existingDup.productId) || null;
            return {
              save: false,
              deduplicated: true,
              status: 200,
              fulfillmentType: existingDup.fulfillmentType,
              autoBuyDispatch: null,
              productSnapshot: existingProd,
              body: {
                deduplicated: true,
                order: sanitizeOrderForCustomer(existingDup, existingProd),
                walletBalance: user.walletBalance
              }
            };
          }
        }

        const product = db.products.find((p) => p.id === productId);
        if (!product) {
          return { save: false, status: 404, error: "Product not found." };
        }
        const supplierVisibility = getSupplierVisibilityFromDb(db);
        const fazercardsEnabled = isFazerCardsEnabledInDb(db);
        if (isProductHiddenBySupplierKillSwitch(product, supplierVisibility, fazercardsEnabled)) {
          return {
            save: false,
            status: 503,
            error: "This product is temporarily unavailable. Please try again later."
          };
        }

        // Strict server-side regional compatibility check across all vendors
        const regionCheck = evaluateRegionCompatibility(product);
        if (!regionCheck.allowed) {
          metric("orders.region_blocked", 1, {
            vendor: product.fulfillmentType || "manual",
            region: regionCheck.region
          });
          return { save: false, status: 403, error: regionCheck.reason };
        }

        const isSdkActivationProduct =
          product.productType === "gemini-3m" ||
          product.id === "gemini-pro-3m" ||
          product.inputType === "gemini_account" ||
          /\b(cdk|sdk|gemini\s*(?:ai\s*)?pro|google\s+ai\s+pro)\b/i.test(product.name || "");

        const stockInfo = computeProductAvailableStock(product, db);
        if (stockInfo.availableStock <= 0 || !stockInfo.inStock) {
          return { save: false, status: 400, error: "This item is currently out of stock." };
        }

        const pkg = product.packages.find((item) => item.id === packageId);
        if (!pkg) {
          return { save: false, status: 404, error: "Selected package not found." };
        }
        if (pkg.active === false) {
          return { save: false, status: 400, error: "Selected package is currently unavailable." };
        }
        const pkgStockInfo = stockInfo.packageStocks.get(pkg.id);
        if (pkgStockInfo && (!pkgStockInfo.inStock || pkgStockInfo.stock <= 0)) {
          return { save: false, status: 400, error: "Selected package is currently out of stock." };
        }
        const serverPriceEtb = resolveCustomerSellingPrice(product, pkg, db).priceEtb;
        if (!isStrictPositiveFiniteNumber(serverPriceEtb)) {
          return { save: false, status: 400, error: "Product pricing is invalid. Please contact support." };
        }

        // SDK/Gemini products no longer collect inline credentials at checkout — customers redeem post-purchase at /redeem
        const needsId = isSdkActivationProduct
          ? false
          : Boolean(product.requiresId ?? product.inputType !== "none");
        const trimmedTarget = String(targetAccount || "").trim();
        if (needsId && !trimmedTarget) {
          return { save: false, status: 400, error: `${product.inputLabel || "Account ID"} is required.` };
        }

        const currentBalance = Number(user.walletBalance);
        if (!Number.isFinite(currentBalance) || currentBalance < serverPriceEtb) {
          return {
            save: false,
            status: 400,
            error: `Insufficient wallet balance. Need ${serverPriceEtb.toLocaleString()} ETB, have ${Math.max(0, Number.isFinite(currentBalance) ? currentBalance : 0).toLocaleString()} ETB.`
          };
        }

        // Atomic balance deduction + stock decrement + order insertion before saving.
        const automationSettings = getAutomationSettingsFromDb(db);
        const autoBuyEnabled = Boolean(automationSettings.autoBuyOrders);

        user.walletBalance = Number((currentBalance - serverPriceEtb).toFixed(2));
        const remainingProductStock = decrementProductStockOnOrder(product, pkg, db);
        const isAutoCheapTools =
          product.fulfillmentType === "auto_cheaptools" &&
          Number.isFinite(Number(product.cheaptoolsVariantId)) &&
          Number(product.cheaptoolsVariantId) > 0;
        const bulkepinMap = resolveBulkEpinMapping(product, pkg);
        const fazercardsMap = resolveFazerCardsMapping(product, pkg);
        const isAutoBulkEpin =
          !isAutoCheapTools &&
          (resolvedSupplierRoute === "bulkepin" || bulkepinMap.enabled);
        const isAutoFazerCards =
          !isAutoCheapTools &&
          !isAutoBulkEpin &&
          fazercardsEnabled &&
          fazercardsMap.enabled;
        const cleanNick = String(verifiedNickname || "").trim().slice(0, 80);
        const requestedEmail = String(req.body?.customerEmail || req.body?.customer_email || "").trim() || null;
        const wholesaleUsd =
          Number.isFinite(Number(pkg.wholesaleUsd)) && Number(pkg.wholesaleUsd) > 0
            ? Number(pkg.wholesaleUsd)
            : null;
        const nowIso = new Date().toISOString();
        const buyerName = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Buyer";

        let initialStatus = "pending_approval";
        let initialNote = "Payment held safely — awaiting admin approval before dispatch.";
        let initialSdkCode = null;
        let initialVoucherCode = null;
        let initialFulfilledAt = null;
        let initialAutoFulfilled = false;
        let autoBuyDispatch = null;

        let initialHoldReason = null;
        let initialAutoBuyFailed = false;
        let initialAutoBuyError = null;
        let initialPreCreationFail = false;

        if (autoBuyEnabled) {
          if (isAutoCheapTools) {
            initialStatus = "Processing";
            initialNote = "Order confirmed — preparing your digital item.";
            autoBuyDispatch = {
              vendor: "cheaptools",
              variantId: Number(product.cheaptoolsVariantId),
              customerEmail: requestedEmail || trimmedTarget || ""
            };
          } else if (isAutoBulkEpin) {
            initialStatus = "Processing";
            initialNote = "Order confirmed — preparing your digital item.";
            if (bulkEpinQuoteInsufficientBalance) {
              initialHoldReason = HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE;
              initialAutoBuyFailed = true;
              initialAutoBuyError = "Insufficient supplier balance";
              initialPreCreationFail = true;
            } else {
              autoBuyDispatch = {
                vendor: "bulkepin",
                bulkepinMap,
                fields: hasCleanOrderFields ? cleanOrderFields : null,
                targetAccount: trimmedTarget
              };
            }
          } else if (isAutoFazerCards) {
            initialStatus = "Processing";
            initialNote = "Order confirmed — preparing your digital item.";
            autoBuyDispatch = {
              vendor: "fazercards",
              fazercardsMap,
              bulkepinFallback: bulkepinMap.failoverReady ? bulkepinMap : null,
              targetAccount: trimmedTarget
            };
          } else if (isSdkActivationProduct) {
            initialStatus = "Delivered";
            initialSdkCode = generateVoucherCode("BDSDK");
            initialVoucherCode = initialSdkCode;
            initialFulfilledAt = nowIso;
            initialAutoFulfilled = true;
            initialNote = "Delivered automatically — copy your SDK Activation Code and open /redeem.";
          } else if (product.deliveryType === "Instant Code") {
            initialStatus = "Delivered";
            initialVoucherCode = generateVoucherCode(product?.voucherPrefix || "DROP");
            initialFulfilledAt = nowIso;
            initialAutoFulfilled = true;
            initialNote = "Delivered automatically (Auto-Buy).";
          } else {
            initialStatus = "Processing";
            initialNote = "Payment confirmed — processing fulfillment.";
          }
        }

        const orderId = `ORD-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
        const order = {
          id: orderId,
          telegramId: String(user.telegramId),
          buyerName,
          buyerUsername: user.username || "",
          productId: product.id,
          productName: product.name,
          category: product.category,
          packageId: pkg.id,
          packageLabel: pkg.label,
          priceEtb: serverPriceEtb,
          wholesaleUsd,
          deliveryType: product.deliveryType,
          fulfillmentType: isAutoCheapTools
            ? "auto_cheaptools"
            : isAutoBulkEpin
            ? "auto_bulkepin"
            : isAutoFazerCards
            ? "auto_fazercards"
            : product.fulfillmentType || "manual",
          targetAccount: !needsId ? "Instant Digital Delivery" : trimmedTarget,
          customerEmail: requestedEmail,
          verifiedNickname: needsId && cleanNick ? cleanNick : null,
          status: initialStatus,
          fulfillmentState:
            initialStatus === "Delivered"
              ? FULFILLMENT_STATES.COMPLETED
              : FULFILLMENT_STATES.PENDING,
          holdReason: initialHoldReason,
          dispatchAttempts: 0,
          dispatchClaimedAt: null,
          dispatchToken: null,
          dispatchFailedPreCreation: initialPreCreationFail,
          ...(checkoutIdempotencyKey ? { checkoutIdempotencyKey } : {}),
          autoFulfilled: initialAutoFulfilled,
          autoBuyFailed: initialAutoBuyFailed,
          autoBuyError: initialAutoBuyError,
          voucherCode: initialVoucherCode,
          sdkCode: initialSdkCode,
          redemptionRequired: isSdkActivationProduct,
          redeemUrl: product.redeemUrl || null,
          supplierRedeemUrl: product.supplierRedeemUrl || null,
          cheaptoolsOrderId: null,
          walletRefunded: false,
          createdAt: nowIso,
          approvedAt: autoBuyEnabled ? nowIso : null,
          processingAt: initialStatus === "Processing" ? nowIso : null,
          fulfilledAt: initialFulfilledAt,
          note: initialNote,
          ...(isAutoCheapTools
            ? {
                cheaptools: {
                  variantId: Number(product.cheaptoolsVariantId),
                  productId: product.cheaptoolsProductId ? Number(product.cheaptoolsProductId) : null,
                  quantity: 1,
                  costUsd: wholesaleUsd,
                  status: autoBuyEnabled ? "pending" : "pending",
                  orderId: null,
                  deliveredCode: null,
                  error: null,
                  message: null,
                  dispatchedAt: null,
                  updatedAt: nowIso
                }
              }
            : {}),
          ...(isAutoBulkEpin
            ? {
                bulkepin: {
                  kind: bulkepinMap.kind,
                  productKey: bulkepinMap.productKey,
                  offerId: bulkepinMap.offerId,
                  fieldKey: bulkepinMap.fieldKey,
                  ...(hasCleanOrderFields ? { fields: cleanOrderFields } : {}),
                  idempotencyKey: `birrdrop-${orderId}`,
                  orderId: null,
                  status: initialHoldReason
                    ? "held_insufficient_balance"
                    : autoBuyEnabled
                    ? "pending"
                    : "pending_approval",
                  dispatchedAt: null,
                  codes: null,
                  delivery: null,
                  error: initialAutoBuyError,
                  updatedAt: nowIso
                }
              }
            : {}),
          ...(isAutoFazerCards
            ? {
                fazercards: {
                  kind: fazercardsMap.kind,
                  categoryId: fazercardsMap.categoryId,
                  cardId: fazercardsMap.cardId,
                  fieldKey: fazercardsMap.fieldKey,
                  idempotencyKey: null,
                  orderId: null,
                  status: autoBuyEnabled ? "pending" : "pending_approval",
                  dispatchedAt: null,
                  error: null,
                  updatedAt: nowIso
                }
              }
            : {})
        };
        if (isAutoFazerCards && order.fazercards) {
          order.fazercards.idempotencyKey = order.id;
        }

        db.orders.unshift(order);
        return {
          save: true,
          status: 201,
          fulfillmentType: order.fulfillmentType,
          autoBuyDispatch,
          productSnapshot: product,
          body: {
            order: sanitizeOrderForCustomer(order, product),
            walletBalance: user.walletBalance,
            productStock: remainingProductStock
          }
        };
      });

      if (checkoutRedisKey && out?.status === 201 && out?.body?.order?.id) {
        await setRedisDurableJson(
          checkoutRedisKey,
          {
            orderId: out.body.order.id,
            telegramId: resolvedTelegramId,
            productId,
            packageId,
            createdAt: out.body.order.createdAt || new Date().toISOString()
          },
          600
        ).catch(() => {});
      }

      return out;
    });

    if (!lockRes.locked) {
      metric("orders.created", 1, { outcome: lockRes.unavailable ? "storage_busy" : "lock_conflict" });
      metric("orders.duration_ms", performance.now() - startedAt);
      if (lockRes.unavailable) {
        return res.status(503).json({
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        error: "Another wallet transaction is already in progress. Please wait a moment and try again."
      });
    }

    const result = lockRes.value;
    if (result.error) {
      metric("orders.created", 1, { outcome: "rejected" });
      metric("orders.duration_ms", performance.now() - startedAt);
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    if (result.deduplicated) {
      metric("orders.created", 1, { outcome: "deduplicated" });
      metric("orders.duration_ms", performance.now() - startedAt);
      return res.status(200).json(result.body);
    }

    // If Auto-Buy is ON and order is linked to CheapTools or FazerCards, submit immediately
    if (result.autoBuyDispatch?.vendor === "cheaptools") {
      const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
        result.body.order.id,
        result.autoBuyDispatch.variantId,
        {
          quantity: 1,
          customerEmail: result.autoBuyDispatch.customerEmail,
          sandboxOverride: false,
          failureStatus: "Processing",
          autoBuyMode: true,
          telegramId: resolvedTelegramId
        }
      );
      if (fulfilledCt.order) {
        result.body.order = sanitizeOrderForCustomer(fulfilledCt.order, result.productSnapshot);
      }
      if (typeof fulfilledCt.walletBalance === "number") {
        result.body.walletBalance = fulfilledCt.walletBalance;
      }
      if (fulfilledCt.refunded) {
        result.body.refunded = true;
      }
    } else if (result.autoBuyDispatch?.vendor === "bulkepin") {
      const fulfilledBe = await executeBulkEpinFulfillmentForOrder(
        result.body.order.id,
        result.autoBuyDispatch.bulkepinMap,
        result.autoBuyDispatch.targetAccount,
        {
          autoBuyMode: true,
          telegramId: resolvedTelegramId,
          fields: result.autoBuyDispatch.fields || null
        }
      );
      if (fulfilledBe.order) {
        result.body.order = sanitizeOrderForCustomer(fulfilledBe.order, result.productSnapshot);
      }
      if (typeof fulfilledBe.walletBalance === "number") {
        result.body.walletBalance = fulfilledBe.walletBalance;
      }
      if (fulfilledBe.refunded) {
        result.body.refunded = true;
      }
    } else if (result.autoBuyDispatch?.vendor === "fazercards") {
      const fulfilledFc = await executeFazerCardsFulfillmentForOrder(
        result.body.order.id,
        result.autoBuyDispatch.fazercardsMap,
        result.autoBuyDispatch.targetAccount,
        { autoBuyMode: true, telegramId: resolvedTelegramId }
      );
      if (fulfilledFc.order) {
        result.body.order = sanitizeOrderForCustomer(fulfilledFc.order, result.productSnapshot);
      }
      if (typeof fulfilledFc.walletBalance === "number") {
        result.body.walletBalance = fulfilledFc.walletBalance;
      }
      if (fulfilledFc.refunded) {
        result.body.refunded = true;
      }
    }

    invalidateCatalogCaches().catch(() => {});

    // Notify buyer (and optional admin) after DB commit, before returning HTTP response
    if (result.body?.order) {
      await notifyOrderPlaced({
        order: result.body.order,
        product: result.productSnapshot || null
      }).catch(() => {});
    }

    metric("orders.created", 1, {
      outcome: result.body.order?.status || "pending_approval",
      delivery_type: result.fulfillmentType || "manual"
    });
    metric("orders.duration_ms", performance.now() - startedAt);
    return res.status(201).json(result.body);
  })
);

// Lightweight buyer-side live status check for a SINGLE Processing order.
// Checks live supplier status (FazerCards / CheapTools) with a short per-order
// cooldown + in-flight coalescing, updates Upstash Redis immediately if delivered
// or refunded, and returns the fresh order + wallet balance.
app.get(
  "/api/orders/:orderId/status",
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const auth = resolveRequestTelegramUser(req);
    if (auth.error) return res.status(auth.status).json({ error: auth.error });
    const targetId = String(auth.user.id);
    const orderId = String(req.params.orderId || "").trim();
    if (!orderId) return res.status(400).json({ error: "Order ID is required." });

    const initialDb = await loadStateOnly({ bypassCache: true });
    const existing = (initialDb.orders || []).find(
      (o) => String(o.id) === orderId && String(o.telegramId) === targetId
    );
    if (!existing) {
      return res.status(404).json({ error: "Order not found." });
    }

    let polled = false;
    const isProcessing = existing.status === "Processing";
    const needsCheapToolsSync =
      (isProcessing ||
        (existing.status === "Delivered" && !existing.voucherCode)) &&
      Boolean(existing.cheaptoolsOrderId || existing.cheaptools?.orderId);
    const needsFazerCardsSync = isProcessing && Boolean(existing.fazercards?.orderId);
    const needsBulkEpinSync = isProcessing && Boolean(existing.bulkepin?.orderId);

    if (needsBulkEpinSync) {
      const syncRes = await syncSingleBulkEpinOrder(existing.id, {
        cooldownMs: 15_000,
        timeoutMs: 4500,
        source: "buyer_poll"
      }).catch(() => null);
      polled = Boolean(syncRes?.checked);
    } else if (needsFazerCardsSync) {
      const syncRes = await syncSingleFazerCardsOrder(existing.id, {
        cooldownMs: 15_000,
        timeoutMs: 5500
      }).catch(() => null);
      polled = Boolean(syncRes?.checked);
    } else if (needsCheapToolsSync) {
      const syncRes = await syncSingleCheapToolsOrder(existing.id, {
        cooldownMs: 15_000,
        timeoutMs: 5000
      }).catch(() => null);
      polled = Boolean(syncRes?.checked);
    }

    const freshDb = polled ? await loadStateOnly({ bypassCache: true }) : initialDb;
    const freshOrder = (freshDb.orders || []).find(
      (o) => String(o.id) === orderId && String(o.telegramId) === targetId
    );
    const freshUser = (freshDb.users || []).find((u) => String(u.telegramId) === targetId);
    return res.json({
      order: freshOrder ? sanitizeOrderForCustomer(freshOrder) : sanitizeOrderForCustomer(existing),
      walletBalance: freshUser ? Number(freshUser.walletBalance || 0) : 0,
      polled
    });
  })
);

app.get(
  "/api/orders/:telegramId",
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const auth = resolveRequestTelegramUser(req, null, req.params.telegramId);
    if (auth.error) return res.status(auth.status).json({ error: auth.error });
    const targetId = String(auth.user.id);

    // Lightweight throttled direct sync for active Bulk Epin orders (4s per-order Redis lock,
    // never re-fetches catalog) so Orders & Wallet tabs see Completed/Submitted/Refunded immediately.
    const preDb = await loadStateOnly({ bypassCache: true });
    const userProcessingOrders = (preDb.orders || []).filter(
      (o) => o && String(o.telegramId) === targetId && o.status === "Processing"
    );
    const activeBulkEpinOrders = userProcessingOrders
      .filter((o) => Boolean(o.bulkepin?.orderId || o.bulkepinOrderId))
      .slice(0, 3);
    const activeCheapToolsOrders = userProcessingOrders
      .filter((o) => Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId))
      .slice(0, 3);
    const hasLegacyFazerCardsPending = userProcessingOrders.some((o) =>
      Boolean(o.fazercards?.orderId)
    );

    if (activeBulkEpinOrders.length > 0 || activeCheapToolsOrders.length > 0) {
      await Promise.all([
        ...activeBulkEpinOrders.map((o) =>
          syncSingleBulkEpinOrder(o.id, {
            cooldownMs: 15_000,
            timeoutMs: 4500,
            source: "buyer_orders_tab"
          }).catch(() => null)
        ),
        ...activeCheapToolsOrders.map((o) =>
          syncSingleCheapToolsOrder(o.id, {
            cooldownMs: 15_000,
            timeoutMs: 4500
          }).catch(() => null)
        )
      ]);
    }

    // Only enqueue legacy FazerCards polling if this user actually has one open
    if (hasLegacyFazerCardsPending) {
      await enqueueJob(
        "sync-pending-orders",
        {
          telegramId: targetId,
          maxOrders: 3,
          minIntervalMs: 15_000,
          source: "buyer_orders_tab"
        },
        {
          deduplicationId: buildTimeBucketDedupId("sync-pending-orders", 30, targetId),
          retries: 3,
          fallbackFn: () =>
            syncPendingFazerCardsOrders({
              telegramId: targetId,
              maxOrders: 3,
              minIntervalMs: 15_000
            }).catch(() => {})
        }
      ).catch(() => {});
    }
    const db =
      activeBulkEpinOrders.length > 0 || activeCheapToolsOrders.length > 0
        ? await loadStateOnly({ bypassCache: true })
        : preDb;
    res.json({ orders: getUserOrders(db, targetId) });
  })
);

const ALLOWED_RECEIPT_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB

function parseValidatedReceiptScreenshot(depositId, receiptImage) {
  if (!receiptImage || typeof receiptImage !== "object") return null;
  const dataUrl = String(receiptImage.dataUrl || "").trim();
  if (!dataUrl) return null;

  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error("Receipt screenshot must be a valid JPG, PNG, or WebP image.");
  }

  const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  if (!ALLOWED_RECEIPT_MIMES.has(mimeType)) {
    throw new Error("Only JPG, PNG, and WebP screenshots are supported.");
  }

  const base64Body = match[2].replace(/\s+/g, "");
  const buf = Buffer.from(base64Body, "base64");
  if (!buf.length || buf.length > MAX_RECEIPT_BYTES) {
    throw new Error("Receipt screenshot must be 5 MB or smaller.");
  }

  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const fileName = String(receiptImage.fileName || `receipt-${depositId}.${ext}`).slice(0, 120);
  const thumbDataUrl = typeof receiptImage.thumbDataUrl === "string" ? receiptImage.thumbDataUrl : null;
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

  return { buf, base64Body, mimeType, ext, fileName, thumbDataUrl, sha256 };
}

function collectDepositReferenceTokens(deposit) {
  if (!deposit || typeof deposit !== "object") return [];
  const tokens = new Set();
  const rawFields = [
    deposit.referenceId,
    deposit.submittedReference,
    deposit.verifiedReference,
    deposit.linksEtAudit?.reference
  ];
  for (const field of rawFields) {
    for (const tok of extractReferenceTokens(field)) {
      tokens.add(tok);
    }
  }
  return [...tokens];
}

function getDepositImageHash(deposit) {
  const h = String(deposit?.receiptImageSha256 || deposit?.receiptProof?.sha256 || "")
    .trim()
    .toLowerCase();
  return /^[a-f0-9]{64}$/.test(h) ? h : "";
}

function buildDepositUniquenessLockKeys({ refs = [], imageSha256 = "", depositId = "" } = {}) {
  const keys = [];
  if (depositId) keys.push(`birrdrop:lock:deposit:${depositId}`);
  const refTokens = new Set();
  for (const r of refs) {
    for (const tok of extractReferenceTokens(r)) {
      refTokens.add(tok);
    }
  }
  for (const tok of refTokens) {
    const hash = crypto.createHash("sha256").update(tok).digest("hex").slice(0, 24);
    keys.push(`birrdrop:lock:deposit:ref:${hash}`);
  }
  const cleanImg = String(imageSha256 || "").trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(cleanImg)) {
    keys.push(`birrdrop:lock:deposit:img:${cleanImg.slice(0, 24)}`);
  }
  return keys;
}

function findDuplicateDepositByReference(
  deposits,
  refs = [],
  { excludeDepositId = "", approvedOnly = false } = {}
) {
  const normalizedSet = new Set();
  for (const r of refs) {
    for (const tok of extractReferenceTokens(r)) {
      normalizedSet.add(tok);
    }
  }
  if (normalizedSet.size === 0) return null;

  return (
    deposits.find((d) => {
      if (excludeDepositId && d.id === excludeDepositId) return false;
      if (approvedOnly) {
        if (d.status !== "approved") return false;
      } else if (d.status !== "approved" && !isPendingDepositStatus(d.status)) {
        return false;
      }
      const existingRefs = collectDepositReferenceTokens(d);
      return existingRefs.some((r) => normalizedSet.has(r));
    }) || null
  );
}

function findDuplicateDepositByImageHash(
  deposits,
  imageSha256 = "",
  { excludeDepositId = "", approvedOnly = false } = {}
) {
  const target = String(imageSha256 || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(target)) return null;

  return (
    deposits.find((d) => {
      if (excludeDepositId && d.id === excludeDepositId) return false;
      if (approvedOnly) {
        if (d.status !== "approved") return false;
      } else if (d.status !== "approved" && !isPendingDepositStatus(d.status)) {
        return false;
      }
      return getDepositImageHash(d) === target;
    }) || null
  );
}

app.post(
  "/api/deposits",
  wrap(async (req, res) => {
    const startedAt = performance.now();

    // Strict authentication check FIRST — ignore any client-supplied userId/accountId/telegramId
    // and NEVER fall back to guest/anonymous/mock users or touch Redis/DB on unauthenticated requests.
    const auth = resolveRequestTelegramUser(req, null, null, { allowWebBootstrap: false });
    if (auth.error || !auth.user?.id) {
      return res.status(auth.status === 503 ? 503 : 401).json({
        error: "AUTH_REQUIRED",
        message: "Please sign in to make a deposit."
      });
    }

    const overrideCheck = assertNoClientFinancialOverrides(req.body, { forbidAmount: false });
    if (!overrideCheck.ok) {
      return res.status(403).json({ error: overrideCheck.error });
    }

    const {
      amount,
      method,
      referenceId,
      cbeAccountSuffix,
      receiptImage
    } = req.body || {};

    const resolvedTelegramId = String(auth.user.id);
    if (!isStrictPositiveFiniteNumber(amount, { max: 10_000_000 })) {
      return res.status(400).json({ error: "Deposit amount must be a positive number up to 10,000,000 ETB." });
    }
    const numericAmount = Number(amount);
    const roundedAmount = Math.round(numericAmount);
    const cleanRef = String(referenceId || "").trim();
    const cleanSuffix = String(cbeAccountSuffix || "").replace(/\D+/g, "").slice(-8);
    const hasScreenshot = Boolean(receiptImage && typeof receiptImage === "object" && receiptImage.dataUrl);

    if (!resolvedTelegramId) {
      return res.status(400).json({ error: "telegramId is required." });
    }
    if (!Number.isFinite(numericAmount) || roundedAmount <= 0) {
      return res.status(400).json({ error: "Deposit amount must be greater than 0 ETB." });
    }
    if (method !== "Telebirr") {
      return res.status(400).json({ error: "Only Telebirr deposits are supported right now." });
    }
    if (!cleanRef && !hasScreenshot) {
      return res.status(400).json({
        error: "Paste a receipt link/reference or upload a receipt screenshot."
      });
    }

    const depositId = `DEP-${Date.now()}-${crypto.randomInt(100, 999)}`;

    // 1. Validate uploaded screenshot format & size before calling external API
    let parsedScreenshot = null;
    if (hasScreenshot) {
      try {
        parsedScreenshot = parseValidatedReceiptScreenshot(depositId, receiptImage);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }

    // 2. Load fresh DB snapshot for payment accounts, automation settings + duplicate pre-check
    const snapshot = await loadDb({ bypassCache: true });
    const preCheckUser = (snapshot.users || []).find(
      (u) => String(u.telegramId) === resolvedTelegramId
    );
    if (preCheckUser?.isBlocked) {
      metric("deposits.created", 1, { outcome: "blocked_user", method });
      metric("deposits.duration_ms", performance.now() - startedAt);
      return res.status(403).json({
        code: "USER_BLOCKED",
        error: "Your account is currently blocked from submitting deposit requests. Please contact support."
      });
    }
    const livePaymentAccounts = getPaymentAccountsFromDb(snapshot);
    const automationSettings = getAutomationSettingsFromDb(snapshot);
    const autoApproveEnabled = Boolean(automationSettings.autoApproveDeposits);
    const offlineCanonicalRef = cleanRef ? extractCanonicalReferenceOffline(cleanRef) : "";

    if (cleanRef) {
      const existing = findDuplicateDepositByReference(snapshot.deposits || [], [
        cleanRef,
        offlineCanonicalRef
      ]);
      if (existing) {
        metric("deposits.created", 1, { outcome: "duplicate", method });
        metric("deposits.duration_ms", performance.now() - startedAt);
        return res.status(409).json({
          error:
            existing.status === "approved"
              ? "This payment receipt has already been credited to a wallet."
              : "A deposit with this receipt reference is already under review."
        });
      }
    }

    if (parsedScreenshot?.sha256) {
      const existingImg = findDuplicateDepositByImageHash(
        snapshot.deposits || [],
        parsedScreenshot.sha256
      );
      if (existingImg) {
        metric("deposits.created", 1, { outcome: "duplicate_image", method });
        metric("deposits.duration_ms", performance.now() - startedAt);
        return res.status(409).json({
          error:
            existingImg.status === "approved"
              ? "This receipt screenshot has already been credited to a wallet."
              : "This exact receipt screenshot is already under review."
        });
      }
    }

    // 3. Phase 1 — Server-side receipt verification via links.et
    const verification = await verifyDepositWithLinksEt({
      method,
      referenceId: cleanRef,
      cbeAccountSuffix: cleanSuffix,
      receiptImageDataUrl: hasScreenshot ? receiptImage.dataUrl : "",
      expectedAmount: roundedAmount,
      paymentAccounts: livePaymentAccounts
    });

    // When Auto-Deposit is OFF, keep existing strict Phase 1 hard-reject on invalid/mismatched receipts.
    if (!autoApproveEnabled && verification.state === "failed") {
      metric("deposits.created", 1, { outcome: "phase1_failed", method });
      metric("deposits.duration_ms", performance.now() - startedAt);
      return res.status(422).json({
        error: verification.reason,
        verification: {
          state: "failed",
          message: verification.reason
        }
      });
    }

    // When Auto-Deposit is ON and the Telebirr receipt IS valid (confirmed transaction & matching
    // recipient account) EXCEPT the user mistyped the ETB amount:
    // Do NOT credit wallet, do NOT create an Admin pending ticket, and do NOT lock the TX ID.
    // Return a clear retryable 422 so the user fixes the amount and resubmits immediately.
    const isValidReceiptAmountTypo =
      autoApproveEnabled &&
      verification.state === "failed" &&
      (verification.amountMismatchOnly === true ||
        ((verification.audit?.receiverCheck?.match === true ||
          verification.audit?.receiverCheck?.account === "match") &&
          verification.audit?.amountCheck?.match === false));

    if (isValidReceiptAmountTypo) {
      const paidAmt = Number(verification.audit?.amountCheck?.paid ?? verification.settledAmount);
      const retryMsg =
        Number.isFinite(paidAmt) && paidAmt > 0
          ? `The amount you entered (${roundedAmount.toLocaleString("en-US")} ETB) does not match the verified Telebirr receipt (${paidAmt.toLocaleString("en-US")} ETB). Please correct the amount and try again.`
          : `The amount you entered (${roundedAmount.toLocaleString("en-US")} ETB) does not match the verified Telebirr receipt. Please correct the amount and try again.`;
      metric("deposits.created", 1, { outcome: "amount_typo_retry", method });
      metric("deposits.duration_ms", performance.now() - startedAt);
      return res.status(422).json({
        error: retryMsg,
        code: "AMOUNT_MISMATCH_RETRY",
        retryable: true,
        verification: {
          state: "failed",
          code: "AMOUNT_MISMATCH_RETRY",
          message: retryMsg
        }
      });
    }

    const deriveManualReviewReason = (v) => {
      if (!v) return "API unavailable";
      const msg = String(v.reason || "").toLowerCase();
      if (
        v.missingApiKey ||
        v.timedOut ||
        v.audit?.error === "timeout" ||
        v.audit?.errorCode === "service_unavailable" ||
        /unavailable|timed?\s*out|timeout|network/.test(msg)
      ) {
        return "API unavailable";
      }
      if (/amount|under|over|mismatch/.test(msg) || (v.audit?.amountCheck && v.audit.amountCheck.result !== "exact")) {
        return "Amount mismatch";
      }
      if (
        /recipient|receiver|account/.test(msg) ||
        v.audit?.receiverMatch === false ||
        v.audit?.receiverCheck?.match === false
      ) {
        return "Wrong recipient";
      }
      if (/not found|no_reference|invalid|unreadable|could not read/.test(msg)) {
        return "TX not found";
      }
      return v.reason ? String(v.reason).slice(0, 80) : "API unavailable";
    };

    const candidateRefs = [cleanRef, offlineCanonicalRef, verification.canonicalReference].filter(Boolean);

    // Check duplicate on canonical verified reference before persisting screenshot
    if (candidateRefs.length > 0) {
      const existingCanon = findDuplicateDepositByReference(snapshot.deposits || [], candidateRefs);
      if (existingCanon) {
        metric("deposits.created", 1, { outcome: "duplicate", method });
        metric("deposits.duration_ms", performance.now() - startedAt);
        return res.status(409).json({
          error:
            existingCanon.status === "approved"
              ? "This payment receipt has already been credited to a wallet."
              : "A deposit with this receipt reference is already under review."
        });
      }
    }

    // 4. Phase 2 Handoff — Acquire distributed Redis locks on reference tokens + image hash
    //    to prevent concurrent duplicate submissions across serverless instances.
    const depositLockKeys = buildDepositUniquenessLockKeys({
      refs: candidateRefs,
      imageSha256: parsedScreenshot?.sha256 || ""
    });

    const lockRes = await withRedisLocks(depositLockKeys, 15, async () => {
      // Persist screenshot proof inside the lock only after passing duplicate checks on fresh DB
      let storedProof = null;
      const preCheckDb = await loadDb({ bypassCache: true });
      const dupRefFresh = findDuplicateDepositByReference(preCheckDb.deposits || [], candidateRefs);
      if (dupRefFresh) {
        return {
          status: 409,
          error:
            dupRefFresh.status === "approved"
              ? "This payment receipt has already been credited to a wallet."
              : "A deposit with this receipt reference is already under review."
        };
      }
      if (parsedScreenshot?.sha256) {
        const dupImgFresh = findDuplicateDepositByImageHash(
          preCheckDb.deposits || [],
          parsedScreenshot.sha256
        );
        if (dupImgFresh) {
          return {
            status: 409,
            error:
              dupImgFresh.status === "approved"
                ? "This receipt screenshot has already been credited to a wallet."
                : "This exact receipt screenshot is already under review."
          };
        }
        storedProof = await saveReceiptProofRecord(depositId, parsedScreenshot);
      }

      return mutateDb((db) => {
        let user = db.users.find((u) => String(u.telegramId) === resolvedTelegramId);
        if (!user && (bodyUser || auth.verified)) {
          user = upsertUser(db, {
            ...(bodyUser || {}),
            ...(auth.verified ? auth.user : {}),
            id: resolvedTelegramId
          }).user;
        }
        if (!user) {
          return { save: false, status: 404, error: "User not found." };
        }
        if (user.isBlocked) {
          return {
            save: false,
            status: 403,
            code: "USER_BLOCKED",
            error: "Your account is currently blocked from submitting deposit requests. Please contact support."
          };
        }

        const duplicate = findDuplicateDepositByReference(db.deposits || [], candidateRefs);
        if (duplicate) {
          return {
            save: false,
            status: 409,
            error:
              duplicate.status === "approved"
                ? "This payment receipt has already been credited to a wallet."
                : "A deposit with this receipt reference is already under review."
          };
        }

        if (parsedScreenshot?.sha256) {
          const dupImg = findDuplicateDepositByImageHash(db.deposits || [], parsedScreenshot.sha256);
          if (dupImg) {
            return {
              save: false,
              status: 409,
              error:
                dupImg.status === "approved"
                  ? "This receipt screenshot has already been credited to a wallet."
                  : "This exact receipt screenshot is already under review."
            };
          }
        }

        const nowIso = new Date().toISOString();
        const buyerName = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Buyer";
        const phase1Passed = verification.state === "phase1_passed";
        const effectiveVerificationStatus = verification.timedOut
          ? "bank_timeout"
          : verification.missingApiKey
          ? "config_missing"
          : verification.state;
        const displayReference =
          verification.canonicalReference ||
          offlineCanonicalRef ||
          (cleanRef && !/^https?:\/\//i.test(cleanRef) ? cleanRef : "") ||
          `RECEIPT-${depositId.slice(-6)}`;

        const liveAutoApprove = Boolean(getAutomationSettingsFromDb(db).autoApproveDeposits);
        const hasVerifiedTxRef = Boolean(
          verification.canonicalReference || offlineCanonicalRef || cleanRef
        );
        const shouldAutoCredit = liveAutoApprove && phase1Passed && hasVerifiedTxRef;
        const creditAmount = shouldAutoCredit
          ? Number(verification.settledAmount || roundedAmount)
          : null;

        const manualReviewReason =
          liveAutoApprove && !shouldAutoCredit
            ? phase1Passed && !hasVerifiedTxRef
              ? "TX not found"
              : deriveManualReviewReason(verification)
            : null;

        const deposit = {
          id: depositId,
          telegramId: String(user.telegramId),
          buyerName,
          buyerUsername: user.username || "",
          amount: roundedAmount,
          settledAmount: phase1Passed ? verification.settledAmount || roundedAmount : null,
          method,
          referenceId: displayReference,
          submittedReference: cleanRef || null,
          verifiedReference: verification.canonicalReference || null,
          receiptImageSha256: parsedScreenshot?.sha256 || null,
          status: shouldAutoCredit ? "approved" : "pending_review",
          autoApproved: shouldAutoCredit,
          approvalMode: shouldAutoCredit ? "auto_api_verified" : null,
          manualReviewReason,
          phase1Passed,
          verificationStatus: effectiveVerificationStatus,
          verificationMessage: verification.reason,
          linksEtAudit: verification.audit || null,
          receiptProof: storedProof,
          createdAt: nowIso,
          ...(phase1Passed ? { phase1VerifiedAt: nowIso } : {}),
          ...(shouldAutoCredit ? { approvedAt: nowIso } : {})
        };

        if (shouldAutoCredit && isStrictPositiveFiniteNumber(creditAmount)) {
          user.walletBalance = Number((Number(user.walletBalance || 0) + creditAmount).toFixed(2));
        }

        db.deposits.unshift(deposit);
        return {
          save: true,
          deposit,
          autoApproved: shouldAutoCredit,
          walletBalance: user.walletBalance
        };
      });
    });

    if (!lockRes.locked) {
      metric("deposits.created", 1, { outcome: lockRes.unavailable ? "storage_busy" : "lock_conflict", method });
      metric("deposits.duration_ms", performance.now() - startedAt);
      if (lockRes.unavailable) {
        return res.status(503).json({
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        error: "A deposit with this receipt is already being submitted. Please wait a moment and check your deposit history."
      });
    }

    const result = lockRes.value;

    if (result.error) {
      metric("deposits.created", 1, { outcome: "rejected" });
      metric("deposits.duration_ms", performance.now() - startedAt);
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }

    // Notify buyer (Deposit Processing or Deposit Approved) + optional admin alert after DB commit
    await notifyDepositSubmitted({
      deposit: result.deposit,
      autoApproved: Boolean(result.autoApproved),
      walletBalance: result.walletBalance
    }).catch(() => {});

    metric("deposits.created", 1, {
      outcome: result.autoApproved ? "auto_approved" : verification.state,
      method
    });
    metric("deposits.duration_ms", performance.now() - startedAt);
    return res.status(201).json({
      deposit: sanitizeDepositForUser(result.deposit),
      autoApproved: Boolean(result.autoApproved),
      walletBalance: result.walletBalance,
      ...(verification.missingApiKey
        ? { warning: "LINKS_ET_API_KEY is not set on the server. Automated Phase 1 check was skipped." }
        : {}),
      verification: {
        state: result.autoApproved
          ? "auto_approved"
          : verification.timedOut
          ? "bank_timeout"
          : verification.state,
        message: result.autoApproved
          ? "Deposit verified & credited automatically."
          : verification.reason,
        ...(verification.missingApiKey ? { missingApiKey: true } : {})
      }
    });
  })
);

app.get(
  "/api/settings/payment-accounts",
  wrap(async (_req, res) => {
    const catalog = await loadCatalogOnly({ bypassCache: true });
    setNoStoreHeaders(res);
    res.json({ paymentAccounts: getPaymentAccountsFromDb(catalog) });
  })
);

app.get(
  "/api/deposits/:telegramId",
  wrap(async (req, res) => {
    const auth = resolveRequestTelegramUser(req, null, req.params.telegramId, {
      allowWebBootstrap: false
    });
    if (auth.error || !auth.user?.id) {
      if (auth.status === 403) {
        return res.status(403).json({ error: auth.error });
      }
      return res.status(auth.status === 503 ? 503 : 401).json({
        error: "AUTH_REQUIRED",
        message: "Please sign in to make a deposit."
      });
    }
    const targetId = String(auth.user.id);
    const db = await loadStateOnly({ bypassCache: true });
    res.json({ deposits: getUserDeposits(db, targetId) });
  })
);

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

function buyerMeta(db, record) {
  const telegramId = String(record.telegramId || "");
  const u = db.users.find((x) => String(x.telegramId) === telegramId);
  const buyerName =
    (u && [u.firstName, u.lastName].filter(Boolean).join(" ")) ||
    record.buyerName ||
    "Buyer";
  const buyerUsername = String(u?.username ?? record.buyerUsername ?? "").replace(/^@/, "");
  const userLabel = buyerUsername
    ? `${buyerName} (@${buyerUsername})`
    : `${buyerName} (#${telegramId})`;
  return { buyerName, buyerUsername, userLabel };
}

function buildSummary(db) {
  const totalProducts = (db.products || []).length;
  const { products: storefrontProducts } = getStorefrontVisibleProducts(db);
  const visibleProducts = storefrontProducts.length;
  const hiddenProducts = Math.max(0, totalProducts - visibleProducts);
  const activeProducts = storefrontProducts.filter((p) => (Number(p.availableStock) || 0) > 0).length;
  const outOfStock = (db.products || []).filter(
    (p) => computeProductAvailableStock(p, db).availableStock <= 0
  ).length;
  return {
    pendingDeposits: db.deposits.filter((d) => isPendingDepositStatus(d.status)).length,
    pendingApprovalOrders: db.orders.filter((o) => o.status === "pending_approval").length,
    pendingOrders: db.orders.filter((o) => isOpenOrderStatus(o.status)).length,
    processingOrders: db.orders.filter((o) => o.status === "Processing").length,
    products: totalProducts,
    activeProducts,
    visibleProducts,
    hiddenProducts,
    outOfStock,
    users: db.users.length,
    totalDeposited: db.deposits.filter((d) => d.status === "approved").reduce((s, d) => s + d.amount, 0),
    totalSales: db.orders.filter((o) => o.status !== "Refunded").reduce((s, o) => s + o.priceEtb, 0)
  };
}

function buildAdminDeposits(db) {
  const refCount = new Map();
  for (const d of db.deposits) {
    const key = String(d.referenceId).trim().toLowerCase();
    refCount.set(key, (refCount.get(key) || 0) + 1);
  }
  return db.deposits
    .map((d) => {
      // Keep admin snapshot snappy: include compact thumbnail + proof metadata,
      // while full image loads on-demand via /api/admin/deposits/:id/proof (or inline dataUrl).
      const proofMeta = d.receiptProof
        ? {
            storage: d.receiptProof.storage,
            fileName: d.receiptProof.fileName || null,
            mimeType: d.receiptProof.mimeType || "image/jpeg",
            sizeBytes: d.receiptProof.sizeBytes || null,
            uploadedAt: d.receiptProof.uploadedAt || null,
            thumbDataUrl:
              d.receiptProof.thumbDataUrl ||
              (d.receiptProof.storage === "inline" &&
              typeof d.receiptProof.dataUrl === "string" &&
              d.receiptProof.dataUrl.length <= 120_000
                ? d.receiptProof.dataUrl
                : null)
          }
        : null;
      return {
        ...d,
        receiptProof: proofMeta,
        hasReceiptProof: Boolean(proofMeta),
        ...buyerMeta(db, d),
        duplicateRef: refCount.get(String(d.referenceId).trim().toLowerCase()) > 1
      };
    })
    .sort(newestFirst);
}

function buildAdminOrders(db) {
  const productById = new Map((db.products || []).map((p) => [p.id, p]));
  return db.orders
    .map((o) => {
      const sanitized = sanitizeOrder(o);
      const prod = productById.get(o.productId) || null;
      return {
        ...sanitized,
        redeemUrl: resolveRedeemUrl(sanitized, prod),
        ...buyerMeta(db, o)
      };
    })
    .sort(newestFirst);
}

function buildAdminUserRecord(db, u) {
  const tid = String(u.telegramId);
  const mine = (db.orders || []).filter((o) => String(o.telegramId) === tid);
  const myDeposits = (db.deposits || []).filter((d) => String(d.telegramId) === tid);
  const deliveredOrdersCount = mine.filter((o) => o.status === "Delivered").length;
  const totalDeposited = myDeposits
    .filter((d) => d.status === "approved")
    .reduce((s, d) => s + Number(d.amount || 0), 0);
  const transactions = Array.isArray(u.transactions) ? [...u.transactions].sort(newestFirst) : [];

  return {
    ...u,
    isBlocked: Boolean(u.isBlocked),
    blockedAt: u.blockedAt || null,
    blockReason: u.blockReason || null,
    ordersCount: mine.length,
    deliveredOrdersCount,
    depositsCount: myDeposits.length,
    totalDeposited: Number(totalDeposited.toFixed(2)),
    totalSpent: Number(
      mine
        .filter((o) => o.status !== "Refunded")
        .reduce((s, o) => s + Number(o.priceEtb || 0), 0)
        .toFixed(2)
    ),
    transactions
  };
}

function buildAdminUsers(db) {
  return (db.users || []).map((u) => buildAdminUserRecord(db, u)).sort(newestFirst);
}

function buildAdminSnapshot(db) {
  const categoriesList = getCategoriesFromDb(db);
  const storefrontFilters = getStorefrontFiltersFromDb(db);
  const supplierVisibility = getSupplierVisibilityFromDb(db);
  const fazercardsRate =
    Number(db.fazercardsConfig?.exchangeRateEtb) > 0
      ? Number(db.fazercardsConfig.exchangeRateEtb)
      : 200;
  const cheaptoolsRate =
    Number(db.cheaptoolsConfig?.exchangeRateEtb) > 0
      ? Number(db.cheaptoolsConfig.exchangeRateEtb)
      : fazercardsRate;
  return {
    summary: buildSummary(db),
    storageStatus: getStorageStatus(),
    linksEtConfigured: isLinksEtConfigured(),
    geminiAgentConfigured: isGeminiAgentConfigured(),
    paymentAccounts: getPaymentAccountsFromDb(db),
    supplierVisibility,
    automationSettings: getAutomationSettingsFromDb(db),
    stockSync: db.settings?.stockSync || {
      lastSyncedAt: null,
      suppliers: {},
      warnings: []
    },
    pricingRates: {
      cheaptools: cheaptoolsRate,
      fazercards: fazercardsRate
    },
    categoriesList,
    storefrontFilters,
    deposits: buildAdminDeposits(db),
    orders: buildAdminOrders(db),
    products: (db.products || []).map((p) => ({
      ...applyDynamicSupplierPricing(decorateProductWithStock(p, db), db),
      detectedRedeemUrl: detectAutoRedeemUrlForProduct(p),
      supplierKey: classifyProductSupplier(p).key,
      supplierHidden: isProductHiddenBySupplierKillSwitch(p, supplierVisibility)
    })),
    categories: categoriesList.map((c) => c.name),
    users: buildAdminUsers(db)
  };
}

app.get(
  "/api/admin/settings",
  requireAdmin,
  wrap(async (_req, res) => {
    const db = await loadDb({ bypassCache: true });
    const settings = getAutomationSettingsFromDb(db);
    return res.json({
      ok: true,
      settings,
      autoApproveDeposits: settings.autoApproveDeposits,
      autoBuyOrders: settings.autoBuyOrders,
      maintenanceMode: settings.maintenanceMode,
      fazercardsEnabled: settings.fazercardsEnabled,
      fazercardsEnvLocked: settings.fazercardsEnvLocked,
      launchPromoEnabled: settings.launchPromoEnabled,
      launchPromoText: settings.launchPromoText,
      updatedAt: settings.updatedAt
    });
  })
);

app.patch(
  "/api/admin/settings",
  requireAdmin,
  wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const hasDep = typeof body.autoApproveDeposits === "boolean";
    const hasBuy = typeof body.autoBuyOrders === "boolean";
    const hasMaint = typeof body.maintenanceMode === "boolean";
    const hasFcEnabled = typeof body.fazercardsEnabled === "boolean";
    const hasPromo = typeof body.launchPromoEnabled === "boolean";
    const hasPromoText = typeof body.launchPromoText === "string";
    if (!hasDep && !hasBuy && !hasMaint && !hasFcEnabled && !hasPromo && !hasPromoText) {
      return res.status(400).json({
        error:
          "Provide at least one setting field: autoApproveDeposits, autoBuyOrders, maintenanceMode, fazercardsEnabled, launchPromoEnabled, or launchPromoText."
      });
    }

    const result = await mutateDb((db) => {
      const next = setAutomationSettingsInDb(db, body);
      return { save: true, settings: next };
    });
    invalidateDbCache();

    if (hasMaint) {
      metric("admin.maintenance_mode_toggled", 1, {
        enabled: String(result.settings.maintenanceMode)
      });
    }
    if (hasFcEnabled) {
      metric("admin.fazercards_toggled", 1, {
        enabled: String(result.settings.fazercardsEnabled)
      });
    }

    console.log(
      `[admin-settings] updatedAt=${result.settings.updatedAt} autoApproveDeposits=${result.settings.autoApproveDeposits} autoBuyOrders=${result.settings.autoBuyOrders} maintenanceMode=${result.settings.maintenanceMode} fazercardsEnabled=${result.settings.fazercardsEnabled} launchPromoEnabled=${result.settings.launchPromoEnabled}`
    );

    return res.json({
      ok: true,
      settings: result.settings,
      autoApproveDeposits: result.settings.autoApproveDeposits,
      autoBuyOrders: result.settings.autoBuyOrders,
      maintenanceMode: result.settings.maintenanceMode,
      fazercardsEnabled: result.settings.fazercardsEnabled,
      fazercardsEnvLocked: result.settings.fazercardsEnvLocked,
      launchPromoEnabled: result.settings.launchPromoEnabled,
      launchPromoText: result.settings.launchPromoText,
      updatedAt: result.settings.updatedAt
    });
  })
);

app.post(
  "/api/admin/orders/:id/retry-autobuy",
  requireAdmin,
  wrap(async (req, res) => {
    const orderId = String(req.params.id || "").trim();
    const snap = await loadDb({ bypassCache: true });
    const order = (snap.orders || []).find((o) => o.id === orderId);
    if (!order) {
      return res.status(404).json({ ok: false, error: "Order not found." });
    }

    const transitionCheck = canTransitionToDispatching(order, {
      allowRetryAfterPreCreationFailure: true
    });
    if (!transitionCheck.allowed) {
      return res.status(transitionCheck.code === "ORDER_TERMINAL" ? 400 : 409).json({
        ok: false,
        code: transitionCheck.code,
        error: transitionCheck.reason
      });
    }

    const product = (snap.products || []).find((p) => p.id === order.productId);
    const pkg = product?.packages?.find((item) => item.id === order.packageId) || null;

    const ctVariantId = Number(order.cheaptools?.variantId ?? product?.cheaptoolsVariantId ?? 0);
    if (
      (order.fulfillmentType === "auto_cheaptools" || product?.fulfillmentType === "auto_cheaptools") &&
      Number.isFinite(ctVariantId) &&
      ctVariantId > 0
    ) {
      const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
        order.id,
        ctVariantId,
        {
          quantity: 1,
          customerEmail: order.customerEmail || order.targetAccount || "",
          failureStatus: "Processing",
          autoBuyMode: true,
          allowRetryAfterPreCreationFailure: true
        }
      );
      if (fulfilledCt.blocked) {
        return res.status(fulfilledCt.status || 409).json({
          ok: false,
          code: fulfilledCt.code,
          error: fulfilledCt.error
        });
      }
      if (fulfilledCt.order?.status === "Delivered") {
        await notifyOrderCompleted({ order: fulfilledCt.order, product: product || null }).catch(() => {});
      }
      const ctHeld = fulfilledCt.interpreted?.outcome === "held";
      return res.status(200).json({
        ok: fulfilledCt.interpreted.outcome !== "manual_review" && !ctHeld,
        vendor: "cheaptools",
        outcome: fulfilledCt.interpreted.outcome,
        held: ctHeld,
        holdReason: fulfilledCt.order?.holdReason || null,
        order: sanitizeOrder(fulfilledCt.order),
        error: fulfilledCt.interpreted.message || undefined
      });
    }

    const beMap = product && pkg ? resolveBulkEpinMapping(product, pkg) : { enabled: false };
    if (
      order.fulfillmentType === "auto_bulkepin" ||
      product?.fulfillmentType === "auto_bulkepin" ||
      product?.supplier === "bulkepin" ||
      beMap.enabled
    ) {
      if (!beMap.enabled || !isBulkEpinConfigured()) {
        return res.status(503).json({
          ok: false,
          error: "Bulk Epin fulfillment is not configured or offer mapping is missing for this product."
        });
      }
      const fulfilledBe = await executeBulkEpinFulfillmentForOrder(
        order.id,
        beMap,
        order.targetAccount || "",
        {
          autoBuyMode: true,
          telegramId: order.telegramId || "",
          fields: order.bulkepin?.fields || order.checkoutFields || null,
          allowRetryAfterPreCreationFailure: true
        }
      );
      if (fulfilledBe.blocked) {
        return res.status(fulfilledBe.status || 409).json({
          ok: false,
          code: fulfilledBe.code,
          error: fulfilledBe.error
        });
      }
      const beHeld = fulfilledBe.interpreted?.outcome === "held";
      return res.status(200).json({
        ok: fulfilledBe.interpreted?.outcome !== "failed" && !beHeld,
        vendor: "bulkepin",
        outcome: fulfilledBe.interpreted?.outcome || "processing",
        held: beHeld,
        holdReason: fulfilledBe.order?.holdReason || null,
        order: sanitizeOrder(fulfilledBe.order),
        walletBalance: fulfilledBe.walletBalance,
        refunded: Boolean(fulfilledBe.refunded),
        error: fulfilledBe.interpreted?.error || undefined
      });
    }

    const fcMap = product && pkg ? resolveFazerCardsMapping(product, pkg) : { enabled: false };
    if (order.fulfillmentType === "auto_fazercards" || fcMap.enabled) {
      if (!isFazerCardsEnabledInDb(snap)) {
        return res.status(503).json({
          ok: false,
          error: "FazerCards is currently disabled by the admin kill switch."
        });
      }
      const fulfilledFc = await executeFazerCardsFulfillmentForOrder(
        order.id,
        fcMap,
        order.targetAccount || "",
        { autoBuyMode: true, allowRetryAfterPreCreationFailure: true }
      );
      if (fulfilledFc.blocked) {
        return res.status(fulfilledFc.status || 409).json({
          ok: false,
          code: fulfilledFc.code,
          error: fulfilledFc.error
        });
      }
      return res.status(200).json({
        ok: fulfilledFc.interpreted.outcome !== "failed",
        vendor: "fazercards",
        outcome: fulfilledFc.interpreted.outcome,
        order: sanitizeOrder(fulfilledFc.order),
        error: fulfilledFc.interpreted.error || undefined
      });
    }

    return res.status(400).json({
      ok: false,
      error: "This order is not linked to an automated supplier (Bulk Epin, FazerCards, or CheapTools)."
    });
  })
);

app.post(
  "/api/admin/suppliers/unimport-hidden",
  requireAdmin,
  wrap(async (req, res) => {
    const rawScope = String(req.body?.supplier || "all").trim().toLowerCase();
    if (!["all", "fazercards", "cheaptools"].includes(rawScope)) {
      return res.status(400).json({
        error: 'supplier must be "all", "fazercards", or "cheaptools".'
      });
    }

    const result = await mutateDb((db) => {
      let unimportedFazerCards = 0;
      let unimportedCheapTools = 0;
      const kept = [];

      for (const p of db.products || []) {
        const supplierKey = classifyProductSupplier(p).key;
        const isHidden = p.visible === false || p.isHidden === true;
        const inScope =
          (rawScope === "all" && (supplierKey === "fazercards" || supplierKey === "cheaptools")) ||
          supplierKey === rawScope;

        if (isHidden && inScope) {
          if (supplierKey === "fazercards") unimportedFazerCards++;
          else if (supplierKey === "cheaptools") unimportedCheapTools++;
          continue;
        }
        kept.push(p);
      }

      const totalRemoved = unimportedFazerCards + unimportedCheapTools;
      if (totalRemoved > 0) {
        db.products = kept;
      }
      return {
        save: totalRemoved > 0,
        allowShrink: totalRemoved > 0,
        unimportedFazerCards,
        unimportedCheapTools,
        totalRemoved,
        remainingProducts: kept.length
      };
    });

    invalidateDbCache();
    console.log(
      `[admin-unimport-hidden] scope=${rawScope} fazercards=${result.unimportedFazerCards} cheaptools=${result.unimportedCheapTools} total=${result.totalRemoved}`
    );

    return res.json({
      ok: true,
      supplier: rawScope,
      unimportedFazerCards: result.unimportedFazerCards,
      unimportedCheapTools: result.unimportedCheapTools,
      totalRemoved: result.totalRemoved,
      remainingProducts: result.remainingProducts
    });
  })
);

app.get(
  "/api/admin/supplier-visibility",
  requireAdmin,
  wrap(async (_req, res) => {
    const db = await loadDb({ bypassCache: true });
    const supplierVisibility = getSupplierVisibilityFromDb(db);
    return res.json({
      ok: true,
      supplierVisibility,
      cheaptools: supplierVisibility.hideCheapTools,
      fazercards: supplierVisibility.hideFazerCards
    });
  })
);

app.post(
  "/api/admin/supplier-visibility",
  requireAdmin,
  wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const hasCt = typeof body.cheaptools === "boolean" || typeof body.hideCheapTools === "boolean";
    const hasFc = typeof body.fazercards === "boolean" || typeof body.hideFazerCards === "boolean";
    if (!hasCt && !hasFc) {
      return res.status(400).json({
        error: "Provide at least one boolean flag: cheaptools or fazercards."
      });
    }

    const result = await mutateDb((db) => {
      const next = setSupplierVisibilityInDb(db, body);
      return { save: true, supplierVisibility: next };
    });
    invalidateDbCache();

    metric("admin.supplier_visibility_updated", 1, {
      hide_cheaptools: String(result.supplierVisibility.hideCheapTools),
      hide_fazercards: String(result.supplierVisibility.hideFazerCards)
    });

    return res.json({
      ok: true,
      supplierVisibility: result.supplierVisibility,
      cheaptools: result.supplierVisibility.hideCheapTools,
      fazercards: result.supplierVisibility.hideFazerCards
    });
  })
);

app.get(
  "/api/admin/settings/payment-accounts",
  requireAdmin,
  wrap(async (_req, res) => {
    const db = await loadDb({ bypassCache: true });
    setNoStoreHeaders(res);
    res.json({ paymentAccounts: getPaymentAccountsFromDb(db) });
  })
);

app.put(
  "/api/admin/settings/payment-accounts",
  requireAdmin,
  wrap(async (req, res) => {
    const { telebirr, cbe } = req.body || {};
    const tbName = String(telebirr?.accountName || "").trim();
    const tbPhone = String(telebirr?.phoneNumber || "").trim();
    const cbeName = String(cbe?.accountName || "").trim();
    const cbeAcc = String(cbe?.accountNumber || "").trim();

    if (!tbName || !tbPhone) {
      return res.status(400).json({ error: "Telebirr account holder name and phone number are required." });
    }
    if (tbPhone.replace(/\D+/g, "").length < 9) {
      return res.status(400).json({ error: "Enter a valid Telebirr phone number (e.g. 09XXXXXXXX)." });
    }
    if (!cbeName || !cbeAcc) {
      return res.status(400).json({ error: "CBE account holder name and account number are required." });
    }
    if (cbeAcc.replace(/\D+/g, "").length < 8) {
      return res.status(400).json({ error: "Enter a valid CBE account number (e.g. 1000XXXXXXXXX)." });
    }

    const result = await mutateDb((db) => {
      if (!db.settings || typeof db.settings !== "object") db.settings = {};
      db.settings.paymentAccounts = {
        telebirr: {
          accountName: tbName,
          phoneNumber: tbPhone
        },
        cbe: {
          accountName: cbeName,
          accountNumber: cbeAcc
        },
        updatedAt: new Date().toISOString()
      };
      return { save: true, paymentAccounts: getPaymentAccountsFromDb(db) };
    });

    invalidateDbCache();
    await invalidateCatalogCaches();

    metric("admin.payment_accounts_updated", 1);
    return res.json({ ok: true, paymentAccounts: result.paymentAccounts });
  })
);

app.post(
  "/api/admin/launch-reset",
  requireAdmin,
  wrap(async (req, res) => {
    const startedAt = performance.now();
    const confirmation = String(req.body?.confirmation || "").trim();
    if (confirmation !== "RESET") {
      metric("admin.launch_reset", 1, { outcome: "rejected" });
      metric("admin.launch_reset_duration_ms", performance.now() - startedAt);
      return res.status(400).json({
        ok: false,
        error: 'Confirmation required. Type "RESET" to proceed.'
      });
    }

    try {
      const locked = await withRedisLock("birrdrop:lock:launch-reset", 30, async () => {
        const resetAt = new Date().toISOString();
        const result = await mutateDb((db) => {
          const users = Array.isArray(db.users) ? db.users : [];
          let usersBalancesReset = 0;
          let previousTotalBalanceEtb = 0;
          let transactionsCleared = 0;

          for (const user of users) {
            if (!user || typeof user !== "object") continue;
            const prevBal = Number(user.walletBalance || 0);
            if (Number.isFinite(prevBal) && prevBal !== 0) {
              previousTotalBalanceEtb = Number((previousTotalBalanceEtb + prevBal).toFixed(2));
              usersBalancesReset++;
            }
            user.walletBalance = 0;
            if ("balance" in user) {
              user.balance = 0;
            }
            if (Array.isArray(user.transactions)) {
              transactionsCleared += user.transactions.length;
              user.transactions = [];
            }
            if (Array.isArray(user.walletHistory)) {
              transactionsCleared += user.walletHistory.length;
              user.walletHistory = [];
            }
          }

          const ordersCleared = Array.isArray(db.orders) ? db.orders.length : 0;
          const depositsList = Array.isArray(db.deposits) ? db.deposits : [];
          const depositsCleared = depositsList.length;
          const redemptionsCleared = Array.isArray(db.redemptions) ? db.redemptions.length : 0;

          const receiptKeys = depositsList
            .map((d) =>
              d?.receiptProof?.storage === "upstash-redis"
                ? d.receiptProof.redisKey || `birrdrop:receipt:${d.id}`
                : null
            )
            .filter(Boolean);

          db.orders = [];
          db.deposits = [];
          db.redemptions = [];

          for (const key of ["transactions", "walletTransactions", "transactionHistory", "ledger"]) {
            if (Array.isArray(db[key])) {
              transactionsCleared += db[key].length;
              db[key] = [];
            }
          }

          return {
            save: true,
            allowShrink: true,
            resetAt,
            receiptKeys,
            summary: {
              usersPreserved: users.length,
              usersBalancesReset,
              previousTotalBalanceEtb,
              ordersCleared,
              depositsCleared,
              transactionsCleared,
              redemptionsCleared,
              productsPreserved: Array.isArray(db.products) ? db.products.length : 0,
              categoriesPreserved: getCategoriesFromDb(db).length
            }
          };
        });

        // Clear in-memory server cache immediately so subsequent reads hit fresh storage
        invalidateDbCache();

        const receiptKeysDeleted = await deleteReceiptProofKeys(result.receiptKeys);
        return {
          resetAt: result.resetAt,
          summary: {
            ...result.summary,
            receiptKeysDeleted
          }
        };
      });

      if (!locked.locked) {
        metric("admin.launch_reset", 1, { outcome: locked.unavailable ? "storage_busy" : "locked" });
        metric("admin.launch_reset_duration_ms", performance.now() - startedAt);
        if (locked.unavailable) {
          return res.status(503).json({
            ok: false,
            error: "Storage temporarily busy, please retry."
          });
        }
        return res.status(409).json({
          ok: false,
          error: "A launch reset is already in progress. Please wait a moment and try again."
        });
      }

      const storageStatus = getStorageStatus();
      metric("admin.launch_reset", 1, { outcome: "success" });
      metric("admin.launch_reset_duration_ms", performance.now() - startedAt);
      console.log(
        `[admin-launch-reset] mode=${storageStatus.mode} usersPreserved=${locked.value.summary.usersPreserved} usersBalancesReset=${locked.value.summary.usersBalancesReset} ordersCleared=${locked.value.summary.ordersCleared} depositsCleared=${locked.value.summary.depositsCleared} productsPreserved=${locked.value.summary.productsPreserved}`
      );

      return res.json({
        ok: true,
        resetAt: locked.value.resetAt,
        storageMode: storageStatus.mode,
        summary: locked.value.summary
      });
    } catch (err) {
      metric("admin.launch_reset", 1, { outcome: "error" });
      metric("admin.launch_reset_duration_ms", performance.now() - startedAt);
      throw err;
    }
  })
);

app.get(
  "/api/admin/snapshot",
  requireAdmin,
  wrap(async (_req, res) => {
    const db = await loadDb({ bypassCache: true });
    const openProcessingOrders = (db.orders || []).filter(
      (o) => o && o.status === "Processing"
    );
    const hasBe = openProcessingOrders.some((o) =>
      Boolean(o.bulkepin?.orderId || o.bulkepinOrderId)
    );
    const hasFc = openProcessingOrders.some((o) => Boolean(o.fazercards?.orderId));
    const hasCt = openProcessingOrders.some((o) =>
      Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId)
    );
    const hasOpenSupplierOrders = hasBe || hasFc || hasCt;
    // Only enqueue pending supplier order reconciliation when there are actually Processing orders
    if (hasOpenSupplierOrders) {
      enqueueJob(
        "sync-pending-orders",
        {
          maxOrders: 5,
          minIntervalMs: 30_000,
          timeoutMs: 4500,
          source: "admin_auto_poll"
        },
        {
          deduplicationId: buildTimeBucketDedupId("sync-pending-orders", 30, "admin"),
          retries: 3,
          fallbackFn: () =>
            Promise.all([
              hasBe
                ? syncPendingBulkEpinOrders({
                    maxOrders: 5,
                    minIntervalMs: 30_000,
                    timeoutMs: 4500,
                    source: "admin_auto_poll"
                  }).catch(() => {})
                : Promise.resolve(),
              hasFc
                ? syncPendingFazerCardsOrders({
                    maxOrders: 5,
                    minIntervalMs: 30_000,
                    timeoutMs: 4500,
                    source: "admin_auto_poll"
                  }).catch(() => {})
                : Promise.resolve(),
              hasCt
                ? syncPendingCheapToolsOrders({
                    maxOrders: 5,
                    minIntervalMs: 30_000
                  }).catch(() => {})
                : Promise.resolve()
            ])
        }
      ).catch(() => {});
    }
    db.productViews = await getAllProductViews(db.productViews);
    const fazercardsEnabled = isFazerCardsEnabledInDb(db);
    const bulkepinBalance = isBulkEpinConfigured()
      ? await getBulkEpinBalance().catch(() => null)
      : null;
    res.json({
      ...buildAdminSnapshot(db),
      fazercardsBalance: fazercardsEnabled ? undefined : null,
      bulkepinConfigured: isBulkEpinConfigured(),
      bulkepinBalance
    });
  })
);

app.get(
  "/api/admin/summary",
  requireAdmin,
  wrap(async (req, res) => {
    const forceFresh = req.query?.fresh === "1";
    const db = await loadDb({ bypassCache: forceFresh });
    res.removeHeader("Pragma");
    res.removeHeader("Expires");
    res.setHeader("Cache-Control", "private, max-age=10");
    res.json({ ...buildSummary(db), storageStatus: getStorageStatus() });
  })
);

app.get(
  "/api/admin/storage-status",
  requireAdmin,
  wrap(async (_req, res) => {
    await loadDb();
    res.json({ ok: true, storageStatus: getStorageStatus() });
  })
);

app.post(
  "/api/admin/migrate-from-blob",
  requireAdmin,
  wrap(async (_req, res) => {
    return res.status(410).json({
      ok: false,
      error: "Vercel Blob support has been removed. All storage runs directly on Upstash Redis."
    });
  })
);

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "product";
}

function validateSafeImageField(rawVal, fieldLabel = "Image") {
  if (rawVal === undefined) return { unchanged: true };
  const rawImg = rawVal === null ? "" : String(rawVal).trim();
  if (!rawImg) return { value: null };
  if (rawImg.length > 1_200_000) {
    return { error: `${fieldLabel} is too large. Please upload a smaller image (under 1 MB).` };
  }
  const isSafeDataUrl = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(rawImg);
  const isSafeHttpUrl = /^https?:\/\/[^\s]+$/i.test(rawImg);
  const isSafeRelative = /^\/images\/[A-Za-z0-9._/-]+$/i.test(rawImg);
  if (!isSafeDataUrl && !isSafeHttpUrl && !isSafeRelative) {
    return { error: `${fieldLabel} must be a PNG/JPG/WebP/GIF upload or a valid http(s) image URL.` };
  }
  return { value: rawImg };
}

const CANONICAL_DELIVERY_LABELS = {
  uid_topup: "UID Top-Up",
  redeem_code: "Instant Code",
  subscription: "Subscription Activation",
  manual: "Manual Delivery"
};

function resolveDeliveryModeAndLabel(rawDeliveryType, { requiresId, category }) {
  const raw = String(rawDeliveryType || "").trim();
  const lower = raw.toLowerCase();

  if (lower === "uid_topup" || lower === "uid top-up" || lower === "direct uid top-up") {
    return { deliveryMode: "uid_topup", deliveryType: CANONICAL_DELIVERY_LABELS.uid_topup };
  }
  if (lower === "redeem_code" || lower === "instant code" || lower === "digital redeem code") {
    return { deliveryMode: "redeem_code", deliveryType: CANONICAL_DELIVERY_LABELS.redeem_code };
  }
  if (
    lower === "subscription" ||
    lower === "subscription activation" ||
    lower === "account activation" ||
    lower === "account invite" ||
    lower === "automated activation"
  ) {
    return {
      deliveryMode: "subscription",
      deliveryType:
        lower === "subscription" ? CANONICAL_DELIVERY_LABELS.subscription : raw || CANONICAL_DELIVERY_LABELS.subscription
    };
  }
  if (lower === "manual" || lower === "manual delivery") {
    return { deliveryMode: "manual", deliveryType: CANONICAL_DELIVERY_LABELS.manual };
  }

  if (!requiresId) {
    return { deliveryMode: "redeem_code", deliveryType: raw || CANONICAL_DELIVERY_LABELS.redeem_code };
  }
  if (category === "Subscriptions") {
    return { deliveryMode: "subscription", deliveryType: raw || CANONICAL_DELIVERY_LABELS.subscription };
  }
  return { deliveryMode: "uid_topup", deliveryType: raw || CANONICAL_DELIVERY_LABELS.uid_topup };
}

function normalizeHowItWorks(rawVal, existingVal = null) {
  if (rawVal === undefined) {
    return Array.isArray(existingVal) && existingVal.length > 0 ? existingVal : null;
  }
  if (rawVal === null) return null;
  const lines = Array.isArray(rawVal)
    ? rawVal
    : String(rawVal).replace(/\r\n/g, "\n").split("\n");
  const cleaned = lines
    .map((line) => String(line || "").replace(/^\s*(?:\d+[.)]\s*|[•\-*]\s*)/, "").trim())
    .filter(Boolean);
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeProductPayload(body, existing = null, allowedCategories = null) {
  const name = String(body.name ?? existing?.name ?? "").trim();
  if (!name) return { error: "Product title is required." };

  const category = String(body.category ?? existing?.category ?? "Game Top-Ups").trim();
  if (!category || category.toLowerCase() === "all" || category.length > 60) {
    return { error: "Enter a valid category name (1–60 characters)." };
  }
  if (Array.isArray(allowedCategories) && allowedCategories.length > 0) {
    const validNames = new Set(
      allowedCategories
        .map((c) => String(typeof c === "string" ? c : c?.name || "").trim().toLowerCase())
        .filter(Boolean)
    );
    const unchangedExistingCategory =
      Boolean(existing?.category) &&
      category.toLowerCase() === String(existing.category).trim().toLowerCase();
    if (
      validNames.size > 0 &&
      !unchangedExistingCategory &&
      !validNames.has(category.toLowerCase())
    ) {
      return { error: `Unknown category "${category}". Select an existing category.` };
    }
  }

  const stockRaw = body.stock ?? existing?.stock ?? 0;
  const stock = Math.floor(Number(stockRaw));
  if (!Number.isFinite(stock) || stock < 0) {
    return { error: "Stock count must be 0 or greater." };
  }

  const requiresId =
    typeof body.requiresId === "boolean"
      ? body.requiresId
      : Boolean(existing?.requiresId ?? existing?.inputType !== "none");

  const isGameUidCategory =
    category === "Game Top-Ups" ||
    category === "Game Currencies" ||
    category === "Games & Passes";
  const defaultInputType = isGameUidCategory ? "uid" : "email";
  const requestedInputType = String(body.inputType ?? existing?.inputType ?? defaultInputType).trim();
  const inputType = requiresId
    ? requestedInputType === "email"
      ? "email"
      : "uid"
    : "none";

  const defaultInputLabel = inputType === "email" ? "Account Email" : "Player ID (UID)";
  const defaultPlaceholder = inputType === "email" ? "you@example.com" : "e.g. 5123456789";
  const inputLabel = requiresId
    ? String(body.inputLabel ?? existing?.inputLabel ?? defaultInputLabel).trim() || defaultInputLabel
    : null;
  const inputPlaceholder = requiresId
    ? String(body.inputPlaceholder ?? existing?.inputPlaceholder ?? defaultPlaceholder).trim() || defaultPlaceholder
    : null;

  const defaultDelivery =
    !requiresId
      ? "Instant Code"
      : category === "Subscriptions"
      ? "Subscription Activation"
      : "UID Top-Up";
  const resolvedDelivery = resolveDeliveryModeAndLabel(
    body.deliveryType ?? existing?.deliveryType ?? defaultDelivery,
    { requiresId, category }
  );
  const deliveryType = resolvedDelivery.deliveryType;
  const deliveryMode =
    body.deliveryMode && CANONICAL_DELIVERY_LABELS[String(body.deliveryMode).trim()]
      ? String(body.deliveryMode).trim()
      : resolvedDelivery.deliveryMode;

  const description =
    String(body.description ?? existing?.description ?? "").trim() ||
    `${name} delivered via ${deliveryType.toLowerCase()}.`;

  const deliveryTimeRaw =
    body.deliveryTime !== undefined ? String(body.deliveryTime || "").trim() : existing?.deliveryTime ?? "";
  const deliveryTime = deliveryTimeRaw ? deliveryTimeRaw.slice(0, 80) : null;

  const howItWorks = normalizeHowItWorks(body.howItWorks, existing?.howItWorks ?? null);

  const importantNotesRaw =
    body.importantNotes !== undefined ? String(body.importantNotes || "").trim() : existing?.importantNotes ?? "";
  const importantNotes = importantNotesRaw || null;

  const slug = existing?.id || slugify(name);

  let packages = [];
  if (Array.isArray(body.packages) && body.packages.length > 0) {
    const existingPkgById = new Map((existing?.packages || []).map((p) => [String(p.id), p]));
    for (let i = 0; i < body.packages.length; i++) {
      const rawPkg = body.packages[i] || {};
      const label = String(rawPkg.label || "").trim();
      const priceEtb = Math.round(Number(rawPkg.priceEtb));
      if (!label) return { error: `Package #${i + 1} label is required.` };
      if (!Number.isFinite(priceEtb) || priceEtb <= 0) {
        return { error: `Package "${label}" price must be greater than 0 ETB.` };
      }
      const pkgId = String(rawPkg.id || `${slug}-pkg-${i + 1}-${crypto.randomInt(10, 99)}`).trim();
      const prevPkg = existingPkgById.get(pkgId);
      const pkgObj = {
        id: pkgId,
        label,
        priceEtb,
        tag: String(rawPkg.tag || "Standard").trim() || "Standard",
        popular: Boolean(rawPkg.popular),
        active: rawPkg.active !== false
      };
      if (rawPkg.stock !== undefined && rawPkg.stock !== null && rawPkg.stock !== "") {
        const s = Math.floor(Number(rawPkg.stock));
        if (Number.isFinite(s) && s >= 0) {
          pkgObj.stock = s;
          pkgObj.inStock = s > 0;
        }
      } else if (prevPkg && prevPkg.stock !== undefined && prevPkg.stock !== null) {
        pkgObj.stock = prevPkg.stock;
        if (typeof prevPkg.inStock === "boolean") pkgObj.inStock = prevPkg.inStock;
      }
      if (typeof rawPkg.inStock === "boolean") {
        pkgObj.inStock = rawPkg.inStock;
      }
      if (typeof rawPkg.manualOutOfStock === "boolean") {
        pkgObj.manualOutOfStock = rawPkg.manualOutOfStock;
        if (rawPkg.manualOutOfStock) {
          pkgObj.inStock = false;
        } else if (pkgObj.stock === undefined || pkgObj.stock > 0) {
          pkgObj.inStock = true;
        }
      } else if (prevPkg?.manualOutOfStock === true) {
        pkgObj.manualOutOfStock = true;
        pkgObj.inStock = false;
      }
      const pkgFcCat = String(rawPkg.fazercardsCategoryId || prevPkg?.fazercardsCategoryId || "").trim();
      const pkgFcCard = String(rawPkg.fazercardsCardId || rawPkg.fazercardsOfferId || prevPkg?.fazercardsCardId || "").trim();
      const pkgFcKind =
        rawPkg.fazercardsKind === "gift_card"
          ? "gift_card"
          : rawPkg.fazercardsKind === "topup"
          ? "topup"
          : prevPkg?.fazercardsKind || null;
      const pkgFcFieldKey = String(rawPkg.fazercardsFieldKey || prevPkg?.fazercardsFieldKey || "").trim();
      const hasExplicitRawUsd =
        rawPkg.wholesaleUsd !== undefined &&
        rawPkg.wholesaleUsd !== null &&
        rawPkg.wholesaleUsd !== "" &&
        Number.isFinite(Number(rawPkg.wholesaleUsd)) &&
        Number(rawPkg.wholesaleUsd) > 0;
      const pkgUsd = hasExplicitRawUsd ? Number(rawPkg.wholesaleUsd) : Number(prevPkg?.wholesaleUsd);
      const pkgBaseCostUsd = hasExplicitRawUsd
        ? Number(rawPkg.wholesaleUsd)
        : Number(rawPkg.baseCostUsd ?? prevPkg?.baseCostUsd);
      if (pkgFcCat) pkgObj.fazercardsCategoryId = pkgFcCat;
      if (pkgFcCard) pkgObj.fazercardsCardId = pkgFcCard;
      if (pkgFcKind) pkgObj.fazercardsKind = pkgFcKind;
      if (pkgFcFieldKey) pkgObj.fazercardsFieldKey = pkgFcFieldKey;
      if (Number.isFinite(pkgUsd) && pkgUsd > 0) pkgObj.wholesaleUsd = pkgUsd;
      if (Number.isFinite(pkgBaseCostUsd) && pkgBaseCostUsd > 0) pkgObj.baseCostUsd = pkgBaseCostUsd;

      // Preserve Bulk E-Pin & supplier fulfillment metadata from existing package
      const pkgSupplier = String(rawPkg.supplier || prevPkg?.supplier || "").trim();
      const pkgBeKind = String(rawPkg.bulkepinKind || prevPkg?.bulkepinKind || "").trim();
      const pkgBeProductKey = String(rawPkg.bulkepinProductKey || prevPkg?.bulkepinProductKey || "").trim();
      const pkgBeOfferId = String(rawPkg.bulkepinOfferId || prevPkg?.bulkepinOfferId || "").trim();
      const pkgBeFieldKey = String(rawPkg.bulkepinFieldKey || prevPkg?.bulkepinFieldKey || "").trim();
      const pkgBeExtraFieldKey = String(rawPkg.bulkepinExtraFieldKey || prevPkg?.bulkepinExtraFieldKey || "").trim();
      const pkgRequiredFields = Array.isArray(rawPkg.requiredFields)
        ? rawPkg.requiredFields
        : Array.isArray(prevPkg?.requiredFields)
        ? prevPkg.requiredFields
        : null;
      if (pkgSupplier) pkgObj.supplier = pkgSupplier;
      if (pkgBeKind) pkgObj.bulkepinKind = pkgBeKind;
      if (pkgBeProductKey) pkgObj.bulkepinProductKey = pkgBeProductKey;
      if (pkgBeOfferId) pkgObj.bulkepinOfferId = pkgBeOfferId;
      if (pkgBeFieldKey) pkgObj.bulkepinFieldKey = pkgBeFieldKey;
      if (pkgBeExtraFieldKey) pkgObj.bulkepinExtraFieldKey = pkgBeExtraFieldKey;
      if (pkgRequiredFields && pkgRequiredFields.length > 0) pkgObj.requiredFields = pkgRequiredFields;

      // Preserve manualPriceLock or enable it whenever an admin explicitly changes this package's priceEtb
      const priceChanged = prevPkg ? Number(prevPkg.priceEtb) !== priceEtb : false;
      if (typeof rawPkg.manualPriceLock === "boolean") {
        pkgObj.manualPriceLock = rawPkg.manualPriceLock;
      } else if (priceChanged || prevPkg?.manualPriceLock === true) {
        pkgObj.manualPriceLock = true;
      }
      // Preserve optional package metadata (OOS timestamp, promo compare price, custom package notes)
      const pkgOosSince = rawPkg.outOfStockSince ?? prevPkg?.outOfStockSince;
      if (pkgOosSince) pkgObj.outOfStockSince = pkgOosSince;
      const pkgCompare = rawPkg.compareAtPriceEtb ?? prevPkg?.compareAtPriceEtb;
      if (Number.isFinite(Number(pkgCompare)) && Number(pkgCompare) > 0) {
        pkgObj.compareAtPriceEtb = Math.round(Number(pkgCompare));
      }
      const pkgDiscount = rawPkg.discountPct ?? prevPkg?.discountPct;
      if (Number.isFinite(Number(pkgDiscount)) && Number(pkgDiscount) > 0) {
        pkgObj.discountPct = Number(pkgDiscount);
      }
      const pkgDesc = rawPkg.description ?? prevPkg?.description;
      if (typeof pkgDesc === "string" && pkgDesc.trim()) pkgObj.description = pkgDesc.trim();
      const pkgInstr = rawPkg.instructions ?? prevPkg?.instructions;
      if (typeof pkgInstr === "string" && pkgInstr.trim()) pkgObj.instructions = pkgInstr.trim();
      packages.push(pkgObj);
    }
  } else if (body.priceEtb !== undefined) {
    const priceEtb = Math.round(Number(body.priceEtb));
    if (!Number.isFinite(priceEtb) || priceEtb <= 0) {
      return { error: "Price must be greater than 0 ETB." };
    }
    const existingFirst = existing?.packages?.[0];
    packages = [
      {
        ...(existingFirst || {}),
        id: existingFirst?.id || `${slug}-default`,
        label: String(body.packageLabel || existingFirst?.label || name).trim(),
        priceEtb,
        tag: String(body.packageTag || existingFirst?.tag || "Standard").trim(),
        manualPriceLock: true
      }
    ];
  } else if (existing?.packages?.length) {
    packages = existing.packages;
  } else {
    return { error: "At least one package with a valid ETB price is required." };
  }

  const voucherPrefix =
    deliveryType === "Instant Code"
      ? String(body.voucherPrefix ?? existing?.voucherPrefix ?? slug.replace(/-/g, "").slice(0, 4).toUpperCase()).trim() || "DROP"
      : null;

  const imgCheck = validateSafeImageField(body.imageUrl, "Product image");
  if (imgCheck.error) return { error: imgCheck.error };
  const imageUrl = imgCheck.unchanged ? existing?.imageUrl ?? null : imgCheck.value;

  const bannerCheck = validateSafeImageField(body.bannerImage, "Banner image");
  if (bannerCheck.error) return { error: bannerCheck.error };
  const bannerImage = bannerCheck.unchanged ? existing?.bannerImage ?? null : bannerCheck.value;

  const redeemUrlCheck = validateSafeRedeemUrl(body.redeemUrl);
  if (redeemUrlCheck.error) return { error: redeemUrlCheck.error };
  const redeemUrl = redeemUrlCheck.unchanged ? existing?.redeemUrl ?? null : redeemUrlCheck.value;

  const visible =
    body.visible !== undefined ? Boolean(body.visible) : existing?.visible !== false;
  const featured =
    body.featured !== undefined ? Boolean(body.featured) : Boolean(existing?.featured);
  const sortOrderRaw = body.sortOrder !== undefined ? body.sortOrder : existing?.sortOrder;
  const sortOrder =
    sortOrderRaw === "" || sortOrderRaw === null || sortOrderRaw === undefined
      ? null
      : Number.isFinite(Number(sortOrderRaw))
      ? Math.floor(Number(sortOrderRaw))
      : existing?.sortOrder ?? null;

  const fazercardsCategoryId =
    body.fazercardsCategoryId !== undefined
      ? String(body.fazercardsCategoryId || "").trim() || null
      : existing?.fazercardsCategoryId ?? null;
  const fazercardsCardId =
    body.fazercardsCardId !== undefined
      ? String(body.fazercardsCardId || "").trim() || null
      : existing?.fazercardsCardId ?? null;
  const fazercardsKind =
    body.fazercardsKind !== undefined
      ? body.fazercardsKind === "gift_card"
        ? "gift_card"
        : "topup"
      : existing?.fazercardsKind ?? "topup";
  const fazercardsFieldKey =
    body.fazercardsFieldKey !== undefined
      ? String(body.fazercardsFieldKey || "").trim() || "player_id"
      : existing?.fazercardsFieldKey ?? "player_id";

  let cheaptoolsVariantId = existing?.cheaptoolsVariantId ?? null;
  if (body.cheaptoolsVariantId !== undefined) {
    const rawCt = body.cheaptoolsVariantId;
    if (rawCt === null || rawCt === "") {
      cheaptoolsVariantId = null;
    } else {
      const parsedCt = Math.floor(Number(rawCt));
      if (!Number.isFinite(parsedCt) || parsedCt <= 0) {
        return { error: "CheapTools Variant ID must be a positive number." };
      }
      cheaptoolsVariantId = parsedCt;
    }
  }
  const cheaptoolsProductId =
    body.cheaptoolsProductId !== undefined
      ? body.cheaptoolsProductId
        ? Math.floor(Number(body.cheaptoolsProductId))
        : null
      : existing?.cheaptoolsProductId ?? null;

  const rawFulfillment = String(
    body.fulfillmentType ??
      existing?.fulfillmentType ??
      (cheaptoolsVariantId
        ? "auto_cheaptools"
        : fazercardsCategoryId
        ? "auto_fazercards"
        : "manual")
  ).trim();
  const fulfillmentType =
    rawFulfillment === "auto_cheaptools"
      ? "auto_cheaptools"
      : rawFulfillment === "auto_fazercards"
      ? "auto_fazercards"
      : rawFulfillment === "auto_bulkepin"
      ? "auto_bulkepin"
      : "manual";
  if (fulfillmentType === "auto_cheaptools" && !cheaptoolsVariantId) {
    return { error: "CheapTools Variant ID is required when fulfillment type is auto_cheaptools." };
  }
  if (fulfillmentType === "auto_fazercards" && !fazercardsCategoryId) {
    return { error: "FazerCards Category ID is required when fulfillment type is auto_fazercards." };
  }

  const hasExplicitRegion = body.region !== undefined && String(body.region || "").trim().length > 0;
  const rawRegion =
    body.region !== undefined ? String(body.region || "").trim().slice(0, 40) : existing?.region ?? "";
  const adminRegionOverride =
    body.region !== undefined
      ? hasExplicitRegion
      : Boolean(existing?.adminRegionOverride);
  const regionCheck = evaluateRegionCompatibility({
    name,
    category_id: fazercardsCategoryId || existing?.id || "",
    region: rawRegion,
    adminRegionOverride,
    description
  });
  if (!regionCheck.allowed) {
    return { error: regionCheck.reason };
  }

  const manualOutOfStock =
    typeof body.manualOutOfStock === "boolean"
      ? body.manualOutOfStock
      : Boolean(existing?.manualOutOfStock);

  const requiredFields = Array.isArray(body.requiredFields)
    ? body.requiredFields
    : requiresId === false && Array.isArray(existing?.requiredFields)
    ? []
    : existing?.requiredFields;

  return {
    data: {
      name,
      category,
      region: hasExplicitRegion ? rawRegion : regionCheck.region,
      adminRegionOverride,
      productType: body.productType ?? existing?.productType ?? null,
      fulfillmentType,
      cheaptoolsVariantId,
      cheaptoolsProductId,
      cheaptoolsSlug:
        body.cheaptoolsSlug !== undefined
          ? String(body.cheaptoolsSlug || "").trim() || null
          : existing?.cheaptoolsSlug ?? null,
      hasWarranty: body.hasWarranty !== undefined ? Boolean(body.hasWarranty) : Boolean(existing?.hasWarranty),
      warrantyDurationDays:
        body.warrantyDurationDays !== undefined
          ? Math.max(0, Math.floor(Number(body.warrantyDurationDays) || 0))
          : Number(existing?.warrantyDurationDays || 0),
      fazercardsCategoryId,
      fazercardsCardId,
      fazercardsKind: fulfillmentType === "auto_fazercards" ? fazercardsKind : existing?.fazercardsKind ?? null,
      fazercardsFieldKey: fulfillmentType === "auto_fazercards" ? fazercardsFieldKey : existing?.fazercardsFieldKey ?? null,
      badge: String(body.badge ?? existing?.badge ?? (deliveryType === "Instant Code" ? "Instant" : "Top-Up")).trim(),
      deliveryType,
      deliveryMode,
      deliveryTime,
      howItWorks,
      importantNotes,
      redeemUrl,
      supplierRedeemUrl: existing?.supplierRedeemUrl ?? null,
      requiresId,
      ...(requiredFields !== undefined ? { requiredFields } : {}),
      inputType,
      inputLabel,
      inputPlaceholder,
      stock,
      accent: String(body.accent ?? existing?.accent ?? "#b8361b").trim(),
      voucherPrefix,
      imageUrl,
      bannerImage,
      visible,
      featured,
      manualOutOfStock,
      sortOrder,
      description,
      packages
    }
  };
}

/* ------------------------------------------------------------------ */
/* Admin Categories CRUD (strictly birrdrop:catalog via mutateCatalog) */
/* ------------------------------------------------------------------ */
app.get(
  "/api/admin/categories",
  requireAdmin,
  wrap(async (_req, res) => {
    const catalog = await loadCatalogOnly({ bypassCache: true });
    res.json({ categories: getCategoriesFromDb(catalog) });
  })
);

app.post(
  "/api/admin/categories",
  requireAdmin,
  wrap(async (req, res) => {
    const {
      name: rawName,
      slug: rawSlug,
      shortLabel: rawShortLabel,
      icon: rawIcon,
      description = "",
      visible = true,
      featured = false
    } = req.body || {};
    const name = String(rawName || "").trim();
    if (!name || name.toLowerCase() === "all" || name.length > 60) {
      return res.status(400).json({ error: "Enter a valid category name (1–60 characters)." });
    }
    const slug = slugify(String(rawSlug || "").trim() || name);
    const shortLabel = String(rawShortLabel || "").trim().slice(0, 40) || name;
    const icon = String(rawIcon || "").trim().toLowerCase().slice(0, 32) || "folder";

    const result = await mutateCatalog((db) => {
      const list = getCategoriesFromDb(db);
      if (list.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
        return { save: false, status: 409, error: `Category "${name}" already exists.` };
      }
      if (list.some((c) => c.slug.toLowerCase() === slug.toLowerCase())) {
        return { save: false, status: 409, error: `Slug "${slug}" is already in use.` };
      }
      const nextOrder = list.reduce((m, c) => Math.max(m, Number(c.sortOrder) || 0), -1) + 1;
      const created = {
        id: `cat-${slug}-${crypto.randomInt(10, 99)}`,
        slug,
        name,
        shortLabel,
        icon,
        description: String(description || "").trim(),
        sortOrder: nextOrder,
        visible: visible !== false,
        featured: Boolean(featured)
      };
      setCategoriesInDb(db, [...list, created]);
      return { save: true, category: created, categories: getCategoriesFromDb(db) };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    await invalidateCatalogCaches();
    metric("admin.categories_created", 1);
    return res.status(201).json({ category: result.category, categories: result.categories });
  })
);

app.put(
  "/api/admin/categories/reorder",
  requireAdmin,
  wrap(async (req, res) => {
    const orderedIds = Array.isArray(req.body?.orderedIds)
      ? req.body.orderedIds.map((id) => String(id))
      : null;
    if (!orderedIds || orderedIds.length === 0) {
      return res.status(400).json({ error: "orderedIds array is required." });
    }

    const result = await mutateCatalog((db) => {
      const list = getCategoriesFromDb(db);
      const rank = new Map(orderedIds.map((id, i) => [id, i]));
      const reordered = list
        .map((c, idx) => ({
          ...c,
          sortOrder: rank.has(c.id) ? rank.get(c.id) : orderedIds.length + idx
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((c, idx) => ({ ...c, sortOrder: idx }));
      setCategoriesInDb(db, reordered);
      return { save: true, categories: reordered };
    });

    await invalidateCatalogCaches();
    return res.json({ ok: true, categories: result.categories });
  })
);

app.put(
  "/api/admin/categories/:id",
  requireAdmin,
  wrap(async (req, res) => {
    const catId = String(req.params.id || "").trim();
    const {
      name: rawName,
      slug: rawSlug,
      shortLabel: rawShortLabel,
      icon: rawIcon,
      description,
      visible,
      featured,
      sortOrder
    } = req.body || {};

    const result = await mutateCatalog((db) => {
      const list = getCategoriesFromDb(db);
      const idx = list.findIndex((c) => c.id === catId);
      if (idx === -1) return { save: false, status: 404, error: "Category not found." };

      const existing = list[idx];
      const nextName = rawName !== undefined ? String(rawName || "").trim() : existing.name;
      if (!nextName || nextName.toLowerCase() === "all" || nextName.length > 60) {
        return { save: false, status: 400, error: "Enter a valid category name (1–60 characters)." };
      }
      const nextSlug =
        rawSlug !== undefined ? slugify(String(rawSlug || "").trim() || nextName) : existing.slug;
      const nextShortLabel =
        rawShortLabel !== undefined
          ? String(rawShortLabel || "").trim().slice(0, 40) || nextName
          : existing.shortLabel && existing.shortLabel !== existing.name
          ? existing.shortLabel
          : nextName;
      const nextIcon =
        rawIcon !== undefined
          ? String(rawIcon || "").trim().toLowerCase().slice(0, 32) || existing.icon || "folder"
          : existing.icon || "folder";

      if (list.some((c, i) => i !== idx && c.name.toLowerCase() === nextName.toLowerCase())) {
        return { save: false, status: 409, error: `Category "${nextName}" already exists.` };
      }
      if (list.some((c, i) => i !== idx && c.slug.toLowerCase() === nextSlug.toLowerCase())) {
        return { save: false, status: 409, error: `Slug "${nextSlug}" is already in use.` };
      }

      const updated = {
        ...existing,
        name: nextName,
        slug: nextSlug,
        shortLabel: nextShortLabel,
        icon: nextIcon,
        description:
          description !== undefined
            ? String(description || "").trim()
            : existing.description,
        visible: visible !== undefined ? Boolean(visible) : existing.visible,
        featured: featured !== undefined ? Boolean(featured) : existing.featured,
        sortOrder:
          sortOrder !== undefined && Number.isFinite(Number(sortOrder))
            ? Math.floor(Number(sortOrder))
            : existing.sortOrder
      };

      // Cascade rename to products assigned to the previous category name or slug
      let renamedProducts = 0;
      if (nextName !== existing.name || nextSlug !== existing.slug) {
        const oldNameLower = existing.name.toLowerCase();
        const oldSlugLower = existing.slug.toLowerCase();
        for (const p of db.products) {
          const pCatLower = String(p.category || "").trim().toLowerCase();
          if (pCatLower === oldNameLower || pCatLower === oldSlugLower) {
            p.category = nextName;
            renamedProducts++;
          }
        }
        // Cascade slug/name updates to any category-type storefront filters
        if (Array.isArray(db.settings?.storefrontFilters)) {
          for (const f of db.settings.storefrontFilters) {
            if (!f || f.type !== "category" || !f.config) continue;
            const fSlug = slugify(f.config.categorySlug || f.config.categoryName || "");
            if (fSlug === oldSlugLower || String(f.config.categoryName || "").toLowerCase() === oldNameLower) {
              f.config.categorySlug = nextSlug;
              f.config.categoryName = nextName;
            }
          }
        }
      }

      list[idx] = updated;
      setCategoriesInDb(db, list.sort((a, b) => a.sortOrder - b.sortOrder));
      return {
        save: true,
        category: updated,
        categories: getCategoriesFromDb(db),
        renamedProducts
      };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    await invalidateCatalogCaches();
    return res.json({
      category: result.category,
      categories: result.categories,
      renamedProducts: result.renamedProducts
    });
  })
);

app.delete(
  "/api/admin/categories/:id",
  requireAdmin,
  wrap(async (req, res) => {
    const catId = String(req.params.id || "").trim();
    const reassignToRaw = String(req.body?.reassignTo || req.query?.reassignTo || "").trim();
    const result = await mutateCatalog((db) => {
      const list = getCategoriesFromDb(db);
      const idx = list.findIndex((c) => c.id === catId);
      if (idx === -1) return { save: false, status: 404, error: "Category not found." };

      const [removed] = list.splice(idx, 1);
      const fallbackTarget =
        (reassignToRaw &&
          list.find(
            (c) =>
              c.id === reassignToRaw ||
              c.slug.toLowerCase() === reassignToRaw.toLowerCase() ||
              c.name.toLowerCase() === reassignToRaw.toLowerCase()
          )?.name) ||
        "Uncategorized";

      let reassignedCount = 0;
      const remNameLower = removed.name.toLowerCase();
      const remSlugLower = removed.slug.toLowerCase();
      for (const p of db.products) {
        const pCatLower = String(p.category || "").trim().toLowerCase();
        if (pCatLower === remNameLower || pCatLower === remSlugLower) {
          p.category = fallbackTarget;
          reassignedCount++;
        }
      }
      setCategoriesInDb(db, list.map((c, i) => ({ ...c, sortOrder: i })));
      return {
        save: true,
        deletedId: removed.id,
        reassignedCount,
        reassignedTo: fallbackTarget,
        categories: getCategoriesFromDb(db)
      };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    await invalidateCatalogCaches();
    return res.json({
      ok: true,
      deletedId: result.deletedId,
      reassignedCount: result.reassignedCount,
      reassignedTo: result.reassignedTo,
      categories: result.categories
    });
  })
);

/* ------------------------------------------------------------------ */
/* Admin Storefront Filter Pills / Collections CRUD                    */
/* ------------------------------------------------------------------ */
const STOREFRONT_FILTER_TYPES = new Set(["max_price", "flag", "manual", "category"]);
const STOREFRONT_FILTER_FLAGS = new Set(["popular", "in_stock", "auto_delivery", "new"]);

function validateStorefrontFilterBody(body, existing = null) {
  const label =
    body.label !== undefined ? String(body.label || "").trim() : existing?.label || "";
  if (!label || label.length > 60) {
    return { error: "Enter a filter label (1–60 characters)." };
  }
  const type = body.type !== undefined ? String(body.type || "").trim() : existing?.type || "flag";
  if (!STOREFRONT_FILTER_TYPES.has(type)) {
    return { error: "Filter type must be max_price, flag, manual, or category." };
  }
  const rawSlug =
    body.slug !== undefined
      ? String(body.slug || "").trim()
      : existing?.slug || "";
  const slug = slugify(rawSlug || label);

  const rawCfg =
    body.config && typeof body.config === "object"
      ? body.config
      : existing?.type === type && existing?.config
      ? existing.config
      : {};
  const sanitizeIds = (val) =>
    Array.isArray(val)
      ? [...new Set(val.map((x) => String(x || "").trim()).filter(Boolean))]
      : [];
  const rawInclude =
    rawCfg.includeProductIds !== undefined
      ? rawCfg.includeProductIds
      : body.includeProductIds !== undefined
      ? body.includeProductIds
      : existing?.config?.includeProductIds;
  const rawExclude =
    rawCfg.excludeProductIds !== undefined
      ? rawCfg.excludeProductIds
      : body.excludeProductIds !== undefined
      ? body.excludeProductIds
      : existing?.config?.excludeProductIds;
  const includeProductIds = sanitizeIds(rawInclude);
  const excludeSet = new Set(sanitizeIds(rawExclude));
  for (const id of includeProductIds) excludeSet.delete(id);
  const excludeProductIds = [...excludeSet];

  let config = {};
  if (type === "max_price") {
    const maxPrice = Math.round(Number(rawCfg.maxPrice ?? body.maxPrice));
    if (!Number.isFinite(maxPrice) || maxPrice <= 0 || maxPrice > 10_000_000) {
      return { error: "Price cap must be a positive ETB amount." };
    }
    config = { maxPrice, includeProductIds, excludeProductIds };
  } else if (type === "flag") {
    const flag = String(rawCfg.flag ?? body.flag ?? "").trim().toLowerCase();
    if (!STOREFRONT_FILTER_FLAGS.has(flag)) {
      return { error: "Flag must be popular, in_stock, auto_delivery, or new." };
    }
    config = { flag, includeProductIds, excludeProductIds };
  } else if (type === "manual") {
    const ids = sanitizeIds(rawCfg.productIds ?? body.productIds);
    config = { productIds: ids };
  } else if (type === "category") {
    const rawCatSlug = String(
      rawCfg.categorySlug ?? body.categorySlug ?? rawCfg.categoryName ?? ""
    ).trim();
    if (!rawCatSlug) {
      return { error: "Select a target category for this filter pill." };
    }
    const categorySlug = slugify(rawCatSlug);
    const categoryName = String(rawCfg.categoryName ?? body.categoryName ?? "").trim();
    config = {
      categorySlug,
      ...(categoryName ? { categoryName } : {}),
      includeProductIds,
      excludeProductIds
    };
  }

  const rawPlacement =
    body.placement !== undefined
      ? String(body.placement || "").trim().toLowerCase()
      : existing?.placement || "";
  const placement =
    rawPlacement === "top_bar" || rawPlacement === "home_shelf"
      ? rawPlacement
      : type === "category"
      ? "top_bar"
      : "home_shelf";

  return {
    data: {
      label,
      slug,
      type,
      placement,
      config,
      visible: body.visible !== undefined ? Boolean(body.visible) : existing ? existing.visible !== false : true,
      sortOrder:
        body.sortOrder !== undefined && Number.isFinite(Number(body.sortOrder))
          ? Math.floor(Number(body.sortOrder))
          : existing?.sortOrder
    }
  };
}

app.get(
  "/api/admin/storefront-filters",
  requireAdmin,
  wrap(async (_req, res) => {
    const catalog = await loadCatalogOnly({ bypassCache: true });
    res.json({ storefrontFilters: getStorefrontFiltersFromDb(catalog) });
  })
);

app.post(
  "/api/admin/storefront-filters",
  requireAdmin,
  wrap(async (req, res) => {
    const parsed = validateStorefrontFilterBody(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const result = await mutateCatalog((db) => {
      if (!db.settings || typeof db.settings !== "object") db.settings = {};
      const list = getStorefrontFiltersFromDb(db);
      let slug = parsed.data.slug;
      if (list.some((f) => f.slug.toLowerCase() === slug.toLowerCase())) {
        slug = `${slug}-${crypto.randomInt(10, 99)}`;
      }
      const nextOrder =
        list.length > 0 ? Math.max(...list.map((f) => Number(f.sortOrder || 0))) + 1 : 0;
      const created = normalizeStorefrontFilter(
        {
          id: `filter-${slug}-${crypto.randomInt(100, 999)}`,
          ...parsed.data,
          slug,
          sortOrder: parsed.data.sortOrder ?? nextOrder
        },
        nextOrder
      );
      db.settings.storefrontFilters = [...list, created];
      return { save: true, filter: created, storefrontFilters: getStorefrontFiltersFromDb(db) };
    });

    await invalidateCatalogCaches();
    metric("admin.storefront_filters_created", 1);
    return res.status(201).json({
      filter: result.filter,
      storefrontFilters: result.storefrontFilters
    });
  })
);

app.put(
  "/api/admin/storefront-filters/reorder",
  requireAdmin,
  wrap(async (req, res) => {
    const orderedIds = Array.isArray(req.body?.orderedIds)
      ? req.body.orderedIds.map((id) => String(id))
      : null;
    if (!orderedIds || orderedIds.length === 0) {
      return res.status(400).json({ error: "orderedIds array is required." });
    }

    const result = await mutateCatalog((db) => {
      if (!db.settings || typeof db.settings !== "object") db.settings = {};
      const list = getStorefrontFiltersFromDb(db);
      const rank = new Map(orderedIds.map((id, i) => [id, i]));
      const reordered = list
        .map((f, idx) => ({
          ...f,
          sortOrder: rank.has(f.id) ? rank.get(f.id) : orderedIds.length + idx
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((f, idx) => ({ ...f, sortOrder: idx }));
      db.settings.storefrontFilters = reordered;
      return { save: true, storefrontFilters: reordered };
    });

    await invalidateCatalogCaches();
    return res.json({ ok: true, storefrontFilters: result.storefrontFilters });
  })
);

app.put(
  "/api/admin/storefront-filters/:id",
  requireAdmin,
  wrap(async (req, res) => {
    const filterId = String(req.params.id || "").trim();
    const result = await mutateCatalog((db) => {
      if (!db.settings || typeof db.settings !== "object") db.settings = {};
      const list = getStorefrontFiltersFromDb(db);
      const idx = list.findIndex((f) => f.id === filterId);
      if (idx === -1) return { save: false, status: 404, error: "Filter pill not found." };

      const existing = list[idx];
      const parsed = validateStorefrontFilterBody(req.body || {}, existing);
      if (parsed.error) return { save: false, status: 400, error: parsed.error };

      if (
        list.some(
          (f, i) => i !== idx && f.slug.toLowerCase() === parsed.data.slug.toLowerCase()
        )
      ) {
        return { save: false, status: 409, error: `Slug "${parsed.data.slug}" is already in use.` };
      }

      const updated = normalizeStorefrontFilter(
        {
          ...existing,
          ...parsed.data,
          id: existing.id,
          sortOrder: parsed.data.sortOrder ?? existing.sortOrder
        },
        idx
      );
      list[idx] = updated;
      db.settings.storefrontFilters = list.sort((a, b) => a.sortOrder - b.sortOrder);
      return { save: true, filter: updated, storefrontFilters: getStorefrontFiltersFromDb(db) };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    await invalidateCatalogCaches();
    return res.json({ filter: result.filter, storefrontFilters: result.storefrontFilters });
  })
);

app.delete(
  "/api/admin/storefront-filters/:id",
  requireAdmin,
  wrap(async (req, res) => {
    const filterId = String(req.params.id || "").trim();
    const result = await mutateCatalog((db) => {
      if (!db.settings || typeof db.settings !== "object") db.settings = {};
      const list = getStorefrontFiltersFromDb(db);
      const idx = list.findIndex((f) => f.id === filterId);
      if (idx === -1) return { save: false, status: 404, error: "Filter pill not found." };

      const [removed] = list.splice(idx, 1);
      db.settings.storefrontFilters = list.map((f, i) => ({ ...f, sortOrder: i }));
      return {
        save: true,
        deletedId: removed.id,
        storefrontFilters: getStorefrontFiltersFromDb(db)
      };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    await invalidateCatalogCaches();
    metric("admin.storefront_filters_deleted", 1);
    return res.json({
      ok: true,
      deletedId: result.deletedId,
      storefrontFilters: result.storefrontFilters
    });
  })
);

app.get(
  "/api/admin/products",
  requireAdmin,
  wrap(async (_req, res) => {
    const db = await loadDb({ bypassCache: true });
    const categoriesList = getCategoriesFromDb(db);
    const supplierVisibility = getSupplierVisibilityFromDb(db);
    res.json({
      products: (db.products || []).map((p) => ({
        ...applyDynamicSupplierPricing(decorateProductWithStock(p, db), db),
        detectedRedeemUrl: detectAutoRedeemUrlForProduct(p),
        supplierKey: classifyProductSupplier(p).key,
        supplierHidden: isProductHiddenBySupplierKillSwitch(p, supplierVisibility)
      })),
      supplierVisibility,
      categories: categoriesList.map((c) => c.name),
      categoriesList
    });
  })
);

app.get(
  "/api/admin/products/source-prices",
  requireAdmin,
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const rawFilter = String(req.query?.supplier || "all").trim().toLowerCase();
    const supplierFilter = ["all", "bulkepin", "cheaptools", "fazercards", "manual"].includes(rawFilter)
      ? rawFilter
      : "all";
    const rawVis = String(req.query?.visibility || "all").trim().toLowerCase();
    const visibilityFilter = rawVis === "live" ? "live" : "all";

    const db = await loadDb({ bypassCache: true });
    const bulkepinRate =
      Number(db.bulkepinConfig?.exchangeRateEtb) > 0
        ? Number(db.bulkepinConfig.exchangeRateEtb)
        : Number(db.settings?.exchangeRateEtb) > 0
        ? Number(db.settings.exchangeRateEtb)
        : 200;
    const fazercardsRate =
      Number(db.fazercardsConfig?.exchangeRateEtb) > 0
        ? Number(db.fazercardsConfig.exchangeRateEtb)
        : bulkepinRate;
    const cheaptoolsRate =
      Number(db.cheaptoolsConfig?.exchangeRateEtb) > 0
        ? Number(db.cheaptoolsConfig.exchangeRateEtb)
        : bulkepinRate;
    const fcMarkupMode = db.fazercardsConfig?.markupMode === "flat" ? "flat" : "percent";
    const fcMarkupValue =
      db.fazercardsConfig?.markupValue ?? db.fazercardsConfig?.profitMarginPct ?? 25;
    const ctMarkupMode = db.cheaptoolsConfig?.markupMode === "flat" ? "flat" : "percent";
    const ctMarkupValue = db.cheaptoolsConfig?.markupValue ?? 25;

    const groupDefs = [
      { key: "bulkepin", label: "Bulk Epin" },
      { key: "cheaptools", label: "CheapTools" },
      { key: "fazercards", label: "FazerCards" },
      { key: "manual", label: "Manual / Gemini" }
    ];
    const groupMap = new Map(
      groupDefs.map((g) => [g.key, { key: g.key, label: g.label, productCount: 0, rowCount: 0, rows: [] }])
    );

    // Single Source of Truth:
    // - When visibility=live, pull the exact same storefront product list as GET /api/products
    //   (respects hidden products, supplier kill switch, hidden categories, regional filter, and active packages).
    // - When visibility=all, decorate every DB product using the exact same stock & active-package normalizer.
    const sourceProducts =
      visibilityFilter === "live"
        ? getStorefrontVisibleProducts(db).products
        : (db.products || []).map((rawProd) =>
            decorateProductWithStock(rawProd, db, { onlyActivePackages: true })
          );

    const supplierVisibility = getSupplierVisibilityFromDb(db);
    let totalProducts = 0;
    let liveProducts = 0;
    let activeProducts = 0;
    let outOfStockProducts = 0;
    let totalRows = 0;

    for (const prod of sourceProducts) {
      const supplier = classifyProductSupplier(prod);
      if (supplierFilter !== "all" && supplier.key !== supplierFilter) continue;

      const isHiddenBySupplier = isProductHiddenBySupplierKillSwitch(prod, supplierVisibility);
      const isVisibleOnStorefront = prod.visible !== false && !isHiddenBySupplier;
      if (visibilityFilter === "live" && !isVisibleOnStorefront) continue;

      totalProducts++;
      if (isVisibleOnStorefront) liveProducts++;
      if (prod.availableStock > 0) activeProducts++;
      else outOfStockProducts++;

      const rate =
        supplier.key === "cheaptools"
          ? cheaptoolsRate
          : supplier.key === "bulkepin"
          ? bulkepinRate
          : fazercardsRate;
      const group = groupMap.get(supplier.key) || groupMap.get("manual");
      group.productCount++;

      // Use only active packages, sorted by resolved customer selling price ascending (matching ProductDetailPage)
      const activePkgs = Array.isArray(prod.packages)
        ? prod.packages.filter((pkg) => pkg && pkg.active !== false)
        : [];
      const orderedPkgs =
        activePkgs.length > 0
          ? [...activePkgs].sort(
              (a, b) =>
                resolveCustomerSellingPrice(prod, a, db).priceEtb -
                resolveCustomerSellingPrice(prod, b, db).priceEtb
            )
          : [null];
      const multiPkg = orderedPkgs.length > 1;

      for (const pkg of orderedPkgs) {
        const rawUsd = pkg?.baseCostUsd ?? pkg?.wholesaleUsd ?? prod.baseCostUsd ?? prod.wholesaleUsd;
        const parsedUsd = Number(rawUsd);
        const wholesaleUsd = Number.isFinite(parsedUsd) && parsedUsd > 0 ? parsedUsd : null;

        // Shared single-source-of-truth customer selling price (identical to GET /api/products & ProductDetailPage)
        const resolvedPrice = resolveCustomerSellingPrice(prod, pkg, db);
        const retailEtb = resolvedPrice.priceEtb;
        const compareAtPriceEtb = resolvedPrice.compareAtPriceEtb;

        // Saved ETB cost fallback for non-USD / manually priced products
        const rawManualCostEtb =
          pkg?.buyPriceEtb ?? pkg?.costEtb ?? prod.buyPriceEtb ?? prod.costEtb ?? null;
        const parsedManualCostEtb =
          rawManualCostEtb !== null && rawManualCostEtb !== undefined && rawManualCostEtb !== ""
            ? Number(rawManualCostEtb)
            : NaN;
        const savedCostEtb =
          Number.isFinite(parsedManualCostEtb) && parsedManualCostEtb >= 0
            ? Math.round(parsedManualCostEtb * 100) / 100
            : null;

        const buyPriceEtb =
          wholesaleUsd !== null
            ? Math.round(wholesaleUsd * rate * 100) / 100
            : savedCostEtb;
        const costEtb = buyPriceEtb !== null ? Math.round(buyPriceEtb) : null;
        const profitEtb =
          buyPriceEtb !== null ? Math.round((retailEtb - buyPriceEtb) * 100) / 100 : null;
        const marginEtb = profitEtb !== null ? Math.round(profitEtb) : null;
        const marginPct =
          costEtb !== null && costEtb > 0
            ? Number((((retailEtb - costEtb) / costEtb) * 100).toFixed(1))
            : null;
        const profitMarginPct =
          profitEtb !== null && retailEtb > 0
            ? Number(((profitEtb / retailEtb) * 100).toFixed(1))
            : null;

        const pkgStock = pkg
          ? Math.max(0, Math.floor(Number(pkg.stock ?? prod.availableStock) || 0))
          : prod.availableStock;
        const pkgInStock = pkg ? Boolean(pkg.inStock !== false && pkgStock > 0) : prod.availableStock > 0;

        const pkgLabel = pkg?.label ? String(pkg.label).trim() : "";
        const displayName =
          multiPkg && pkgLabel && pkgLabel.toLowerCase() !== String(prod.name || "").trim().toLowerCase()
            ? `${prod.name} - ${pkgLabel}`
            : prod.name;

        const packageId = pkg?.id ? String(pkg.id) : null;
        const optionKey = packageId ? `${prod.id}::${packageId}` : String(prod.id);

        group.rows.push({
          optionKey,
          productId: prod.id,
          packageId,
          productName: prod.name,
          packageLabel: pkgLabel || null,
          displayName,
          category: prod.category || "",
          supplierKey: supplier.key,
          supplierLabel: supplier.label,
          wholesaleUsd,
          buyPriceUsd: wholesaleUsd,
          buyPriceEtb,
          retailEtb,
          sellingPriceEtb: retailEtb,
          compareAtPriceEtb,
          isOnSale: resolvedPrice.isOnSale,
          formattedPriceEtb: formatCustomerEtb(retailEtb),
          exchangeRateEtb: rate,
          costEtb,
          profitEtb,
          marginEtb,
          marginPct,
          profitMarginPct,
          stock: pkgStock,
          availableStock: prod.availableStock,
          inStock: pkgInStock,
          visible: isVisibleOnStorefront
        });
        group.rowCount++;
        totalRows++;
      }
    }

    const groups = groupDefs
      .map((g) => groupMap.get(g.key))
      .filter((g) => g.rows.length > 0);

    return res.json({
      generatedAt: new Date().toISOString(),
      supplierFilter,
      visibilityFilter,
      summary: {
        totalProducts,
        liveProducts,
        activeProducts,
        outOfStockProducts,
        totalRows,
        exchangeRates: {
          bulkepin: bulkepinRate,
          cheaptools: cheaptoolsRate,
          fazercards: fazercardsRate
        },
        markups: {
          cheaptools: { mode: ctMarkupMode, value: Number(ctMarkupValue) },
          fazercards: { mode: fcMarkupMode, value: Number(fcMarkupValue) }
        }
      },
      groups
    });
  })
);

app.post(
  "/api/admin/products/bulk",
  requireAdmin,
  wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.map((x) => String(x || "").trim()).filter(Boolean))]
      : [];
    const action = String(body.action || "").trim().toLowerCase();
    if (!ids.length || ids.length > 500) {
      return res.status(400).json({ error: "Select between 1 and 500 products." });
    }
    if (!["show", "hide", "set_category"].includes(action)) {
      return res.status(400).json({ error: "Invalid bulk action. Use show, hide, or set_category." });
    }
    const nextCategory = String(body.category || "").trim().slice(0, 60);
    if (action === "set_category" && (!nextCategory || nextCategory.toLowerCase() === "all")) {
      return res.status(400).json({ error: "Select a valid target category." });
    }

    const idSet = new Set(ids);
    const result = await mutateDb((db) => {
      let updatedCount = 0;
      for (const p of db.products || []) {
        if (!idSet.has(p.id)) continue;
        if (action === "show") {
          p.visible = true;
        } else if (action === "hide") {
          p.visible = false;
        } else if (action === "set_category") {
          p.category = nextCategory;
        }
        updatedCount++;
      }
      const supplierVisibility = getSupplierVisibilityFromDb(db);
      return {
        save: updatedCount > 0,
        updatedCount,
        products: (db.products || []).map((p) => ({
          ...decorateProductWithStock(p, db),
          detectedRedeemUrl: detectAutoRedeemUrlForProduct(p),
          supplierKey: classifyProductSupplier(p).key,
          supplierHidden: isProductHiddenBySupplierKillSwitch(p, supplierVisibility)
        }))
      };
    });
    invalidateDbCache();
    await invalidateCatalogCaches();

    metric("admin.products_bulk_updated", result.updatedCount, { action });
    return res.json({
      ok: true,
      action,
      updatedCount: result.updatedCount,
      products: result.products
    });
  })
);

app.post(
  "/api/admin/products",
  requireAdmin,
  wrap(async (req, res) => {
    const parsed = normalizeProductPayload(req.body || {});
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error });
    }

    // If manually importing a CheapTools item whose pre-filled description is empty,
    // title-only, a generic stub, or still the 90-char truncated catalog subtitle ("..."),
    // fetch the full untruncated description before saving.
    if (
      (parsed.data.fulfillmentType === "auto_cheaptools" ||
        Number(parsed.data.cheaptoolsVariantId) > 0) &&
      isTruncatedDescription(parsed.data.description, parsed.data.name)
    ) {
      const resolved = await resolveFullCheapToolsDescription({
        slug: parsed.data.cheaptoolsSlug || "",
        variantId: parsed.data.cheaptoolsVariantId || null,
        productId: parsed.data.cheaptoolsProductId || null,
        title: parsed.data.name,
        fallbackDescription: parsed.data.description,
        hasWarranty: parsed.data.hasWarranty,
        warrantyDurationDays: parsed.data.warrantyDurationDays
      }).catch(() => null);
      if (resolved?.slug) {
        parsed.data.cheaptoolsSlug = resolved.slug;
      }
      if (resolved?.ok && resolved.description && (resolved.source === "product_page" || !resolved.truncated)) {
        parsed.data.description = resolved.description;
      }
    }

    const createdRes = await mutateDb((db) => {
      const dbCategories = getCategoriesFromDb(db);
      const revalidated = normalizeProductPayload(req.body || {}, null, dbCategories);
      if (revalidated.error) {
        return { save: false, status: 400, error: revalidated.error };
      }
      const baseId = slugify(parsed.data.name) || "product";
      let id = baseId;
      let suffix = 2;
      while (db.products.some((p) => p.id === id)) {
        id = `${baseId}-${suffix++}`;
      }
      const created = { id, ...parsed.data };
      db.products.unshift(created);
      return {
        save: true,
        product: {
          ...decorateProductWithStock(created, db),
          detectedRedeemUrl: detectAutoRedeemUrlForProduct(created)
        }
      };
    });

    if (createdRes.error) {
      return res.status(createdRes.status || 400).json({ error: createdRes.error });
    }

    await invalidateCatalogCaches();
    return res.status(201).json({ product: createdRes.product });
  })
);

app.put(
  "/api/admin/products/:id",
  requireAdmin,
  wrap(async (req, res) => {
    const bodyForSave = { ...(req.body || {}) };
    let autoHealedCheapToolsDesc = false;

    // If saving/re-importing a CheapTools product with an empty, title-only, or truncated ("...")
    // description, fetch the full untruncated CheapTools description before mutating DB.
    try {
      const preDb = await loadDb();
      const preExisting = (preDb.products || []).find((p) => p.id === req.params.id);
      if (preExisting) {
        const targetFulfillment = bodyForSave.fulfillmentType ?? preExisting.fulfillmentType;
        const targetVariantId = Number(
          bodyForSave.cheaptoolsVariantId ?? preExisting.cheaptoolsVariantId
        );
        const isCheapToolsProduct =
          targetFulfillment === "auto_cheaptools" ||
          (Number.isFinite(targetVariantId) && targetVariantId > 0);
        const incomingName = String(bodyForSave.name ?? preExisting.name ?? "").trim();
        const incomingDesc =
          bodyForSave.description !== undefined
            ? String(bodyForSave.description ?? "")
            : String(preExisting.description || "");
        const shouldCheckHeal =
          bodyForSave.description !== undefined || !preExisting.manualDescriptionLock;

        if (isCheapToolsProduct && shouldCheckHeal && isTruncatedDescription(incomingDesc, incomingName)) {
          const resolved = await resolveFullCheapToolsDescription({
            slug: bodyForSave.cheaptoolsSlug ?? preExisting.cheaptoolsSlug ?? "",
            variantId: Number.isFinite(targetVariantId) && targetVariantId > 0 ? targetVariantId : null,
            productId: bodyForSave.cheaptoolsProductId ?? preExisting.cheaptoolsProductId ?? null,
            title: incomingName,
            fallbackDescription: incomingDesc,
            hasWarranty:
              bodyForSave.hasWarranty !== undefined
                ? Boolean(bodyForSave.hasWarranty)
                : Boolean(preExisting.hasWarranty),
            warrantyDurationDays:
              bodyForSave.warrantyDurationDays !== undefined
                ? Number(bodyForSave.warrantyDurationDays)
                : Number(preExisting.warrantyDurationDays || 0),
            timeoutMs: 8000,
            retries: 0
          }).catch(() => null);

          if (resolved?.slug && !String(bodyForSave.cheaptoolsSlug || preExisting.cheaptoolsSlug || "").trim()) {
            bodyForSave.cheaptoolsSlug = resolved.slug;
          }
          if (
            resolved?.ok &&
            resolved.description &&
            (resolved.source === "product_page" || !resolved.truncated)
          ) {
            bodyForSave.description = resolved.description;
            autoHealedCheapToolsDesc = true;
          }
        }
      }
    } catch {
      // Non-fatal: continue normal save path
    }

    const result = await mutateDb((db) => {
      const idx = db.products.findIndex((p) => p.id === req.params.id);
      if (idx === -1) {
        return { save: false, status: 404, error: "Product not found." };
      }

      const existing = db.products[idx];
      const parsed = normalizeProductPayload(bodyForSave, existing, getCategoriesFromDb(db));
      if (parsed.error) {
        return { save: false, status: 400, error: parsed.error };
      }

      const updated = { ...existing, ...parsed.data, id: existing.id, updatedAt: new Date().toISOString() };
      if (
        !autoHealedCheapToolsDesc &&
        typeof req.body?.description === "string" &&
        req.body.description.trim() &&
        req.body.description.trim() !== String(existing.description || "").trim() &&
        !isTruncatedDescription(req.body.description, updated.name)
      ) {
        updated.manualDescriptionLock = true;
      }
      if (Array.isArray(updated.packages) && updated.packages.length > 0) {
        const activePrices = updated.packages
          .filter((pkg) => pkg && pkg.active !== false && Number(pkg.priceEtb) > 0)
          .map((pkg) => Number(pkg.priceEtb));
        const fallbackPrices = updated.packages
          .filter((pkg) => pkg && Number(pkg.priceEtb) > 0)
          .map((pkg) => Number(pkg.priceEtb));
        const minPrice = activePrices.length
          ? Math.min(...activePrices)
          : fallbackPrices.length
          ? Math.min(...fallbackPrices)
          : null;
        if (minPrice !== null) {
          updated.priceEtb = minPrice;
        }
      }
      const bodyHasExplicitPkgStocks =
        Array.isArray(req.body?.packages) &&
        req.body.packages.some(
          (pkg) => pkg && pkg.stock !== undefined && pkg.stock !== null && pkg.stock !== ""
        );
      if (req.body?.stock !== undefined && !bodyHasExplicitPkgStocks) {
        applyProductStockOverride(updated, parsed.data.stock);
      } else if (!updated.manualOutOfStock) {
        updated.stock = computeProductAvailableStock(updated, db).availableStock;
      }

      db.products[idx] = updated;
      return {
        save: true,
        product: {
          ...decorateProductWithStock(updated, db),
          detectedRedeemUrl: detectAutoRedeemUrlForProduct(updated)
        }
      };
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    invalidateDbCache();
    await invalidateCatalogCaches();
    return res.json({ product: result.product });
  })
);

app.patch(
  "/api/admin/products/:id/stock",
  requireAdmin,
  wrap(async (req, res) => {
    const startedAt = performance.now();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const hasStock = body.stock !== undefined && body.stock !== null && body.stock !== "";
    const hasDelta = body.delta !== undefined && body.delta !== null && body.delta !== "";
    if (!hasStock && !hasDelta) {
      return res.status(400).json({ error: "Provide a non-negative stock value or integer delta." });
    }

    const result = await mutateDb((db) => {
      const idx = db.products.findIndex((p) => p.id === req.params.id);
      if (idx === -1) {
        return { save: false, status: 404, error: "Product not found." };
      }

      const product = db.products[idx];
      const currentStock = computeProductAvailableStock(product, db).availableStock;
      let nextStock;

      if (hasStock) {
        const parsed = Math.floor(Number(body.stock));
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000) {
          return { save: false, status: 400, error: "Stock must be an integer between 0 and 100,000." };
        }
        nextStock = parsed;
      } else {
        const delta = Math.floor(Number(body.delta));
        if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100_000) {
          return { save: false, status: 400, error: "Delta must be a non-zero integer." };
        }
        nextStock = Math.max(0, Math.min(100_000, currentStock + delta));
      }

      applyProductStockOverride(product, nextStock);
      db.products[idx] = product;

      return {
        save: true,
        previousStock: currentStock,
        nextStock,
        product: {
          ...decorateProductWithStock(product, db),
          detectedRedeemUrl: detectAutoRedeemUrlForProduct(product)
        }
      };
    });

    if (result.error) {
      metric("admin.product_restocked", 1, { outcome: "rejected" });
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }

    invalidateDbCache();
    await invalidateCatalogCaches();
    metric("admin.product_restocked", 1, { outcome: "success" });
    metric("admin.product_restock_duration_ms", performance.now() - startedAt);
    return res.json({
      ok: true,
      previousStock: result.previousStock,
      stock: result.nextStock,
      product: result.product
    });
  })
);

const SUPPLIER_SYNC_TTL_MS = 900_000; // 15-minute TTL guard per supplier (checkout always runs live quotes)

function isTimestampFresh(iso, ttlMs, nowMs = Date.now()) {
  if (!iso) return false;
  const ts = Date.parse(String(iso));
  return Number.isFinite(ts) && nowMs - ts < ttlMs;
}

function getCheapToolsApiKey() {
  return String(process.env.CHEAPTOOLS_API_KEY || "").trim();
}

/**
 * Shared Redis TTL-gated supplier auto-sync guard used by Storefront, Admin, and Cron.
 * - Stores `supplier:lastSyncedAt:<supplier>` per supplier in Upstash Redis.
 * - Acquires `lock:sync:<supplier>` (SET NX EX 30) so concurrent visitors never trigger duplicate calls.
 * - Updates exact `stock`, `inStock`, and `wholesaleUsd` while preserving custom/live retail `priceEtb`.
 * - Never overwrites good data or throws on supplier API failures (returns non-blocking warnings).
 */
export async function ensureFreshSupplierStock({
  force = false,
  ttlMs = SUPPLIER_SYNC_TTL_MS,
  skipUnconfigured = false,
  includeProducts = false
} = {}) {
  const startedAt = performance.now();
  const nowMs = Date.now();
  const preDb = await loadCatalogOnly({ bypassCache: true });
  const allProducts = Array.isArray(preDb.products) ? preDb.products : [];
  const savedSync = preDb.settings?.stockSync || { lastSyncedAt: null, suppliers: {}, warnings: [] };

  const ctProducts = allProducts.filter(
    (p) => p && (p.fulfillmentType === "auto_cheaptools" || Number(p.cheaptoolsVariantId) > 0)
  );
  const fcProducts = allProducts.filter(
    (p) => p && (p.fulfillmentType === "auto_fazercards" || Boolean(p.fazercardsCategoryId))
  );
  const beProducts = allProducts.filter(
    (p) =>
      p &&
      (p.supplier === "bulkepin" ||
        p.fulfillmentType === "auto_bulkepin" ||
        Boolean(String(p.bulkepinProductKey || p.bulkepinCategoryId || "").trim()) ||
        (Array.isArray(p.packages) && p.packages.some((k) => Boolean(k?.bulkepinOfferId))))
  );

  const fcEnabled = isFazerCardsEnabledInDb(preDb);

  const [ctStoredTs, fcStoredTs, beStoredTs] = await Promise.all([
    getSupplierLastSyncedAt("cheaptools"),
    fcEnabled && fcProducts.length > 0
      ? getSupplierLastSyncedAt("fazercards")
      : Promise.resolve(null),
    getSupplierLastSyncedAt("bulkepin")
  ]);
  const ctLastTs = ctStoredTs || savedSync?.suppliers?.cheaptools?.lastSyncedAt || null;
  const fcLastTs = fcStoredTs || savedSync?.suppliers?.fazercards?.lastSyncedAt || null;
  const beLastTs = beStoredTs || savedSync?.suppliers?.bulkepin?.lastSyncedAt || null;
  const ctAttemptTs = savedSync?.suppliers?.cheaptools?.attemptedAt || null;
  const fcAttemptTs = savedSync?.suppliers?.fazercards?.attemptedAt || null;
  const beAttemptTs = savedSync?.suppliers?.bulkepin?.attemptedAt || null;

  const ctFresh =
    !force && (isTimestampFresh(ctLastTs, ttlMs, nowMs) || isTimestampFresh(ctAttemptTs, ttlMs, nowMs));
  const fcFresh =
    !force && (isTimestampFresh(fcLastTs, ttlMs, nowMs) || isTimestampFresh(fcAttemptTs, ttlMs, nowMs));
  const beFresh =
    !force && (isTimestampFresh(beLastTs, ttlMs, nowMs) || isTimestampFresh(beAttemptTs, ttlMs, nowMs));

  const ctHasKey = Boolean(getCheapToolsApiKey());
  const fcHasKey = fcEnabled && Boolean(getFazerCardsApiKey());
  const beHasKey = isBulkEpinConfigured();
  const metaFresh = !force && isTimestampFresh(savedSync.lastSyncedAt, ttlMs, nowMs);

  const ctNeedsRun =
    ctProducts.length > 0 && !ctFresh && (ctHasKey || (!skipUnconfigured && !metaFresh));
  const fcNeedsRun =
    fcEnabled && fcProducts.length > 0 && !fcFresh && (fcHasKey || (!skipUnconfigured && !metaFresh));
  const beNeedsRun =
    beProducts.length > 0 && !beFresh && (beHasKey || (!skipUnconfigured && !metaFresh));

  // Fast path: all configured suppliers are fresh (< 2 min old) — skip external API calls completely
  if (!ctNeedsRun && !fcNeedsRun && !beNeedsRun) {
    const latestIso =
      [ctLastTs, fcLastTs, beLastTs, savedSync.lastSyncedAt]
        .filter(Boolean)
        .sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null;
    const ttlRemainingSeconds = latestIso
      ? Math.max(1, Math.ceil((ttlMs - (nowMs - Date.parse(latestIso))) / 1000))
      : Math.round(ttlMs / 1000);
    const supplierVisibility = getSupplierVisibilityFromDb(preDb);

    return {
      ok: true,
      cached: true,
      ttlSeconds: Math.round(ttlMs / 1000),
      ttlRemainingSeconds,
      lastSyncedAt: latestIso,
      matchedCount: 0,
      updatedCount: 0,
      suppliers: savedSync.suppliers || {},
      warnings: Array.isArray(savedSync.warnings) ? savedSync.warnings : [],
      ...(includeProducts
        ? {
            products: allProducts.map((p) => ({
              ...decorateProductWithStock(p, preDb),
              detectedRedeemUrl: detectAutoRedeemUrlForProduct(p),
              supplierKey: classifyProductSupplier(p).key,
              supplierHidden: isProductHiddenBySupplierKillSwitch(p, supplierVisibility)
            }))
          }
        : {})
    };
  }

  const warnings = [];
  const suppliers = { ...(savedSync.suppliers || {}) };
  let totalMatched = 0;
  let totalUpdated = 0;
  let didMutate = false;

  // 1. CheapTools sync (guarded by Redis lock `lock:sync:cheaptools` NX EX 30)
  if (ctNeedsRun) {
    if (!ctHasKey) {
      const msg = "CHEAPTOOLS_API_KEY is not configured — showing last known stock.";
      suppliers.cheaptools = { status: "error", error: msg, lastSyncedAt: ctLastTs };
      warnings.push({ supplier: "cheaptools", label: "CheapTools", message: msg });
    } else {
      const lockRes = await withRedisLock("lock:sync:cheaptools", 30, async () => {
        // Double-check TTL inside lock so concurrent requests never duplicate calls
        const latestInsideLock = await getSupplierLastSyncedAt("cheaptools");
        if (!force && isTimestampFresh(latestInsideLock, ttlMs)) {
          return { skippedFresh: true, lastSyncedAt: latestInsideLock };
        }

        const ctRes = await fetchCheapToolsCatalog();
        if (!(ctRes?.status === 200 && ctRes?.body?.ok && Array.isArray(ctRes.body.products))) {
          const msg = ctRes?.body?.error || `CheapTools API returned HTTP ${ctRes?.status || 502}.`;
          return { error: msg };
        }

        const ctMaps = buildCheapToolsLookupMaps(ctRes.body.products);

        // Heal any existing CheapTools products whose stored description is still truncated ("...")
        const preSyncSnap = await loadCatalogOnly({ bypassCache: true });
        const truncatedSlugs = new Set();
        for (const prod of preSyncSnap.products || []) {
          if (!prod || prod.manualDescriptionLock) continue;
          const vid = Number(prod.cheaptoolsVariantId);
          if (prod.fulfillmentType !== "auto_cheaptools" && !(Number.isFinite(vid) && vid > 0)) {
            continue;
          }
          const live = matchLiveCheapToolsProduct(prod, ctMaps);
          const slug = String(live?.slug || prod.cheaptoolsSlug || "").trim();
          if (slug && isTruncatedDescription(prod.description, prod.name)) {
            truncatedSlugs.add(slug);
          }
        }
        const healedDescBySlug = new Map();
        if (truncatedSlugs.size > 0) {
          // Heal up to 6 truncated products per auto-sync pass (gentle concurrency = 2)
          // so serverless functions stay well within Vercel's 30s maxDuration.
          const slugList = [...truncatedSlugs].slice(0, 6);
          let sCursor = 0;
          await Promise.all(
            Array.from({ length: Math.min(2, slugList.length) }, async () => {
              while (sCursor < slugList.length) {
                const slug = slugList[sCursor++];
                const full = await fetchCheapToolsFullDescription(slug, {
                  timeoutMs: 12000,
                  retries: 0
                }).catch(() => null);
                if (full) healedDescBySlug.set(slug, full);
              }
            })
          );
        }

        const syncedAt = new Date().toISOString();
        const res = await mutateCatalog((db) => {
          let matched = 0;
          let updated = 0;
          for (const prod of db.products || []) {
            if (!prod) continue;
            const vid = Number(prod.cheaptoolsVariantId);
            if (prod.fulfillmentType !== "auto_cheaptools" && !(Number.isFinite(vid) && vid > 0)) {
              continue;
            }
            if (!Number.isFinite(vid) || vid <= 0) continue;
            matched++;

            const live = matchLiveCheapToolsProduct(prod, ctMaps);
            const isInStock = Boolean(
              live && live.in_stock === true && Number(live.available_count || 0) > 0
            );
            const nextStock = isInStock
              ? Math.max(0, Math.floor(Number(live.available_count || 0)))
              : 0;
            const liveUsd = Number(live?.price_usd ?? live?.price ?? 0);
            const pricingCfg = getSupplierPricingConfig(prod, db);
            let changed = false;

            // Keep stable supplier IDs synced if matched via productId/slug fallback
            if (live && Number(live.variant_id) > 0 && Number(prod.cheaptoolsVariantId) !== Number(live.variant_id)) {
              prod.cheaptoolsVariantId = Number(live.variant_id);
              changed = true;
            }
            if (live && Number(live.productId) > 0 && Number(prod.cheaptoolsProductId) !== Number(live.productId)) {
              prod.cheaptoolsProductId = Number(live.productId);
              changed = true;
            }
            if (live?.slug && prod.cheaptoolsSlug !== live.slug) {
              prod.cheaptoolsSlug = live.slug;
              changed = true;
            }
            const healSlug = String(live?.slug || prod.cheaptoolsSlug || "").trim();
            const healedFull = healSlug ? healedDescBySlug.get(healSlug) : null;
            if (!prod.manualDescriptionLock && healedFull && isTruncatedDescription(prod.description, prod.name)) {
              const warrantyLine =
                live?.has_warranty &&
                Number(live?.warranty_duration_days) > 0 &&
                !/warranty/i.test(healedFull)
                  ? `\n• Warranty: ${live.warranty_duration_days} days included`
                  : "";
              const nextDesc = sanitizeSupplierDescription(`${healedFull}${warrantyLine}`);
              if (nextDesc && prod.description !== nextDesc) {
                prod.description = nextDesc;
                changed = true;
              }
            }

            if (prod.stock !== nextStock) {
              prod.stock = nextStock;
              changed = true;
            }
            if (prod.inStock !== isInStock) {
              prod.inStock = isInStock;
              changed = true;
            }
            if (prod.supplierInStock !== isInStock) {
              prod.supplierInStock = isInStock;
              changed = true;
            }
            if (prod.outOfStock !== !isInStock) {
              prod.outOfStock = !isInStock;
              changed = true;
            }
            if (Number.isFinite(liveUsd) && liveUsd > 0) {
              if (Number(prod.wholesaleUsd) !== liveUsd) {
                prod.wholesaleUsd = liveUsd;
                changed = true;
              }
              if (Number(prod.baseCostUsd) !== liveUsd) {
                prod.baseCostUsd = liveUsd;
                changed = true;
              }
            }
            if (Array.isArray(prod.packages) && prod.packages.length > 0) {
              let minPkgPrice = Infinity;
              for (let idx = 0; idx < prod.packages.length; idx++) {
                const pkg = prod.packages[idx];
                if (idx === 0) {
                  if (pkg.stock !== nextStock) {
                    pkg.stock = nextStock;
                    changed = true;
                  }
                  if (pkg.inStock !== isInStock) {
                    pkg.inStock = isInStock;
                    changed = true;
                  }
                  if (Number.isFinite(liveUsd) && liveUsd > 0) {
                    if (Number(pkg.wholesaleUsd) !== liveUsd) {
                      pkg.wholesaleUsd = liveUsd;
                      changed = true;
                    }
                    if (Number(pkg.baseCostUsd) !== liveUsd) {
                      pkg.baseCostUsd = liveUsd;
                      changed = true;
                    }
                  }
                  if (!isInStock && pkg.tag !== "Out of Stock") {
                    pkg.tag = "Out of Stock";
                    changed = true;
                  }
                }
                const effectiveUsd = Number(pkg.baseCostUsd ?? pkg.wholesaleUsd ?? (idx === 0 ? liveUsd : 0));
                if (pricingCfg && effectiveUsd > 0 && !prod.manualPriceLock && !pkg.manualPriceLock) {
                  const nextEtb = calculateNiceEtbPrice(effectiveUsd, pricingCfg);
                  if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
                    pkg.priceEtb = nextEtb;
                    changed = true;
                  }
                }
                if (Number(pkg.priceEtb) > 0 && Number(pkg.priceEtb) < minPkgPrice) {
                  minPkgPrice = Number(pkg.priceEtb);
                }
              }
              if (!prod.manualPriceLock && Number.isFinite(minPkgPrice) && prod.priceEtb !== undefined && prod.priceEtb !== minPkgPrice) {
                prod.priceEtb = minPkgPrice;
                changed = true;
              }
            }
            if (syncOutOfStockTimestamps(prod, { inStock: isInStock, db })) {
              changed = true;
            }
            if (changed) updated++;
          }
          return { save: true, matched, updated };
        });

        await setSupplierLastSyncedAt("cheaptools", syncedAt);
        return { ok: true, matched: res.matched, updated: res.updated, lastSyncedAt: syncedAt };
      }).catch((err) => ({ locked: true, value: { error: err?.message || "Could not reach CheapTools API." } }));

      if (!lockRes.locked) {
        suppliers.cheaptools = {
          ...(suppliers.cheaptools || {}),
          status: "locked",
          lastSyncedAt: ctLastTs
        };
      } else if (lockRes.value?.skippedFresh) {
        suppliers.cheaptools = {
          ...(suppliers.cheaptools || {}),
          status: "ok",
          lastSyncedAt: lockRes.value.lastSyncedAt
        };
      } else if (lockRes.value?.error) {
        suppliers.cheaptools = {
          status: "error",
          error: lockRes.value.error,
          lastSyncedAt: ctLastTs,
          attemptedAt: new Date().toISOString()
        };
        warnings.push({ supplier: "cheaptools", label: "CheapTools", message: lockRes.value.error });
      } else if (lockRes.value?.ok) {
        didMutate = true;
        totalMatched += lockRes.value.matched;
        totalUpdated += lockRes.value.updated;
        suppliers.cheaptools = {
          status: "ok",
          matched: lockRes.value.matched,
          updated: lockRes.value.updated,
          lastSyncedAt: lockRes.value.lastSyncedAt
        };
      }
    }
  } else if (ctProducts.length === 0) {
    suppliers.cheaptools = { status: "skipped", matched: 0, updated: 0, lastSyncedAt: ctLastTs };
  }

  // 2. FazerCards sync (guarded by Redis lock `lock:sync:fazercards` NX EX 30)
  if (fcNeedsRun) {
    if (!fcHasKey) {
      const msg = "FAZERCARDS_API_KEY is not configured — showing last known stock.";
      suppliers.fazercards = { status: "error", error: msg, lastSyncedAt: fcLastTs };
      warnings.push({ supplier: "fazercards", label: "FazerCards", message: msg });
    } else {
      const lockRes = await withRedisLock("lock:sync:fazercards", 30, async () => {
        const latestInsideLock = await getSupplierLastSyncedAt("fazercards");
        if (!force && isTimestampFresh(latestInsideLock, ttlMs)) {
          return { skippedFresh: true, lastSyncedAt: latestInsideLock };
        }

        const fcConfig = preDb.fazercardsConfig || { exchangeRateEtb: 200, profitMarginPct: 25 };
        const uniqueTargets = [];
        const seenKeys = new Set();
        for (const p of fcProducts) {
          const kind = p.fazercardsKind === "gift_card" ? "gift_card" : "topup";
          const catId = String(p.fazercardsCategoryId || "").trim();
          if (!catId) continue;
          const key = `${kind}:${catId}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            uniqueTargets.push({ key, kind, catId });
          }
        }

        const fcOffersByKey = new Map();
        let fcFailed = 0;
        let fcFirstError = "";
        let cursor = 0;
        await Promise.all(
          Array.from({ length: Math.min(6, uniqueTargets.length) }, async () => {
            while (cursor < uniqueTargets.length) {
              const target = uniqueTargets[cursor++];
              try {
                const offersRes = await fetchCategoryOffers(target.kind, target.catId, fcConfig, {
                  forceRefresh: true
                });
                if (offersRes?.ok && Array.isArray(offersRes.offers)) {
                  fcOffersByKey.set(target.key, offersRes.offers);
                } else {
                  fcFailed++;
                  if (!fcFirstError) {
                    fcFirstError = offersRes?.error || `FazerCards failed for ${target.catId}.`;
                  }
                }
              } catch (err) {
                fcFailed++;
                if (!fcFirstError) {
                  fcFirstError = err?.message || `FazerCards network error for ${target.catId}.`;
                }
              }
            }
          })
        );

        if (fcOffersByKey.size === 0 && fcFailed > 0) {
          return { error: fcFirstError || "FazerCards API request failed — showing last known stock." };
        }

        const syncedAt = new Date().toISOString();
        const res = await mutateCatalog((db) => {
          let matched = 0;
          let updated = 0;
          for (const prod of db.products || []) {
            if (!prod || (prod.fulfillmentType !== "auto_fazercards" && !prod.fazercardsCategoryId)) {
              continue;
            }
            const kind = prod.fazercardsKind === "gift_card" ? "gift_card" : "topup";
            const catId = String(prod.fazercardsCategoryId || "").trim();
            const offers = fcOffersByKey.get(`${kind}:${catId}`);
            if (!offers) continue;

            matched++;
            const offersById = new Map(offers.map((o) => [String(o.card_id), o]));
            const fcPricingCfg = getSupplierPricingConfig(prod, db);
            let changed = false;
            let totalStock = 0;
            let matchedPkgCount = 0;
            let minPkgPrice = Infinity;

            for (const pkg of prod.packages || []) {
              const liveOffer = pkg.fazercardsCardId
                ? offersById.get(String(pkg.fazercardsCardId))
                : null;
              if (liveOffer) {
                matchedPkgCount++;
                const offerInStock =
                  liveOffer.inStock !== false &&
                  (liveOffer.stock === null || Number(liveOffer.stock) > 0);
                const pkgStockVal = offerInStock
                  ? liveOffer.stock !== null && Number.isFinite(Number(liveOffer.stock))
                    ? Math.max(0, Math.floor(Number(liveOffer.stock)))
                    : 25
                  : 0;
                if (offerInStock && pkg.active !== false) {
                  totalStock += pkgStockVal;
                }
                if (pkg.stock !== pkgStockVal) {
                  pkg.stock = pkgStockVal;
                  changed = true;
                }
                if (pkg.inStock !== offerInStock) {
                  pkg.inStock = offerInStock;
                  changed = true;
                }
                const liveUsd = Number(liveOffer.price_usd);
                if (Number.isFinite(liveUsd) && liveUsd > 0) {
                  if (Number(pkg.wholesaleUsd) !== liveUsd) {
                    pkg.wholesaleUsd = liveUsd;
                    changed = true;
                  }
                  if (Number(pkg.baseCostUsd) !== liveUsd) {
                    pkg.baseCostUsd = liveUsd;
                    changed = true;
                  }
                }
              }
              const effectiveUsd = Number(pkg.baseCostUsd ?? pkg.wholesaleUsd ?? 0);
              if (fcPricingCfg && effectiveUsd > 0 && !prod.manualPriceLock && !pkg.manualPriceLock) {
                const nextEtb = calculateNiceEtbPrice(effectiveUsd, fcPricingCfg);
                if (nextEtb > 0 && pkg.priceEtb !== nextEtb) {
                  pkg.priceEtb = nextEtb;
                  changed = true;
                }
              }
              if (Number(pkg.priceEtb) > 0 && Number(pkg.priceEtb) < minPkgPrice) {
                minPkgPrice = Number(pkg.priceEtb);
              }
            }
            if (!prod.manualPriceLock && Number.isFinite(minPkgPrice) && prod.priceEtb !== undefined && prod.priceEtb !== minPkgPrice) {
              prod.priceEtb = minPkgPrice;
              changed = true;
            }

            if (matchedPkgCount > 0) {
              const isInStock = totalStock > 0;
              if (prod.stock !== totalStock) {
                prod.stock = totalStock;
                changed = true;
              }
              if (prod.inStock !== isInStock) {
                prod.inStock = isInStock;
                changed = true;
              }
              if (prod.supplierInStock !== isInStock) {
                prod.supplierInStock = isInStock;
                changed = true;
              }
              if (prod.outOfStock !== !isInStock) {
                prod.outOfStock = !isInStock;
                changed = true;
              }
              if (syncOutOfStockTimestamps(prod, { inStock: isInStock, db })) {
                changed = true;
              }
            }
            if (changed) updated++;
          }
          return { save: true, matched, updated };
        });

        await setSupplierLastSyncedAt("fazercards", syncedAt);
        return {
          ok: true,
          matched: res.matched,
          updated: res.updated,
          failedCount: fcFailed,
          lastSyncedAt: syncedAt
        };
      }).catch((err) => ({ locked: true, value: { error: err?.message || "FazerCards sync failed." } }));

      if (!lockRes.locked) {
        suppliers.fazercards = {
          ...(suppliers.fazercards || {}),
          status: "locked",
          lastSyncedAt: fcLastTs
        };
      } else if (lockRes.value?.skippedFresh) {
        suppliers.fazercards = {
          ...(suppliers.fazercards || {}),
          status: "ok",
          lastSyncedAt: lockRes.value.lastSyncedAt
        };
      } else if (lockRes.value?.error) {
        suppliers.fazercards = {
          status: "error",
          error: lockRes.value.error,
          lastSyncedAt: fcLastTs,
          attemptedAt: new Date().toISOString()
        };
        warnings.push({ supplier: "fazercards", label: "FazerCards", message: lockRes.value.error });
      } else if (lockRes.value?.ok) {
        didMutate = true;
        totalMatched += lockRes.value.matched;
        totalUpdated += lockRes.value.updated;
        const partialMsg =
          lockRes.value.failedCount > 0
            ? `${lockRes.value.failedCount} FazerCards category request(s) failed — kept last known stock.`
            : null;
        if (partialMsg) {
          warnings.push({ supplier: "fazercards", label: "FazerCards", message: partialMsg });
        }
        suppliers.fazercards = {
          status: partialMsg ? "partial" : "ok",
          ...(partialMsg ? { error: partialMsg } : {}),
          matched: lockRes.value.matched,
          updated: lockRes.value.updated,
          lastSyncedAt: lockRes.value.lastSyncedAt
        };
      }
    }
  } else if (fcProducts.length === 0) {
    suppliers.fazercards = { status: "skipped", matched: 0, updated: 0, lastSyncedAt: fcLastTs };
  }

  // 3. Bulk Epin USD -> ETB price, stock, and requiredFields sync (lock:sync:bulkepin NX EX 30)
  if (beNeedsRun) {
    if (!beHasKey) {
      const msg = "BULK_EPIN_API_KEY is not configured — showing last known stock.";
      suppliers.bulkepin = { status: "error", error: msg, lastSyncedAt: beLastTs };
      warnings.push({ supplier: "bulkepin", label: "Bulk Epin", message: msg });
    } else {
      const lockRes = await withRedisLock("lock:sync:bulkepin", 30, async () => {
        const latestInsideLock = await getSupplierLastSyncedAt("bulkepin");
        if (!force && isTimestampFresh(latestInsideLock, ttlMs)) {
          return { skippedFresh: true, lastSyncedAt: latestInsideLock };
        }
        const beRes = await syncImportedBulkEpinStockAndPrices({ recalculatePrices: true });
        const syncedAt = new Date().toISOString();
        await setSupplierLastSyncedAt("bulkepin", syncedAt);
        return {
          ok: Boolean(beRes.ok),
          matched: beRes.syncedProducts || 0,
          updated: beRes.updatedPackages || 0,
          warnings: Array.isArray(beRes.warnings) ? beRes.warnings : [],
          circuitBroken: Boolean(beRes.circuitBroken),
          failed503Count: Number(beRes.failed503Count || 0),
          affected503ProductCount: Number(beRes.affected503ProductCount || 0),
          lastSyncedAt: syncedAt
        };
      }).catch((err) => ({ locked: true, value: { error: err?.message || "Could not reach Bulk Epin API." } }));

      if (!lockRes.locked) {
        suppliers.bulkepin = { ...(suppliers.bulkepin || {}), status: "locked", lastSyncedAt: beLastTs };
      } else if (lockRes.value?.skippedFresh) {
        suppliers.bulkepin = { ...(suppliers.bulkepin || {}), status: "ok", lastSyncedAt: lockRes.value.lastSyncedAt };
      } else if (lockRes.value?.error) {
        suppliers.bulkepin = {
          status: "error",
          error: lockRes.value.error,
          lastSyncedAt: beLastTs,
          attemptedAt: new Date().toISOString()
        };
        warnings.push({ supplier: "bulkepin", label: "Bulk Epin", message: lockRes.value.error });
      } else if (lockRes.value?.ok) {
        if (lockRes.value.matched > 0 || lockRes.value.updated > 0) {
          didMutate = true;
        }
        totalMatched += lockRes.value.matched;
        totalUpdated += lockRes.value.updated;
        const hasWarnings = (lockRes.value.warnings || []).length > 0;
        const beStatus = !hasWarnings
          ? "ok"
          : lockRes.value.matched > 0
          ? "partial"
          : "error";
        suppliers.bulkepin = {
          status: beStatus,
          ...(hasWarnings ? { error: lockRes.value.warnings[0] } : {}),
          ...(lockRes.value.circuitBroken ? { circuitBroken: true } : {}),
          matched: lockRes.value.matched,
          updated: lockRes.value.updated,
          lastSyncedAt: lockRes.value.lastSyncedAt
        };
        for (const w of lockRes.value.warnings || []) {
          warnings.push({ supplier: "bulkepin", label: "Bulk Epin", message: w });
        }
      }
    }
  } else if (beProducts.length === 0) {
    suppliers.bulkepin = { status: "skipped", matched: 0, updated: 0, lastSyncedAt: beLastTs };
  }

  const lastSyncedAt = didMutate
    ? new Date().toISOString()
    : savedSync.lastSyncedAt || ctLastTs || fcLastTs || beLastTs || new Date().toISOString();

  // Persist stockSync metadata strictly inside birrdrop:catalog (NEVER touching birrdrop:db:v1)
  const finalSnap = await mutateCatalog((db) => {
    if (!db.settings || typeof db.settings !== "object") db.settings = {};
    db.settings.stockSync = {
      lastSyncedAt,
      suppliers,
      warnings
    };
    const supplierVisibility = getSupplierVisibilityFromDb(db);
    return {
      save: true,
      ...(includeProducts
        ? {
            products: (db.products || []).map((p) => ({
              ...decorateProductWithStock(p, db),
              detectedRedeemUrl: detectAutoRedeemUrlForProduct(p),
              supplierKey: classifyProductSupplier(p).key,
              supplierHidden: isProductHiddenBySupplierKillSwitch(p, supplierVisibility)
            }))
          }
        : {})
    };
  });

  await invalidateCatalogCaches().catch(() => {});

  metric("admin.stock_synced", 1, {
    outcome: warnings.length > 0 ? "partial" : "success"
  });
  metric("admin.stock_sync_duration_ms", performance.now() - startedAt);
  console.log(
    `[supplier-auto-sync] matched=${totalMatched} updated=${totalUpdated} warnings=${warnings.length}`
  );

  return {
    ok: true,
    cached: false,
    ttlSeconds: Math.round(ttlMs / 1000),
    lastSyncedAt,
    matchedCount: totalMatched,
    updatedCount: totalUpdated,
    suppliers,
    warnings,
    ...(includeProducts ? { products: finalSnap.products } : {})
  };
}

app.get(
  "/api/admin/sync-stock",
  requireAdmin,
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const force =
      String(req.query?.force || "").toLowerCase() === "true" ||
      String(req.query?.force || "") === "1";

    const result = await ensureFreshSupplierStock({
      force,
      ttlMs: SUPPLIER_SYNC_TTL_MS,
      skipUnconfigured: false,
      includeProducts: true
    });
    return res.json(result);
  })
);

function isValidCronRequest(req) {
  const secret = String(process.env.CRON_SECRET || "").trim();
  if (!secret) return { ok: false, status: 503, error: "CRON_SECRET is not configured on the server." };
  const header = String(req.get("authorization") || "");
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given) return { ok: false, status: 401, error: "Unauthorized cron request." };
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: "Unauthorized cron request." };
  }
  return { ok: true };
}

// Signature-verified Upstash QStash background job worker.
// Handles supplier stock syncs, pending order polling, and Telegram notifications
// asynchronously outside user HTTP request lifecycles with automatic retries.
app.post(
  "/api/jobs/run",
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const sigCheck = await verifyQStashRequest(req);
    if (!sigCheck.valid) {
      return res.status(401).json({
        ok: false,
        error: "Invalid QStash signature.",
        reason: sigCheck.reason
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const jobType = String(body.type || "").trim();
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};

    if (jobType === "sync-suppliers") {
      const ttlMs = Number(payload.ttlMs) > 0 ? Number(payload.ttlMs) : SUPPLIER_SYNC_TTL_MS;
      const result = await ensureFreshSupplierStock({ ttlMs, skipUnconfigured: true });
      return res.json({ ok: true, type: jobType, result });
    }

    if (jobType === "sync-bulkepin-order") {
      const orderId = String(payload.orderId || "").trim();
      const supplierOrderId = String(payload.supplierOrderId || "").trim() || null;
      const source = String(payload.source || "bulkepin_webhook");
      if (!orderId && !supplierOrderId) {
        return res.status(400).json({ ok: false, error: "orderId or supplierOrderId is required." });
      }
      const result = await syncSingleBulkEpinOrder(orderId || supplierOrderId, {
        cooldownMs: 0,
        timeoutMs: 7000,
        source,
        supplierOrderIdOverride: supplierOrderId
      });
      return res.json({ ok: true, type: jobType, result });
    }

    if (jobType === "sync-pending-orders") {
      const telegramId = payload.telegramId ? String(payload.telegramId) : null;
      const maxOrders = Number(payload.maxOrders) > 0 ? Math.min(20, Number(payload.maxOrders)) : 5;
      const minIntervalMs = Number(payload.minIntervalMs) >= 0 ? Number(payload.minIntervalMs) : 15_000;
      const timeoutMs = Number(payload.timeoutMs) > 0 ? Number(payload.timeoutMs) : 5000;
      const source = String(payload.source || "qstash_worker");

      const stateSnap = await loadStateOnly({ bypassCache: true });
      const openProcessing = (stateSnap.orders || []).filter(
        (o) =>
          o &&
          o.status === "Processing" &&
          (telegramId === null || String(o.telegramId) === String(telegramId))
      );
      const hasBe = openProcessing.some((o) => Boolean(o.bulkepin?.orderId || o.bulkepinOrderId));
      const hasFc = openProcessing.some((o) => Boolean(o.fazercards?.orderId));
      const hasCt = openProcessing.some((o) => Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId));

      const [bulkepin, fazercards, cheaptools] = await Promise.all([
        hasBe
          ? syncPendingBulkEpinOrders({
              telegramId,
              maxOrders,
              minIntervalMs,
              timeoutMs,
              source
            }).catch((err) => ({ error: err?.message || "bulkepin_poll_failed" }))
          : Promise.resolve({ checked: 0, delivered: 0, failed: 0, skipped: true }),
        hasFc
          ? syncPendingFazerCardsOrders({
              telegramId,
              maxOrders,
              minIntervalMs,
              timeoutMs,
              source
            }).catch((err) => ({ error: err?.message || "fazercards_poll_failed" }))
          : Promise.resolve({ checked: 0, delivered: 0, failed: 0, skipped: true }),
        hasCt
          ? syncPendingCheapToolsOrders({
              telegramId,
              maxOrders,
              minIntervalMs
            }).catch((err) => ({ error: err?.message || "cheaptools_poll_failed" }))
          : Promise.resolve({ checked: 0, delivered: 0, skipped: true })
      ]);
      return res.json({ ok: true, type: jobType, bulkepin, fazercards, cheaptools });
    }

    if (jobType === "notify-telegram") {
      const tgRes = await sendTelegramMessageDirect({
        chatId: payload.chatId,
        text: payload.text,
        parseMode: payload.parseMode || null,
        replyMarkup: payload.replyMarkup || null,
        disableWebPagePreview: payload.disableWebPagePreview !== false
      });
      if (!tgRes.ok && tgRes.retryable) {
        // Return 500 so Upstash QStash retries with exponential backoff
        return res.status(500).json({
          ok: false,
          type: jobType,
          error: tgRes.error || "Transient Telegram API failure"
        });
      }
      return res.json({ ok: true, type: jobType, result: tgRes });
    }

    return res.status(400).json({ ok: false, error: `Unknown job type: ${jobType || "(empty)"}` });
  })
);

// Lightweight cron endpoint (every 2 minutes via Vercel Schedules) that checks ONLY
// currently "Processing" orders using loadStateOnly() and exits immediately if there are none.
app.get(
  "/api/cron/sync-orders",
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const startedAt = performance.now();
    const auth = isValidCronRequest(req);
    if (!auth.ok) {
      metric("cron.sync_orders", 1, { outcome: "unauthorized" });
      return res.status(auth.status).json({ ok: false, error: auth.error });
    }

    const stateSnap = await loadStateOnly({ bypassCache: true });
    const openProcessing = (stateSnap.orders || []).filter((o) => o && o.status === "Processing");
    if (openProcessing.length === 0) {
      metric("cron.sync_orders", 1, { outcome: "noop" });
      return res.json({
        ok: true,
        skipped: true,
        openProcessing: 0,
        durationMs: Math.round(performance.now() - startedAt)
      });
    }

    const hasBe = openProcessing.some((o) => Boolean(o.bulkepin?.orderId || o.bulkepinOrderId));
    const hasCt = openProcessing.some((o) => Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId));
    const hasFc = openProcessing.some((o) => Boolean(o.fazercards?.orderId));

    const [bulkepin, cheaptools, fazercards] = await Promise.all([
      hasBe
        ? syncPendingBulkEpinOrders({
            maxOrders: 10,
            minIntervalMs: 15_000,
            timeoutMs: 5000,
            source: "cron_orders"
          }).catch((err) => ({ checked: 0, delivered: 0, failed: 0, error: err?.message || "bulkepin_err" }))
        : Promise.resolve({ checked: 0, delivered: 0, failed: 0, skipped: true }),
      hasCt
        ? syncPendingCheapToolsOrders({
            maxOrders: 10,
            minIntervalMs: 15_000
          }).catch((err) => ({ checked: 0, delivered: 0, error: err?.message || "cheaptools_err" }))
        : Promise.resolve({ checked: 0, delivered: 0, skipped: true }),
      hasFc
        ? syncPendingFazerCardsOrders({
            maxOrders: 10,
            minIntervalMs: 15_000,
            timeoutMs: 5000,
            source: "cron_orders"
          }).catch((err) => ({ checked: 0, delivered: 0, failed: 0, error: err?.message || "fazercards_err" }))
        : Promise.resolve({ checked: 0, delivered: 0, failed: 0, skipped: true })
    ]);

    metric("cron.sync_orders", 1, { outcome: "success" });
    metric("cron.sync_orders_duration_ms", performance.now() - startedAt);
    return res.json({
      ok: true,
      skipped: false,
      openProcessing: openProcessing.length,
      bulkepin,
      cheaptools,
      fazercards,
      durationMs: Math.round(performance.now() - startedAt)
    });
  })
);

app.get(
  "/api/cron/sync-suppliers",
  wrap(async (req, res) => {
    setNoStoreHeaders(res);
    const startedAt = performance.now();
    const auth = isValidCronRequest(req);
    if (!auth.ok) {
      metric("cron.sync_suppliers", 1, { outcome: "unauthorized" });
      return res.status(auth.status).json({ ok: false, error: auth.error });
    }

    const stateSnap = await loadStateOnly({ bypassCache: true });
    const openProcessing = (stateSnap.orders || []).filter((o) => o && o.status === "Processing");
    const hasBe = openProcessing.some((o) => Boolean(o.bulkepin?.orderId || o.bulkepinOrderId));
    const hasFc = openProcessing.some((o) => Boolean(o.fazercards?.orderId));
    const hasCt = openProcessing.some((o) => Boolean(o.cheaptoolsOrderId || o.cheaptools?.orderId));

    const [result, bulkepinOrders, fazercardsOrders, cheaptoolsOrders] = await Promise.all([
      ensureFreshSupplierStock({
        force: false,
        ttlMs: SUPPLIER_SYNC_TTL_MS,
        skipUnconfigured: true,
        includeProducts: false
      }),
      hasBe
        ? syncPendingBulkEpinOrders({
            maxOrders: 10,
            minIntervalMs: 15_000,
            timeoutMs: 5000,
            source: "cron_poll"
          }).catch(() => ({ checked: 0, delivered: 0, failed: 0 }))
        : Promise.resolve({ checked: 0, delivered: 0, failed: 0, skipped: true }),
      hasFc
        ? syncPendingFazerCardsOrders({
            maxOrders: 10,
            minIntervalMs: 15_000,
            timeoutMs: 5000,
            source: "cron_poll"
          }).catch(() => ({ checked: 0, delivered: 0, failed: 0 }))
        : Promise.resolve({ checked: 0, delivered: 0, failed: 0, skipped: true }),
      hasCt
        ? syncPendingCheapToolsOrders({
            maxOrders: 10,
            minIntervalMs: 15_000
          }).catch(() => ({ checked: 0, delivered: 0 }))
        : Promise.resolve({ checked: 0, delivered: 0, skipped: true })
    ]);
    metric("cron.sync_suppliers", 1, {
      outcome: result.warnings.length > 0 ? "partial" : "success"
    });
    metric("cron.sync_suppliers_duration_ms", performance.now() - startedAt);
    return res.json({
      ...result,
      pendingOrdersSync: {
        fazercards: fazercardsOrders,
        cheaptools: cheaptoolsOrders
      }
    });
  })
);

app.post(
  "/api/admin/products/:id/announce",
  requireAdmin,
  wrap(async (req, res) => {
    const catalog = await loadCatalogOnly({ bypassCache: true });
    const product = (catalog.products || []).find((p) => String(p.id) === String(req.params.id));
    if (!product) {
      return res.status(404).json({ ok: false, error: "Product not found." });
    }
    const out = await announceProductToTelegramChannel(product);
    if (!out.ok) {
      metric("admin.product_announced", 1, { outcome: "error" });
      return res.status(out.status || 502).json({ ok: false, error: out.error });
    }
    metric("admin.product_announced", 1, { outcome: "success", method: out.method });
    return res.json(out);
  })
);

app.post(
  "/api/admin/products/:id/duplicate",
  requireAdmin,
  wrap(async (req, res) => {
    const result = await mutateDb((db) => {
      const existing = db.products.find((p) => p.id === req.params.id);
      if (!existing) {
        return { save: false, status: 404, error: "Product not found." };
      }
      const copyName = `${existing.name} (Copy)`;
      const copyId = `${slugify(existing.name)}-copy-${crypto.randomInt(100, 999)}`;
      const cloned = {
        ...structuredClone(existing),
        id: copyId,
        name: copyName,
        visible: false,
        packages: (existing.packages || []).map((pkg, i) => ({
          ...pkg,
          id: `${copyId}-pkg-${i + 1}`
        }))
      };
      db.products.unshift(cloned);
      return { save: true, product: cloned };
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    await invalidateCatalogCaches();
    return res.status(201).json({ product: result.product });
  })
);

const removeAllProductsHandler = wrap(async (req, res) => {
  const confirmation = String(req.body?.confirmation || "").trim();
  if (confirmation !== "DELETE_ALL") {
    return res.status(400).json({
      ok: false,
      error: 'Confirmation required: pass { confirmation: "DELETE_ALL" } to delete all products.'
    });
  }
  const startedAt = performance.now();
  const result = await mutateDb((db) => {
    const before = db.products.length;
    db.products = [];
    if (!db.migrations || typeof db.migrations !== "object") db.migrations = {};
    db.migrations.geminiSeededV1 = true;
    db.migrations.cheaptoolsSeededV1 = true;
    return { save: before > 0, allowShrink: before > 0, removedCount: before, remainingCount: 0 };
  });
  metric("products.removed_all", 1, { outcome: result.removedCount > 0 ? "success" : "noop" });
  metric("products.remove_all_duration_ms", performance.now() - startedAt);
  await invalidateCatalogCaches();
  return res.json({ ok: true, ...result });
});

app.delete("/api/admin/products", requireAdmin, removeAllProductsHandler);
app.post("/api/admin/products/remove-all", requireAdmin, removeAllProductsHandler);

app.delete(
  "/api/admin/products/:id",
  requireAdmin,
  wrap(async (req, res) => {
    const result = await mutateDb((db) => {
      const idx = db.products.findIndex((p) => p.id === req.params.id);
      if (idx === -1) {
        return { save: false, status: 404, error: "Product not found." };
      }
      const [removed] = db.products.splice(idx, 1);
      return { save: true, allowShrink: true, deletedId: removed.id };
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    await invalidateCatalogCaches();
    return res.json({ deletedId: result.deletedId });
  })
);

app.get(
  "/api/admin/deposits",
  requireAdmin,
  wrap(async (req, res) => {
    const db = await loadStateOnly({ bypassCache: true });
    let deposits = buildAdminDeposits(db);
    if (req.query.status) {
      deposits =
        req.query.status === "pending"
          ? deposits.filter((d) => isPendingDepositStatus(d.status))
          : deposits.filter((d) => d.status === req.query.status);
    }
    res.json({ deposits });
  })
);

app.get(
  "/api/admin/deposits/:id/proof",
  requireAdmin,
  wrap(async (req, res) => {
    const db = await loadStateOnly({ bypassCache: true });
    const deposit = db.deposits.find((d) => d.id === req.params.id);
    if (!deposit || !deposit.receiptProof) {
      return res.status(404).json({ error: "No receipt screenshot attached to this deposit." });
    }
    const loaded = await loadReceiptProofRecord(deposit.id, deposit.receiptProof);
    if (!loaded || !loaded.buffer) {
      return res.status(404).json({ error: "Stored receipt screenshot could not be found." });
    }
    res.set("Content-Type", loaded.mimeType || "image/jpeg");
    res.set("Cache-Control", "private, max-age=300");
    return res.send(loaded.buffer);
  })
);

app.post(
  "/api/admin/deposits/:id/approve",
  requireAdmin,
  wrap(async (req, res) => {
    const depositId = String(req.params.id || "").trim();
    const forceApproveUnverified = req.body?.forceApproveUnverified === true;

    // Pre-read deposit to build composite Redis lock keys (depositId + canonical refs + image SHA-256)
    const preDb = await loadDb({ bypassCache: true });
    const preDeposit = (preDb.deposits || []).find((d) => d.id === depositId);
    const approveLockKeys = buildDepositUniquenessLockKeys({
      depositId,
      refs: preDeposit ? collectDepositReferenceTokens(preDeposit) : [],
      imageSha256: preDeposit ? getDepositImageHash(preDeposit) : ""
    });

    const lockRes = await withRedisLocks(approveLockKeys, 15, () =>
      mutateDb((db) => {
        const deposit = db.deposits.find((d) => d.id === depositId);
        if (!deposit) {
          return { save: false, status: 404, error: "Deposit request not found." };
        }
        if (!isPendingDepositStatus(deposit.status)) {
          return { save: false, status: 400, error: `Deposit is already ${deposit.status}.` };
        }
        const creditAmount = Number(deposit.amount);
        if (!isStrictPositiveFiniteNumber(creditAmount, { max: 10_000_000 })) {
          return { save: false, status: 400, error: "Invalid deposit amount." };
        }

        // Security Fix 3: Explicit guard for unverified (phase1Passed === false) deposits
        const phase1Ok = Boolean(
          deposit.phase1Passed === true || deposit.verificationStatus === "phase1_passed"
        );
        if (!phase1Ok && !forceApproveUnverified) {
          return {
            save: false,
            status: 409,
            code: "UNVERIFIED_DEPOSIT_REQUIRES_CONFIRMATION",
            requiresForceConfirm: true,
            error:
              "This deposit did not pass automated Phase 1 (links.et) verification. Confirm manual bank verification with forceApproveUnverified: true to approve."
          };
        }

        // Security Fix 1: Re-check duplicate canonical references across ALL already-approved deposits
        const depRefs = collectDepositReferenceTokens(deposit);
        if (depRefs.length > 0) {
          const dupApprovedRef = findDuplicateDepositByReference(db.deposits || [], depRefs, {
            excludeDepositId: deposit.id,
            approvedOnly: true
          });
          if (dupApprovedRef) {
            return {
              save: false,
              status: 409,
              code: "DUPLICATE_APPROVED_REFERENCE",
              error: `Duplicate receipt reference: this payment reference was already credited on deposit ${dupApprovedRef.id}.`
            };
          }
        }

        // Security Fix 2: Re-check duplicate receipt screenshot SHA-256 across ALL already-approved deposits
        const depImgHash = getDepositImageHash(deposit);
        if (depImgHash) {
          const dupApprovedImg = findDuplicateDepositByImageHash(db.deposits || [], depImgHash, {
            excludeDepositId: deposit.id,
            approvedOnly: true
          });
          if (dupApprovedImg) {
            return {
              save: false,
              status: 409,
              code: "DUPLICATE_APPROVED_IMAGE",
              error: `Duplicate receipt screenshot: this exact image was already credited on deposit ${dupApprovedImg.id}.`
            };
          }
        }

        const user = db.users.find((u) => String(u.telegramId) === String(deposit.telegramId));
        if (!user) {
          return { save: false, status: 404, error: "Associated user not found." };
        }

        const approvedAt = new Date().toISOString();
        deposit.status = "approved";
        deposit.approvedAt = approvedAt;
        if (!phase1Ok && forceApproveUnverified) {
          deposit.approvedUnverifiedOverride = true;
        }
        const prevBalance = Number.isFinite(Number(user.walletBalance)) ? Number(user.walletBalance) : 0;
        const nextBalance = Number((prevBalance + creditAmount).toFixed(2));
        user.walletBalance = nextBalance;
        if (!Array.isArray(user.transactions)) user.transactions = [];
        user.transactions.unshift({
          id: `DEP-${Date.now()}-${crypto.randomInt(100, 999)}`,
          type: "credit",
          amount: creditAmount,
          previousBalance: prevBalance,
          newBalance: nextBalance,
          note: `Deposit approved (${deposit.method || "Telebirr"} · ${deposit.referenceId || deposit.id})`,
          source: "deposit_approval",
          depositId: deposit.id,
          referenceId: deposit.referenceId || null,
          createdAt: approvedAt
        });
        return { save: true, deposit, walletBalance: user.walletBalance };
      })
    );

    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        error: "This deposit is already being processed. Please wait a moment and refresh."
      });
    }

    const result = lockRes.value;
    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
        ...(result.requiresForceConfirm ? { requiresForceConfirm: true } : {})
      });
    }
    invalidateDbCache();
    await notifyDepositApproved({
      deposit: result.deposit,
      walletBalance: result.walletBalance
    }).catch(() => {});
    metric("deposits.reviewed", 1, { status: "approved" });
    return res.json({ deposit: result.deposit, walletBalance: result.walletBalance });
  })
);

app.post(
  "/api/admin/deposits/:id/reject",
  requireAdmin,
  wrap(async (req, res) => {
    const depositId = String(req.params.id || "").trim();
    const lockRes = await withRedisLock(`birrdrop:lock:deposit:${depositId}`, 15, () =>
      mutateDb((db) => {
        const deposit = db.deposits.find((d) => d.id === depositId);
        if (!deposit) {
          return { save: false, status: 404, error: "Deposit request not found." };
        }
        if (!isPendingDepositStatus(deposit.status)) {
          return { save: false, status: 400, error: `Deposit is already ${deposit.status}.` };
        }

        deposit.status = "rejected";
        deposit.rejectedAt = new Date().toISOString();
        return { save: true, deposit };
      })
    );

    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        error: "This deposit is already being processed. Please wait a moment and refresh."
      });
    }

    const result = lockRes.value;
    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    invalidateDbCache();
    await notifyDepositRejected({
      deposit: result.deposit,
      reason: String((req.body || {}).reason || (req.body || {}).note || "").trim()
    }).catch(() => {});
    metric("deposits.reviewed", 1, { status: "rejected" });
    return res.json({ deposit: result.deposit });
  })
);

app.get(
  "/api/admin/orders",
  requireAdmin,
  wrap(async (req, res) => {
    const db = await loadStateOnly({ bypassCache: true });
    let orders = buildAdminOrders(db);
    if (req.query.status) orders = orders.filter((o) => o.status === req.query.status);
    res.json({ orders });
  })
);

app.post(
  "/api/admin/orders/:id/approve",
  requireAdmin,
  wrap(async (req, res) => {
    const startedAt = performance.now();
    const orderId = String(req.params.id || "").trim();

    const preDb = await loadDb({ bypassCache: true });
    const preOrder = (preDb.orders || []).find((o) => o.id === orderId);
    if (!preOrder) {
      return res.status(404).json({ ok: false, error: "Order not found." });
    }
    const preProduct = (preDb.products || []).find((p) => p.id === preOrder.productId);
    const prePkg = preProduct?.packages?.find((item) => item.id === preOrder.packageId) || null;

    const ctVariantId = Number(preOrder.cheaptools?.variantId ?? preProduct?.cheaptoolsVariantId ?? 0);
    const isCheapTools =
      (preOrder.fulfillmentType === "auto_cheaptools" || preProduct?.fulfillmentType === "auto_cheaptools") &&
      Number.isFinite(ctVariantId) &&
      ctVariantId > 0;
    const beMap = preProduct && prePkg ? resolveBulkEpinMapping(preProduct, prePkg) : { enabled: false };
    const isBulkEpin =
      !isCheapTools &&
      (preOrder.fulfillmentType === "auto_bulkepin" ||
        preProduct?.fulfillmentType === "auto_bulkepin" ||
        preProduct?.supplier === "bulkepin" ||
        beMap.enabled);
    const fcMap = preProduct && prePkg ? resolveFazerCardsMapping(preProduct, prePkg) : { enabled: false };
    const isFazerCards =
      !isCheapTools && !isBulkEpin && (preOrder.fulfillmentType === "auto_fazercards" || fcMap.enabled);

    // Automated supplier paths delegate straight into runIdempotentOrderDispatch (which owns the
    // canonical Redis execution lock, 7-day SET NX EX claim key, and pending -> dispatching DB transition).
    if (isCheapTools || isBulkEpin || isFazerCards) {
      const transitionCheck = canTransitionToDispatching(preOrder, {
        allowRetryAfterPreCreationFailure: true
      });
      if (!transitionCheck.allowed) {
        return res.status(transitionCheck.code === "ORDER_TERMINAL" ? 400 : 409).json({
          ok: false,
          code: transitionCheck.code,
          error: transitionCheck.reason
        });
      }

      if (isCheapTools) {
        const sandboxScenario = req.body?.sandbox_scenario || req.body?.sandboxScenario || null;
        const fulfilledCt = await executeCheapToolsFulfillmentForOrder(
          preOrder.id,
          ctVariantId,
          {
            quantity: 1,
            customerEmail: preOrder.customerEmail || preOrder.targetAccount || "",
            sandboxScenario,
            failureStatus: "approved_failed",
            allowRetryAfterPreCreationFailure: true,
            onBeforeDispatch: (_db, ord, nowIso) => {
              ord.approvedAt = ord.approvedAt || nowIso;
              ord.cheaptools = {
                ...(ord.cheaptools || {}),
                productId: ord.cheaptools?.productId ?? preProduct?.cheaptoolsProductId ?? null,
                costUsd: ord.cheaptools?.costUsd ?? ord.wholesaleUsd ?? prePkg?.wholesaleUsd ?? null
              };
            }
          }
        );
        if (fulfilledCt.blocked) {
          return res.status(fulfilledCt.status || 409).json({
            ok: false,
            code: fulfilledCt.code,
            error: fulfilledCt.error
          });
        }
        if (fulfilledCt.order?.status === "Delivered") {
          await notifyOrderCompleted({ order: fulfilledCt.order }).catch(() => {});
        }
        metric("orders.status_changed", 1, {
          status: fulfilledCt.order?.status || "approved_failed",
          vendor: "cheaptools"
        });
        metric("orders.duration_ms", performance.now() - startedAt);
        const ctHeld = fulfilledCt.interpreted?.outcome === "held";
        return res.status(200).json({
          ok: fulfilledCt.interpreted.outcome !== "manual_review" && !ctHeld,
          vendor: "cheaptools",
          outcome: fulfilledCt.interpreted.outcome,
          held: ctHeld,
          holdReason: fulfilledCt.order?.holdReason || null,
          order: sanitizeOrder(fulfilledCt.order),
          walletBalance: fulfilledCt.walletBalance,
          error: fulfilledCt.interpreted.message || undefined
        });
      }

      if (isBulkEpin) {
        if (!beMap.enabled || !isBulkEpinConfigured()) {
          return res.status(503).json({
            ok: false,
            error: "Bulk Epin fulfillment is not configured or offer mapping is missing for this order."
          });
        }
        const fulfilledBe = await executeBulkEpinFulfillmentForOrder(
          preOrder.id,
          beMap,
          preOrder.targetAccount || "",
          {
            autoBuyMode: false,
            telegramId: preOrder.telegramId || "",
            fields: preOrder.bulkepin?.fields || preOrder.checkoutFields || null,
            allowRetryAfterPreCreationFailure: true,
            onBeforeDispatch: (_db, ord, nowIso) => {
              ord.approvedAt = ord.approvedAt || nowIso;
            }
          }
        );
        if (fulfilledBe.blocked) {
          return res.status(fulfilledBe.status || 409).json({
            ok: false,
            code: fulfilledBe.code,
            error: fulfilledBe.error
          });
        }
        metric("orders.status_changed", 1, {
          status: fulfilledBe.order?.status || "Processing",
          vendor: "bulkepin"
        });
        metric("orders.duration_ms", performance.now() - startedAt);
        const failed = fulfilledBe.interpreted?.outcome === "failed";
        const beHeld = fulfilledBe.interpreted?.outcome === "held";
        return res.status(failed ? 502 : 200).json({
          ok: !failed && !beHeld,
          vendor: "bulkepin",
          outcome: fulfilledBe.interpreted?.outcome || "processing",
          held: beHeld,
          holdReason: fulfilledBe.order?.holdReason || null,
          order: sanitizeOrder(fulfilledBe.order),
          walletBalance: fulfilledBe.walletBalance,
          refunded: Boolean(fulfilledBe.refunded),
          error: fulfilledBe.interpreted?.error || undefined
        });
      }

      if (!isFazerCardsEnabledInDb(preDb)) {
        return res.status(503).json({
          ok: false,
          error: "FazerCards is currently disabled by the admin kill switch."
        });
      }
      if (!fcMap.enabled) {
        return res.status(400).json({
          ok: false,
          error: "FazerCards offer mapping is missing for this order."
        });
      }
      const fulfilledFc = await executeFazerCardsFulfillmentForOrder(
        preOrder.id,
        fcMap,
        preOrder.targetAccount || "",
        {
          allowRetryAfterPreCreationFailure: true,
          onBeforeDispatch: (_db, ord, nowIso) => {
            ord.approvedAt = ord.approvedAt || nowIso;
          }
        }
      );
      if (fulfilledFc.blocked) {
        return res.status(fulfilledFc.status || 409).json({
          ok: false,
          code: fulfilledFc.code,
          error: fulfilledFc.error
        });
      }
      if (fulfilledFc.order?.status === "Delivered") {
        await notifyOrderCompleted({ order: fulfilledFc.order }).catch(() => {});
      }
      metric("orders.status_changed", 1, {
        status: fulfilledFc.order?.status || "Processing",
        vendor: "fazercards"
      });
      metric("orders.duration_ms", performance.now() - startedAt);
      return res.status(200).json({
        ok: fulfilledFc.interpreted.outcome !== "failed",
        vendor: "fazercards",
        outcome: fulfilledFc.interpreted.outcome,
        order: sanitizeOrder(fulfilledFc.order),
        walletBalance: fulfilledFc.walletBalance,
        refunded: Boolean(fulfilledFc.refunded)
      });
    }

    // Non-automated orders (SDK code, local instant code, manual fulfillment)
    const dispatchLock = await withRedisLock(`birrdrop:lock:order-dispatch:${orderId}`, 20, async () => {
      const prep = await mutateDb((db) => {
        const order = db.orders.find((o) => o.id === orderId);
        if (!order) return { save: false, status: 404, error: "Order not found." };
        if (order.status === "Delivered" || order.status === "Refunded") {
          return { save: false, status: 400, error: `Order is already ${order.status}.` };
        }
        const product = db.products.find((p) => p.id === order.productId);
        const nowIso = new Date().toISOString();
        order.approvedAt = order.approvedAt || nowIso;

        // Reject unrecognized automated fulfillment modes rather than falling through to Instant Code
        if (order.fulfillmentType && String(order.fulfillmentType).startsWith("auto_")) {
          return {
            save: false,
            status: 400,
            error: `Unrecognized automated fulfillment mode "${order.fulfillmentType}".`
          };
        }

        // 4. BirrDrop SDK Activation product (e.g. Gemini Pro 3 Months) -> generate unique SDK code for /redeem portal
        const isSdkOrder =
          product?.productType === "gemini-3m" ||
          order.productId === "gemini-pro-3m" ||
          product?.inputType === "gemini_account" ||
          order.redemptionRequired === true;
        if (isSdkOrder) {
          const sdkCode = order.sdkCode || order.voucherCode || generateVoucherCode("BDSDK");
          order.status = "Delivered";
          order.fulfillmentState = FULFILLMENT_STATES.COMPLETED;
          order.fulfilledAt = nowIso;
          order.sdkCode = sdkCode;
          order.voucherCode = sdkCode;
          order.redemptionRequired = true;
          order.note =
            "Approved by admin — copy your SDK Activation Code and open the Redemption Portal (/redeem) to activate.";
          return { save: true, mode: "sdk_code", order, product: product || null };
        }

        // 5. Instant local code product -> generate code & deliver upon approval
        if (order.deliveryType === "Instant Code") {
          order.status = "Delivered";
          order.fulfillmentState = FULFILLMENT_STATES.COMPLETED;
          order.fulfilledAt = nowIso;
          order.voucherCode = order.voucherCode || generateVoucherCode(product?.voucherPrefix || "DROP");
          order.note = "Approved by admin — instant code delivered.";
          return { save: true, mode: "instant", order, product: product || null };
        }

        // 6. Manual fulfillment product -> move to Processing for admin completion
        order.status = "Processing";
        order.fulfillmentState = FULFILLMENT_STATES.PROCESSING;
        order.processingAt = nowIso;
        order.note = String((req.body || {}).note || "").trim().slice(0, 300) || "Approved by admin — fulfillment in progress.";
        return { save: true, mode: "manual", order, product: product || null };
      });

      if (prep.error) {
        return { status: prep.status || 400, body: { ok: false, error: prep.error } };
      }

      if (prep.order?.status === "Delivered") {
        await notifyOrderCompleted({ order: prep.order, product: prep.product || null }).catch(() => {});
      }
      metric("orders.status_changed", 1, { status: prep.order?.status || "Processing" });
      metric("orders.duration_ms", performance.now() - startedAt);
      return {
        status: 200,
        body: { ok: true, mode: prep.mode, order: sanitizeOrder(prep.order) }
      };
    });

    if (!dispatchLock.locked) {
      if (dispatchLock.unavailable) {
        return res.status(503).json({ ok: false, error: "Storage temporarily busy, please retry." });
      }
      return res.status(409).json({
        ok: false,
        error: "Order dispatch is already in progress. Please wait."
      });
    }

    return res.status(dispatchLock.value.status || 200).json(dispatchLock.value.body);
  })
);

app.post(
  "/api/admin/orders/:id/reject",
  requireAdmin,
  wrap(async (req, res) => {
    const orderId = String(req.params.id || "").trim();
    const lockRes = await withRedisLock(`birrdrop:lock:order-refund:${orderId}`, 15, () =>
      mutateDb((db) => {
        const order = db.orders.find((o) => o.id === orderId);
        if (!order) return { save: false, status: 404, error: "Order not found." };
        if (order.status === "Refunded" || order.walletRefunded) {
          return { save: false, status: 400, error: "Order has already been rejected/refunded." };
        }
        if (order.status === "Delivered") {
          return { save: false, status: 400, error: "Delivered orders cannot be rejected." };
        }

        const refundAmount = Number(order.priceEtb);
        if (!isStrictPositiveFiniteNumber(refundAmount)) {
          return { save: false, status: 400, error: "Invalid order refund amount." };
        }

        const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
        if (!user) return { save: false, status: 404, error: "Associated user not found." };

        const prevBalance = Number.isFinite(Number(user.walletBalance)) ? Number(user.walletBalance) : 0;
        const nextBalance = Number((prevBalance + refundAmount).toFixed(2));
        user.walletBalance = nextBalance;
        const product = db.products.find((p) => p.id === order.productId);
        if (product) {
          restoreProductStockOnRefund(product, order.packageId, db);
        }

        const nowIso = new Date().toISOString();
        order.status = "Refunded";
        order.fulfillmentState = FULFILLMENT_STATES.FAILED;
        order.holdReason = null;
        order.walletRefunded = true;
        order.rejectedAt = nowIso;
        order.refundedAt = nowIso;
        if (order.cheaptools) {
          order.cheaptools.status = "refunded";
          order.cheaptools.updatedAt = nowIso;
        }
        if (order.bulkepin) {
          order.bulkepin.status = "refunded";
          order.bulkepin.updatedAt = nowIso;
        }
        const reason = String((req.body || {}).note || (req.body || {}).reason || "").trim();
        order.note = reason ? `Rejected & refunded: ${reason.slice(0, 260)}` : "Order rejected by admin — full ETB balance refunded.";
        if (!Array.isArray(user.transactions)) user.transactions = [];
        user.transactions.unshift({
          id: `REF-${Date.now()}-${crypto.randomInt(100, 999)}`,
          type: "credit",
          amount: refundAmount,
          previousBalance: prevBalance,
          newBalance: nextBalance,
          note: order.note,
          source: "order_reject_refund",
          orderId: order.id,
          createdAt: nowIso
        });
        return { save: true, order, walletBalance: user.walletBalance };
      })
    );

    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({ error: "Storage temporarily busy, please retry." });
      }
      return res.status(409).json({ error: "Order refund is already in progress. Please wait." });
    }

    const result = lockRes.value;
    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    invalidateDbCache();
    await notifyOrderRefunded({
      order: result.order,
      walletBalance: result.walletBalance,
      reason: String((req.body || {}).reason || (req.body || {}).note || "").trim()
    }).catch(() => {});
    metric("orders.status_changed", 1, { status: "rejected_refunded" });
    return res.json({ ok: true, order: sanitizeOrder(result.order), walletBalance: result.walletBalance });
  })
);

app.post(
  "/api/admin/orders/:id/process",
  requireAdmin,
  wrap(async (req, res) => {
    const result = await mutateDb((db) => {
      const order = db.orders.find((o) => o.id === req.params.id);
      if (!order) {
        return { save: false, status: 404, error: "Order not found." };
      }
      if (order.status !== "Pending Fulfillment" && order.status !== "pending_approval") {
        return { save: false, status: 400, error: `Order is already ${order.status}.` };
      }

      order.status = "Processing";
      order.processingAt = new Date().toISOString();
      const note = String((req.body || {}).note || "").trim();
      if (note) order.note = note.slice(0, 300);
      return { save: true, order };
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    metric("orders.status_changed", 1, { status: "processing" });
    return res.json({ order: sanitizeOrder(result.order) });
  })
);

app.post(
  "/api/admin/orders/:id/fulfill",
  requireAdmin,
  wrap(async (req, res) => {
    const result = await mutateDb((db) => {
      const order = db.orders.find((o) => o.id === req.params.id);
      if (!order) {
        return { save: false, status: 404, error: "Order not found." };
      }
      if (!isOpenOrderStatus(order.status)) {
        return { save: false, status: 400, error: `Order is already ${order.status}.` };
      }

      order.status = "Delivered";
      order.fulfilledAt = new Date().toISOString();
      const note = String((req.body || {}).note || "").trim();
      if (note) order.note = note.slice(0, 300);
      const voucherCode = String((req.body || {}).voucherCode || "").trim();
      if (voucherCode) order.voucherCode = voucherCode.slice(0, 120);
      const product =
        (db.products || []).find((p) => p && String(p.id) === String(order.productId)) || null;
      return { save: true, order, product };
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    invalidateDbCache();
    await notifyOrderCompleted({ order: result.order, product: result.product || null }).catch(() => {});
    metric("orders.status_changed", 1, { status: "delivered" });
    return res.json({ order: sanitizeOrder(result.order) });
  })
);

app.post(
  "/api/admin/orders/:id/refund",
  requireAdmin,
  wrap(async (req, res) => {
    const orderId = String(req.params.id || "").trim();
    const lockRes = await withRedisLock(`birrdrop:lock:order-refund:${orderId}`, 15, () =>
      mutateDb((db) => {
        const order = db.orders.find((o) => o.id === orderId);
        if (!order) {
          return { save: false, status: 404, error: "Order not found." };
        }
        if (order.status === "Refunded" || order.status === "Cancelled" || order.walletRefunded) {
          return { save: false, status: 400, error: `Order is already ${order.status} / refunded.` };
        }
        const note = String((req.body || {}).note || "").trim();
        const allowSupplierErrorRefund = req.body?.allowSupplierErrorRefund === true;
        const isTerminalDelivered =
          order.status === "Delivered" || order.status === "Completed";
        const hasDeliveryConfirmation = Boolean(
          order.voucherCode ||
            order.sdkCode ||
            order.deliveredCode ||
            order.fulfilledAt ||
            order.cheaptools?.status === "completed" ||
            order.fazercards?.status === "completed" ||
            order.bulkepin?.status === "completed"
        );
        const hasSupplierError = Boolean(
          order.cheaptools?.error || order.fazercards?.error || order.bulkepin?.error
        );
        const canOverrideNonOpen =
          allowSupplierErrorRefund &&
          Boolean(note) &&
          !hasDeliveryConfirmation &&
          hasSupplierError;
        if (isTerminalDelivered && !canOverrideNonOpen) {
          return {
            save: false,
            status: 400,
            error: `Delivered/completed orders cannot be refunded automatically (this one is ${order.status}).`
          };
        }
        if (!isOpenOrderStatus(order.status) && !canOverrideNonOpen) {
          return {
            save: false,
            status: 400,
            error: `Only open orders can be refunded (this one is ${order.status}).`
          };
        }
        const refundAmount = Number(order.priceEtb);
        if (!isStrictPositiveFiniteNumber(refundAmount)) {
          return { save: false, status: 400, error: "Invalid order refund amount." };
        }

        const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
        if (!user) {
          return { save: false, status: 404, error: "Associated user not found." };
        }

        const prevBalance = Number.isFinite(Number(user.walletBalance)) ? Number(user.walletBalance) : 0;
        const nextBalance = Number((prevBalance + refundAmount).toFixed(2));
        user.walletBalance = nextBalance;
        const product = db.products.find((p) => p.id === order.productId);
        if (product) {
          restoreProductStockOnRefund(product, order.packageId, db);
        }
        const refundedAt = new Date().toISOString();
        order.status = "Refunded";
        order.fulfillmentState = FULFILLMENT_STATES.FAILED;
        order.holdReason = null;
        order.walletRefunded = true;
        order.refundedAt = refundedAt;
        if (order.cheaptools) {
          order.cheaptools.status = "refunded";
          order.cheaptools.updatedAt = refundedAt;
        }
        if (order.bulkepin) {
          order.bulkepin.status = "refunded";
          order.bulkepin.updatedAt = refundedAt;
        }
        if (note) order.note = note.slice(0, 300);
        if (!Array.isArray(user.transactions)) user.transactions = [];
        user.transactions.unshift({
          id: `REF-${Date.now()}-${crypto.randomInt(100, 999)}`,
          type: "credit",
          amount: refundAmount,
          previousBalance: prevBalance,
          newBalance: nextBalance,
          note: note ? `Order refunded: ${note.slice(0, 260)}` : `Order ${order.id} refunded by admin`,
          source: "order_refund",
          orderId: order.id,
          createdAt: refundedAt
        });
        return { save: true, order, walletBalance: user.walletBalance };
      })
    );

    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({ error: "Storage temporarily busy, please retry." });
      }
      return res.status(409).json({ error: "Order refund is already in progress. Please wait." });
    }

    const result = lockRes.value;
    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {})
      });
    }
    invalidateDbCache();
    await notifyOrderRefunded({
      order: result.order,
      walletBalance: result.walletBalance,
      reason: String((req.body || {}).note || "").trim()
    }).catch(() => {});
    metric("orders.status_changed", 1, { status: "refunded" });
    return res.json({ order: sanitizeOrder(result.order), walletBalance: result.walletBalance });
  })
);

app.post(
  "/api/admin/catalog/prune-regional",
  requireAdmin,
  wrap(async (_req, res) => {
    const result = await mutateDb((db) => {
      const kept = [];
      const removed = [];
      for (const p of db.products) {
        const check = evaluateRegionCompatibility(p);
        if (!check.allowed) {
          removed.push({ id: p.id, name: p.name, region: check.region, reason: check.reason });
        } else {
          kept.push({ ...p, region: p.region || check.region });
        }
      }
      db.products = kept;
      return {
        save: removed.length > 0,
        allowShrink: removed.length > 0,
        removedCount: removed.length,
        remainingCount: kept.length,
        removed
      };
    });
    if (result.removedCount > 0) {
      metric("catalog.regional_filtered", result.removedCount, { vendor: "admin_prune" });
    }
    return res.json({ ok: true, ...result });
  })
);

/**
 * Signed server-side payment confirmation webhook (Telebirr / CBE automated deposit approval).
 * Requires PAYMENT_WEBHOOK_SECRET and HMAC-SHA256 X-Payment-Signature header.
 */
app.post(
  "/api/webhooks/payments",
  wrap(async (req, res) => {
    const secret = String(process.env.PAYMENT_WEBHOOK_SECRET || "").trim();
    if (!secret) {
      return res.status(503).json({
        ok: false,
        error: "PAYMENT_WEBHOOK_SECRET is not configured. Confirm Telebirr/CBE deposits via Admin."
      });
    }
    const rawBody =
      typeof req.rawBody === "string" ? req.rawBody : JSON.stringify(req.body || {});
    const sig = String(req.headers["x-payment-signature"] || req.headers["x-webhook-signature"] || "").trim();
    const hex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    const valid = [hex, `sha256=${hex}`].some((exp) => {
      const a = Buffer.from(sig, "utf8");
      const b = Buffer.from(exp, "utf8");
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    });
    if (!valid) {
      return res.status(401).json({ ok: false, error: "Invalid payment webhook signature." });
    }

    const body = req.body || {};
    const referenceId = String(body.referenceId || body.reference_id || body.txRef || "").trim();
    const depositId = String(body.depositId || body.deposit_id || "").trim();
    const status = String(body.status || "confirmed").trim().toLowerCase();
    const paidAmount = body.amount !== undefined ? Number(body.amount) : null;

    if (!referenceId && !depositId) {
      return res.status(400).json({ ok: false, error: "referenceId or depositId is required." });
    }

    const lockTarget = depositId || extractCanonicalReferenceOffline(referenceId) || referenceId.toLowerCase();
    const webhookLockKeys = buildDepositUniquenessLockKeys({
      depositId: lockTarget,
      refs: referenceId ? [referenceId] : []
    });
    const lockRes = await withRedisLocks(webhookLockKeys, 15, () =>
      mutateDb((db) => {
        const deposit = db.deposits.find(
          (d) =>
            (depositId && d.id === depositId) ||
            (referenceId && String(d.referenceId).trim().toLowerCase() === referenceId.toLowerCase())
        );
        if (!deposit) return { save: false, status: 404, error: "Matching deposit request not found." };
        if (deposit.status === "approved") {
          return { save: false, status: 200, alreadyApproved: true, deposit };
        }
        if (!isPendingDepositStatus(deposit.status)) {
          return { save: false, status: 400, error: `Deposit is already ${deposit.status}.` };
        }
        const creditAmount = Number(deposit.amount);
        if (!isStrictPositiveFiniteNumber(creditAmount, { max: 10_000_000 })) {
          return { save: false, status: 400, error: "Invalid deposit amount." };
        }
        if (paidAmount !== null && (!Number.isFinite(paidAmount) || Math.round(paidAmount) < creditAmount)) {
          return { save: false, status: 400, error: "Confirmed payment amount is less than requested deposit." };
        }
        if (!["confirmed", "approved", "completed", "success", "paid"].includes(status)) {
          deposit.status = "rejected";
          deposit.rejectedAt = new Date().toISOString();
          return { save: true, status: 200, deposit };
        }

        // Duplicate reference / image check before webhook crediting
        const depRefs = collectDepositReferenceTokens(deposit);
        const dupRef = findDuplicateDepositByReference(db.deposits || [], depRefs, {
          excludeDepositId: deposit.id,
          approvedOnly: true
        });
        if (dupRef) {
          return {
            save: false,
            status: 409,
            error: `Duplicate receipt reference already credited on deposit ${dupRef.id}.`
          };
        }
        const depImg = getDepositImageHash(deposit);
        const dupImg = findDuplicateDepositByImageHash(db.deposits || [], depImg, {
          excludeDepositId: deposit.id,
          approvedOnly: true
        });
        if (dupImg) {
          return {
            save: false,
            status: 409,
            error: `Duplicate receipt screenshot already credited on deposit ${dupImg.id}.`
          };
        }

        const user = db.users.find((u) => String(u.telegramId) === String(deposit.telegramId));
        if (!user) return { save: false, status: 404, error: "Associated user not found." };

        deposit.status = "approved";
        deposit.approvedAt = new Date().toISOString();
        deposit.verifiedBy = "payment_webhook";
        const prevBalance = Number.isFinite(Number(user.walletBalance)) ? Number(user.walletBalance) : 0;
        user.walletBalance = Number((prevBalance + creditAmount).toFixed(2));
        return { save: true, status: 200, deposit, walletBalance: user.walletBalance };
      })
    );

    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({ ok: false, error: "Storage temporarily busy, please retry." });
      }
      return res.status(409).json({ ok: false, error: "Deposit confirmation is already in progress." });
    }

    const result = lockRes.value;
    if (result.error) {
      return res.status(result.status).json({ ok: false, error: result.error });
    }
    invalidateDbCache();
    metric("deposits.reviewed", 1, { status: result.deposit.status, source: "webhook" });
    return res.status(200).json({
      ok: true,
      alreadyApproved: Boolean(result.alreadyApproved),
      deposit: result.deposit,
      walletBalance: result.walletBalance
    });
  })
);

app.get(
  "/api/admin/users",
  requireAdmin,
  wrap(async (_req, res) => {
    const db = await loadStateOnly({ bypassCache: true });
    res.json({ users: buildAdminUsers(db) });
  })
);

app.post(
  "/api/admin/users/:id/balance",
  requireAdmin,
  wrap(async (req, res) => {
    const startedAt = performance.now();
    const userId = String(req.params.id || "").trim();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const rawType = String(body.type || body.action || "").trim().toLowerCase();
    const type = rawType === "credit" || rawType === "debit" ? rawType : "";

    if (!userId) {
      return res.status(400).json({ ok: false, error: "User ID is required." });
    }
    if (!type) {
      metric("admin.user_balance_adjusted", 1, { outcome: "rejected", type: "invalid" });
      return res.status(400).json({ ok: false, error: 'type must be "credit" or "debit".' });
    }
    if (!isStrictPositiveFiniteNumber(body.amount, { max: 10_000_000 })) {
      metric("admin.user_balance_adjusted", 1, { outcome: "rejected", type });
      return res
        .status(400)
        .json({ ok: false, error: "Amount must be a positive number up to 10,000,000 ETB." });
    }

    const amount = Number(Number(body.amount).toFixed(2));
    const cleanNote = String(body.note || "").trim().slice(0, 200);

    const lockRes = await withRedisLock(`birrdrop:lock:wallet:${userId}`, 15, () =>
      mutateDb((db) => {
        const user = (db.users || []).find((u) => String(u.telegramId) === userId);
        if (!user) {
          return { save: false, status: 404, error: "Buyer not found." };
        }

        const prevBalance = Number.isFinite(Number(user.walletBalance))
          ? Number(user.walletBalance)
          : 0;

        if (type === "debit" && amount > prevBalance) {
          return {
            save: false,
            status: 400,
            error: `Cannot debit ${amount.toLocaleString("en-US")} ETB — current balance is ${prevBalance.toLocaleString("en-US")} ETB.`
          };
        }

        const nextBalance =
          type === "credit"
            ? Number((prevBalance + amount).toFixed(2))
            : Number((prevBalance - amount).toFixed(2));

        user.walletBalance = nextBalance;
        const nowIso = new Date().toISOString();
        const txRecord = {
          id: `ADJ-${Date.now()}-${crypto.randomInt(100, 999)}`,
          type,
          amount,
          previousBalance: prevBalance,
          newBalance: nextBalance,
          note: cleanNote || (type === "credit" ? "Manual credit" : "Manual debit"),
          source: "admin_adjustment",
          createdAt: nowIso
        };
        if (!Array.isArray(user.transactions)) user.transactions = [];
        user.transactions.unshift(txRecord);

        return {
          save: true,
          transaction: txRecord,
          walletBalance: nextBalance,
          user: buildAdminUserRecord(db, user)
        };
      })
    );

    if (!lockRes.locked) {
      metric("admin.user_balance_adjusted", 1, { outcome: lockRes.unavailable ? "storage_busy" : "locked", type });
      if (lockRes.unavailable) {
        return res.status(503).json({
          ok: false,
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        ok: false,
        error: "Wallet is busy with another operation. Please try again."
      });
    }

    const result = lockRes.value;
    if (result.error) {
      metric("admin.user_balance_adjusted", 1, { outcome: "rejected", type });
      return res.status(result.status || 400).json({ ok: false, error: result.error });
    }

    invalidateDbCache();
    metric("admin.user_balance_adjusted", 1, { outcome: "success", type });
    metric("admin.user_balance_adjust_duration_ms", performance.now() - startedAt);
    console.log(
      `[admin-user-balance] userId=${userId} type=${type} amount=${amount} newBalance=${result.walletBalance}`
    );

    return res.json({
      ok: true,
      user: result.user,
      transaction: result.transaction,
      walletBalance: result.walletBalance
    });
  })
);

app.post(
  "/api/admin/users/:id/status",
  requireAdmin,
  wrap(async (req, res) => {
    const startedAt = performance.now();
    const userId = String(req.params.id || "").trim();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const hasExplicitFlag = typeof body.isBlocked === "boolean";
    const cleanReason = String(body.reason || "").trim().slice(0, 200);

    if (!userId) {
      return res.status(400).json({ ok: false, error: "User ID is required." });
    }

    const lockRes = await withRedisLock(`birrdrop:lock:user-status:${userId}`, 15, () =>
      mutateDb((db) => {
        const user = (db.users || []).find((u) => String(u.telegramId) === userId);
        if (!user) {
          return { save: false, status: 404, error: "Buyer not found." };
        }

        const nextBlocked = hasExplicitFlag ? body.isBlocked : !Boolean(user.isBlocked);
        user.isBlocked = nextBlocked;
        user.blockedAt = nextBlocked ? new Date().toISOString() : null;
        user.blockReason = nextBlocked ? cleanReason || null : null;

        return {
          save: true,
          isBlocked: nextBlocked,
          user: buildAdminUserRecord(db, user)
        };
      })
    );

    if (!lockRes.locked) {
      if (lockRes.unavailable) {
        return res.status(503).json({
          ok: false,
          error: "Storage temporarily busy, please retry."
        });
      }
      return res.status(409).json({
        ok: false,
        error: "User status update already in progress. Please try again."
      });
    }

    const result = lockRes.value;
    if (result.error) {
      return res.status(result.status || 400).json({ ok: false, error: result.error });
    }

    invalidateDbCache();
    metric("admin.user_status_updated", 1, { blocked: String(result.isBlocked) });
    metric("admin.user_status_duration_ms", performance.now() - startedAt);
    console.log(`[admin-user-status] userId=${userId} isBlocked=${result.isBlocked}`);

    return res.json({
      ok: true,
      isBlocked: result.isBlocked,
      user: result.user
    });
  })
);

registerGeminiRoutes(app, {
  wrap,
  requireAdmin,
  isAdminRequest,
  resolveRequestTelegramUser,
  upsertUser,
  hasBotToken: () => Boolean(getBotToken()),
  withRedisLock,
  assertNoClientFinancialOverrides
});

registerCheapToolsRoutes(app, {
  wrap,
  requireAdmin,
  isAdminRequest,
  resolveRequestTelegramUser
});

registerRedeemRoutes(app, {
  wrap,
  requireAdmin
});

registerFazerCardsRoutes(app, {
  wrap,
  requireAdmin,
  isAdminRequest,
  resolveRequestTelegramUser,
  upsertUser,
  hasBotToken: () => Boolean(getBotToken()),
  withRedisLock,
  assertNoClientFinancialOverrides
});

registerBulkEpinRoutes(app, {
  wrap,
  requireAdmin
});

registerWebAuthRoutes(app, {
  wrap,
  loadDb,
  loadStateOnly,
  mutateDb,
  issueBuyerSessionToken,
  resolveRequestTelegramUser,
  getUserOrders,
  getUserDeposits
});

registerAdminAgentRoutes(app, {
  wrap,
  requireAdmin,
  signingSecret: getAdminToken()
});

app.use((err, req, res, _next) => {
  if (err && (err.type === "entity.parse.failed" || (err instanceof SyntaxError && err.status === 400))) {
    return res.status(400).json({ error: "Invalid JSON request body." });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request payload is too large." });
  }
  if (err && (err.status === 503 || err.code === "STORAGE_BUSY")) {
    return res.status(503).json({
      error: err.code === "STORAGE_BUSY" ? "Storage temporarily busy, please retry." : (err.message || "Service temporarily unavailable, please retry."),
      code: err.code || "SERVICE_UNAVAILABLE"
    });
  }
  const redact = (val) =>
    String(val || "").replace(
      /(Bearer\s+[A-Za-z0-9._-]+|vk_live_[A-Za-z0-9_-]+|qg_live_[A-Za-z0-9_-]+|AIza[0-9A-Za-z_-]{20,}|[0-9]{8,}:[A-Za-z0-9_-]{20,})/g,
      "[REDACTED]"
    );
  const safeMsg = redact(err?.message || "Unhandled error");
  const safeStack = redact(err?.stack || "");
  console.error(
    `API error [${req?.method || "?"} ${req?.originalUrl || req?.path || "?"}]:`,
    safeMsg,
    safeStack ? `\n${safeStack}` : ""
  );
  if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({
      error: safeMsg || `Request failed (${err.status}).`,
      ...(err.code ? { code: err.code } : {})
    });
  }
  return res.status(500).json({
    error: "Order could not be processed right now. Please try again in a moment."
  });
});

if (!process.env.VERCEL && !process.env.BIRRDROP_DISABLE_LISTEN) {
  app.listen(PORT, () => {
    console.log(`BirrDrop API running on http://localhost:${PORT}`);
    if (ADMIN_TOKEN_GENERATED) {
      console.log(`ADMIN_TOKEN is not set. Temporary admin token for this run: ${getAdminToken()}`);
    } else {
      console.log("Admin page: /#/admin (token from ADMIN_TOKEN)");
    }
  });
}

export default app;
