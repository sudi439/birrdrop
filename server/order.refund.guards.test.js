import test from "node:test";
import assert from "node:assert/strict";
import {
  applyBulkEpinOutcome,
  interpretBulkEpinOrderResponse
} from "./bulkepin.js";
import {
  applyCheapToolsResultToOrder,
  interpretCheapToolsResponse,
  placeCheapToolsPurchase
} from "./cheaptools.js";

function makeMockDb(initialBalance = 2000) {
  return {
    users: [
      {
        telegramId: "555000111",
        name: "Test Buyer",
        walletBalance: initialBalance,
        transactions: []
      }
    ],
    products: [
      {
        id: "prod-1",
        name: "PUBG Mobile",
        stock: 10,
        packages: [{ id: "pkg-1", label: "60 UC", priceEtb: 250, stock: 10, inStock: true }]
      }
    ],
    orders: []
  };
}

function makeProcessingOrder(id = "ORD-TEST-1001") {
  return {
    id,
    telegramId: "555000111",
    productId: "prod-1",
    packageId: "pkg-1",
    priceEtb: 250,
    status: "Processing",
    walletRefunded: false,
    refundedAt: null,
    refundTxId: null,
    bulkepin: {
      kind: "topups",
      productKey: "pubg_mobile_auto",
      offerId: "uc_60",
      idempotencyKey: `birrdrop-${id}`,
      orderId: null,
      status: "processing"
    }
  };
}

test("(a) Bulk E-Pin 503, timeout, 429, and empty responses keep order Processing with zero refund", () => {
  const cases = [
    { ok: false, status: 503, transient: true, data: { error: "Upstream unavailable" } },
    { ok: false, status: 503, transient: true, data: { error: "Bulk Epin request timed out." } },
    { ok: false, status: 429, transient: true, data: { error: "Too many requests" } },
    { ok: false, status: 0, transient: true, data: {} },
    { ok: false, status: 502, transient: false, data: { raw: "<html>502 Bad Gateway</html>" } }
  ];

  for (const apiRes of cases) {
    const db = makeMockDb(1750);
    const order = makeProcessingOrder();
    const interpreted = interpretBulkEpinOrderResponse(apiRes);
    assert.equal(interpreted.outcome, "processing", `Expected processing for status ${apiRes.status}`);
    assert.equal(interpreted.explicitTerminal, false);

    const outcome = applyBulkEpinOutcome(db, order, interpreted, { source: "submit", autoBuyMode: true });
    assert.equal(outcome.refunded, false);
    assert.equal(order.status, "Processing");
    assert.equal(order.walletRefunded, false);
    assert.equal(order.refundedAt, null);
    assert.equal(order.refundTxId, null);
    assert.equal(db.users[0].walletBalance, 1750);
    assert.equal(db.users[0].transactions.length, 0);
  }
});

test("(a) CheapTools 503, timeout, 429, 401, and empty responses keep order Processing with zero refund", () => {
  const cases = [
    { ok: false, status: 503, sandbox: false, data: { error: "upstream_503" } },
    { ok: false, status: 504, sandbox: false, data: { error: "timeout" } },
    { ok: false, status: 429, sandbox: false, data: { error: "rate_limited" } },
    { ok: false, status: 401, sandbox: false, data: { error: "unauthorized" } },
    { ok: false, status: 0, sandbox: false, data: {} }
  ];

  for (const apiRes of cases) {
    const db = makeMockDb(1750);
    const order = makeProcessingOrder("ORD-CT-1001");
    const interpreted = interpretCheapToolsResponse(apiRes);
    assert.equal(interpreted.outcome, "pending", `Expected pending for status ${apiRes.status}`);
    assert.equal(interpreted.explicitTerminalFailure, false);

    const outcome = applyCheapToolsResultToOrder(order, interpreted, {
      db,
      failureStatus: "Processing",
      autoBuyMode: true
    });
    assert.equal(outcome?.refunded ?? false, false);
    assert.equal(order.status, "Processing");
    assert.equal(order.walletRefunded, false);
    assert.equal(order.refundedAt, null);
    assert.equal(order.refundTxId, null);
    assert.equal(db.users[0].walletBalance, 1750);
  }
});

