import { claimRedisDedupKey } from "./db.js";

const DEFAULT_TIMEOUT_MS = 8000;
const DEDUP_TTL_SEC = 86_400; // 24 hours
export const SUPPORT_USERNAME =
  String(process.env.SUPPORT_TELEGRAM_USERNAME || process.env.SUPPORT_USERNAME || "Fourth233")
    .trim()
    .replace(/^@/, "") || "Fourth233";
export const SUPPORT_URL = `https://t.me/${SUPPORT_USERNAME}`;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function redactBotToken(text) {
  return String(text ?? "")
    .replace(/bot\d+:[A-Za-z0-9_-]+/gi, "bot[REDACTED]")
    .replace(/\b\d{7,12}:[A-Za-z0-9_-]{25,}\b/g, "[REDACTED]");
}

function getBotToken() {
  return String(process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || "").trim();
}

function getAdminChatId() {
  return String(process.env.ADMIN_TELEGRAM_CHAT_ID || process.env.ADMIN_CHAT_ID || "").trim();
}

function getPublicAppUrl() {
  const raw = String(
    process.env.PUBLIC_APP_URL ||
      process.env.MINI_APP_URL ||
      "https://birrdrop.vercel.app"
  )
    .trim()
    .replace(/\/+$/, "");
  return raw;
}

export function resolveHttpsButtonUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function buildInlineKeyboard(rows = []) {
  const keyboard = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const validBtns = [];
    for (const btn of row) {
      if (!btn?.text) continue;
      const safeUrl = resolveHttpsButtonUrl(btn.url);
      if (safeUrl) {
        validBtns.push({ text: String(btn.text), url: safeUrl });
      }
    }
    if (validBtns.length > 0) keyboard.push(validBtns);
  }
  return keyboard.length > 0 ? { inline_keyboard: keyboard } : null;
}

function formatEtb(amount) {
  const n = Number(amount || 0);
  if (!Number.isFinite(n)) return "0 ETB";
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ETB`;
}

function isValidTelegramChatId(chatId) {
  return /^-?\d{5,}$/.test(String(chatId || "").trim());
}

function sanitizeSafeReason(raw, fallback = "") {
  const s = String(raw || "")
    .replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, "[image]")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return fallback;
  // Strip noisy internal stack/API dumps
  if (/https?:\/\/|api\.|status\s*\d{3}|econn|etimedout|socket|stack/i.test(s)) {
    return fallback || "Manual review required";
  }
  return s.slice(0, 160);
}

function safeEntitySegment(id) {
  return String(id || "unknown").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);
}

/**
 * Low-level Bot API HTML message sender with:
 * - 8s AbortController timeout
 * - Per-event Upstash Redis deduplication (SET NX EX 86400)
 * - Graceful handling for no_telegram, 403 unreachable, 429 retry_after
 * - Strict token redaction in all error logs
 */
export async function sendBotMessage({
  chatId,
  html,
  buttons = [],
  dedupKey = null,
  dedupTtlSec = DEDUP_TTL_SEC,
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  if (globalThis.__BIRRDROP_SKIP_TG_NOTIFY__) {
    return { ok: true, status: "skipped_test" };
  }

  const cleanChatId = String(chatId || "").trim();
  if (!isValidTelegramChatId(cleanChatId)) {
    return { ok: false, status: "no_telegram" };
  }

  const token = getBotToken();
  if (!token) {
    return { ok: false, status: "not_configured" };
  }

  const cleanHtml = String(html || "").trim();
  if (!cleanHtml) {
    return { ok: false, status: "empty_message" };
  }

  if (dedupKey) {
    try {
      const claimed = await claimRedisDedupKey(dedupKey, dedupTtlSec);
      if (!claimed) {
        return { ok: true, status: "duplicate", dedupKey };
      }
    } catch {
      // If Redis dedup is transiently unavailable, proceed rather than dropping the notification
    }
  }

  const body = {
    chat_id: cleanChatId,
    text: cleanHtml,
    parse_mode: "HTML",
    disable_web_page_preview: true
  };
  const replyMarkup = buildInlineKeyboard(buttons);
  if (replyMarkup) {
    body.reply_markup = replyMarkup;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1500, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (res.ok) {
      return { ok: true, status: "sent", httpStatus: res.status };
    }

    let errJson = null;
    try {
      errJson = await res.json();
    } catch {
      // ignore non-JSON body
    }

    if (res.status === 403) {
      return { ok: false, status: "unreachable", httpStatus: 403 };
    }

    if (res.status === 429) {
      const retryAfter = Number(errJson?.parameters?.retry_after || 0) || null;
      console.warn(
        `[telegramNotify] Rate limited (429)${retryAfter ? ` retry_after=${retryAfter}s` : ""}`
      );
      return { ok: false, status: "rate_limited", httpStatus: 429, retryAfter };
    }

    const safeDesc = redactBotToken(errJson?.description || `HTTP ${res.status}`);
    console.warn(`[telegramNotify] Send failed (${res.status}): ${safeDesc}`);
    return { ok: false, status: "error", httpStatus: res.status };
  } catch (err) {
    const safeMsg = redactBotToken(err?.name === "AbortError" ? "timeout" : err?.message || "network_error");
    console.warn(`[telegramNotify] Request failed: ${safeMsg}`);
    return { ok: false, status: "error" };
  } finally {
    clearTimeout(timer);
  }
}

function buyerWalletButtons() {
  const base = getPublicAppUrl();
  return [
    [
      { text: "View Wallet", url: `${base}/?tab=wallet` },
      { text: "Contact Support", url: SUPPORT_URL }
    ]
  ];
}

function buyerOrdersButtons() {
  const base = getPublicAppUrl();
  return [
    [
      { text: "View Orders", url: `${base}/?tab=orders` },
      { text: "Contact Support", url: SUPPORT_URL }
    ]
  ];
}

function adminButtons() {
  const base = getPublicAppUrl();
  return [[{ text: "Open Admin", url: `${base}/#/admin` }]];
}

