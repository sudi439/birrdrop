import crypto from "crypto";
import { metric } from "@vercel/functions";
import { getAutomationSettingsFromDb, loadDb, mutateDb } from "./db.js";
import { resolveCustomerSellingPrice } from "./pricing.js";

const DEFAULT_API_BASE = "https://bullshit.services/api/v1/gemini-3m";

export const getGeminiBaseUrl = () =>
  String(process.env.GEMINI_3M_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, "");

const ACTIVE_GEMINI_STATUSES = new Set([
  "submitting",
  "submission_outcome_unknown",
  "rate_limited",
  "pending",
  "queued",
  "processing",
  "running"
]);

export const GEMINI_ERROR_MESSAGES = {
  wrong_password:
    "Incorrect Google password. Your payment has been refunded to your BirrDrop wallet — please check your password and try again.",
  invalid_2fa:
    "Invalid 2FA secret key or backup codes. Your wallet was refunded — double-check your 2FA details and reorder.",
  "2fa_not_enabled":
    "2-Step Verification is not enabled on this Google account. Enable 2FA in Google Account Security first; your wallet has been refunded.",
  google_one_already_active:
    "This Google account already has an active Google One / Gemini Pro plan. Your ETB payment has been refunded to your wallet.",
  payment_profile_exists:
    "An existing Google Payments profile blocked activation on this account. Your ETB payment has been refunded — try an account without an existing payment profile.",
  captcha_blocked:
    "Google security challenge blocked automated sign-in. Your payment has been refunded to your wallet — please try again later.",
  account_disabled:
    "This Google account is disabled or restricted. Your ETB payment has been refunded to your wallet.",
  account_locked:
    "Google temporarily locked sign-in on this account. Your ETB payment has been refunded to your wallet.",
  cannot_cancel_in_queue:
    "Activation is already running in the queue and can no longer be cancelled.",
  insufficient_uses:
    "Reseller activation key ran out of uses. Your ETB payment has been refunded to your wallet.",
  maintenance:
    "Gemini activation service is temporarily under maintenance. Your payment has been refunded.",
  submission_outcome_unknown:
    "Submission status is confirming with the activation server. We will automatically sync without creating a duplicate order."
};

export function mapGeminiError(errorCode, fallback = "") {
  const code = String(errorCode || "").trim().toLowerCase();
  if (code && GEMINI_ERROR_MESSAGES[code]) {
    return GEMINI_ERROR_MESSAGES[code];
  }
  if (fallback) {
    return `${fallback} Your ETB payment has been refunded to your BirrDrop wallet.`;
  }
  return "Activation could not be completed. Your ETB payment has been refunded to your BirrDrop wallet.";
}

export function maskCdk(cdk) {
  const clean = String(cdk || "").trim();
  if (!clean) return "••••";
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function sanitizeOrder(order) {
  if (!order || !order.gemini) return order;
  const { credentials: _stripped, ...safeGemini } = order.gemini;
  return {
    ...order,
    gemini: safeGemini
  };
}

export function purgeOrderCredentials(order) {
  if (!order) return;
  if (order.gemini && "credentials" in order.gemini) {
    delete order.gemini.credentials;
  }
  delete order.password;
  delete order.secret_key;
  delete order.backup_code_1;
  delete order.backup_code_2;
}

export function validateGeminiInputs(body = {}) {
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const verification_method = String(body.verification_method || "").trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { error: "Please enter a valid Google email address." };
  }
  if (password.length < 4) {
    return { error: "Please enter your Google account password." };
  }
  if (verification_method !== "authenticator" && verification_method !== "backup_code") {
    return { error: "Choose either Authenticator Secret Key or 8-Digit Backup Codes for 2FA." };
  }

  if (verification_method === "authenticator") {
    const cleanKey = String(body.secret_key || "")
      .replace(/[\s-]+/g, "")
      .toUpperCase();
    if (cleanKey.length < 16 || !/^[A-Z2-7]+=*$/.test(cleanKey)) {
      return {
        error: "Authenticator Secret Key must be a valid Base32 key (at least 16 A–Z / 2–7 characters)."
      };
    }
    return {
      data: {
        email,
        password,
        verification_method: "authenticator",
        secret_key: cleanKey
      }
    };
  }

  const code1 = String(body.backup_code_1 || "").replace(/[\s-]+/g, "");
  const code2 = String(body.backup_code_2 || "").replace(/[\s-]+/g, "");
  if (!/^\d{8}$/.test(code1) || !/^\d{8}$/.test(code2)) {
    return { error: "Both backup codes must be exact 8-digit numbers." };
  }
  if (code1 === code2) {
    return { error: "The two 8-digit backup codes must be distinct (not identical)." };
  }

  return {
    data: {
      email,
      password,
      verification_method: "backup_code",
      backup_code_1: code1,
      backup_code_2: code2
    }
  };
}