test("(b) & (c) Explicit terminal failure refunds ONCE with refundTxId + refundedAt; duplicate webhook/retry never double-refunds", () => {
  // Bulk E-Pin explicit terminal failure + duplicate retry
  const dbBe = makeMockDb(1750);
  const orderBe = makeProcessingOrder("ORD-BE-2001");
  const beFail = interpretBulkEpinOrderResponse({
    ok: true,
    status: 200,
    data: { ok: true, order: { id: "be-ext-99", status: "refunded", failure_reason: "Invalid Player ID" } }
  });
  assert.equal(beFail.outcome, "failed");
  assert.equal(beFail.explicitTerminal, true);

  const first = applyBulkEpinOutcome(dbBe, orderBe, beFail, { source: "webhook", autoBuyMode: true });
  assert.equal(first.refunded, true);
  assert.equal(orderBe.status, "Refunded");
  assert.equal(orderBe.walletRefunded, true);
  assert.ok(orderBe.refundedAt, "Expected refundedAt timestamp");
  assert.match(orderBe.refundTxId, /^REF-\d+-\d+$/);
  assert.equal(dbBe.users[0].walletBalance, 2000);
  assert.equal(dbBe.users[0].transactions.length, 1);
  assert.equal(dbBe.users[0].transactions[0].id, orderBe.refundTxId);

  // Duplicate webhook / retry MUST NOT credit wallet a second time
  const second = applyBulkEpinOutcome(dbBe, orderBe, beFail, { source: "webhook", autoBuyMode: true });
  assert.equal(second.refunded, false);
  assert.equal(dbBe.users[0].walletBalance, 2000);
  assert.equal(dbBe.users[0].transactions.length, 1);

  // CheapTools explicit terminal rejection (HTTP 400 out_of_stock with no orderId) + duplicate retry
  const dbCt = makeMockDb(1750);
  const orderCt = makeProcessingOrder("ORD-CT-2001");
  const ctFail = interpretCheapToolsResponse({
    ok: false,
    status: 400,
    sandbox: false,
    data: { success: false, error: "out_of_stock", message: "Variant out of stock" }
  });
  assert.equal(ctFail.outcome, "manual_review");
  assert.equal(ctFail.explicitTerminalFailure, true);

  const ctFirst = applyCheapToolsResultToOrder(orderCt, ctFail, {
    db: dbCt,
    failureStatus: "Processing",
    autoBuyMode: true
  });
  assert.equal(ctFirst.refunded, true);
  assert.equal(orderCt.status, "Refunded");
  assert.equal(orderCt.walletRefunded, true);
  assert.ok(orderCt.refundedAt);
  assert.match(orderCt.refundTxId, /^REF-\d+-\d+$/);
  assert.equal(dbCt.users[0].walletBalance, 2000);
  assert.equal(dbCt.users[0].transactions.length, 1);

  const ctSecond = applyCheapToolsResultToOrder(orderCt, ctFail, {
    db: dbCt,
    failureStatus: "Processing",
    autoBuyMode: true
  });
  assert.equal(ctSecond.refunded, false);
  assert.equal(dbCt.users[0].walletBalance, 2000);
  assert.equal(dbCt.users[0].transactions.length, 1);
});

test("(d) Production checkout blocks CheapTools sandbox mode with zero network calls and zero auto-refund", async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSandbox = process.env.CHEAPTOOLS_SANDBOX;
  const prevFetch = globalThis.fetch;
  let fetchCalled = false;

  process.env.NODE_ENV = "production";
  process.env.CHEAPTOOLS_SANDBOX = "true";
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("fetch must not be called when sandbox is blocked in production");
  };

  try {
    const res = await placeCheapToolsPurchase({
      birrDropOrderId: "ORD-PROD-9001",
      variantId: 360,
      quantity: 1,
      sandboxOverride: true
    });
    assert.equal(fetchCalled, false, "Expected zero network calls to /sandbox/purchase");
    assert.equal(res.ok, false);
    assert.equal(res.sandboxBlocked, true);
    assert.equal(res.status, 503);

    const interpreted = interpretCheapToolsResponse(res);
    assert.equal(interpreted.outcome, "pending");
    assert.equal(interpreted.explicitTerminalFailure, false);

    const db = makeMockDb(1750);
    const order = makeProcessingOrder("ORD-PROD-9001");
    const outcome = applyCheapToolsResultToOrder(order, interpreted, {
      db,
      failureStatus: "Processing",
      autoBuyMode: true
    });
    assert.equal(outcome?.refunded ?? false, false);
    assert.equal(order.status, "Processing");
    assert.equal(db.users[0].walletBalance, 1750);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevSandbox === undefined) delete process.env.CHEAPTOOLS_SANDBOX;
    else process.env.CHEAPTOOLS_SANDBOX = prevSandbox;
  }
});
