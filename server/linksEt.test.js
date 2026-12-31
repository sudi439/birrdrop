import test from "node:test";
import assert from "node:assert/strict";
import { BIRRDROP_PAYMENT_ACCOUNTS, verifyDepositWithLinksEt } from "./linksEt.js";
import { getDefaultPaymentAccounts } from "./db.js";

const LIVE_ACCOUNTS = {
  telebirr: { accountName: "Sudeis", phoneNumber: "0951047070" },
  cbe: { accountName: "BirrDrop Digital Trading", accountNumber: "1000482910457" }
};

const SAMPLE_SCREENSHOT = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

test("screenshot with wrong amount (2894.01 vs 500) is hard-rejected (failed -> HTTP 422)", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async (url) => {
    assert.equal(String(url), "https://links.et/api/verify-image");
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        ok: true,
        detected: { provider: "telebirr", reference: "TB289401", confidence: 0.95 },
        receiverCheck: { match: true, account: "match", name: "match", receiver: "BirrDrop Digital ET" },
        amountCheck: { match: false, result: "over", expected: 500, paid: 2894.01, difference: 2394.01 },
        upstream: {
          attempted: true,
          via: "reference",
          result: {
            ok: true,
            providerKey: "telebirr",
            httpStatus: 200,
            fetchedAt: "2026-12-19T20:30:00.000Z",
            receipt: {
              source: "telebirr-html",
              receiptNo: "TB289401",
              amount: "2894.01 Birr",
              receiverAccount: "0951****70",
              receiverName: "Sudeis"
            }
          }
        }
      })
    };
  };

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 500,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "failed");
  assert.match(res.reason, /Amount mismatch: receipt is 2,894\.01 ETB, but you requested 500 ETB/i);
});

test("screenshot with wrong receiver is hard-rejected (failed -> HTTP 422)", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      ok: true,
      detected: { provider: "telebirr", reference: "TBWRONGREC", confidence: 0.94 },
      receiverCheck: { match: false, account: "mismatch", name: "mismatch", receiver: "Someone Else" },
      amountCheck: { match: true, result: "exact", expected: 500, paid: 500, difference: 0 },
      upstream: {
        attempted: true,
        via: "reference",
        result: {
          ok: true,
          providerKey: "telebirr",
          httpStatus: 200,
          fetchedAt: "2026-12-19T20:30:00.000Z",
          receipt: {
            source: "telebirr-html",
            receiptNo: "TBWRONGREC",
            amount: "500 Birr",
            receiverAccount: "0999****11",
            receiverName: "Someone Else"
          }
        }
      }
    })
  });

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 500,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "failed");
  assert.match(res.reason, /Wrong recipient/i);
});

test("screenshot returning ok: false is hard-rejected (failed -> HTTP 422), NOT pending_review", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async () => ({
    ok: false,
    status: 400,
    headers: new Headers(),
    json: async () => ({
      ok: false,
      error: { code: "not_an_image", message: "Not a valid image" }
    })
  });

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 500,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "failed");
  assert.notEqual(res.state, "pending_review");
});

test("unreadable / non-receipt screenshot (upstreamAttempted=false, reason=no_reference) is hard-rejected (422)", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      ok: true,
      detected: { provider: null, reference: null, confidence: 0.1 },
      upstream: { attempted: false, reason: "no_reference" }
    })
  });

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 500,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "failed");
  assert.match(res.reason, /Wrong recipient or unreadable receipt/i);
});

test("masked CBE screenshot (provider_needs_full_url) is hard-rejected (422) with clear guidance", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      ok: true,
      detected: { provider: "cbe", reference: "FT1234567890", confidence: 0.88 },
      upstream: { attempted: false, reason: "provider_needs_full_url" }
    })
  });

  const res = await verifyDepositWithLinksEt({
    method: "CBE",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 1000,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "failed");
  assert.match(res.reason, /CBE receipt link|FT reference/i);
});