function formatBuyerAdminLabel(record) {
  const name = String(record?.buyerName || "").trim();
  const uname = String(record?.buyerUsername || "").trim().replace(/^@/, "");
  const tgId = String(record?.telegramId || "").trim();
  const parts = [];
  if (name) parts.push(escapeHtml(name));
  if (uname) parts.push(`@${escapeHtml(uname)}`);
  if (tgId) parts.push(`<code>${escapeHtml(tgId)}</code>`);
  return parts.join(" · ") || "Unknown buyer";
}

// ============================================================================
// Deposit Notifications
// ============================================================================

export async function notifyDepositSubmitted({ deposit, autoApproved = false, walletBalance = null } = {}) {
  if (!deposit?.id) return { ok: false, status: "missing_deposit" };

  const idKey = safeEntitySegment(deposit.id);
  const amount = formatEtb(deposit.settledAmount || deposit.amount);
  const method = escapeHtml(deposit.method || "Telebirr");
  const ref = escapeHtml(deposit.verifiedReference || deposit.referenceId || deposit.id);
  const adminChatId = getAdminChatId();

  const isInstantApproved =
    Boolean(autoApproved) ||
    deposit.status === "approved" ||
    deposit.status === "completed";

  if (isInstantApproved) {
    const buyerLines = [
      `<b>Deposit Approved</b>`,
      ``,
      `Amount: <code>${escapeHtml(amount)}</code>`,
      `Method: ${method}`,
      `Reference: <code>${ref}</code>`
    ];
    if (walletBalance !== null && Number.isFinite(Number(walletBalance))) {
      buyerLines.push(`New Balance: <code>${escapeHtml(formatEtb(walletBalance))}</code>`);
    }
    buyerLines.push(``, `Your deposit has been verified and credited to your BirrDrop wallet.`);

    const tasks = [
      sendBotMessage({
        chatId: deposit.telegramId,
        html: buyerLines.join("\n"),
        buttons: buyerWalletButtons(),
        dedupKey: `birrdrop:tgnotify:deposit_approved:${idKey}`
      })
    ];

    if (adminChatId) {
      const adminHtml = [
        `<b>Deposit Auto-Approved</b>`,
        ``,
        `Buyer: ${formatBuyerAdminLabel(deposit)}`,
        `Amount: <code>${escapeHtml(amount)}</code>`,
        `Method: ${method}`,
        `Reference: <code>${ref}</code>`
      ].join("\n");
      tasks.push(
        sendBotMessage({
          chatId: adminChatId,
          html: adminHtml,
          buttons: adminButtons(),
          dedupKey: `birrdrop:tgnotify:deposit_approved_admin:${idKey}`
        })
      );
    }

    const [buyerRes, adminRes] = await Promise.all(tasks);
    return { buyer: buyerRes, admin: adminRes || null };
  }

  // Manual verification required (pending / pending_review / processing / manual_review)
  const buyerHtml = [
    `<b>Deposit Processing</b>`,
    ``,
    `Amount: <code>${escapeHtml(amount)}</code>`,
    `Method: ${method}`,
    `Reference: <code>${ref}</code>`,
    `Status: Processing (manual verification)`,
    ``,
    `Your deposit has been received and is awaiting manual verification. Your ETB wallet balance will update as soon as it is approved.`
  ].join("\n");

  const tasks = [
    sendBotMessage({
      chatId: deposit.telegramId,
      html: buyerHtml,
      buttons: buyerWalletButtons(),
      dedupKey: `birrdrop:tgnotify:deposit_processing:${idKey}`
    })
  ];

  if (adminChatId) {
    const hasReceipt = Boolean(deposit.receiptProof || deposit.receiptImageSha256);
    const safeReason = sanitizeSafeReason(
      deposit.manualReviewReason || (hasReceipt ? "Receipt screenshot uploaded" : "Awaiting manual verification")
    );
    const adminLines = [
      `<b>Manual Deposit Verification Needed</b>`,
      ``,
      `Buyer: ${formatBuyerAdminLabel(deposit)}`,
      `Amount: <code>${escapeHtml(amount)}</code>`,
      `Method: ${method}`,
      `Reference: <code>${ref}</code>`,
      `Receipt attached: ${hasReceipt ? "Yes" : "No"}`
    ];
    if (safeReason) {
      adminLines.push(`Note: ${escapeHtml(safeReason)}`);
    }
    tasks.push(
      sendBotMessage({
        chatId: adminChatId,
        html: adminLines.join("\n"),
        buttons: adminButtons(),
        dedupKey: `birrdrop:tgnotify:deposit_processing_admin:${idKey}`
      })
    );
  }

  const [buyerRes, adminRes] = await Promise.all(tasks);
  return { buyer: buyerRes, admin: adminRes || null };
}

