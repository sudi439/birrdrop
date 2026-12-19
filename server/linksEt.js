/**
 * Server-side Ethiopian bank & mobile money receipt verification via links.et
 * Docs: https://links.et/docs
 *
 * SECURITY: Always reads LINKS_ET_API_KEY strictly from process.env on the server.
 * Never expose this key to any client/frontend bundle.
 */

const LINKS_ET_ENDPOINT = (process.env.LINKS_ET_API_URL || "https://links.et/api/verify").trim();
const DEFAULT_TIMEOUT_MS = Number(process.env.LINKS_ET_TIMEOUT_MS || 15000);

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

/**
 * Normalize a payment reference string for duplicate / idempotency comparison.
 */
export function normalizeReference(ref) {
  return String(ref || "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
}

/**
 * Extract digits only from an account number or phone number for safe comparison.
 */
function digitsOnly(val) {
  return String(val || "").replace(/\D+/g, "");
}

/**
 * Resolve the active receiving Telebirr or CBE account from DB paymentAccounts settings
 * (falling back to env/default values only if omitted).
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
 * Build the links.et request payload for Telebirr or CBE.
 * Supports:
 *  - Telebirr: receipt URL or bare transaction reference
 *  - CBE: full apps.cbe.com.et URL, links.et short link, v2-... receipt ID,
 *         or FT reference + 8-digit account suffix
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
    receiverAccount: account?.accountNumberClean || "",
    receiverName: account?.accountName || "",
    amount: Number(amount)
  };

  if (!raw) {
    return null;
  }

  // Extract URL if embedded inside pasted SMS text
  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);

  if (method === "Telebirr") {
    if (urlMatch) {
      return { url: urlMatch[0], expect };
    }
    if (/^(www\.)?(transactioninfo\.ethiotelecom\.et|links\.et)\//i.test(raw)) {
      return { url: `https://${raw.replace(/^www\./i, "")}`, expect };
    }
    return { reference: raw, expect };
  }

  // CBE
  if (urlMatch) {
    return { url: urlMatch[0], expect };
  }
  if (/^(www\.)?(apps\.cbe\.com\.et|links\.et)\//i.test(raw)) {
    return { url: `https://${raw.replace(/^www\./i, "")}`, expect };
  }
  if (/^v2-[a-zA-Z0-9_-]+$/i.test(raw)) {
    return { url: raw, expect };
  }

  // CBE FT reference + 8-digit account suffix (either in separate field or space-separated)
  const ftParts = raw.split(/[\s,:/-]+/).filter(Boolean);
  if (ftParts.length >= 2 && /^FT[A-Z0-9]{6,}$/i.test(ftParts[0]) && /^\d{8}$/.test(ftParts[1])) {
    return {
      url: `https://apps.cbe.com.et:100/?id=${ftParts[0].toUpperCase()}${ftParts[1]}`,
      expect
    };
  }
  if (/^FT[A-Z0-9]{6,}$/i.test(raw) && suffixDigits.length === 8) {
    return {
      url: `https://apps.cbe.com.et:100/?id=${raw.toUpperCase()}${suffixDigits}`,
      expect
    };
  }
  // Combined FT + 8 digits (e.g. FT25108X9248291045)
  if (/^FT[A-Z0-9]{6,}\d{8}$/i.test(raw)) {
    return {
      url: `https://apps.cbe.com.et:100/?id=${raw.toUpperCase()}`,
      expect
    };
  }

  // Fallback: pass as url/reference so links.et can attempt to resolve it
  return { url: raw, expect };
}

/**
 * Parse a numeric ETB amount from various links.et receipt field shapes.
 */
function parseReceiptAmount(receipt) {
  if (!receipt || typeof receipt !== "object") return null;
  const candidates = [
    receipt.settledAmount,
    receipt.amount,
    receipt.transferredAmount,
    receipt.totalPaidAmount,
    receipt.paidAmount,
    receipt.debitAmount,
    receipt.creditAmount
  ];
  for (const val of candidates) {
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string") {
      const cleaned = val.replace(/ETB|Birr|,|\s+/gi, "");
      const num = Number(cleaned);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }
  return null;
}

/**
 * Extract canonical receipt reference from links.et parsed receipt JSON.
 */
function extractCanonicalReference(receipt, fallbackRef = "") {
  if (!receipt || typeof receipt !== "object") return fallbackRef;
  const candidates = [
    receipt.receiptNo,
    receipt.reference,
    receipt.referenceNo,
    receipt.transactionId,
    receipt.transactionNumber,
    receipt.ftNumber,
    receipt.id
  ];
  for (const val of candidates) {
    const s = String(val || "").trim();
    if (s) return s;
  }
  return fallbackRef;
}

/**
 * Extract receiver account & name fields from links.et parsed receipt JSON.
 */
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

  const rawReceiver = [receiverAccount, receiverName, typeof receipt.receiver === "string" ? receipt.receiver : ""]
    .filter(Boolean)
    .join(" ");

  return { receiverAccount, receiverName, rawReceiver };
}