test("explicit 5xx outage on /api/verify-image falls back safely to pending_review", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    headers: new Headers(),
    json: async () => ({ ok: false, error: { code: "service_unavailable", message: "Upstream down" } })
  });

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 500,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "pending_review");
});

test("valid matching screenshot passes Phase 1 (phase1_passed -> saved as pending_review, not auto-credited)", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      ok: true,
      detected: { provider: "telebirr", reference: "TBOK500", confidence: 0.99 },
      receiverCheck: { match: true, account: "match", name: "match", receiver: "BirrDrop Digital ET" },
      amountCheck: { match: true, result: "exact", expected: 500, paid: 500, difference: 0 },
      upstream: {
        attempted: true,
        via: "reference",
        result: {
          ok: true,
          providerKey: "telebirr",
          httpStatus: 200,
          fetchedAt: "2026-12-19T20:30:00.000Z",
          receipt: {
            source: "telebirr-html",
            receiptNo: "TBOK500",
            amount: "500 Birr",
            receiverAccount: "0951****70",
            receiverName: "Sudeis",
            payerName: "Dawit"
          }
        }
      }
    })
  });

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 500,
    paymentAccounts: LIVE_ACCOUNTS
  });

  assert.equal(res.state, "phase1_passed");
  assert.equal(res.canonicalReference, "TBOK500");
  assert.equal(res.settledAmount, 500);
});

test("Telebirr receipt with 2519****7070 and legal name passes when Admin display name differs (account number matches)", async () => {
  process.env.LINKS_ET_API_KEY = "vk_live_test_key_never_logged";
  let sentBody = null;
  globalThis.fetch = async (_url, opts) => {
    sentBody = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        ok: true,
        detected: { provider: "telebirr", reference: "TB355REAL", confidence: 0.98 },
        receiverCheck: {
          match: true,
          account: "match",
          name: "not_sent",
          receiver: { name: "sudeis fuad ahemed", account: "2519****7070" }
        },
        amountCheck: { match: true, result: "exact", expected: 355, paid: 355, difference: 0 },
        upstream: {
          attempted: true,
          via: "reference",
          result: {
            ok: true,
            providerKey: "telebirr",
            httpStatus: 200,
            fetchedAt: "2026-12-19T20:47:00.000Z",
            receipt: {
              source: "telebirr-html",
              receiptNo: "TB355REAL",
              amount: "355 Birr",
              receiverAccount: "2519****7070",
              receiverName: "sudeis fuad ahemed"
            }
          }
        }
      })
    };
  };

  const res = await verifyDepositWithLinksEt({
    method: "Telebirr",
    referenceId: "",
    receiptImageDataUrl: SAMPLE_SCREENSHOT,
    expectedAmount: 355,
    paymentAccounts: {
      telebirr: { accountName: "Sudeis", phoneNumber: "0951047070" },
      cbe: LIVE_ACCOUNTS.cbe
    }
  });

  assert.equal(sentBody.expect.receiverAccount, "0951047070");
  assert.equal(sentBody.expect.receiverName, undefined);
  assert.equal(res.state, "phase1_passed");
  assert.equal(res.settledAmount, 355);
});

test("Default Telebirr payment account falls back to 0951047070 and Sudeis", () => {
  if (!process.env.BIRRDROP_TELEBIRR_ACCOUNT) {
    assert.equal(BIRRDROP_PAYMENT_ACCOUNTS.Telebirr.accountNumber, "0951047070");
    assert.equal(BIRRDROP_PAYMENT_ACCOUNTS.Telebirr.accountNumberClean, "0951047070");
    assert.equal(getDefaultPaymentAccounts().telebirr.phoneNumber, "0951047070");
  }
  if (!process.env.BIRRDROP_TELEBIRR_NAME) {
    assert.equal(BIRRDROP_PAYMENT_ACCOUNTS.Telebirr.accountName, "Sudeis");
    assert.equal(getDefaultPaymentAccounts().telebirr.accountName, "Sudeis");
  }
});