export async function notifyDepositApproved({ deposit, walletBalance = null } = {}) {
  if (!deposit?.id) return { ok: false, status: "missing_deposit" };
  const idKey = safeEntitySegment(deposit.id);
  const amount = formatEtb(deposit.settledAmount || deposit.amount);
  const method = escapeHtml(deposit.method || "Telebirr");
  const ref = escapeHtml(deposit.verifiedReference || deposit.referenceId || deposit.id);

  const lines = [
    `<b>Deposit Approved</b>`,
    ``,
    `Amount: <code>${escapeHtml(amount)}</code>`,
    `Method: ${method}`,
    `Reference: <code>${ref}</code>`
  ];
  if (walletBalance !== null && Number.isFinite(Number(walletBalance))) {
    lines.push(`New Balance: <code>${escapeHtml(formatEtb(walletBalance))}</code>`);
  }
  lines.push(``, `Your BirrDrop wallet has been credited.`);

  return sendBotMessage({
    chatId: deposit.telegramId,
    html: lines.join("\n"),
    buttons: buyerWalletButtons(),
    dedupKey: `birrdrop:tgnotify:deposit_approved:${idKey}`
  });
}

export async function notifyDepositRejected({ deposit, reason = "" } = {}) {
  if (!deposit?.id) return { ok: false, status: "missing_deposit" };
  const idKey = safeEntitySegment(deposit.id);
  const amount = formatEtb(deposit.amount);
  const method = escapeHtml(deposit.method || "Telebirr");
  const ref = escapeHtml(deposit.referenceId || deposit.id);
  const safeReason = sanitizeSafeReason(reason || deposit.rejectionReason);

  const lines = [
    `<b>Deposit Rejected</b>`,
    ``,
    `Amount: <code>${escapeHtml(amount)}</code>`,
    `Method: ${method}`,
    `Reference: <code>${ref}</code>`,
    `Status: Rejected`
  ];
  if (safeReason) {
    lines.push(`Reason: ${escapeHtml(safeReason)}`);
  }
  lines.push(``, `If you believe this was a mistake, contact support with your receipt.`);

  return sendBotMessage({
    chatId: deposit.telegramId,
    html: lines.join("\n"),
    buttons: buyerWalletButtons(),
    dedupKey: `birrdrop:tgnotify:deposit_rejected:${idKey}`
  });
}

