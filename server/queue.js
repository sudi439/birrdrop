import { Client, Receiver } from "@upstash/qstash";

function getQStashToken() {
  return String(process.env.QSTASH_TOKEN || "").trim();
}

function getSigningKeys() {
  return {
    currentSigningKey: String(process.env.QSTASH_CURRENT_SIGNING_KEY || "").trim(),
    nextSigningKey: String(process.env.QSTASH_NEXT_SIGNING_KEY || "").trim()
  };
}

export function isQStashConfigured() {
  return Boolean(getQStashToken() && resolveJobsEndpointUrl());
}

export function resolveJobsEndpointUrl() {
  const explicit = String(process.env.APP_BASE_URL || "").trim().replace(/\/+$/, "");
  if (explicit) {
    return `${explicit}/api/jobs/run`;
  }
  const prodHost = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || "").trim().replace(/\/+$/, "");
  if (prodHost) {
    const base = /^https?:\/\//i.test(prodHost) ? prodHost : `https://${prodHost}`;
    return `${base}/api/jobs/run`;
  }
  const vercelHost = String(process.env.VERCEL_URL || "").trim().replace(/\/+$/, "");
  if (vercelHost) {
    const base = /^https?:\/\//i.test(vercelHost) ? vercelHost : `https://${vercelHost}`;
    return `${base}/api/jobs/run`;
  }
  return null;
}

/**
 * Create a time-bucketed deduplication ID so bursts of concurrent requests
 * only enqueue a single background job per cooldown window.
 */
export function buildTimeBucketDedupId(type, windowSeconds = 60, scope = "global") {
  const win = Math.max(5, Math.floor(Number(windowSeconds) || 60));
  const bucket = Math.floor(Date.now() / (win * 1000));
  const cleanType = String(type || "job").replace(/[^a-zA-Z0-9_-]/g, "-");
  const cleanScope = String(scope || "global").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48);
  return `bd-${cleanType}-${cleanScope}-${bucket}`;
}

let cachedClient = null;
let cachedClientToken = "";

function getQStashClient() {
  const token = getQStashToken();
  if (!token) return null;
  if (!cachedClient || cachedClientToken !== token) {
    cachedClient = new Client({ token });
    cachedClientToken = token;
  }
  return cachedClient;
}

/**
 * Send a Telegram Bot message directly.
 * Distinguishes transient/retryable errors (5xx, 429, network timeout) from
 * permanent client errors (4xx / missing token / invalid chatId) so QStash
 * only retries when appropriate.
 */
export async function sendTelegramMessageDirect({
  chatId,
  text,
  parseMode = null,
  disableWebPagePreview = true,
  replyMarkup = null,
  timeoutMs = 5000
} = {}) {
  if (globalThis.__BIRRDROP_SKIP_TG_NOTIFY__) {
    return { ok: true, skipped: true };
  }
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || "").trim();
  const cleanChatId = String(chatId || "").trim();
  const cleanText = String(text || "").trim();
  if (!botToken || !/^-?\d{5,}$/.test(cleanChatId) || !cleanText) {
    return { ok: true, skipped: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1500, Number(timeoutMs) || 5000));
  try {
    const body = {
      chat_id: cleanChatId,
      text: cleanText,
      disable_web_page_preview: Boolean(disableWebPagePreview)
    };
    if (parseMode && typeof parseMode === "string") {
      body.parse_mode = parseMode;
    }
    if (replyMarkup && typeof replyMarkup === "object") {
      body.reply_markup = replyMarkup;
    }
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (res.ok) {
      return { ok: true, status: res.status };
    }
    const errBody = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status >= 500;
    return {
      ok: false,
      retryable,
      status: res.status,
      error: errBody.slice(0, 200) || `Telegram HTTP ${res.status}`
    };
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      status: 503,
      error: err?.message || "Telegram network timeout"
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Enqueue a background job onto Upstash QStash (with retries & optional deduplication).
 * Falls back cleanly to direct execution via `fallbackFn` when QSTASH_TOKEN is unset
 * (local dev / tests) or if QStash publishing fails transiently.
 */
export async function enqueueJob(
  type,
  payload = {},
  { deduplicationId = null, retries = 3, fallbackFn = null } = {}
) {
  const client = getQStashClient();
  const url = resolveJobsEndpointUrl();

  if (client && url) {
    try {
      const res = await client.publishJSON({
        url,
        body: {
          type,
          payload,
          enqueuedAt: new Date().toISOString()
        },
        retries: Math.max(0, Math.min(5, Number(retries) || 3)),
        ...(deduplicationId ? { deduplicationId: String(deduplicationId) } : {})
      });
      return { queued: true, messageId: res?.messageId || null };
    } catch (err) {
      console.warn(`[queue] QStash publish failed for ${type}:`, err?.message || err);
    }
  }

  // Clean local-dev / fallback direct execution
  if (typeof fallbackFn === "function") {
    try {
      const value = await fallbackFn();
      return { queued: false, fallback: true, value };
    } catch (err) {
      console.warn(`[queue] Direct fallback failed for ${type}:`, err?.message || err);
      return { queued: false, fallback: true, error: err?.message || "fallback_failed" };
    }
  }

  return { queued: false, skipped: true };
}

/**
 * Verify incoming Upstash QStash webhook signature on POST /api/jobs/run.
 * Fails closed when signing keys or signature header are missing/invalid.
 */
export async function verifyQStashRequest(req) {
  const { currentSigningKey, nextSigningKey } = getSigningKeys();
  if (!currentSigningKey || !nextSigningKey) {
    return { valid: false, reason: "missing_signing_keys" };
  }

  const signature = String(req.headers?.["upstash-signature"] || "").trim();
  if (!signature) {
    return { valid: false, reason: "missing_signature" };
  }

  const rawBody =
    typeof req.rawBody === "string"
      ? req.rawBody
      : typeof req.body === "string"
      ? req.body
      : JSON.stringify(req.body || {});

  const url = resolveJobsEndpointUrl() || undefined;
  const receiver = new Receiver({
    currentSigningKey,
    nextSigningKey
  });

  try {
    const ok = await receiver.verify({
      signature,
      body: rawBody,
      ...(url ? { url } : {})
    });
    return ok ? { valid: true } : { valid: false, reason: "invalid_signature" };
  } catch (err) {
    return { valid: false, reason: err?.message || "verification_error" };
  }
}
