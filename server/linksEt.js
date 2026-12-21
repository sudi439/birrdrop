/**
 * Server-side Ethiopian bank & mobile money receipt verification via links.et
 * Spec: https://links.et/agents.md
 *       https://links.et/docs/providers/cbe.md
 *       https://links.et/docs/verify-image.md
 *
 * SECURITY & PRIVACY:
 * - Always reads LINKS_ET_API_KEY strictly from process.env on the server.
 * - Never expose LINKS_ET_API_KEY to any client/frontend bundle.
 * - Never log or include raw receipt URLs in error messages (links.et Rule #4).
 */

import crypto from "crypto";

const LINKS_ET_BASE_URL = (process.env.LINKS_ET_BASE_URL || "https://links.et")
  .trim()
  .replace(/\/+$/, "");
const VERIFY_WAIT_MS = Math.min(30000, Math.max(1000, Number(process.env.LINKS_ET_WAIT_MS || 25000)));
const FETCH_TIMEOUT_MS = Math.max(VERIFY_WAIT_MS + 8000, Number(process.env.LINKS_ET_TIMEOUT_MS || 35000));
const MAX_VERIFY_IMAGE_BASE64_BYTES = 5 * 1024 * 1024; // links.et limit: 5 MB of base64 per image

export const BIRRDROP_PAYMENT_ACCOUNTS = {
  Telebirr: {
    label: "Telebirr",
    accountName: (process.env.BIRRDROP_TELEBIRR_NAME || "BirrDrop Digital ET").trim(),
    accountNumber: (process.env.BIRRDROP_TELEBIRR_ACCOUNT || "0911 24 88 90").trim(),
    accountNumberClean: (process.env.BIRRDROP_TELEBIRR_ACCOUNT || "0911248890").replace(/\D+/g, "")
  },
  CBE: {
    label: "Commercial Bank of Ethiopia",
    accountName: (process.env.BIRRDROP_CBE_NAME || "BirrDrop Digital Trading").trim(),
    accountNumber: (process.env.BIRRDROP_CBE_ACCOUNT || "1000482910457").trim(),
    accountNumberClean: (process.env.BIRRDROP_CBE_ACCOUNT || "1000482910457").replace(/\D+/g, "")
  }
};

export function isLinksEtConfigured() {
  return Boolean((process.env.LINKS_ET_API_KEY || "").trim());
}

export function normalizeReference(ref) {
  return String(ref || "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
}

const SYNTHETIC_REF_RE = /^(?:RECEIPT|SCREENSHOT)-[A-Z0-9-]+$/i;

export function isSyntheticReference(ref) {
  return SYNTHETIC_REF_RE.test(String(ref || "").trim());
}

/**
 * Offline canonical reference extraction so URL vs. bare receipt ID duplicates
 * are always caught even when links.et is unreachable or timed out.
 */
export function extractCanonicalReferenceOffline(rawRef) {
  const raw = String(rawRef || "").trim();
  if (!raw || isSyntheticReference(raw)) return "";

  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  const candidateUrl =
    urlMatch?.[0] ||
    (/^(www\.)?(transactioninfo\.ethiotelecom\.et|apps\.cbe\.com\.et|mbreciept\.cbe\.com\.et|mb\.cbe\.com\.et|links\.et)\//i.test(
      raw
    )
      ? `https://${raw.replace(/^www\./i, "")}`
      : null);

  if (candidateUrl) {
    try {
      const parsed = new URL(candidateUrl);
      const host = parsed.hostname.toLowerCase();
      const pathSegments = parsed.pathname.split("/").filter(Boolean);

      // Telebirr: https://transactioninfo.ethiotelecom.et/receipt/DBR89FLAJE
      if (host.includes("ethiotelecom.et")) {
        const last = pathSegments[pathSegments.length - 1];
        if (last) return normalizeReference(last);
      }

      // CBE: https://apps.cbe.com.et:100/?id=FT25123ABCDE12345678
      const idParam = parsed.searchParams.get("id") || parsed.searchParams.get("ref") || parsed.searchParams.get("reference");
      if (idParam && idParam.trim()) {
        return normalizeReference(idParam);
      }

      // CBE mobile / short link / links.et: https://mbreciept.cbe.com.et/v2-abc123
      if (pathSegments.length > 0) {
        return normalizeReference(pathSegments[pathSegments.length - 1]);
      }
    } catch {
      // Fall through to non-URL normalization
    }
  }

  // CBE dashed or space-separated FT + 8 digits: FT00000ABCDE-12345678 -> FT00000ABCDE
  const ftPair = raw.match(/^(FT[A-Z0-9]{6,})[\s,:/&-]+\d{8}$/i);
  if (ftPair) {
    return normalizeReference(ftPair[1]);
  }

  return normalizeReference(raw);
}

/**
 * Return all non-synthetic normalized lookup tokens for a raw reference/URL so
 * e.g. `https://apps.cbe.com.et:100/?id=FT25123ABCDE12345678`, `FT25123ABCDE12345678`,
 * and `FT25123ABCDE` all intersect deterministically.
 */
export function extractReferenceTokens(rawRef) {
  const raw = String(rawRef || "").trim();
  if (!raw || isSyntheticReference(raw)) return [];

  const tokens = new Set();
  const canonical = extractCanonicalReferenceOffline(raw);
  if (canonical && !isSyntheticReference(canonical)) {
    tokens.add(canonical);
    // For CBE combined FT + 8-digit account suffix, also emit the base FT token
    const ftBase = canonical.match(/^(FT[A-Z0-9]{8,})\d{8}$/);
    if (ftBase) {
      tokens.add(ftBase[1]);
    }
  }

  const normalizedRaw = normalizeReference(raw);
  if (normalizedRaw && !isSyntheticReference(normalizedRaw) && !/^HTTPS?:\/\//i.test(normalizedRaw)) {
    tokens.add(normalizedRaw);
    const ftBaseRaw = normalizedRaw.match(/^(FT[A-Z0-9]{8,})\d{8}$/);
    if (ftBaseRaw) {
      tokens.add(ftBaseRaw[1]);
    }
  }

  return [...tokens];
}