// ============================================================================
// Order Notifications
// ============================================================================

function buildOrderTargetLine(order) {
  const target = String(order?.targetAccount || order?.userId || "").trim();
  const nick = String(order?.verifiedNickname || "").trim();
  if (!target && !nick) return "";
  if (target && nick) {
    return `Account: <code>${escapeHtml(target)}</code> (${escapeHtml(nick)})`;
  }
  return `Account: <code>${escapeHtml(target || nick)}</code>`;
}

export async function notifyOrderPlaced({ order } = {}) {
  if (!order?.id) return { ok: false, status: "missing_order" };

  // If instant delivery already succeeded on checkout, send Order Completed instead of Order Placed
  if (order.status === "Delivered" || order.status === "Completed") {
    return notifyOrderCompleted({ order });
  }
  // If auto-buy already failed & refunded on checkout, let the refund message handle it
  if (order.status === "Refunded") {
    return { ok: true, status: "skipped_refunded" };
  }

  const idKey = safeEntitySegment(order.id);
  const item = escapeHtml([order.productName, order.packageLabel].filter(Boolean).join(" — ") || "Digital Item");
  const amount = formatEtb(order.priceEtb);
  const targetLine = buildOrderTargetLine(order);
  const adminChatId = getAdminChatId();

  const buyerLines = [
    `<b>Order Placed</b>`,
    ``,
    `Item: ${item}`,
    `Total: <code>${escapeHtml(amount)}</code>`,
    `Order ID: <code>${escapeHtml(order.id)}</code>`
  ];
  if (targetLine) buyerLines.push(targetLine);
  buyerLines.push(`Status: Processing`, ``, `We are processing your order and will notify you as soon as it is delivered.`);

  const tasks = [
    sendBotMessage({
      chatId: order.telegramId,
      html: buyerLines.join("\n"),
      buttons: buyerOrdersButtons(),
      dedupKey: `birrdrop:tgnotify:order_placed:${idKey}`
    })
  ];

  // Admin alert (strictly no redemption codes or credentials)
  if (adminChatId) {
    const adminLines = [
      `<b>New Order Placed</b>`,
      ``,
      `Buyer: ${formatBuyerAdminLabel(order)}`,
      `Item: ${item}`,
      `Total: <code>${escapeHtml(amount)}</code>`,
      `Order ID: <code>${escapeHtml(order.id)}</code>`,
      `Status: ${escapeHtml(order.status || "Processing")}`
    ];
    if (targetLine) adminLines.push(targetLine);
    tasks.push(
      sendBotMessage({
        chatId: adminChatId,
        html: adminLines.join("\n"),
        buttons: adminButtons(),
        dedupKey: `birrdrop:tgnotify:order_placed_admin:${idKey}`
      })
    );
  }

  const [buyerRes, adminRes] = await Promise.all(tasks);
  return { buyer: buyerRes, admin: adminRes || null };
}