/**
 * Extract sender info from links.et parsed receipt JSON.
 */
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
 * Server-side match check for receiver account (supports full match,
 * last-4 / last-8 suffix match for masked bank receipts, and Ethiopian phone normalization).
 */
function doesReceiverMatch(method, receipt, expectedAccount) {
  const expectedDigits = digitsOnly(expectedAccount.accountNumberClean);
  const { receiverAccount, receiverName, rawReceiver } = extractReceiverInfo(receipt);
  const actualDigits = digitsOnly(receiverAccount || rawReceiver);

  if (!expectedDigits) return false;

  // Normalize Ethiopian phone numbers (2519... vs 09...)
  const normPhone = (d) => (d.startsWith("251") && d.length === 12 ? `0${d.slice(3)}` : d);
  const expNorm = normPhone(expectedDigits);
  const actNorm = normPhone(actualDigits);

  if (actNorm && expNorm && actNorm === expNorm) return true;

  // Masked receipt accounts (e.g. 1000****0457 or 0911****90):
  // Require >= 4 trailing digits, or >= 2 trailing digits paired with matching leading digits.
  const maskedText = String(receiverAccount || rawReceiver || "");
  if (maskedText.includes("*")) {
    const tailMatch = maskedText.match(/(\d{2,8})\s*$/);
    const headMatch = maskedText.match(/(\d{2,4})\*+/);
    if (tailMatch && expNorm.endsWith(tailMatch[1])) {
      const hasHeadMatch =
        headMatch && (expNorm.startsWith(headMatch[1]) || expectedDigits.startsWith(headMatch[1]));
      if (tailMatch[1].length >= 4 && (!headMatch || hasHeadMatch)) {
        return true;
      }
      if (tailMatch[1].length >= 2 && hasHeadMatch) {
        return true;
      }
    }
  }

  // Last 8 digits match for CBE accounts (13-digit account numbers)
  if (method === "CBE" && actNorm.length >= 8 && expNorm.endsWith(actNorm.slice(-8))) {
    return true;
  }

  // Fallback: exact case-insensitive receiver name match only if account digits were omitted by upstream
  if (!actualDigits && receiverName && expectedAccount.accountName) {
    const a = receiverName.toLowerCase().replace(/\s+/g, " ").trim();
    const b = expectedAccount.accountName.toLowerCase().replace(/\s+/g, " ").trim();
    if (a === b || a.includes(b)) return true;
  }

  return false;
}

/**
 * Verify a Telebirr or CBE deposit receipt via POST https://links.et/api/verify.
 *
 * Returns a structured three-state outcome:
 *  - state: "verified"  -> receiver & settled amount confirmed; safe to credit wallet
 *  - state: "pending"   -> slow/unreachable bank, timeout, missing API key, or inconclusive; queue for review
 *  - state: "failed"    -> definitive mismatch (wrong receiver, insufficient amount, failed/invalid tx)
 */