function makeCdkId() {
  return `cdk_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

function ensureEnvCdk(db) {
  const envCdk = String(process.env.GEMINI_3M_CDK || "").trim();
  if (!envCdk) return false;
  if (!Array.isArray(db.reseller_cdks)) db.reseller_cdks = [];
  const exists = db.reseller_cdks.some((c) => c.cdk === envCdk);
  if (!exists) {
    db.reseller_cdks.push({
      id: "cdk_env_default",
      cdk: envCdk,
      remaining_uses: 1,
      status: "active",
      source: "env",
      updated_at: new Date().toISOString()
    });
    return true;
  }
  return false;
}

function resolveCdkById(db, cdkId) {
  if (Array.isArray(db.reseller_cdks) && cdkId) {
    const found = db.reseller_cdks.find((c) => c.id === cdkId);
    if (found?.cdk) return found;
  }
  const envCdk = String(process.env.GEMINI_3M_CDK || "").trim();
  if (envCdk) {
    return {
      id: cdkId || "cdk_env_default",
      cdk: envCdk,
      remaining_uses: 1,
      status: "active",
      source: "env"
    };
  }
  return null;
}

function pickActiveCdk(db) {
  const list = Array.isArray(db.reseller_cdks) ? db.reseller_cdks : [];
  const active = list
    .filter((c) => c.cdk && c.status === "active" && (c.remaining_uses ?? 0) > 0)
    .sort((a, b) => (a.remaining_uses ?? 0) - (b.remaining_uses ?? 0));
  if (active.length > 0) return active[0];

  const envCdk = String(process.env.GEMINI_3M_CDK || "").trim();
  if (envCdk) {
    const envEntry = list.find((c) => c.cdk === envCdk);
    if (envEntry) {
      if (envEntry.status === "active" && (envEntry.remaining_uses ?? 0) > 0) return envEntry;
      return null;
    }
    return {
      id: "cdk_env_default",
      cdk: envCdk,
      remaining_uses: 1,
      status: "active",
      source: "env"
    };
  }
  return null;
}

function serializeCdkForAdmin(record) {
  const status =
    record.status === "inactive"
      ? "inactive"
      : record.status === "active" && (record.remaining_uses ?? 0) > 0
      ? "active"
      : "depleted";
  return {
    id: record.id,
    masked: record.masked || maskCdk(record.cdk),
    remaining_uses: status === "inactive" ? 0 : Number(record.remaining_uses ?? 0),
    status,
    source: record.source || "pool",
    updated_at: record.updated_at || new Date().toISOString(),
    ...(record.invalidated_at ? { invalidated_at: record.invalidated_at } : {})
  };
}

function extractRemainingUses(data, fallback = null) {
  const candidates = [
    data?.remaining_uses,
    data?.remaining,
    data?.balance,
    data?.uses_left,
    data?.uses,
    data?.data?.remaining_uses,
    data?.data?.remaining,
    data?.data?.balance
  ];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return fallback;
}

function extractReturnedCdks(data) {
  const root = data?.data && typeof data.data === "object" ? data.data : data || {};
  const results = [];
  const seen = new Set();

  const pushKey = (item) => {
    if (!item) return;
    if (typeof item === "string" && item.trim()) {
      const val = item.trim();
      if (seen.has(val)) return;
      seen.add(val);
      results.push({ cdk: val, remaining_uses: null });
    } else if (typeof item === "object") {
      const key = item.cdk || item.new_cdk || item.key || item.code || item.token;
      if (typeof key === "string" && key.trim()) {
        const val = key.trim();
        if (seen.has(val)) return;
        seen.add(val);
        results.push({
          cdk: val,
          remaining_uses: extractRemainingUses(item, null)
        });
      }
    }
  };

  const candidateArrays = [
    root.cdks,
    root.keys,
    root.new_cdks,
    root.parts,
    root.items,
    ...(root !== data ? [data?.cdks, data?.keys] : [])
  ];
  for (const arrField of candidateArrays) {
    if (Array.isArray(arrField)) {
      for (const entry of arrField) pushKey(entry);
    }
  }

  if (results.length === 0) {
    const single = root.new_cdk || root.cdk || root.merged_cdk || root.key || data?.new_cdk || data?.cdk;
    if (typeof single === "string" && single.trim()) {
      const val = single.trim();
      seen.add(val);
      results.push({ cdk: val, remaining_uses: extractRemainingUses(root, extractRemainingUses(data, null)) });
    } else if (single && typeof single === "object") {
      pushKey(single);
    }
  }

  return results;
}

async function callResellerApi(endpointPath, { method = "GET", cdk = "", body = undefined, headers = {}, timeoutMs = 12000 } = {}) {
  const url = `${getGeminiBaseUrl()}${endpointPath}`;
  const reqHeaders = {
    Accept: "application/json",
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(cdk ? { Authorization: `Bearer ${cdk}` } : {}),
    ...headers
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    const retryAfterHeader = Number(res.headers.get("retry-after"));
    const retryAfter =
      Number.isFinite(Number(data?.retry_after))
        ? Number(data.retry_after)
        : Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
        ? retryAfterHeader
        : null;
    return { ok: res.ok, status: res.status, data, retryAfter, timeout: false };
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    return {
      ok: false,
      status: 504,
      data: { error: isAbort ? "Reseller API request timed out." : err?.message || "Network error." },
      retryAfter: null,
      timeout: true
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMaintenanceStatus() {
  // Upstream GET /maintenance is unauthenticated (no Authorization header)
  const res = await callResellerApi("/maintenance", { method: "GET", timeoutMs: 8000 });
  if (!res.ok) {
    return {
      reachable: false,
      maintenance: false,
      message: res.data?.message || res.data?.error || ""
    };
  }
  const d = res.data || {};
  const nestedMaint = d.maintenance && typeof d.maintenance === "object" ? d.maintenance : null;
  const maintenance = Boolean(
    nestedMaint?.enabled === true ||
      d.enabled === true ||
      d.maintenance === true ||
      d.in_maintenance === true ||
      d.is_maintenance === true ||
      d.under_maintenance === true ||
      d.status === "maintenance"
  );
  const message = String(
    nestedMaint?.reason ||
      nestedMaint?.message ||
      d.message ||
      d.reason ||
      (maintenance ? "Service is currently under maintenance." : "")
  );
  return {
    reachable: true,
    maintenance,
    message
  };
}

async function refreshPoolBalances(db) {
  ensureEnvCdk(db);
  const nowIso = new Date().toISOString();
  let changed = false;

  for (const rec of db.reseller_cdks) {
    if (!rec.cdk || rec.status === "inactive") continue;
    const bal = await callResellerApi("/balance", { method: "GET", cdk: rec.cdk, timeoutMs: 8000 });
    if (bal.ok) {
      const rem = extractRemainingUses(bal.data, rec.remaining_uses ?? 0);
      rec.remaining_uses = rem;
      rec.status = rem > 0 ? "active" : "depleted";
      rec.updated_at = nowIso;
      changed = true;
    } else if (bal.status === 401 || bal.status === 404 || bal.status === 410) {
      rec.remaining_uses = 0;
      rec.status = "depleted";
      rec.updated_at = nowIso;
      changed = true;
    }
  }
  return changed;
}

function buildTaskPayload(creds) {
  const payload = {
    email: creds.email,
    password: creds.password,
    verification_method: creds.verification_method
  };
  if (creds.verification_method === "authenticator") {
    payload.secret_key = creds.secret_key;
  } else {
    payload.backup_code_1 = creds.backup_code_1;
    payload.backup_code_2 = creds.backup_code_2;
  }
  return payload;
}

function applyTaskResponseToOrder(db, order, cdkRecord, taskData) {
  const nowIso = new Date().toISOString();
  const root = taskData?.task && typeof taskData.task === "object" ? taskData.task : taskData || {};
  const rawStatus = String(root.status || order.gemini?.status || "pending").toLowerCase();

  order.gemini = {
    ...(order.gemini || {}),
    cdk_id: cdkRecord?.id || order.gemini?.cdk_id || null,
    task_id: root.task_id || root.id || order.gemini?.task_id || null,
    status: rawStatus,
    queue_position:
      root.queue_position !== undefined && root.queue_position !== null
        ? Number(root.queue_position)
        : order.gemini?.queue_position ?? null,
    queue_total:
      root.queue_total !== undefined && root.queue_total !== null
        ? Number(root.queue_total)
        : order.gemini?.queue_total ?? null,
    eta_min_minutes:
      root.eta_min_minutes !== undefined && root.eta_min_minutes !== null
        ? Number(root.eta_min_minutes)
        : order.gemini?.eta_min_minutes ?? null,
    eta_max_minutes:
      root.eta_max_minutes !== undefined && root.eta_max_minutes !== null
        ? Number(root.eta_max_minutes)
        : order.gemini?.eta_max_minutes ?? null,
    retry_after_ts: null,
    updated_at: nowIso
  };

  if (rawStatus === "success" || rawStatus === "completed" || rawStatus === "delivered") {
    order.gemini.status = "success";
    order.gemini.queue_position = null;
    order.gemini.eta_min_minutes = null;
    order.gemini.eta_max_minutes = null;
    order.status = "Delivered";
    order.fulfilledAt = order.fulfilledAt || nowIso;
    order.note = "Gemini Pro 3 Months has been activated on your Google account.";
    purgeOrderCredentials(order);
    return;
  }

  if (rawStatus === "failed" || rawStatus === "error") {
    const errorCode = String(root.error_code || root.code || "").trim();
    const friendly = mapGeminiError(errorCode, root.error_message || root.message || "");
    order.gemini.status = "failed";
    order.gemini.error_code = errorCode || "activation_failed";
    order.gemini.error_message = friendly;
    order.gemini.refunded = Boolean(root.refunded);
    order.gemini.queue_position = null;
    order.gemini.eta_min_minutes = null;
    order.gemini.eta_max_minutes = null;
    purgeOrderCredentials(order);

    // Refund buyer wallet atomically once
    if (!order.walletRefunded) {
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      if (user) {
        user.walletBalance = Number((user.walletBalance + order.priceEtb).toFixed(2));
      }
      const product = db.products.find((p) => p.id === order.productId);
      if (product) {
        product.stock = (product.stock ?? 0) + 1;
      }
      order.walletRefunded = true;
    }
    // Restore CDK use when Reseller API refunded the CDK use
    if (root.refunded === true && !order.gemini.cdkRefunded) {
      const cdkRec = db.reseller_cdks.find((c) => c.id === order.gemini.cdk_id);
      if (cdkRec) {
        cdkRec.remaining_uses = (cdkRec.remaining_uses ?? 0) + 1;
        cdkRec.status = "active";
        cdkRec.updated_at = nowIso;
      }
      order.gemini.cdkRefunded = true;
    }

    order.status = "Refunded";
    order.refundedAt = order.refundedAt || nowIso;
    order.note = friendly;
    return;
  }

  if (rawStatus === "cancelled" || rawStatus === "canceled") {
    order.gemini.status = "cancelled";
    order.gemini.queue_position = null;
    order.gemini.eta_min_minutes = null;
    order.gemini.eta_max_minutes = null;
    purgeOrderCredentials(order);
    if (!order.walletRefunded) {
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      if (user) {
        user.walletBalance = Number((user.walletBalance + order.priceEtb).toFixed(2));
      }
      const product = db.products.find((p) => p.id === order.productId);
      if (product) {
        product.stock = (product.stock ?? 0) + 1;
      }
      order.walletRefunded = true;
    }
    order.status = "Refunded";
    order.refundedAt = order.refundedAt || nowIso;
    order.note = order.note || "Order cancelled before activation started. Full payment refunded to your wallet.";
    return;
  }

  if (rawStatus === "processing" || rawStatus === "running" || rawStatus === "queued") {
    order.status = rawStatus === "queued" ? "Pending Fulfillment" : "Processing";
    if (order.status === "Processing" && !order.processingAt) {
      order.processingAt = nowIso;
    }
    return;
  }

  order.status = "Pending Fulfillment";
}

async function submitTaskForOrder(orderId) {
  const snapshot = await loadDb();
  const existingOrder = snapshot.orders.find((o) => o.id === orderId);
  if (!existingOrder || !existingOrder.gemini) {
    return { status: 404, error: "Gemini order not found." };
  }
  if (existingOrder.gemini.task_id && !["submission_outcome_unknown", "rate_limited", "submitting"].includes(existingOrder.gemini.status)) {
    return { status: 200, order: sanitizeOrder(existingOrder), alreadySubmitted: true };
  }
  if (existingOrder.gemini.retry_after_ts && Date.now() < existingOrder.gemini.retry_after_ts) {
    const waitSec = Math.ceil((existingOrder.gemini.retry_after_ts - Date.now()) / 1000);
    return {
      status: 429,
      retryAfter: waitSec,
      order: sanitizeOrder(existingOrder),
      error: `Activation server is busy. Retrying automatically in ${waitSec}s.`
    };
  }
  const creds = existingOrder.gemini.credentials;
  if (!creds) {
    return { status: 400, error: "Order credentials have already been cleared." };
  }

  const cdkRec = resolveCdkById(snapshot, existingOrder.gemini.cdk_id) || pickActiveCdk(snapshot);
  if (!cdkRec || !cdkRec.cdk) {
    return { status: 503, error: "No active Gemini reseller CDK available." };
  }

  const idempotencyKey = existingOrder.idempotencyKey || `birrdrop-order-${existingOrder.id}`;
  const apiRes = await callResellerApi("/tasks", {
    method: "POST",
    cdk: cdkRec.cdk,
    headers: { "Idempotency-Key": idempotencyKey },
    body: buildTaskPayload(creds),
    timeoutMs: 14000
  });

  // Update persisted order inside serialized mutateDb
  const updated = await mutateDb((db) => {
    const order = db.orders.find((o) => o.id === orderId);
    if (!order || !order.gemini) return { save: false, status: 404, error: "Order missing." };
    const storedCdk = db.reseller_cdks.find((c) => c.id === cdkRec.id);
    const nowIso = new Date().toISOString();

    // 200 / 201 -> Task accepted
    if (apiRes.status === 200 || apiRes.status === 201) {
      applyTaskResponseToOrder(db, order, cdkRec, apiRes.data);
      const returnedRemaining = extractRemainingUses(apiRes.data, null);
      if (storedCdk && !order.gemini.cdkDebited) {
        if (returnedRemaining !== null) {
          storedCdk.remaining_uses = returnedRemaining;
        } else {
          storedCdk.remaining_uses = Math.max(0, (storedCdk.remaining_uses ?? 1) - 1);
        }
        storedCdk.status = storedCdk.remaining_uses > 0 ? "active" : "depleted";
        storedCdk.updated_at = nowIso;
        order.gemini.cdkDebited = true;
      }
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      return {
        save: true,
        status: 201,
        order: sanitizeOrder(order),
        walletBalance: user?.walletBalance ?? 0
      };
    }

    // 202 (submission_outcome_unknown) or 502 / 504 / timeout -> Keep order retryable with same Idempotency-Key
    if (
      apiRes.status === 202 ||
      apiRes.status === 502 ||
      apiRes.status === 504 ||
      apiRes.timeout ||
      apiRes.data?.error_code === "submission_outcome_unknown"
    ) {
      order.gemini.status = "submission_outcome_unknown";
      order.gemini.error_code = "submission_outcome_unknown";
      order.gemini.error_message = GEMINI_ERROR_MESSAGES.submission_outcome_unknown;
      order.gemini.updated_at = nowIso;
      order.note = "Confirming submission with activation server — auto-retrying safely with same order key.";
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      return {
        save: true,
        status: 202,
        order: sanitizeOrder(order),
        walletBalance: user?.walletBalance ?? 0
      };
    }

    // 429 Rate Limit -> Respect retry_after and keep retryable with same Idempotency-Key
    if (apiRes.status === 429) {
      const waitSec = Math.max(5, Math.min(120, Number(apiRes.retryAfter || 15)));
      order.gemini.status = "rate_limited";
      order.gemini.retry_after_ts = Date.now() + waitSec * 1000;
      order.gemini.updated_at = nowIso;
      order.note = `Activation queue is busy — automatically retrying in ${waitSec}s.`;
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      return {
        save: true,
        status: 202,
        retryAfter: waitSec,
        order: sanitizeOrder(order),
        walletBalance: user?.walletBalance ?? 0
      };
    }

    // Definitive 4xx / 5xx rejection -> Purge credentials & refund buyer wallet immediately
    const errCode = apiRes.data?.error_code || apiRes.data?.code || "";
    const friendly = mapGeminiError(errCode, apiRes.data?.message || apiRes.data?.error || "");
    order.gemini.status = "failed";
    order.gemini.error_code = errCode || `http_${apiRes.status}`;
    order.gemini.error_message = friendly;
    order.gemini.updated_at = nowIso;
    purgeOrderCredentials(order);

    let walletBalance = 0;
    if (!order.walletRefunded) {
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      if (user) {
        user.walletBalance = Number((user.walletBalance + order.priceEtb).toFixed(2));
        walletBalance = user.walletBalance;
      }
      const product = db.products.find((p) => p.id === order.productId);
      if (product) {
        product.stock = (product.stock ?? 0) + 1;
      }
      order.walletRefunded = true;
    } else {
      const user = db.users.find((u) => String(u.telegramId) === String(order.telegramId));
      walletBalance = user?.walletBalance ?? 0;
    }

    if (storedCdk && (apiRes.status === 402 || errCode === "insufficient_uses")) {
      storedCdk.remaining_uses = 0;
      storedCdk.status = "depleted";
      storedCdk.updated_at = nowIso;
    }

    order.status = "Refunded";
    order.refundedAt = nowIso;
    order.note = friendly;

    return {
      save: true,
      status: apiRes.status >= 400 && apiRes.status < 500 ? apiRes.status : 502,
      error: friendly,
      order: sanitizeOrder(order),
      walletBalance
    };
  });

  return updated;
}

function getGeminiConfig(db) {
  const cfg = db?.geminiConfig || {};
  return {
    simulationMode: Boolean(cfg.simulationMode),
    simulatedUses: Math.max(0, Math.floor(Number(cfg.simulatedUses ?? 10))),
    simulatedOutcome: cfg.simulatedOutcome === "failed" ? "failed" : "success"
  };
}

function advanceSimulatedOrder(db, order) {
  if (!order?.gemini?.simulated) return false;
  if (!ACTIVE_GEMINI_STATUSES.has(String(order.gemini.status || "").toLowerCase())) return false;

  const startedAt = Number(order.gemini.sim_started_at || new Date(order.createdAt).getTime());
  const elapsedMs = Date.now() - startedAt;

  // 0-18s: pending in queue (Cancel Order works here)
  if (elapsedMs < 18000) {
    const nextPos = elapsedMs < 9000 ? 3 : 2;
    if (order.gemini.queue_position !== nextPos || order.gemini.status !== "pending") {
      applyTaskResponseToOrder(db, order, { id: "cdk_simulation" }, {
        task_id: order.gemini.task_id,
        status: "pending",
        queue_position: nextPos,
        queue_total: 8,
        eta_min_minutes: 1,
        eta_max_minutes: 2
      });
      return true;
    }
    return false;
  }

  // 18-36s: running (Cancel returns 409 cannot_cancel_in_queue)
  if (elapsedMs < 36000) {
    if (order.gemini.status !== "running") {
      applyTaskResponseToOrder(db, order, { id: "cdk_simulation" }, {
        task_id: order.gemini.task_id,
        status: "running",
        queue_position: 1,
        queue_total: 8,
        eta_min_minutes: 1,
        eta_max_minutes: 1
      });
      return true;
    }
    return false;
  }

  // >= 36s: finalize as configured simulated outcome ("success" or "failed")
  if (order.gemini.sim_outcome === "failed") {
    applyTaskResponseToOrder(db, order, { id: "cdk_simulation" }, {
      task_id: order.gemini.task_id,
      status: "failed",
      error_code: "wrong_password",
      refunded: true
    });
    if (db.geminiConfig) {
      db.geminiConfig.simulatedUses = Number(db.geminiConfig.simulatedUses || 0) + 1;
    }
    return true;
  }

  applyTaskResponseToOrder(db, order, { id: "cdk_simulation" }, {
    task_id: order.gemini.task_id,
    status: "success"
  });
  return true;
}

export function registerGeminiRoutes(
  app,
  {
    wrap,
    requireAdmin,
    isAdminRequest,
    resolveRequestTelegramUser,
    upsertUser,
    hasBotToken,
    withRedisLock,
    assertNoClientFinancialOverrides
  }
) {
  /**
   * 1. Public Storefront Availability Check (maintenance + active CDK uses > 0, or Admin Simulation Mode).
   * Never exposes any raw CDK string.
   */
  app.get(
    "/api/gemini/availability",
    wrap(async (_req, res) => {
      let db = await loadDb();
      const simCfg = getGeminiConfig(db);

      if (simCfg.simulationMode) {
        const available = simCfg.simulatedUses > 0;
        return res.json({
          available,
          simulationMode: true,
          simulatedOutcome: simCfg.simulatedOutcome,
          maintenance: {
            enabled: false,
            message: ""
          },
          maintenanceMessage: "",
          remaining_uses: simCfg.simulatedUses,
          remainingUses: simCfg.simulatedUses,
          activeCdks: available ? 1 : 0,
          reason: available ? null : "Simulation uses reached 0. Reset uses in Admin → Gemini CDKs."
        });
      }

      if (ensureEnvCdk(db)) {
        await mutateDb((draft) => {
          ensureEnvCdk(draft);
          db = draft;
          return { save: true };
        });
      }

      const maint = await fetchMaintenanceStatus();

      // Refresh live balance from reseller API via GET /balance when maintenance is off
      if (!maint.maintenance && (db.reseller_cdks || []).some((c) => c.cdk && c.status !== "inactive")) {
        const refreshed = await refreshPoolBalances(db);
        if (refreshed) {
          await mutateDb((draft) => {
            draft.reseller_cdks = db.reseller_cdks;
            db = draft;
            return { save: true };
          });
        }
      }

      const activeRecords = (db.reseller_cdks || []).filter(
        (c) => c.status === "active" && (c.remaining_uses ?? 0) > 0
      );
      const totalUses = activeRecords.reduce((sum, c) => sum + Number(c.remaining_uses || 0), 0);
      const activeCount = activeRecords.length;
      const available = !maint.maintenance && totalUses > 0;
      const reason = maint.maintenance
        ? maint.message || "Gemini activation service is under maintenance."
        : totalUses <= 0
        ? "Temporarily out of automated activation keys. Check back shortly."
        : null;

      res.json({
        available,
        simulationMode: false,
        maintenance: {
          enabled: maint.maintenance,
          message: maint.message
        },
        maintenanceMessage: maint.message,
        remaining_uses: totalUses,
        remainingUses: totalUses,
        activeCdks: activeCount,
        reason
      });
    })
  );

  /**
   * 2. Submit New Gemini 3M Order (or idempotently retry an existing orderId).
   */
  app.post(
    "/api/gemini/submit",
    wrap(async (req, res) => {
      const startedAt = performance.now();
      const body = req.body || {};

      if (assertNoClientFinancialOverrides) {
        const overrideCheck = assertNoClientFinancialOverrides(body, { forbidAmount: true });
        if (!overrideCheck.ok) {
          return res.status(403).json({ error: overrideCheck.error });
        }
      }

      // Idempotent retry path for an existing order stuck in submission_outcome_unknown / rate_limited
      if (body.orderId && !body.email) {
        const isAdmin = Boolean(isAdminRequest && isAdminRequest(req));
        if (!isAdmin) {
          const retryAuth = resolveRequestTelegramUser(req, body.user, body.telegramId);
          if (retryAuth.error) {
            return res.status(retryAuth.status).json({ error: retryAuth.error });
          }
          const requesterId = String(retryAuth.user.id);
          const dbCheck = await loadDb();
          const target = dbCheck.orders.find((o) => o.id === String(body.orderId));
          if (!target || !target.gemini) {
            return res.status(404).json({ error: "Gemini order not found." });
          }
          if (String(target.telegramId) !== requesterId) {
            return res.status(403).json({ error: "You can only retry your own order." });
          }
        }
        const retryResult = await submitTaskForOrder(String(body.orderId));
        metric("gemini.task_submitted", 1, { outcome: retryResult.error ? "error" : "retry_ok" });
        metric("gemini.duration_ms", performance.now() - startedAt);
        return res.status(retryResult.status || 200).json(retryResult);
      }

      const auth = resolveRequestTelegramUser(req, body.user, body.telegramId);
      if (auth.error) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const resolvedTelegramId = String(auth.user.id);

      const validated = validateGeminiInputs(body);
      if (validated.error) {
        return res.status(400).json({ error: validated.error });
      }

      const productId = String(body.productId || "gemini-pro-3m");
      const packageId = String(body.packageId || "");
      if (!resolvedTelegramId || !packageId) {
        return res.status(400).json({ error: "telegramId and packageId are required." });
      }

      const runWithWalletLock = async (fn) => {
        if (!withRedisLock) return { locked: true, value: await fn() };
        return withRedisLock(`birrdrop:lock:wallet:${resolvedTelegramId}`, 15, fn);
      };

      // Pre-flight check: store maintenance mode, Simulation Mode OR live maintenance & active CDK
      const preDb = await loadDb({ bypassCache: true });
      if (getAutomationSettingsFromDb(preDb).maintenanceMode) {
        return res.status(503).json({
          code: "MAINTENANCE_MODE",
          error: "Store is currently in Maintenance Mode. New orders are temporarily paused."
        });
      }
      const simCfg = getGeminiConfig(preDb);

      if (simCfg.simulationMode) {
        if (simCfg.simulatedUses <= 0) {
          return res.status(503).json({
            error: "Simulation uses reached 0. Reset simulated uses in Admin → Gemini CDKs."
          });
        }

        const simLock = await runWithWalletLock(() =>
          mutateDb((db) => {
            if (getAutomationSettingsFromDb(db).maintenanceMode) {
              return {
                save: false,
                status: 503,
                code: "MAINTENANCE_MODE",
                error: "Store is currently in Maintenance Mode. New orders are temporarily paused."
              };
            }
            const cfg = getGeminiConfig(db);
            if (!cfg.simulationMode || cfg.simulatedUses <= 0) {
              return { save: false, status: 503, error: "Simulation mode unavailable." };
            }
            let user = db.users.find((u) => String(u.telegramId) === resolvedTelegramId);
            if (!user && auth.verified) {
              user = upsertUser(db, { ...auth.user, id: resolvedTelegramId }).user;
            }
            if (!user) {
              return { save: false, status: 404, error: "User wallet not found. Please refresh session." };
            }
            if (user.isBlocked) {
              return {
                save: false,
                status: 403,
                code: "USER_BLOCKED",
                error: "Your account is currently blocked from placing orders. Please contact support."
              };
            }
            const product = db.products.find((p) => p.id === productId);
            if (!product) {
              return { save: false, status: 404, error: "Product not found." };
            }
            const pkg = product.packages.find((item) => item.id === packageId);
            if (!pkg) {
              return { save: false, status: 404, error: "Selected package not found." };
            }
            const serverPriceEtb = resolveCustomerSellingPrice(product, pkg).priceEtb;
            if (!Number.isFinite(serverPriceEtb) || serverPriceEtb <= 0) {
              return { save: false, status: 400, error: "Product pricing is invalid." };
            }
            const currentBalance = Number(user.walletBalance);
            if (!Number.isFinite(currentBalance) || currentBalance < serverPriceEtb) {
              return {
                save: false,
                status: 400,
                error: `Insufficient wallet balance. Need ${serverPriceEtb.toLocaleString()} ETB, have ${Math.max(0, Number.isFinite(currentBalance) ? currentBalance : 0).toLocaleString()} ETB.`
              };
            }

            user.walletBalance = Number((currentBalance - serverPriceEtb).toFixed(2));
            db.geminiConfig.simulatedUses = Math.max(0, cfg.simulatedUses - 1);

            const nowIso = new Date().toISOString();
            const orderId = `ORD-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
            const taskId = `sim_tsk_${crypto.randomBytes(4).toString("hex")}`;
            const buyerName = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Buyer";

            const order = {
              id: orderId,
              idempotencyKey: `birrdrop-order-${orderId}`,
              telegramId: String(user.telegramId),
              buyerName,
              buyerUsername: user.username || "",
              productId: product.id,
              productName: product.name,
              category: product.category,
              productType: "gemini-3m",
              packageId: pkg.id,
              packageLabel: pkg.label,
              priceEtb: serverPriceEtb,
              deliveryType: "Automated Activation (Test)",
              targetAccount: validated.data.email,
              verifiedNickname: null,
              status: "Pending Fulfillment",
              voucherCode: null,
              createdAt: nowIso,
              fulfilledAt: null,
              gemini: {
                cdk_id: "cdk_simulation",
                task_id: taskId,
                status: "pending",
                simulated: true,
                sim_outcome: cfg.simulatedOutcome,
                sim_started_at: Date.now(),
                queue_position: 3,
                queue_total: 8,
                eta_min_minutes: 1,
                eta_max_minutes: 2,
                error_code: null,
                error_message: null,
                retry_after_ts: null,
                email: validated.data.email,
                verification_method: validated.data.verification_method,
                updated_at: nowIso,
                credentials: validated.data
              }
            };

            db.orders.unshift(order);
            return {
              save: true,
              order: sanitizeOrder(order),
              walletBalance: user.walletBalance,
              productStock: db.geminiConfig.simulatedUses
            };
          })
        );

        if (!simLock.locked) {
          if (simLock.unavailable) {
            return res.status(503).json({
              error: "Storage temporarily busy, please retry."
            });
          }
          return res.status(409).json({
            error: "Another wallet transaction is already in progress. Please wait a moment and try again."
          });
        }
        const simCreate = simLock.value;

        if (simCreate.error) {
          metric("gemini.task_submitted", 1, { outcome: "rejected" });
          metric("gemini.duration_ms", performance.now() - startedAt);
          return res.status(simCreate.status).json({
            error: simCreate.error,
            ...(simCreate.code ? { code: simCreate.code } : {})
          });
        }

        metric("gemini.task_submitted", 1, { outcome: "simulated" });
        metric("gemini.duration_ms", performance.now() - startedAt);
        return res.status(201).json({
          order: simCreate.order,
          walletBalance: simCreate.walletBalance,
          productStock: simCreate.productStock,
          simulated: true
        });
      }

      ensureEnvCdk(preDb);
      const preCdk = pickActiveCdk(preDb);
      if (!preCdk) {
        return res.status(503).json({
          error: "Gemini Pro automated activation is temporarily out of stock (no active reseller keys)."
        });
      }
      const maint = await fetchMaintenanceStatus();
      if (maint.maintenance) {
        return res.status(503).json({
          error: maint.message || "Gemini activation service is currently under maintenance. Please try again soon."
        });
      }

      // Atomically deduct wallet balance, decrement product stock, and persist pending order
      const createLock = await runWithWalletLock(() =>
        mutateDb((db) => {
          if (getAutomationSettingsFromDb(db).maintenanceMode) {
            return {
              save: false,
              status: 503,
              code: "MAINTENANCE_MODE",
              error: "Store is currently in Maintenance Mode. New orders are temporarily paused."
            };
          }
          ensureEnvCdk(db);
          const cdkRec = pickActiveCdk(db);
          if (!cdkRec) {
            return { save: false, status: 503, error: "No active reseller activation keys available." };
          }

          let user = db.users.find((u) => String(u.telegramId) === resolvedTelegramId);
          if (!user && auth.verified) {
            user = upsertUser(db, { ...auth.user, id: resolvedTelegramId }).user;
          }
          if (!user) {
            return { save: false, status: 404, error: "User wallet not found. Please refresh session." };
          }
          if (user.isBlocked) {
            return {
              save: false,
              status: 403,
              code: "USER_BLOCKED",
              error: "Your account is currently blocked from placing orders. Please contact support."
            };
          }

          const product = db.products.find((p) => p.id === productId);
          if (!product) {
            return { save: false, status: 404, error: "Product not found." };
          }
          if ((product.stock ?? 0) <= 0) {
            return { save: false, status: 400, error: "This item is currently out of stock." };
          }
          const pkg = product.packages.find((item) => item.id === packageId);
          if (!pkg) {
            return { save: false, status: 404, error: "Selected package not found." };
          }
          const serverPriceEtb = resolveCustomerSellingPrice(product, pkg).priceEtb;
          if (!Number.isFinite(serverPriceEtb) || serverPriceEtb <= 0) {
            return { save: false, status: 400, error: "Product pricing is invalid." };
          }
          const currentBalance = Number(user.walletBalance);
          if (!Number.isFinite(currentBalance) || currentBalance < serverPriceEtb) {
            return {
              save: false,
              status: 400,
              error: `Insufficient wallet balance. Need ${serverPriceEtb.toLocaleString()} ETB, have ${Math.max(0, Number.isFinite(currentBalance) ? currentBalance : 0).toLocaleString()} ETB.`
            };
          }

          user.walletBalance = Number((currentBalance - serverPriceEtb).toFixed(2));
          product.stock = Math.max(0, (product.stock ?? 0) - 1);

          const nowIso = new Date().toISOString();
          const orderId = `ORD-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const idempotencyKey = `birrdrop-order-${orderId}`;
          const buyerName = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Buyer";

          const order = {
            id: orderId,
            idempotencyKey,
            telegramId: String(user.telegramId),
            buyerName,
            buyerUsername: user.username || "",
            productId: product.id,
            productName: product.name,
            category: product.category,
            productType: "gemini-3m",
            packageId: pkg.id,
            packageLabel: pkg.label,
            priceEtb: serverPriceEtb,
            deliveryType: product.deliveryType || "Automated Activation",
            targetAccount: validated.data.email,
            verifiedNickname: null,
            status: "Pending Fulfillment",
            voucherCode: null,
            createdAt: nowIso,
            fulfilledAt: null,
            gemini: {
              cdk_id: cdkRec.id,
              task_id: null,
              status: "submitting",
              queue_position: null,
              queue_total: null,
              eta_min_minutes: null,
              eta_max_minutes: null,
              error_code: null,
              error_message: null,
              retry_after_ts: null,
              email: validated.data.email,
              verification_method: validated.data.verification_method,
              updated_at: nowIso,
              credentials: validated.data
            }
          };

          db.orders.unshift(order);
          return {
            save: true,
            orderId,
            productStock: product.stock
          };
        })
      );

      if (!createLock.locked) {
        if (createLock.unavailable) {
          return res.status(503).json({
            error: "Storage temporarily busy, please retry."
          });
        }
        return res.status(409).json({
          error: "Another wallet transaction is already in progress. Please wait a moment and try again."
        });
      }
      const createRes = createLock.value;

      if (createRes.error) {
        metric("gemini.task_submitted", 1, { outcome: "rejected" });
        metric("gemini.duration_ms", performance.now() - startedAt);
        return res.status(createRes.status).json({
          error: createRes.error,
          ...(createRes.code ? { code: createRes.code } : {})
        });
      }

      // Now submit to Reseller API with Idempotency-Key: birrdrop-order-<orderId>
      const submitRes = await submitTaskForOrder(createRes.orderId);
      metric("gemini.task_submitted", 1, {
        outcome: submitRes.error ? "failed" : submitRes.status === 202 ? "unknown" : "success"
      });
      metric("gemini.duration_ms", performance.now() - startedAt);

      if (submitRes.error) {
        return res.status(submitRes.status || 502).json({
          error: submitRes.error,
          order: submitRes.order,
          walletBalance: submitRes.walletBalance
        });
      }

      return res.status(submitRes.status || 201).json({
        order: submitRes.order,
        walletBalance: submitRes.walletBalance,
        productStock: createRes.productStock
      });
    })
  );

  /**
   * 3. Sync Active Gemini Orders via POST /batch/status (with cursor pagination)
   * + automatically retry any 202 submission_outcome_unknown / 429 orders using the same Idempotency-Key.
   */
  app.post(
    "/api/gemini/sync",
    wrap(async (req, res) => {
      const startedAt = performance.now();
      const body = req.body || {};

      // Check if Admin is requesting a global sync, else scope strictly to the buyer's telegramId
      const isAdminCall = Boolean(body.all);
      let scopedTelegramId = null;

      if (isAdminCall) {
        if (!isAdminRequest || !isAdminRequest(req)) {
          return res.status(401).json({ error: "Admin token required for global sync." });
        }
      } else {
        const auth = resolveRequestTelegramUser(req, body.user, body.telegramId);
        if (auth.error) {
          return res.status(auth.status).json({ error: auth.error });
        }
        scopedTelegramId = String(auth.user.id);
      }

      const dbInitial = await loadDb();
      const activeOrders = dbInitial.orders.filter((o) => {
        if (!o.gemini) return false;
        if (scopedTelegramId && String(o.telegramId) !== scopedTelegramId) return false;
        return ACTIVE_GEMINI_STATUSES.has(String(o.gemini.status || "").toLowerCase());
      });

      // Step A: Retry any submission_outcome_unknown / rate_limited orders safely with same Idempotency-Key
      for (const order of activeOrders) {
        if (
          !order.gemini.task_id &&
          ["submission_outcome_unknown", "rate_limited", "submitting"].includes(order.gemini.status)
        ) {
          if (!order.gemini.retry_after_ts || Date.now() >= order.gemini.retry_after_ts) {
            await submitTaskForOrder(order.id);
          }
        }
      }

      // Step B: Group live (non-simulated) orders with task_id by cdk_id and poll POST /batch/status
      const dbAfterRetries = await loadDb();
      const byCdk = new Map();
      for (const order of dbAfterRetries.orders) {
        if (!order.gemini?.task_id || order.gemini.simulated) continue;
        if (scopedTelegramId && String(order.telegramId) !== scopedTelegramId) continue;
        if (!ACTIVE_GEMINI_STATUSES.has(String(order.gemini.status || "").toLowerCase())) continue;
        const key = order.gemini.cdk_id || "cdk_env_default";
        if (!byCdk.has(key)) byCdk.set(key, []);
        byCdk.get(key).push(order.gemini.task_id);
      }

      const taskUpdates = new Map();
      let rateLimitedRetryAfter = null;

      for (const [cdkId, taskIds] of byCdk.entries()) {
        const cdkRec = resolveCdkById(dbAfterRetries, cdkId);
        if (!cdkRec?.cdk || taskIds.length === 0) continue;

        let cursor = undefined;
        for (let page = 0; page < 25; page++) {
          const payload = cursor ? { task_ids: taskIds, cursor } : { task_ids: taskIds };
          const batchRes = await callResellerApi("/batch/status", {
            method: "POST",
            cdk: cdkRec.cdk,
            body: payload,
            timeoutMs: 12000
          });

          if (batchRes.status === 429) {
            rateLimitedRetryAfter = Math.max(rateLimitedRetryAfter || 0, Number(batchRes.retryAfter || 15));
            break;
          }
          if (!batchRes.ok) break;

          const items =
            batchRes.data?.tasks ||
            batchRes.data?.items ||
            batchRes.data?.results ||
            (Array.isArray(batchRes.data) ? batchRes.data : []);

          for (const item of items) {
            const tid = item?.task_id || item?.id;
            if (tid) taskUpdates.set(String(tid), { cdkRec, item });
          }

          cursor = batchRes.data?.next_cursor || batchRes.data?.cursor || null;
          if (!cursor) break;
        }
      }

      let updatedCount = 0;
      const syncResult = await mutateDb((db) => {
        for (const order of db.orders) {
          if (scopedTelegramId && String(order.telegramId) !== scopedTelegramId) continue;
          if (order.gemini?.simulated) {
            if (advanceSimulatedOrder(db, order)) {
              updatedCount++;
            }
            continue;
          }
          const tid = order.gemini?.task_id ? String(order.gemini.task_id) : null;
          if (tid && taskUpdates.has(tid)) {
            const { cdkRec, item } = taskUpdates.get(tid);
            applyTaskResponseToOrder(db, order, cdkRec, item);
            updatedCount++;
          }
        }

        const user = scopedTelegramId
          ? db.users.find((u) => String(u.telegramId) === scopedTelegramId)
          : null;
        const orders = scopedTelegramId
          ? db.orders.filter((o) => String(o.telegramId) === scopedTelegramId).map(sanitizeOrder)
          : db.orders.filter((o) => Boolean(o.gemini)).map(sanitizeOrder);

        return {
          save: updatedCount > 0,
          orders,
          walletBalance: user ? user.walletBalance : undefined
        };
      });

      metric("gemini.sync", 1, { outcome: rateLimitedRetryAfter ? "rate_limited" : "success" });
      metric("gemini.duration_ms", performance.now() - startedAt);

      res.json({
        synced: updatedCount,
        retryAfter: rateLimitedRetryAfter,
        orders: syncResult.orders,
        ...(syncResult.walletBalance !== undefined ? { walletBalance: syncResult.walletBalance } : {})
      });
    })
  );

  /**
   * 4. Cancel Pending Gemini Task (only when status === "pending").
   */
  app.post(
    "/api/gemini/cancel",
    wrap(async (req, res) => {
      const body = req.body || {};
      const orderId = String(body.orderId || "").trim();
      if (!orderId) {
        return res.status(400).json({ error: "orderId is required." });
      }

      const auth = resolveRequestTelegramUser(req, body.user, body.telegramId);
      if (auth.error) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const requesterId = String(auth.user.id);

      const dbRead = await loadDb();
      const order = dbRead.orders.find((o) => o.id === orderId);
      if (!order || !order.gemini) {
        return res.status(404).json({ error: "Gemini order not found." });
      }
      if (requesterId && String(order.telegramId) !== requesterId) {
        return res.status(403).json({ error: "You can only cancel your own orders." });
      }
      if (order.gemini.status !== "pending") {
        return res.status(409).json({
          error:
            order.gemini.status === "processing" || order.gemini.status === "queued"
              ? GEMINI_ERROR_MESSAGES.cannot_cancel_in_queue
              : `This order cannot be cancelled (current status: ${order.gemini.status}).`
        });
      }
      if (!order.gemini.task_id) {
        return res.status(409).json({ error: "Task ID is not yet assigned; please wait a moment and try again." });
      }

      // Handle simulated orders without hitting upstream Reseller API
      if (order.gemini.simulated) {
        const startedAt = Number(order.gemini.sim_started_at || new Date(order.createdAt).getTime());
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs >= 18000) {
          const updated = await mutateDb((db) => {
            const target = db.orders.find((o) => o.id === orderId);
            if (target?.gemini) {
              advanceSimulatedOrder(db, target);
            }
            return { save: true, order: sanitizeOrder(target) };
          });
          return res.status(409).json({
            error: GEMINI_ERROR_MESSAGES.cannot_cancel_in_queue,
            error_code: "cannot_cancel_in_queue",
            order: updated.order
          });
        }

        const finalized = await mutateDb((db) => {
          const target = db.orders.find((o) => o.id === orderId);
          if (!target) return { save: false, status: 404, error: "Order not found." };
          const nowIso = new Date().toISOString();
          purgeOrderCredentials(target);
          target.gemini.status = "cancelled";
          target.gemini.queue_position = null;
          target.gemini.eta_min_minutes = null;
          target.gemini.eta_max_minutes = null;
          target.gemini.updated_at = nowIso;

          let walletBalance = 0;
          if (!target.walletRefunded) {
            const user = db.users.find((u) => String(u.telegramId) === String(target.telegramId));
            if (user) {
              user.walletBalance = Number((user.walletBalance + target.priceEtb).toFixed(2));
              walletBalance = user.walletBalance;
            }
            if (db.geminiConfig) {
              db.geminiConfig.simulatedUses = Number(db.geminiConfig.simulatedUses || 0) + 1;
            }
            target.walletRefunded = true;
          } else {
            const user = db.users.find((u) => String(u.telegramId) === String(target.telegramId));
            walletBalance = user?.walletBalance ?? 0;
          }

          target.status = "Refunded";
          target.refundedAt = nowIso;
          target.note = "Simulated order cancelled while pending. Full 850 ETB refunded to your wallet.";

          return { save: true, order: sanitizeOrder(target), walletBalance };
        });

        metric("gemini.task_cancelled", 1, { outcome: "simulated" });
        return res.json({
          cancelled: true,
          simulated: true,
          order: finalized.order,
          walletBalance: finalized.walletBalance
        });
      }

      const cdkRec = resolveCdkById(dbRead, order.gemini.cdk_id);
      if (!cdkRec?.cdk) {
        return res.status(503).json({ error: "Activation key unavailable to cancel task." });
      }

      const cancelRes = await callResellerApi(
        `/tasks/${encodeURIComponent(order.gemini.task_id)}/cancel`,
        {
          method: "POST",
          cdk: cdkRec.cdk,
          timeoutMs: 12000
        }
      );

      if (cancelRes.status === 409 || cancelRes.data?.error_code === "cannot_cancel_in_queue") {
        const updated = await mutateDb((db) => {
          const target = db.orders.find((o) => o.id === orderId);
          if (target?.gemini) {
            target.gemini.status = "processing";
            target.status = "Processing";
            target.processingAt = target.processingAt || new Date().toISOString();
            target.gemini.updated_at = new Date().toISOString();
          }
          return { save: true, order: sanitizeOrder(target) };
        });
        return res.status(409).json({
          error: GEMINI_ERROR_MESSAGES.cannot_cancel_in_queue,
          error_code: "cannot_cancel_in_queue",
          order: updated.order
        });
      }

      if (!cancelRes.ok) {
        return res.status(cancelRes.status || 502).json({
          error: cancelRes.data?.message || cancelRes.data?.error || "Failed to cancel activation task."
        });
      }

      const finalized = await mutateDb((db) => {
        const target = db.orders.find((o) => o.id === orderId);
        if (!target) return { save: false, status: 404, error: "Order not found." };
        const nowIso = new Date().toISOString();

        purgeOrderCredentials(target);
        target.gemini.status = "cancelled";
        target.gemini.queue_position = null;
        target.gemini.eta_min_minutes = null;
        target.gemini.eta_max_minutes = null;
        target.gemini.updated_at = nowIso;

        let walletBalance = 0;
        if (!target.walletRefunded) {
          const user = db.users.find((u) => String(u.telegramId) === String(target.telegramId));
          if (user) {
            user.walletBalance = Number((user.walletBalance + target.priceEtb).toFixed(2));
            walletBalance = user.walletBalance;
          }
          const product = db.products.find((p) => p.id === target.productId);
          if (product) {
            product.stock = (product.stock ?? 0) + 1;
          }
          target.walletRefunded = true;
        } else {
          const user = db.users.find((u) => String(u.telegramId) === String(target.telegramId));
          walletBalance = user?.walletBalance ?? 0;
        }

        if (cancelRes.data?.refunded !== false && !target.gemini.cdkRefunded) {
          const storedCdk = db.reseller_cdks.find((c) => c.id === target.gemini.cdk_id);
          if (storedCdk) {
            storedCdk.remaining_uses = (storedCdk.remaining_uses ?? 0) + 1;
            storedCdk.status = "active";
            storedCdk.updated_at = nowIso;
          }
          target.gemini.cdkRefunded = true;
        }

        target.status = "Refunded";
        target.refundedAt = nowIso;
        target.note = "Order cancelled before activation started. Full payment refunded to your wallet.";

        return {
          save: true,
          order: sanitizeOrder(target),
          walletBalance
        };
      });

      metric("gemini.task_cancelled", 1, { outcome: "success" });
      return res.json({
        cancelled: true,
        order: finalized.order,
        walletBalance: finalized.walletBalance
      });
    })
  );

  /**
   * 5. Admin Endpoint: Check Balance & Maintenance, Manage CDK Pool (Add / Replace / Merge / Split / Remove).
   * Strictly protected by requireAdmin; never returns raw CDK strings.
   */
  app.get(
    "/api/gemini/cdk-manage",
    requireAdmin,
    wrap(async (req, res) => {
      const doRefresh = req.query.refresh !== "false";
      let db = await loadDb();
      let mutated = ensureEnvCdk(db);

      const maint = await fetchMaintenanceStatus();

      if (doRefresh && db.reseller_cdks.length > 0) {
        const refreshed = await refreshPoolBalances(db);
        mutated = mutated || refreshed;
      }

      if (mutated) {
        await mutateDb((draft) => {
          draft.reseller_cdks = db.reseller_cdks;
          return { save: true };
        });
      }

      const geminiOrders = db.orders.filter((o) => Boolean(o.gemini));
      const queue = {
        pending: geminiOrders.filter((o) => o.gemini.status === "pending" || o.gemini.status === "queued").length,
        processing: geminiOrders.filter((o) => o.gemini.status === "processing" || o.gemini.status === "running").length,
        retrying: geminiOrders.filter((o) =>
          ["submission_outcome_unknown", "rate_limited", "submitting"].includes(o.gemini.status)
        ).length,
        delivered: geminiOrders.filter((o) => o.gemini.status === "success").length,
        failed: geminiOrders.filter((o) => o.gemini.status === "failed").length,
        cancelled: geminiOrders.filter((o) => o.gemini.status === "cancelled").length
      };

      const cdks = (db.reseller_cdks || []).map(serializeCdkForAdmin);
      const totalRemainingUses = cdks
        .filter((c) => c.status === "active")
        .reduce((sum, c) => sum + c.remaining_uses, 0);
      const simCfg = getGeminiConfig(db);

      res.json({
        simulationMode: simCfg.simulationMode,
        simulatedUses: simCfg.simulatedUses,
        simulatedOutcome: simCfg.simulatedOutcome,
        maintenance: {
          enabled: maint.maintenance,
          message: maint.message
        },
        maintenanceMessage: maint.message,
        apiReachable: maint.reachable,
        hasEnvFallback: Boolean((process.env.GEMINI_3M_CDK || "").trim()),
        totalRemainingUses,
        cdks,
        queue
      });
    })
  );

  app.post(
    "/api/gemini/cdk-manage",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      const action = String(body.action || "").trim().toLowerCase();

      if (action === "set_simulation") {
        const updated = await mutateDb((db) => {
          const current = getGeminiConfig(db);
          const nextEnabled =
            typeof body.enabled === "boolean" ? body.enabled : current.simulationMode;
          const nextUses =
            body.simulatedUses !== undefined && body.simulatedUses !== ""
              ? Math.max(0, Math.min(999, Math.floor(Number(body.simulatedUses))))
              : current.simulatedUses;
          const nextOutcome =
            body.simulatedOutcome === "failed" || body.simulatedOutcome === "success"
              ? body.simulatedOutcome
              : current.simulatedOutcome;

          db.geminiConfig = {
            simulationMode: nextEnabled,
            simulatedUses: Number.isFinite(nextUses) ? nextUses : 10,
            simulatedOutcome: nextOutcome
          };
          return { save: true, config: db.geminiConfig };
        });
        return res.json({ action: "set_simulation", ...updated.config });
      }

      if (action === "add") {
        const rawCdk = String(body.cdk || "").trim();
        if (rawCdk.length < 6) {
          return res.status(400).json({ error: "Please enter a valid CDK string." });
        }

        const bal = await callResellerApi("/balance", { method: "GET", cdk: rawCdk, timeoutMs: 8000 });
        if (!bal.ok && (bal.status === 401 || bal.status === 404)) {
          return res.status(400).json({ error: bal.data?.message || "Invalid CDK rejected by reseller API." });
        }
        const uses = bal.ok
          ? extractRemainingUses(bal.data, Number(body.remaining_uses || 1))
          : Math.max(0, Math.floor(Number(body.remaining_uses ?? 1)));

        const added = await mutateDb((db) => {
          const existing = db.reseller_cdks.find((c) => c.cdk === rawCdk);
          const nowIso = new Date().toISOString();
          if (existing) {
            existing.remaining_uses = uses;
            existing.status = uses > 0 ? "active" : "depleted";
            existing.updated_at = nowIso;
            return { save: true, cdk: serializeCdkForAdmin(existing) };
          }
          const rec = {
            id: makeCdkId(),
            cdk: rawCdk,
            remaining_uses: uses,
            status: uses > 0 ? "active" : "depleted",
            source: "pool",
            updated_at: nowIso
          };
          db.reseller_cdks.unshift(rec);
          return { save: true, cdk: serializeCdkForAdmin(rec) };
        });

        return res.status(201).json({ cdk: added.cdk, balanceChecked: bal.ok });
      }

      if (action === "remove") {
        const cdkId = String(body.cdkId || "").trim();
        if (!cdkId) return res.status(400).json({ error: "cdkId is required." });
        const removed = await mutateDb((db) => {
          const idx = db.reseller_cdks.findIndex((c) => c.id === cdkId);
          if (idx === -1) return { save: false, status: 404, error: "CDK not found." };
          db.reseller_cdks.splice(idx, 1);
          return { save: true, deletedId: cdkId };
        });
        if (removed.error) return res.status(removed.status).json({ error: removed.error });
        return res.json({ deletedId: removed.deletedId });
      }

      if (action === "replace") {
        const dbRead = await loadDb();
        const target = resolveCdkById(dbRead, String(body.cdkId || ""));
        const rawInput = String(body.cdk || target?.cdk || "").trim();
        if (!rawInput) {
          return res.status(400).json({ error: "Select a CDK to replace." });
        }

        const apiRes = await callResellerApi("/cdk/replace", {
          method: "POST",
          cdk: rawInput,
          body: { cdk: rawInput },
          timeoutMs: 12000
        });
        if (!apiRes.ok) {
          return res.status(apiRes.status || 502).json({
            error: apiRes.data?.message || apiRes.data?.error || "Failed to replace CDK."
          });
        }

        const returned = extractReturnedCdks(apiRes.data);
        if (returned.length === 0) {
          return res.status(502).json({ error: "Reseller API did not return a replacement CDK." });
        }

        const nowIso = new Date().toISOString();
        const newKey = returned[0];
        let remainingUses = newKey.remaining_uses;
        if (remainingUses === null) {
          const bal = await callResellerApi("/balance", { method: "GET", cdk: newKey.cdk, timeoutMs: 8000 });
          remainingUses = bal.ok
            ? extractRemainingUses(bal.data, target?.remaining_uses ?? 1)
            : target?.remaining_uses ?? 1;
        }

        const updated = await mutateDb((db) => {
          // Mark invalidated old key as inactive (and wipe its raw secret string)
          for (const rec of db.reseller_cdks) {
            if (rec.cdk === rawInput || rec.id === body.cdkId) {
              rec.masked = rec.masked || maskCdk(rec.cdk);
              rec.cdk = "";
              rec.remaining_uses = 0;
              rec.status = "inactive";
              rec.invalidated_at = nowIso;
              rec.updated_at = nowIso;
            }
          }
          const created = {
            id: makeCdkId(),
            cdk: newKey.cdk,
            remaining_uses: remainingUses,
            status: remainingUses > 0 ? "active" : "depleted",
            source: "pool",
            updated_at: nowIso
          };
          db.reseller_cdks.unshift(created);
          return { save: true, created: serializeCdkForAdmin(created), cdks: db.reseller_cdks.map(serializeCdkForAdmin) };
        });

        return res.json({ action: "replace", created: updated.created, cdks: updated.cdks });
      }

      if (action === "merge") {
        const dbRead = await loadDb();
        const selectedIds = Array.isArray(body.cdkIds) ? body.cdkIds.map(String) : [];
        const pastedKeys = Array.isArray(body.cdks)
          ? body.cdks.map((x) => String(x || "").trim()).filter(Boolean)
          : [];

        const rawSet = new Set(pastedKeys);
        for (const id of selectedIds) {
          const rec = dbRead.reseller_cdks.find((c) => c.id === id);
          if (rec?.cdk) rawSet.add(rec.cdk);
        }
        const mergeList = Array.from(rawSet);
        if (mergeList.length < 2 || mergeList.length > 100) {
          return res.status(400).json({ error: "Merge requires between 2 and 100 distinct CDKs." });
        }

        const apiRes = await callResellerApi("/cdk/merge", {
          method: "POST",
          cdk: mergeList[0],
          body: { cdks: mergeList },
          timeoutMs: 14000
        });
        if (!apiRes.ok) {
          return res.status(apiRes.status || 502).json({
            error: apiRes.data?.message || apiRes.data?.error || "Failed to merge CDKs."
          });
        }

        const returned = extractReturnedCdks(apiRes.data);
        if (returned.length === 0) {
          return res.status(502).json({ error: "Reseller API did not return a merged CDK." });
        }

        const mergedKey = returned[0];
        let remainingUses = mergedKey.remaining_uses;
        if (remainingUses === null) {
          const bal = await callResellerApi("/balance", { method: "GET", cdk: mergedKey.cdk, timeoutMs: 8000 });
          const sumOld = dbRead.reseller_cdks
            .filter((c) => rawSet.has(c.cdk))
            .reduce((s, c) => s + Number(c.remaining_uses || 0), 0);
          remainingUses = bal.ok ? extractRemainingUses(bal.data, sumOld || 1) : sumOld || 1;
        }

        const nowIso = new Date().toISOString();
        const updated = await mutateDb((db) => {
          // Mark all invalidated input CDKs as inactive (and wipe their raw secret strings)
          for (const rec of db.reseller_cdks) {
            if (rawSet.has(rec.cdk) || selectedIds.includes(rec.id)) {
              rec.masked = rec.masked || maskCdk(rec.cdk);
              rec.cdk = "";
              rec.remaining_uses = 0;
              rec.status = "inactive";
              rec.invalidated_at = nowIso;
              rec.updated_at = nowIso;
            }
          }
          const created = {
            id: makeCdkId(),
            cdk: mergedKey.cdk,
            remaining_uses: remainingUses,
            status: remainingUses > 0 ? "active" : "depleted",
            source: "pool",
            updated_at: nowIso
          };
          db.reseller_cdks.unshift(created);
          return { save: true, created: serializeCdkForAdmin(created), cdks: db.reseller_cdks.map(serializeCdkForAdmin) };
        });

        return res.json({ action: "merge", mergedCount: mergeList.length, created: updated.created, cdks: updated.cdks });
      }

      if (action === "split") {
        const dbRead = await loadDb();
        const target = resolveCdkById(dbRead, String(body.cdkId || ""));
        const rawInput = String(body.cdk || target?.cdk || "").trim();
        if (!rawInput) {
          return res.status(400).json({ error: "Select a CDK to split." });
        }

        const splitBody = { cdk: rawInput };
        if (Array.isArray(body.parts) && body.parts.length > 0) {
          const cleanParts = body.parts.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0);
          if (cleanParts.length < 2) {
            return res.status(400).json({ error: "Provide at least 2 positive part sizes to split." });
          }
          splitBody.parts = cleanParts;
        } else if (body.quantity !== undefined && body.quantity !== null && body.quantity !== "") {
          const qty = Math.floor(Number(body.quantity));
          if (!Number.isFinite(qty) || qty < 2) {
            return res.status(400).json({ error: "Split quantity must be at least 2." });
          }
          splitBody.quantity = qty;
        } else {
          return res.status(400).json({ error: "Provide either quantity or parts to split a CDK." });
        }

        const apiRes = await callResellerApi("/cdk/split", {
          method: "POST",
          cdk: rawInput,
          body: splitBody,
          timeoutMs: 14000
        });
        if (!apiRes.ok) {
          return res.status(apiRes.status || 502).json({
            error: apiRes.data?.message || apiRes.data?.error || "Failed to split CDK."
          });
        }

        const returned = extractReturnedCdks(apiRes.data);
        if (returned.length === 0) {
          return res.status(502).json({ error: "Reseller API did not return split CDKs." });
        }

        const nowIso = new Date().toISOString();
        const hydrated = [];
        for (let i = 0; i < returned.length; i++) {
          const entry = returned[i];
          let uses = entry.remaining_uses;
          if (uses === null) {
            const bal = await callResellerApi("/balance", { method: "GET", cdk: entry.cdk, timeoutMs: 6000 });
            const fallbackPart = splitBody.parts?.[i] ?? 1;
            uses = bal.ok ? extractRemainingUses(bal.data, fallbackPart) : fallbackPart;
          }
          hydrated.push({
            id: makeCdkId(),
            cdk: entry.cdk,
            remaining_uses: uses,
            status: uses > 0 ? "active" : "depleted",
            source: "pool",
            updated_at: nowIso
          });
        }

        const updated = await mutateDb((db) => {
          // Mark invalidated parent CDK as inactive (and wipe its raw secret string)
          for (const rec of db.reseller_cdks) {
            if (rec.cdk === rawInput || rec.id === body.cdkId) {
              rec.masked = rec.masked || maskCdk(rec.cdk);
              rec.cdk = "";
              rec.remaining_uses = 0;
              rec.status = "inactive";
              rec.invalidated_at = nowIso;
              rec.updated_at = nowIso;
            }
          }
          db.reseller_cdks = [...hydrated, ...db.reseller_cdks];
          return {
            save: true,
            created: hydrated.map(serializeCdkForAdmin),
            cdks: db.reseller_cdks.map(serializeCdkForAdmin)
          };
        });

        return res.json({ action: "split", created: updated.created, cdks: updated.cdks });
      }

      return res.status(400).json({ error: "Unsupported action. Use add, replace, merge, split, or remove." });
    })
  );
}