export async function notifyOrderCompleted({ order } = {}) {
  if (!order?.id) return { ok: false, status: "missing_order" };
  const idKey = safeEntitySegment(order.id);
  const item = escapeHtml([order.productName, order.packageLabel].filter(Boolean).join(" — ") || "Digital Item");
  const targetLine = buildOrderTargetLine(order);
  // Redemption codes/credentials go STRICTLY to the buyer's private DM (never admin)
  const code = String(order.deliveredCode || order.voucherCode || order.sdkCode || "").trim();
  const safeNote = sanitizeSafeReason(order.note);

  const lines = [
    `<b>Order Completed</b>`,
    ``,
    `Item: ${item}`,
    `Order ID: <code>${escapeHtml(order.id)}</code>`
  ];
  if (targetLine) lines.push(targetLine);
  if (code) {
    lines.push(``, `Code / PIN:`, `<code>${escapeHtml(code)}</code>`);
  }
  if (safeNote) {
    lines.push(`Note: ${escapeHtml(safeNote)}`);
  }
  lines.push(`Status: Delivered`);

  return sendBotMessage({
    chatId: order.telegramId,
    html: lines.join("\n"),
    buttons: buyerOrdersButtons(),
    dedupKey: `birrdrop:tgnotify:order_completed:${idKey}`
  });
}

export async function notifyOrderRefunded({ order, walletBalance = null, reason = "" } = {}) {
  if (!order?.id) return { ok: false, status: "missing_order" };
  const idKey = safeEntitySegment(order.id);
  const item = escapeHtml([order.productName, order.packageLabel].filter(Boolean).join(" — ") || "Digital Item");
  const amount = formatEtb(order.priceEtb);
  const safeReason = sanitizeSafeReason(reason || order.refundReason || order.note);

  const lines = [
    `<b>Order Refunded</b>`,
    ``,
    `Item: ${item}`,
    `Refunded: <code>${escapeHtml(amount)}</code>`,
    `Order ID: <code>${escapeHtml(order.id)}</code>`
  ];
  if (walletBalance !== null && Number.isFinite(Number(walletBalance))) {
    lines.push(`New Balance: <code>${escapeHtml(formatEtb(walletBalance))}</code>`);
  }
  if (safeReason) {
    lines.push(`Reason: ${escapeHtml(safeReason)}`);
  }
  lines.push(``, `The full ETB amount has been returned to your BirrDrop wallet.`);

  return sendBotMessage({
    chatId: order.telegramId,
    html: lines.join("\n"),
    buttons: buyerWalletButtons(),
    dedupKey: `birrdrop:tgnotify:order_refunded:${idKey}`
  });
}

function getChannelId() {
  return String(process.env.TELEGRAM_CHANNEL_ID || "").trim();
}