export async function verifyDepositWithLinksEt({
  method,
  referenceId,
  cbeAccountSuffix = "",
  expectedAmount,
  paymentAccounts = null
}) {
  const apiKey = (process.env.LINKS_ET_API_KEY || "").trim();
  const expectedAccount = resolveExpectedAccount(method, paymentAccounts);

  if (!apiKey) {
    return {
      state: "pending",
      reason: "Automated verification is currently offline — your deposit is queued for manual review.",
      canonicalReference: normalizeReference(referenceId),
      audit: null
    };
  }

  const payload = buildLinksEtPayload({
    method,
    referenceId,
    cbeAccountSuffix,
    amount: expectedAmount,
    paymentAccounts
  });

  if (!payload) {
    return {
      state: "pending",
      reason: "Receipt screenshot attached — queued for manual verification.",
      canonicalReference: "",
      audit: null
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  let response;
  let data = null;
  try {
    response = await fetch(LINKS_ET_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    data = await response.json().catch(() => null);
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return {
      state: "pending",
      reason: isTimeout
        ? "Bank verification timed out — your deposit has been saved and queued for review."
        : "Bank verification service is temporarily unreachable — your deposit is queued for review.",
      canonicalReference: normalizeReference(referenceId),
      audit: {
        providerKey: method.toLowerCase(),
        httpStatus: null,
        fetchedAt: new Date().toISOString(),
        error: isTimeout ? "timeout" : err?.message || "network_error"
      }
    };
  } finally {
    clearTimeout(timer);
  }

  // Treat 429 / 5xx / upstream gateway timeouts as PENDING (never auto-reject a genuine payment)
  if (!response.ok) {
    if (response.status >= 500 || response.status === 429 || response.status === 408) {
      return {
        state: "pending",
        reason: "The bank server is slow right now — your deposit is saved and queued for review.",
        canonicalReference: normalizeReference(referenceId),
        audit: {
          providerKey: data?.providerKey || method.toLowerCase(),
          httpStatus: response.status,
          fetchedAt: data?.fetchedAt || new Date().toISOString(),
          error: data?.error || `HTTP ${response.status}`
        }
      };
    }

    // 400 / 404 / 422 from links.et -> receipt invalid or not found
    const errMsg = String(data?.error || data?.message || "").trim();
    // If links.et indicates upstream bank unreachable inside a 4xx envelope, keep pending
    if (/timeout|timed out|unreachable|unavailable|temporarily|network/i.test(errMsg)) {
      return {
        state: "pending",
        reason: "Bank verification is temporarily unavailable — your deposit is queued for review.",
        canonicalReference: normalizeReference(referenceId),
        audit: {
          providerKey: data?.providerKey || method.toLowerCase(),
          httpStatus: response.status,
          fetchedAt: data?.fetchedAt || new Date().toISOString(),
          error: errMsg
        }
      };
    }

    return {
      state: "failed",
      reason: errMsg || "Receipt could not be verified with the bank. Double-check the reference or link.",
      canonicalReference: normalizeReference(referenceId),
      audit: {
        providerKey: data?.providerKey || method.toLowerCase(),
        httpStatus: response.status,
        fetchedAt: data?.fetchedAt || new Date().toISOString(),
        error: errMsg || `HTTP ${response.status}`,
        rawReceipt: data?.receipt || null
      }
    };
  }

  // Handle ok: false inside 200 JSON envelope
  if (!data || data.ok === false || !data.receipt) {
    const errMsg = String(data?.error || "").trim();
    if (!errMsg || /timeout|timed out|unreachable|unavailable|5\d\d|retry/i.test(errMsg)) {
      return {
        state: "pending",
        reason: "Bank did not respond in time — your deposit is saved and queued for review.",
        canonicalReference: normalizeReference(referenceId),
        audit: {
          providerKey: data?.providerKey || method.toLowerCase(),
          resolvedUrl: data?.resolvedUrl || null,
          httpStatus: data?.httpStatus || response.status,
          fetchedAt: data?.fetchedAt || new Date().toISOString(),
          error: errMsg || "incomplete_upstream_response"
        }
      };
    }
    return {
      state: "failed",
      reason: errMsg,
      canonicalReference: normalizeReference(referenceId),
      audit: {
        providerKey: data?.providerKey || method.toLowerCase(),
        resolvedUrl: data?.resolvedUrl || null,
        httpStatus: data?.httpStatus || response.status,
        fetchedAt: data?.fetchedAt || new Date().toISOString(),
        error: errMsg,
        rawReceipt: data?.receipt || null
      }
    };
  }

  const receipt = data.receipt;
  const parsedAmount = parseReceiptAmount(receipt);
  const canonicalRef = extractCanonicalReference(receipt, referenceId);
  const receiverInfo = extractReceiverInfo(receipt);
  const senderInfo = extractSenderInfo(receipt);
  const txStatus = String(receipt.transactionStatus || receipt.status || "").trim();
  const timestamp =
    receipt.timestamp ||
    receipt.paymentDate ||
    receipt.transactionDate ||
    receipt.date ||
    null;

  const audit = {
    providerKey: data.providerKey || method.toLowerCase(),
    resolvedUrl: data.resolvedUrl || null,
    httpStatus: data.httpStatus ?? response.status,
    fetchedAt: data.fetchedAt || new Date().toISOString(),
    amount: parsedAmount,
    currency: receipt.currency || "ETB",
    sender: senderInfo || null,
    receiver: receiverInfo.receiverName || receiverInfo.rawReceiver || null,
    receiverAccount: receiverInfo.receiverAccount || null,
    reference: canonicalRef || null,
    timestamp,
    transactionStatus: txStatus || null,
    expectChecks: data.checks || data.expect || null,
    rawReceipt: receipt
  };

  // Check if transaction itself failed/cancelled/reversed
  if (txStatus && /fail|cancel|revers|reject|declin|void/i.test(txStatus)) {
    return {
      state: "failed",
      reason: `Bank receipt shows transaction status "${txStatus}".`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  // Server-side receiver match check
  const receiverMatched = doesReceiverMatch(method, receipt, expectedAccount);
  if (!receiverMatched) {
    return {
      state: "failed",
      reason: `Receipt receiver does not match BirrDrop's ${expectedAccount.label} account.`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  // Server-side settled amount check
  if (parsedAmount === null || !Number.isFinite(parsedAmount)) {
    return {
      state: "pending",
      reason: "Receipt fetched, but settled amount needs manual confirmation — queued for review.",
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  if (parsedAmount + 0.01 < Number(expectedAmount)) {
    return {
      state: "failed",
      reason: `Receipt amount (${parsedAmount.toLocaleString("en-US")} ETB) is less than the requested ${Number(
        expectedAmount
      ).toLocaleString("en-US")} ETB.`,
      canonicalReference: normalizeReference(canonicalRef),
      audit
    };
  }

  return {
    state: "verified",
    reason: "Verified with bank & credited to your wallet.",
    settledAmount: Math.round(parsedAmount),
    canonicalReference: normalizeReference(canonicalRef),
    audit
  };
}