function digitsOnly(val) {
  return String(val || "").replace(/\D+/g, "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Strip any http(s) receipt URLs before returning a message to the client (Rule #4).
 */
function scrubUrlsFromMessage(msg) {
  return String(msg || "")
    .replace(/https?:\/\/\S+/gi, "[receipt-link]")
    .trim();
}

/**
 * Resolve active Telebirr or CBE receiving account from live DB settings.
 */
export function resolveExpectedAccount(method, paymentAccounts = null) {
  const fallback = BIRRDROP_PAYMENT_ACCOUNTS[method];
  if (!paymentAccounts || typeof paymentAccounts !== "object") {
    return fallback;
  }
  if (method === "Telebirr" && paymentAccounts.telebirr) {
    const accountName = String(paymentAccounts.telebirr.accountName || fallback.accountName).trim();
    const accountNumber = String(paymentAccounts.telebirr.phoneNumber || fallback.accountNumber).trim();
    return {
      label: "Telebirr",
      accountName,
      accountNumber,
      accountNumberClean: digitsOnly(accountNumber)
    };
  }
  if (method === "CBE" && paymentAccounts.cbe) {
    const accountName = String(paymentAccounts.cbe.accountName || fallback.accountName).trim();
    const accountNumber = String(paymentAccounts.cbe.accountNumber || fallback.accountNumber).trim();
    return {
      label: "Commercial Bank of Ethiopia",
      accountName,
      accountNumber,
      accountNumberClean: digitsOnly(accountNumber)
    };
  }
  return fallback;
}

/**
 * Build the POST /api/verify payload for Telebirr or CBE per links.et/agents.md & cbe.md.
 *
 * - Telebirr: `{ url, expect, waitMs }` or `{ reference, expect, waitMs }`
 * - CBE:      `{ url, expect, waitMs }` supporting:
 *             - full receipt URLs (apps.cbe.com.et:100, mbreciept.cbe.com.et, mb.cbe.com.et, links.et)
 *             - v2-... Receipt ID -> https://mbreciept.cbe.com.et/<v2-id>
 *             - FT reference + 8 digits -> https://apps.cbe.com.et:100/?id=<FT><8digits>
 *             - Bare FT reference -> appends last 8 digits of BirrDrop's live CBE receiver account
 *               (per cbe.md: either payer's or receiver's last 8 digits resolves the receipt)
 */
export function buildLinksEtPayload({
  method,
  referenceId,
  cbeAccountSuffix = "",
  amount,
  paymentAccounts = null
}) {
  const raw = String(referenceId || "").trim();
  const suffixDigits = digitsOnly(cbeAccountSuffix).slice(-8);
  const account = resolveExpectedAccount(method, paymentAccounts);

  const expect = {
    ...(account?.accountNumberClean
      ? { receiverAccount: account.accountNumberClean }
      : account?.accountName
      ? { receiverName: account.accountName }
      : {}),
    ...(Number.isFinite(Number(amount)) && Number(amount) > 0 ? { amount: Number(amount) } : {})
  };

  if (!raw) return null;

  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);

  if (method === "Telebirr") {
    if (urlMatch) {
      return { url: urlMatch[0], expect, waitMs: VERIFY_WAIT_MS };
    }
    if (/^(www\.)?(transactioninfo\.ethiotelecom\.et|links\.et)\//i.test(raw)) {
      return { url: `https://${raw.replace(/^www\./i, "")}`, expect, waitMs: VERIFY_WAIT_MS };
    }
    return { reference: raw, expect, waitMs: VERIFY_WAIT_MS };
  }

  // CBE
  if (urlMatch) {
    return { url: urlMatch[0], expect, waitMs: VERIFY_WAIT_MS };
  }
  if (/^(www\.)?(apps\.cbe\.com\.et|mbreciept\.cbe\.com\.et|mb\.cbe\.com\.et|links\.et)\//i.test(raw)) {
    return { url: `https://${raw.replace(/^www\./i, "")}`, expect, waitMs: VERIFY_WAIT_MS };
  }
  if (/^v2-[a-zA-Z0-9_-]+$/i.test(raw)) {
    return { url: `https://mbreciept.cbe.com.et/${raw}`, expect, waitMs: VERIFY_WAIT_MS };
  }

  // CBE dashed short-link token e.g. FT00000ABCDE-12345678 or space-separated FT + 8 digits
  const ftParts = raw.split(/[\s,:/&-]+/).filter(Boolean);
  if (ftParts.length >= 2 && /^FT[A-Z0-9]{6,}$/i.test(ftParts[0]) && /^\d{8}$/.test(ftParts[1])) {
    return {
      url: `https://apps.cbe.com.et:100/?id=${ftParts[0].toUpperCase()}${ftParts[1]}`,
      expect,
      waitMs: VERIFY_WAIT_MS
    };
  }

  // Combined FT + 8 digits (e.g. FT00000ABCDE12345678)
  if (/^FT[A-Z0-9]{8,}\d{8}$/i.test(raw)) {
    return {
      url: `https://apps.cbe.com.et:100/?id=${raw.toUpperCase()}`,
      expect,
      waitMs: VERIFY_WAIT_MS
    };
  }

  // Bare FT reference + explicit suffix OR BirrDrop's live CBE receiver last 8 digits
  if (/^FT[A-Z0-9]{6,}$/i.test(raw)) {
    const resolvedSuffix =
      suffixDigits.length === 8
        ? suffixDigits
        : account?.accountNumberClean?.length >= 8
        ? account.accountNumberClean.slice(-8)
        : "";
    if (resolvedSuffix.length === 8) {
      return {
        url: `https://apps.cbe.com.et:100/?id=${raw.toUpperCase()}${resolvedSuffix}`,
        expect,
        waitMs: VERIFY_WAIT_MS
      };
    }
  }

  // Plain mixed-case CBE short-link token (16+ alphanumeric with at least one lowercase)
  if (/^[A-Za-z0-9]{16,}$/.test(raw) && /[a-z]/.test(raw)) {
    return { url: `https://mbreciept.cbe.com.et/${raw}`, expect, waitMs: VERIFY_WAIT_MS };
  }

  return { url: raw, expect, waitMs: VERIFY_WAIT_MS };
}

/**
 * Parse numeric ETB amount strictly per receipt.source (Rules #1 & #6).
 */
function parseNumberLoose(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const cleaned = val.replace(/ETB|Birr|,|\s+/gi, "");
    const num = Number(cleaned);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

function parseReceiptAmountBySource(receipt, amountCheck = null) {
  // Prefer links.et's authoritative amountCheck.paid (net amount received without fee/VAT)
  if (amountCheck && typeof amountCheck.paid === "number" && Number.isFinite(amountCheck.paid)) {
    return amountCheck.paid;
  }
  if (!receipt || typeof receipt !== "object") return null;

  const source = String(receipt.source || "").toLowerCase();
  if (source === "telebirr-html") {
    return (
      parseNumberLoose(receipt.settledAmount) ??
      parseNumberLoose(receipt.transferredAmount) ??
      parseNumberLoose(receipt.amount) ??
      parseNumberLoose(receipt.totalPaidAmount)
    );
  }
  if (source === "cbe-pdf" || source === "mb-json") {
    return (
      parseNumberLoose(receipt.transferredAmount) ??
      parseNumberLoose(receipt.creditAmount) ??
      parseNumberLoose(receipt.amount) ??
      parseNumberLoose(receipt.totalAmount)
    );
  }
  return (
    parseNumberLoose(receipt.transferredAmount) ??
    parseNumberLoose(receipt.settledAmount) ??
    parseNumberLoose(receipt.creditAmount) ??
    parseNumberLoose(receipt.amount) ??
    parseNumberLoose(receipt.totalAmount)
  );
}

function extractCanonicalReferenceBySource(receipt, fallbackRef = "") {
  if (!receipt || typeof receipt !== "object") return fallbackRef;
  const source = String(receipt.source || "").toLowerCase();
  const candidates =
    source === "telebirr-html"
      ? [receipt.receiptNo, receipt.invoiceNo, receipt.reference, receipt.transactionId]
      : source === "cbe-pdf" || source === "mb-json"
      ? [receipt.reference, receipt.vatReceiptNo, receipt.receiptNo, receipt.transactionId]
      : [receipt.receiptNo, receipt.reference, receipt.referenceNo, receipt.transactionId, receipt.ftNumber];

  for (const val of candidates) {
    const s = String(val || "").trim();
    if (s) return s;
  }
  return fallbackRef;
}

function extractReceiverInfo(receipt) {
  if (!receipt || typeof receipt !== "object") {
    return { receiverAccount: "", receiverName: "", rawReceiver: "" };
  }
  const receiverObj = typeof receipt.receiver === "object" && receipt.receiver ? receipt.receiver : null;
  const receiverAccount = String(
    receipt.receiverAccount ||
      receipt.creditedPartyAccountNo ||
      receipt.toAccount ||
      receiverObj?.account ||
      receiverObj?.accountNumber ||
      receiverObj?.phone ||
      ""
  ).trim();

  const receiverName = String(
    receipt.receiverName ||
      receipt.creditedPartyName ||
      receipt.toName ||
      receiverObj?.name ||
      (typeof receipt.receiver === "string" ? receipt.receiver : "")
  ).trim();

  const rawReceiver = [receiverAccount, receiverName].filter(Boolean).join(" ");
  return { receiverAccount, receiverName, rawReceiver };
}

function extractSenderInfo(receipt) {
  if (!receipt || typeof receipt !== "object") return "";
  const senderObj = typeof receipt.sender === "object" && receipt.sender ? receipt.sender : null;
  return String(
    receipt.payerName ||
      receipt.senderName ||
      receipt.fromName ||
      senderObj?.name ||
      (typeof receipt.sender === "string" ? receipt.sender : "") ||
      receipt.payerPhone ||
      receipt.payerAccount ||
      ""
  ).trim();
}

/**
 * Fallback server-side receiver match when links.et receiverCheck is absent or null.
 */
function fallbackReceiverMatch(method, receipt, expectedAccount) {
  const expectedDigits = digitsOnly(expectedAccount?.accountNumberClean);
  const { receiverAccount, receiverName, rawReceiver } = extractReceiverInfo(receipt);
  const actualDigits = digitsOnly(receiverAccount || rawReceiver);

  if (!expectedDigits) return null;

  const normPhone = (d) => (d.startsWith("251") && d.length === 12 ? `0${d.slice(3)}` : d);
  const expNorm = normPhone(expectedDigits);
  const expIntl = expNorm.startsWith("0") && expNorm.length === 10 ? `251${expNorm.slice(1)}` : expNorm;
  const actNorm = normPhone(actualDigits);

  if (actNorm && expNorm && actNorm === expNorm) return true;

  const maskedText = String(receiverAccount || rawReceiver || "");
  if (maskedText.includes("*")) {
    const tailMatch = maskedText.match(/(\d{2,8})\s*$/);
    const headMatch = maskedText.match(/(\d{2,4})\*+/);
    if (tailMatch && expNorm.endsWith(tailMatch[1])) {
      const hasHeadMatch =
        headMatch &&
        (expNorm.startsWith(headMatch[1]) ||
          expIntl.startsWith(headMatch[1]) ||
          expectedDigits.startsWith(headMatch[1]));
      if (tailMatch[1].length >= 4 && (!headMatch || hasHeadMatch)) return true;
      if (tailMatch[1].length >= 2 && hasHeadMatch) return true;
    }
    return false;
  }

  if (method === "CBE" && actNorm.length >= 8) {
    return expNorm.endsWith(actNorm.slice(-8));
  }

  if (actualDigits) return false;

  if (receiverName && expectedAccount.accountName) {
    const a = receiverName.toLowerCase().replace(/\s+/g, " ").trim();
    const b = expectedAccount.accountName.toLowerCase().replace(/\s+/g, " ").trim();
    return a === b || a.includes(b);
  }

  return null;
}

/**
 * Evaluate a verified bank receipt + receiverCheck + amountCheck into a 2-phase result:
 * - "phase1_passed":  Bank confirmed receipt AND receiver + amount match -> save as pending_review (do NOT auto-credit)
 * - "pending_review": Bank confirmed receipt, but receiver/amount cannot be deterministically checked -> manual review
 * - "failed":         Definitive mismatch (wrong receiver, wrong amount, or bank marked transfer failed)
 */
function evaluateConfirmedReceipt({
  method,
  expectedAmount,
  expectedAccount,
  fallbackRef,
  envelope,
  topReceiverCheck = null,
  topAmountCheck = null,
  via = "verify"
}) {
  const receipt = envelope.receipt;
  const receiverCheck = topReceiverCheck || envelope.receiverCheck || null;
  const amountCheck = topAmountCheck || envelope.amountCheck || null;
  const parsedAmount = parseReceiptAmountBySource(receipt, amountCheck);
  const canonicalRef = extractCanonicalReferenceBySource(receipt, fallbackRef);
  const receiverInfo = extractReceiverInfo(receipt);
  const senderInfo = extractSenderInfo(receipt);
  const source = String(receipt.source || "");
  const txStatus = String(receipt.transactionStatus || receipt.status || "").trim();
  const timestamp =
    receipt.timestamp || receipt.paymentDate || receipt.transactionDate || receipt.date || null;

  const audit = {
    via,
    source: source || null,
    providerKey: envelope.providerKey || method.toLowerCase(),
    httpStatus: envelope.httpStatus ?? 200,
    fetchedAt: envelope.fetchedAt || new Date().toISOString(),
    cached: Boolean(envelope.cached),
    history: envelope.history || null,
    receiverCheck,
    amountCheck,
    amount: parsedAmount,
    currency: receipt.currency || "ETB",
    sender: senderInfo || null,
    receiver: receiverInfo.receiverName || receiverInfo.rawReceiver || null,
    receiverAccount: receiverInfo.receiverAccount || null,
    reference: canonicalRef || null,
    timestamp,
    transactionStatus: txStatus || null,
    rawReceipt: receipt
  };

  // 1. Check provider-specific failure flags (Rule #1: switch on receipt.source)
  if (source === "mb-json") {
    if (receipt.thirdPartyStatus && String(receipt.thirdPartyStatus).toUpperCase() !== "SUCCESS") {
      return {
        state: "failed",
        reason: `CBE reports third-party leg status "${receipt.thirdPartyStatus}".`,
        canonicalReference: normalizeReference(canonicalRef),
        audit
      };
    }
    if (
      String(receipt.status || "").toUpperCase() === "FAILED" ||
      String(receipt.statusDesc || "").toUpperCase() === "FAILURE"
    ) {
      return {
        state: "failed",
        reason: "CBE marks this transfer as failed.",
        canonicalReference: normalizeReference(canonicalRef),
        audit
      };
    }
  } else if (txStatus && /fail|cancel|revers|reject|declin|void/i.test(txStatus)) {
    return {
      state: "failed",
      reason: `Bank receipt shows transaction status "${txStatus}".`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  // 2. Check receiverCheck & amountCheck strictly
  // Account number is authoritative when shown (per links.et/docs/verify.md).
  let receiverMismatch =
    receiverCheck?.account === "mismatch" ||
    (receiverCheck?.account !== "match" && receiverCheck?.match === false);
  let receiverConfirmed =
    receiverCheck?.account === "match" || receiverCheck?.match === true;
  if (!receiverMismatch && !receiverConfirmed) {
    const fb = fallbackReceiverMatch(method, receipt, expectedAccount);
    if (fb === false) {
      receiverMismatch = true;
    } else if (fb === true) {
      receiverConfirmed = true;
    }
  }

  const effectivePaid =
    amountCheck && typeof amountCheck.paid === "number" && Number.isFinite(amountCheck.paid)
      ? amountCheck.paid
      : parsedAmount;

  const expectedNum = Number(expectedAmount);
  const amountMismatch =
    (amountCheck && amountCheck.match === false) ||
    (effectivePaid !== null &&
      Number.isFinite(effectivePaid) &&
      Math.abs(effectivePaid - expectedNum) > 0.01);

  const fmtAmt = (n) =>
    Number(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  if (receiverMismatch && amountMismatch && effectivePaid !== null && Number.isFinite(effectivePaid)) {
    return {
      state: "failed",
      reason: `Wrong recipient and amount mismatch: receipt is ${fmtAmt(
        effectivePaid
      )} ETB (not sent to BirrDrop's ${expectedAccount.label} account), but you requested ${fmtAmt(
        expectedNum
      )} ETB.`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  if (amountMismatch) {
    const paidPart =
      effectivePaid !== null && Number.isFinite(effectivePaid)
        ? `${fmtAmt(effectivePaid)} ETB`
        : "a different amount";
    return {
      state: "failed",
      amountMismatchOnly: Boolean(receiverConfirmed && !receiverMismatch),
      settledAmount: effectivePaid,
      reason: `Amount mismatch: receipt is ${paidPart}, but you requested ${fmtAmt(expectedNum)} ETB.`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  if (receiverMismatch) {
    return {
      state: "failed",
      reason: `Wrong recipient: receipt was not sent to BirrDrop's ${expectedAccount.label} account (${expectedAccount.accountNumber}).`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  if (effectivePaid === null || !Number.isFinite(effectivePaid)) {
    if (via === "verify-image") {
      return {
        state: "failed",
        reason:
          "Wrong recipient or unreadable receipt — please upload a valid Telebirr/CBE transfer receipt to BirrDrop.",
        canonicalReference: normalizeReference(canonicalRef),
        audit
      };
    }
    return {
      state: "pending_review",
      reason: "Receipt fetched, but settled amount needs manual confirmation — queued for review.",
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  if (!receiverConfirmed) {
    if (via === "verify-image") {
      return {
        state: "failed",
        reason:
          "Wrong recipient or unreadable receipt — please upload a valid Telebirr/CBE transfer receipt to BirrDrop.",
        canonicalReference: normalizeReference(canonicalRef),
        audit
      };
    }
    return {
      state: "pending_review",
      reason: "Receipt verified, but receiver details require manual check — awaiting admin approval.",
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  // Phase 1 PASSED — do NOT auto-credit; wait for Phase 2 manual admin approval
  return {
    state: "phase1_passed",
    reason: "Receipt verified (Phase 1 passed) — awaiting manual approval.",
    settledAmount: Math.round(effectivePaid),
    canonicalReference: normalizeReference(canonicalRef),
    audit
  };
}

/**
 * Send one HTTP request to links.et with x-api-key and abort timeout.
 */
async function callLinksEt(endpointPath, { method = "POST", body = null, apiKey, idempotencyKey = null }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    console.log(`[links.et] -> ${method} ${endpointPath} (idempotency=${Boolean(idempotencyKey)})`);
    const headers = {
      "x-api-key": apiKey,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
    };
    const response = await fetch(`${LINKS_ET_BASE_URL}${endpointPath}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal
    });
    const data = await response.json().catch(() => null);
    const retryAfterSec = Number(response.headers.get("retry-after") || 0);
    const errCode =
      data?.error && typeof data.error === "object"
        ? data.error.code
        : typeof data?.error === "string"
        ? "verification_error"
        : "none";
    const source =
      data?.receipt?.source || data?.upstream?.result?.receipt?.source || "none";
    console.log(
      `[links.et] <- ${method} ${endpointPath} HTTP ${response.status} ok=${Boolean(
        data?.ok
      )} source=${source} errorCode=${errCode}`
    );
    return { response, data, retryAfterSec, networkError: null };
  } catch (err) {
    const netErr = err?.name === "AbortError" ? "timeout" : err?.message || "network_error";
    console.error(`[links.et] !! ${method} ${endpointPath} failed: ${netErr}`);
    return {
      response: null,
      data: null,
      retryAfterSec: 0,
      networkError: netErr
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Poll GET {statusUrl} briefly after a 202 Accepted queued response.
 */
async function pollQueuedVerification(statusUrl, apiKey, maxAttempts = 3) {
  const path = statusUrl.startsWith("/") ? statusUrl : `/${statusUrl}`;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await sleep(2000);
    const res = await callLinksEt(path, { method: "GET", apiKey });
    if (res.networkError || !res.response) continue;
    if (res.response.status === 202 || res.data?.processingStatus === "queued" || res.data?.processingStatus === "processing") {
      continue;
    }
    return res;
  }
  return null;
}

/**
 * Handle structured & unstructured error responses strictly per links.et/agents.md table.
 */
function classifyLinksEtError({ status, data, method, referenceId, via = "verify" }) {
  const structuredCode =
    data?.error && typeof data.error === "object" ? String(data.error.code || "") : "";
  const rawMessage =
    data?.error && typeof data.error === "object"
      ? String(data.error.message || "")
      : typeof data?.error === "string"
      ? data.error
      : "";
  const safeMessage = scrubUrlsFromMessage(rawMessage);
  const auditBase = {
    via,
    providerKey: data?.providerKey || method.toLowerCase(),
    httpStatus: data?.httpStatus ?? status,
    fetchedAt: data?.fetchedAt || new Date().toISOString(),
    cached: Boolean(data?.cached),
    cachedFailure: Boolean(data?.cachedFailure),
    errorCode: structuredCode || null,
    error: safeMessage || `HTTP ${status}`
  };

  // 401 auth / 503 ai_not_configured / 429 quota/caps -> NEVER auto-reject user's payment
  if (
    status === 401 ||
    structuredCode === "missing_key" ||
    structuredCode === "invalid_key" ||
    structuredCode === "revoked_key" ||
    structuredCode === "quota_exceeded" ||
    structuredCode === "image_cap_reached" ||
    structuredCode === "ocr_daily_cap_reached" ||
    structuredCode === "rate_limited" ||
    structuredCode === "detection_failed" ||
    structuredCode === "ai_not_configured" ||
    status === 429 ||
    status === 503
  ) {
    return {
      state: "pending_review",
      reason: "Automated verification is temporarily unavailable — your deposit is saved for manual review.",
      canonicalReference: normalizeReference(referenceId),
      audit: auditBase
    };
  }

  // 400 with structured error.code -> invalid request/image; do not retry
  if (
    status === 400 &&
    ["invalid_json", "invalid_request", "not_an_image", "image_too_large", "invalid_request_id"].includes(
      structuredCode
    )
  ) {
    return {
      state: "failed",
      reason:
        structuredCode === "not_an_image"
          ? "Uploaded file is not a valid receipt image. Please upload a JPG, PNG, or WebP screenshot."
          : structuredCode === "image_too_large"
          ? "Screenshot exceeds the 5 MB verification limit. Please upload a smaller image."
          : safeMessage || "Invalid receipt reference or link. Please check and try again.",
      canonicalReference: normalizeReference(referenceId),
      audit: auditBase
    };
  }

  // 400 with NO error.code: per agents.md, there is NO 504 — timeouts come back as 400!
  // Distinguish bad/unsupported URL vs timeout/busy bank.
  if (status === 400 && !structuredCode) {
    if (/invalid url|unsupported|malformed|not a valid url|unknown provider|receipt link is not correct/i.test(safeMessage)) {
      return {
        state: "failed",
        reason: safeMessage || "Receipt link or reference is invalid. Double-check and try again.",
        canonicalReference: normalizeReference(referenceId),
        audit: auditBase
      };
    }
    return {
      state: "pending_review",
      timedOut: true,
      reason: "Bank verification timed out — your deposit has been saved for manual review.",
      canonicalReference: normalizeReference(referenceId),
      audit: { ...auditBase, timedOut: true }
    };
  }

  // 502 with NO error.code: bank was reached but returned an error or bad body
  if (status === 502 && !structuredCode) {
    const upstreamStatus = Number(data?.httpStatus || 0);
    const definitiveBankFailure =
      upstreamStatus === 404 ||
      /the bank marks this transfer failed|not found|does not exist|no record|receipt link is not correct|not allowed to see this data|invalid.*token/i.test(
        safeMessage
      );
    if (definitiveBankFailure) {
      return {
        state: "failed",
        reason: safeMessage || "Receipt could not be found at the bank. Double-check your reference or link.",
        canonicalReference: normalizeReference(referenceId),
        audit: auditBase
      };
    }
    return {
      state: "pending_review",
      reason: "The bank returned an unreadable or temporary error — your deposit is saved for manual review.",
      canonicalReference: normalizeReference(referenceId),
      audit: auditBase
    };
  }

  // Any other 5xx -> pending_review
  if (status >= 500) {
    return {
      state: "pending_review",
      reason: "The bank server is temporarily unavailable — your deposit is saved for manual review.",
      canonicalReference: normalizeReference(referenceId),
      audit: auditBase
    };
  }

  return {
    state: "failed",
    reason: safeMessage || "Receipt verification failed. Double-check your reference or link.",
    canonicalReference: normalizeReference(referenceId),
    audit: auditBase
  };
}

/**
 * Phase 1 Verification via links.et:
 * - Uses POST /api/verify when a reference or receipt URL is provided.
 * - Uses POST /api/verify-image when only a receipt screenshot is provided.
 *
 * Returns one of 3 states:
 * - "phase1_passed":  Bank confirmed receipt + receiver & amount match (save as pending_review; DO NOT auto-credit)
 * - "pending_review": Bank unreachable/timeout/cap/screenshot-only fallback (save as pending_review; NEVER auto-reject)
 * - "failed":         Invalid receipt, wrong receiver, amount mismatch, or bank marked transfer failed
 */
export async function verifyDepositWithLinksEt({
  method,
  referenceId = "",
  cbeAccountSuffix = "",
  receiptImageDataUrl = "",
  expectedAmount,
  paymentAccounts = null
}) {
  const apiKey = (process.env.LINKS_ET_API_KEY || "").trim();
  const expectedAccount = resolveExpectedAccount(method, paymentAccounts);
  const cleanRef = String(referenceId || "").trim();

  if (!apiKey) {
    console.error(
      "[links.et] ERROR: LINKS_ET_API_KEY is not set in server environment — skipping Phase 1 automated verification."
    );
    return {
      state: "config_missing",
      missingApiKey: true,
      reason:
        "LINKS_ET_API_KEY is not set on the server — automated check was skipped and deposit was queued for manual review.",
      canonicalReference: normalizeReference(cleanRef),
      audit: {
        via: cleanRef ? "verify" : "verify-image",
        providerKey: method.toLowerCase(),
        httpStatus: null,
        fetchedAt: new Date().toISOString(),
        errorCode: "missing_api_key",
        error: "LINKS_ET_API_KEY is not set"
      }
    };
  }

  // Path A: Reference or Receipt Link provided -> POST /api/verify
  if (cleanRef) {
    const payload = buildLinksEtPayload({
      method,
      referenceId: cleanRef,
      cbeAccountSuffix,
      amount: expectedAmount,
      paymentAccounts
    });

    if (!payload) {
      return {
        state: "failed",
        reason: "Enter a valid receipt reference or link.",
        canonicalReference: "",
        audit: null
      };
    }

    // Never retry Siinqee links (Rule #2)
    const isSiinqee = /siinqee/i.test(payload.url || "");
    let call = await callLinksEt("/api/verify", {
      method: "POST",
      body: payload,
      apiKey,
      idempotencyKey: crypto.randomUUID()
    });

    // Respect short Retry-After on 429 rate_limited (NOT quota_exceeded — Rule #3)
    const errCode =
      call.data?.error && typeof call.data.error === "object" ? call.data.error.code : "";
    if (
      !isSiinqee &&
      call.response?.status === 429 &&
      errCode === "rate_limited" &&
      call.retryAfterSec > 0 &&
      call.retryAfterSec <= 4
    ) {
      await sleep(call.retryAfterSec * 1000);
      call = await callLinksEt("/api/verify", {
        method: "POST",
        body: payload,
        apiKey,
        idempotencyKey: crypto.randomUUID()
      });
    }

    if (call.networkError || !call.response) {
      const isTimeout = call.networkError === "timeout";
      return {
        state: "pending_review",
        timedOut: isTimeout,
        reason: isTimeout
          ? "Bank verification timed out — your deposit has been saved for manual review."
          : "Bank verification service is temporarily unreachable — your deposit is saved for manual review.",
        canonicalReference: normalizeReference(cleanRef),
        audit: {
          via: "verify",
          providerKey: method.toLowerCase(),
          httpStatus: null,
          fetchedAt: new Date().toISOString(),
          timedOut: isTimeout,
          error: call.networkError || "network_error"
        }
      };
    }

    // Handle 202 Accepted queued response
    if (call.response.status === 202 && call.data?.statusUrl) {
      const polled = await pollQueuedVerification(call.data.statusUrl, apiKey, 3);
      if (!polled || !polled.response || polled.response.status === 202) {
        return {
          state: "pending_review",
          timedOut: true,
          reason: "The bank is still processing this check — your deposit is saved for manual review.",
          canonicalReference: normalizeReference(cleanRef),
          audit: {
            via: "verify",
            providerKey: method.toLowerCase(),
            httpStatus: 202,
            fetchedAt: new Date().toISOString(),
            timedOut: true,
            requestId: call.data.requestId || null,
            statusUrl: call.data.statusUrl || null,
            processingStatus: "queued"
          }
        };
      }
      call = polled;
    }

    // Rule #8: Even on 502 or ok:false, check typo.verification for mistyped Telebirr numbers!
    const effective = call.data?.ok ? call.data : call.data?.typo?.verification;
    if (effective?.ok && effective?.receipt) {
      const evaluated = evaluateConfirmedReceipt({
        method,
        expectedAmount,
        expectedAccount,
        fallbackRef: cleanRef,
        envelope: effective,
        via: call.data?.ok ? "verify" : "verify-typo-corrected"
      });
      console.log(
        `[links.et] Phase 1 /api/verify outcome -> state=${evaluated.state} receiverMatch=${
          evaluated.audit?.receiverCheck?.match ?? "n/a"
        } amountResult=${evaluated.audit?.amountCheck?.result ?? "n/a"}`
      );
      return evaluated;
    }

    if (!call.response.ok || call.data?.ok === false) {
      return classifyLinksEtError({
        status: call.response.status,
        data: call.data,
        method,
        referenceId: cleanRef,
        via: "verify"
      });
    }

    return {
      state: "pending_review",
      reason: "Bank response was incomplete — your deposit has been saved for manual review.",
      canonicalReference: normalizeReference(cleanRef),
      audit: {
        via: "verify",
        providerKey: method.toLowerCase(),
        httpStatus: call.response.status,
        fetchedAt: new Date().toISOString(),
        error: "missing_receipt_in_response"
      }
    };
  }

  // Path B: Screenshot-only submission -> STRICT Phase 1 gate via POST /api/verify-image
  const rawBase64 = String(receiptImageDataUrl || "")
    .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "")
    .trim();
  if (!rawBase64) {
    return {
      state: "failed",
      reason: "Please attach a valid receipt screenshot or paste a receipt link/reference.",
      canonicalReference: "",
      audit: null
    };
  }

  if (Buffer.byteLength(rawBase64, "utf8") > MAX_VERIFY_IMAGE_BASE64_BYTES) {
    return {
      state: "failed",
      reason: "Screenshot exceeds the 5 MB verification limit. Please upload a smaller image.",
      canonicalReference: "",
      audit: { via: "verify-image", errorCode: "image_too_large", fetchedAt: new Date().toISOString() }
    };
  }

  const expect = {
    ...(expectedAccount?.accountNumberClean
      ? { receiverAccount: expectedAccount.accountNumberClean }
      : expectedAccount?.accountName
      ? { receiverName: expectedAccount.accountName }
      : {}),
    ...(Number.isFinite(Number(expectedAmount)) && Number(expectedAmount) > 0
      ? { amount: Number(expectedAmount) }
      : {})
  };

  const imgCall = await callLinksEt("/api/verify-image", {
    method: "POST",
    body: { images: [{ imageBase64: rawBase64 }], expect },
    apiKey
  });

  // ONLY allow pending_review fallback on network timeout/outage
  if (imgCall.networkError || !imgCall.response) {
    const isTimeout = imgCall.networkError === "timeout";
    console.log(
      `[links.et] /api/verify-image summary -> httpStatus=none ok=false errorCode=${
        imgCall.networkError || "network_error"
      } amount=none receiver=none -> pending_review`
    );
    return {
      state: "pending_review",
      timedOut: isTimeout,
      reason: isTimeout
        ? "Bank verification timed out — your deposit has been saved for manual review."
        : "Bank verification service is temporarily unreachable — your deposit is saved for manual review.",
      canonicalReference: "",
      audit: {
        via: "verify-image",
        fetchedAt: new Date().toISOString(),
        timedOut: isTimeout,
        error: imgCall.networkError || "network_error"
      }
    };
  }

  const imgErrCode =
    imgCall.data?.error && typeof imgCall.data.error === "object"
      ? String(imgCall.data.error.code || "")
      : "";
  const imgErrMessage = scrubUrlsFromMessage(
    imgCall.data?.error && typeof imgCall.data.error === "object"
      ? imgCall.data.error.message
      : typeof imgCall.data?.error === "string"
      ? imgCall.data.error
      : ""
  );

  // Non-2xx from /api/verify-image
  if (!imgCall.response.ok) {
    const status = imgCall.response.status;
    console.log(
      `[links.et] /api/verify-image summary -> httpStatus=${status} ok=${Boolean(
        imgCall.data?.ok
      )} errorCode=${imgErrCode || "none"} amount=none receiver=none`
    );

    // Allow pending_review ONLY on explicit 5xx outage or 400 bank timeout (no error.code)
    const isExplicitTimeout400 =
      status === 400 &&
      !imgErrCode &&
      /timeout|timed out|busy bank|gave up waiting|unreachable|unavailable/i.test(imgErrMessage);

    if (status >= 500 || isExplicitTimeout400) {
      return {
        state: "pending_review",
        timedOut: isExplicitTimeout400,
        reason: isExplicitTimeout400
          ? "Bank verification timed out — your deposit has been saved for manual review."
          : "Verification service is experiencing a temporary outage — your deposit is saved for manual review.",
        canonicalReference: "",
        audit: {
          via: "verify-image",
          httpStatus: status,
          errorCode: imgErrCode || null,
          error: imgErrMessage || `HTTP ${status}`,
          timedOut: isExplicitTimeout400,
          fetchedAt: new Date().toISOString()
        }
      };
    }

    // Hard-reject (422) on all client/image/verification errors
    return {
      state: "failed",
      reason:
        imgErrCode === "not_an_image"
          ? "Uploaded file is not a valid receipt image. Please upload a JPG, PNG, or WebP screenshot."
          : imgErrCode === "image_too_large"
          ? "Screenshot exceeds the 5 MB verification limit. Please upload a smaller image."
          : imgErrMessage ||
            "Wrong recipient or unreadable receipt — please upload a valid Telebirr/CBE transfer receipt to BirrDrop.",
      canonicalReference: "",
      audit: {
        via: "verify-image",
        httpStatus: status,
        errorCode: imgErrCode || null,
        error: imgErrMessage || `HTTP ${status}`,
        fetchedAt: new Date().toISOString()
      }
    };
  }

  // HTTP 200 response from /api/verify-image
  const upstream = imgCall.data?.upstream;
  const upstreamResult = upstream?.result;
  const upstreamReceipt = upstreamResult?.receipt || null;
  const loggedAmount =
    imgCall.data?.amountCheck?.paid ??
    parseReceiptAmountBySource(upstreamReceipt, imgCall.data?.amountCheck || null);
  const loggedReceiverInfo = extractReceiverInfo(upstreamReceipt);
  const loggedReceiver =
    imgCall.data?.receiverCheck?.receiver ||
    loggedReceiverInfo.receiverName ||
    loggedReceiverInfo.receiverAccount ||
    "none";

  console.log(
    `[links.et] /api/verify-image summary -> httpStatus=${imgCall.response.status} ok=${Boolean(
      imgCall.data?.ok
    )} errorCode=${imgErrCode || "none"} upstreamAttempted=${Boolean(
      upstream?.attempted
    )} upstreamOk=${Boolean(upstreamResult?.ok)} upstreamReason=${
      upstream?.reason || "none"
    } amount=${loggedAmount ?? "none"} receiver=${JSON.stringify(loggedReceiver)}`
  );

  // If links.et returned ok: false inside 200 envelope -> hard-reject (422)
  if (imgCall.data?.ok === false) {
    return {
      state: "failed",
      reason:
        imgErrMessage ||
        "Wrong recipient or unreadable receipt — please upload a valid Telebirr/CBE transfer receipt to BirrDrop.",
      canonicalReference: "",
      audit: {
        via: "verify-image",
        httpStatus: imgCall.response.status,
        errorCode: imgErrCode || null,
        error: imgErrMessage || "verify_image_ok_false",
        fetchedAt: new Date().toISOString()
      }
    };
  }

  // Per verify-image.md: NEVER trust `detected` alone — ONLY read `upstream.result.receipt`!
  if (upstream?.attempted && upstreamResult?.ok && upstreamReceipt) {
    const evaluated = evaluateConfirmedReceipt({
      method,
      expectedAmount,
      expectedAccount,
      fallbackRef: imgCall.data?.detected?.reference || "",
      envelope: upstreamResult,
      topReceiverCheck: imgCall.data?.receiverCheck || null,
      topAmountCheck: imgCall.data?.amountCheck || null,
      via: "verify-image"
    });
    console.log(
      `[links.et] Phase 1 /api/verify-image outcome -> state=${evaluated.state} receiverMatch=${
        evaluated.audit?.receiverCheck?.match ?? "n/a"
      } amountResult=${evaluated.audit?.amountCheck?.result ?? "n/a"}`
    );
    return evaluated;
  }

  // Upstream was attempted against the bank, and the bank returned ok: false
  if (upstream?.attempted && upstreamResult && upstreamResult.ok === false) {
    const upStatus = Number(upstreamResult.httpStatus || 0);
    const upErr = scrubUrlsFromMessage(upstreamResult.error || "");
    const isUpstreamOutageOrTimeout =
      upStatus >= 500 ||
      upStatus === 408 ||
      /timeout|timed out|busy bank|gave up waiting|unreachable|unavailable|5\d\d/i.test(upErr);

    if (isUpstreamOutageOrTimeout) {
      const isTimeout = /timeout|timed out|busy bank|gave up waiting/i.test(upErr) || upStatus === 408;
      return {
        state: "pending_review",
        timedOut: isTimeout,
        reason: isTimeout
          ? "Bank verification timed out — your deposit has been saved for manual review."
          : "The bank server is temporarily unavailable — your deposit has been saved for manual review.",
        canonicalReference: normalizeReference(imgCall.data?.detected?.reference || ""),
        audit: {
          via: "verify-image",
          httpStatus: upStatus || imgCall.response.status,
          error: upErr || "upstream_bank_unavailable",
          timedOut: isTimeout,
          fetchedAt: new Date().toISOString()
        }
      };
    }

    return {
      state: "failed",
      reason:
        upErr ||
        "Bank could not verify the receipt from this screenshot — please upload a valid Telebirr/CBE transfer receipt to BirrDrop.",
      canonicalReference: normalizeReference(imgCall.data?.detected?.reference || ""),
      audit: {
        via: "verify-image",
        httpStatus: upStatus || imgCall.response.status,
        error: upErr || "upstream_verification_failed",
        fetchedAt: new Date().toISOString()
      }
    };
  }

  // Upstream verifier threw due to timeout/5xx -> allow pending_review only if timeout/outage
  if (upstream?.reason === "verifier_threw") {
    const upErr = scrubUrlsFromMessage(upstream.error || "");
    const isOutage = /timeout|timed out|unreachable|unavailable|5\d\d|econn|network/i.test(upErr);
    if (isOutage) {
      return {
        state: "pending_review",
        timedOut: /timeout|timed out/i.test(upErr),
        reason: "Bank verification timed out — your deposit has been saved for manual review.",
        canonicalReference: "",
        audit: {
          via: "verify-image",
          upstreamReason: "verifier_threw",
          error: upErr,
          timedOut: /timeout|timed out/i.test(upErr),
          fetchedAt: new Date().toISOString()
        }
      };
    }
  }

  // Strict Phase 1 Gate: Unreadable receipt, non-receipt, bill payment, or masked CBE screenshot
  // -> HARD-REJECT (HTTP 422), NEVER fall back to "Screenshot Only" / pending_review!
  const reasonText =
    upstream?.reason === "provider_needs_full_url"
      ? "Could not verify this CBE screenshot automatically because account digits are masked. Please paste your CBE receipt link or FT reference + last 8 account digits."
      : "Wrong recipient or unreadable receipt — please upload a valid Telebirr/CBE transfer receipt to BirrDrop.";

  console.log(
    `[links.et] Phase 1 /api/verify-image rejected (422) -> upstreamAttempted=${Boolean(
      upstream?.attempted
    )} reason=${upstream?.reason || "unreadable"}`
  );

  return {
    state: "failed",
    reason: reasonText,
    canonicalReference: "",
    audit: {
      via: "verify-image",
      httpStatus: imgCall.response.status,
      fetchedAt: new Date().toISOString(),
      upstreamAttempted: Boolean(upstream?.attempted),
      upstreamReason: upstream?.reason || "unreadable",
      detectedProvider: imgCall.data?.detected?.provider || null,
      detectedConfidence: imgCall.data?.detected?.confidence ?? null
    }
  };
}