function buildProductMiniAppDeepLink(productId) {
  const botUsername =
    String(process.env.TELEGRAM_BOT_USERNAME || "BirrDropBot")
      .trim()
      .replace(/^@/, "") || "BirrDropBot";
  const shortName =
    String(process.env.TELEGRAM_MINI_APP_SHORT_NAME || "app")
      .trim()
      .replace(/^\/+|\/+$/g, "") || "app";
  const safeId = String(productId || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .slice(0, 55);
  return `https://t.me/${botUsername}/${shortName}?startapp=product_${safeId}`;
}

function resolveProductDisplayPriceEtb(product) {
  const pkgs = Array.isArray(product?.packages) ? product.packages : [];
  const activePrices = pkgs
    .filter((p) => p && p.active !== false && Number(p.priceEtb) > 0)
    .map((p) => Number(p.priceEtb));
  const fallbackPrices = pkgs
    .filter((p) => p && Number(p.priceEtb) > 0)
    .map((p) => Number(p.priceEtb));
  if (activePrices.length > 0) return Math.min(...activePrices);
  if (fallbackPrices.length > 0) return Math.min(...fallbackPrices);
  const top = Number(product?.priceEtb || 0);
  return Number.isFinite(top) && top > 0 ? top : 0;
}

/**
 * Post a product arrival announcement to the configured Telegram Channel (TELEGRAM_CHANNEL_ID).
 * Uses sendPhoto when the product has an image (https:// URL or data:image/*), falling back to
 * sendMessage when no image is present or if Telegram rejects the photo URL.
 */
export async function announceProductToTelegramChannel(product, { timeoutMs = 10_000 } = {}) {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      status: 503,
      error: "TELEGRAM_BOT_TOKEN is not configured on the server."
    };
  }

  const channelId = getChannelId();
  if (!channelId) {
    return {
      ok: false,
      status: 503,
      error: "TELEGRAM_CHANNEL_ID is not configured on the server."
    };
  }

  if (!product || !product.id) {
    return { ok: false, status: 400, error: "Invalid product." };
  }

  const productName = String(product.name || product.id).trim();
  const minPrice = resolveProductDisplayPriceEtb(product);
  const priceText = minPrice > 0 ? minPrice.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "0";
  const deepLink = buildProductMiniAppDeepLink(product.id);

  const text = [
    `⚡ New arrival! 📩`,
    ``,
    productName,
    `💵 Price: ${priceText} ETB`,
    ``,
    `Now available on BirrDrop.`
  ].join("\n");

  const replyMarkup = {
    inline_keyboard: [[{ text: "🛒 Buy now", url: deepLink }]]
  };

  const rawImage = String(product.imageUrl || product.bannerImage || "").trim();
  const httpsPhotoUrl = resolveHttpsButtonUrl(rawImage);
  const dataImageMatch = !httpsPhotoUrl
    ? rawImage.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i)
    : null;

  const callTgJson = async (method, payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const json = await res.json().catch(() => ({}));
      return { httpStatus: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  };

  const callTgMultipartPhoto = async (mime, base64Data) => {
    const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : mime.includes("gif") ? "gif" : "jpg";
    const buf = Buffer.from(base64Data, "base64");
    const form = new FormData();
    form.append("chat_id", channelId);
    form.append("caption", text);
    form.append("reply_markup", JSON.stringify(replyMarkup));
    form.append("photo", new Blob([buf], { type: mime }), `product.${ext}`);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        body: form,
        signal: controller.signal
      });
      const json = await res.json().catch(() => ({}));
      return { httpStatus: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    if (httpsPhotoUrl) {
      const photoRes = await callTgJson("sendPhoto", {
        chat_id: channelId,
        photo: httpsPhotoUrl,
        caption: text,
        reply_markup: replyMarkup
      });
      if (photoRes.json?.ok) {
        return {
          ok: true,
          status: 200,
          method: "sendPhoto",
          channelId,
          messageId: photoRes.json?.result?.message_id ?? null,
          deepLink
        };
      }
      // Fall back to sendMessage if Telegram couldn't fetch/decode the remote photo URL
    } else if (dataImageMatch) {
      const photoRes = await callTgMultipartPhoto(dataImageMatch[1], dataImageMatch[2]);
      if (photoRes.json?.ok) {
        return {
          ok: true,
          status: 200,
          method: "sendPhoto",
          channelId,
          messageId: photoRes.json?.result?.message_id ?? null,
          deepLink
        };
      }
    }

    const msgRes = await callTgJson("sendMessage", {
      chat_id: channelId,
      text,
      disable_web_page_preview: true,
      reply_markup: replyMarkup
    });
    if (!msgRes.json?.ok) {
      const desc = redactBotToken(msgRes.json?.description || `Telegram API error (HTTP ${msgRes.httpStatus})`);
      return { ok: false, status: 502, error: desc };
    }
    return {
      ok: true,
      status: 200,
      method: "sendMessage",
      channelId,
      messageId: msgRes.json?.result?.message_id ?? null,
      deepLink
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: redactBotToken(err?.name === "AbortError" ? "Telegram API request timed out." : err?.message || "Telegram API error")
    };
  }
}
