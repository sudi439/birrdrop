import assert from "node:assert/strict";
import test from "node:test";
import {
  FULFILLMENT_STATES,
  HOLD_REASONS,
  canTransitionToDispatching,
  isInsufficientSupplierBalanceError,
  runIdempotentOrderDispatch
} from "./orderDispatch.js";
import {
  buildBulkEpinOrderParams,
  createOrder as createBulkEpinOrder,
  executeBulkEpinFulfillmentForOrder,
  interpretBulkEpinOrderResponse
} from "./bulkepin.js";
import {
  executeCheapToolsFulfillmentForOrder,
  interpretCheapToolsResponse
} from "./cheaptools.js";
import { resetLocalIdempotencyKeysForTests } from "./db.js";

function createInMemoryDispatchDeps(initialOrders = []) {
  const db = {
    users: [{ telegramId: "546428556", walletBalance: 1000, transactions: [] }],
    products: [],
    orders: structuredClone(initialOrders)
  };
  const locks = new Set();
  const claims = new Map();

  return {
    db,
    claims,
    deps: {
      withRedisLock: async (key, _ttl, fn) => {
        if (locks.has(key)) return { locked: false };
        locks.add(key);
        try {
          const value = await fn();
          return { locked: true, value };
        } finally {
          locks.delete(key);
        }
      },
      claimRedisIdempotencyKey: async (key, token) => {
        if (claims.has(key)) {
          return { claimed: false, unavailable: false, duplicate: true };
        }
        claims.set(key, token);
        return { claimed: true, unavailable: false, duplicate: false };
      },
      releaseRedisIdempotencyKey: async (key, token) => {
        if (claims.get(key) === token) {
          claims.delete(key);
          return true;
        }
        return false;
      },
      mutateDb: async (mutator) => mutator(db),
      loadDb: async () => structuredClone(db)
    }
  };
}

test("1. Strict state machine enforces pending -> dispatching and blocks terminal/dispatched orders", () => {
  assert.equal(
    canTransitionToDispatching({ id: "ORD-1", status: "Processing", fulfillmentState: "pending" }).allowed,
    true
  );

  // Blocked once dispatching, processing, completed, or carrying any supplier order ID
  assert.equal(
    canTransitionToDispatching({ id: "ORD-1", status: "Processing", fulfillmentState: "dispatching" }).code,
    "ALREADY_DISPATCHING"
  );
  assert.equal(
    canTransitionToDispatching({ id: "ORD-1", status: "Processing", fulfillmentState: "processing" }).code,
    "ALREADY_DISPATCHED"
  );
  assert.equal(
    canTransitionToDispatching({ id: "ORD-1", status: "Delivered", fulfillmentState: "completed" }).code,
    "ORDER_TERMINAL"
  );
  assert.equal(
    canTransitionToDispatching({
      id: "ORD-1",
      status: "Processing",
      fulfillmentState: "pending",
      bulkepin: { orderId: "BE-999" }
    }).code,
    "SUPPLIER_ORDER_EXISTS"
  );

  // Legacy order with dispatchedAt and null bulkepin.orderId (e.g. post-timeout) is blocked
  assert.equal(
    canTransitionToDispatching({
      id: "ORD-LEGACY",
      status: "Processing",
      bulkepin: { orderId: null, dispatchedAt: "2027-01-01T09:41:45.000Z" }
    }).code,
    "ALREADY_DISPATCHED"
  );

  // Confirmed pre-creation failure allows explicit retry ONLY with allowRetryAfterPreCreationFailure: true
  const preCreateFailed = {
    id: "ORD-PREFAIL",
    status: "Processing",
    fulfillmentState: "failed",
    dispatchAttempts: 1,
    dispatchClaimedAt: "2027-01-01T09:41:45.000Z",
    dispatchFailedPreCreation: true
  };
  assert.equal(canTransitionToDispatching(preCreateFailed).allowed, false);
  assert.equal(
    canTransitionToDispatching(preCreateFailed, { allowRetryAfterPreCreationFailure: true }).allowed,
    true
  );
});

test("2. Concurrent dispatch calls for the same order invoke the supplier API strictly ONCE", async () => {
  resetLocalIdempotencyKeysForTests();
  const { db, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-PUBG-RACE-1",
      telegramId: "546428556",
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING,
      dispatchAttempts: 0
    }
  ]);

  let supplierCalls = 0;
  let stateSeenDuringSupplierCall = null;

  const invokeOnce = () =>
    runIdempotentOrderDispatch({
      orderId: "ORD-PUBG-RACE-1",
      vendor: "bulkepin",
      deps,
      dispatchFn: async () => {
        supplierCalls++;
        // Verify order was ALREADY persisted as `dispatching` BEFORE supplier HTTP call!
        stateSeenDuringSupplierCall = db.orders[0].fulfillmentState;
        await new Promise((r) => setTimeout(r, 25));
        return { supplierOrderId: "BE-PUBG-1001" };
      },
      finalizeFn: async ({ supplierOrderId }) => {
        db.orders[0].fulfillmentState = FULFILLMENT_STATES.COMPLETED;
        db.orders[0].status = "Delivered";
        db.orders[0].bulkepin = { orderId: supplierOrderId };
        return {
          order: db.orders[0],
          supplierOrderId,
          preCreationRejected: false
        };
      }
    });

  const [first, second] = await Promise.all([invokeOnce(), invokeOnce()]);
  assert.equal(supplierCalls, 1, "Supplier API must never be called twice concurrently");
  assert.equal(stateSeenDuringSupplierCall, FULFILLMENT_STATES.DISPATCHING);
  assert.equal([first.blocked, second.blocked].filter(Boolean).length, 1);
  assert.equal([first.ok, second.ok].filter(Boolean).length, 1);
});

test("3. Delayed retry (e.g. 22 min later) after timeout with NULL supplierOrderId is HARD-BLOCKED", async () => {
  resetLocalIdempotencyKeysForTests();
  const { db, claims, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-PUBG-TIMEOUT-22M",
      telegramId: "546428556",
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING,
      dispatchAttempts: 0,
      bulkepin: { orderId: null }
    }
  ]);

  let supplierCalls = 0;

  // Attempt 1: Supplier times out -> NO supplierOrderId returned -> order stays Processing
  const attempt1 = await runIdempotentOrderDispatch({
    orderId: "ORD-PUBG-TIMEOUT-22M",
    vendor: "bulkepin",
    deps,
    dispatchFn: async () => {
      supplierCalls++;
      return { timedOut: true, supplierOrderId: null };
    },
    finalizeFn: async () => {
      db.orders[0].fulfillmentState = FULFILLMENT_STATES.PROCESSING;
      db.orders[0].status = "Processing";
      return {
        order: db.orders[0],
        supplierOrderId: null,
        preCreationRejected: false
      };
    }
  });

  assert.equal(attempt1.ok, true);
  assert.equal(attempt1.claimReleased, false, "Claim MUST stay set after ambiguous timeout");
  assert.equal(claims.size, 1, "7-day Redis idempotency claim must remain active");

  // Attempt 2 (~22 min later, execution lock expired, admin or worker tries again with retry flag)
  const attempt2 = await runIdempotentOrderDispatch({
    orderId: "ORD-PUBG-TIMEOUT-22M",
    vendor: "bulkepin",
    allowRetryAfterPreCreationFailure: true,
    deps,
    dispatchFn: async () => {
      supplierCalls++;
      return { supplierOrderId: "BE-DUPLICATE-NEVER" };
    },
    finalizeFn: async () => ({ order: db.orders[0] })
  });

  assert.equal(attempt2.blocked, true);
  assert.equal(attempt2.alreadyDispatched, true);
  assert.equal(attempt2.status, 409);
  assert.equal(attempt2.code, "ALREADY_DISPATCHED");
  assert.equal(supplierCalls, 1, "Supplier API must NOT be called a second time after ambiguous timeout");
});

test("4. Fail-closed on Redis outage: refuses supplier dispatch if idempotency claim is unavailable", async () => {
  const { db, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-REDIS-DOWN",
      telegramId: "546428556",
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING
    }
  ]);

  let supplierCalls = 0;
  const res = await runIdempotentOrderDispatch({
    orderId: "ORD-REDIS-DOWN",
    vendor: "bulkepin",
    deps: {
      ...deps,
      claimRedisIdempotencyKey: async () => ({
        claimed: false,
        unavailable: true,
        duplicate: false
      })
    },
    dispatchFn: async () => {
      supplierCalls++;
      return {};
    },
    finalizeFn: async () => ({ order: db.orders[0] })
  });

  assert.equal(res.blocked, true);
  assert.equal(res.unavailable, true);
  assert.equal(res.status, 503);
  assert.equal(res.code, "STORAGE_BUSY");
  assert.equal(supplierCalls, 0, "Must NEVER call supplier when Redis claim fails");
});

test("5. Deterministic pre-creation rejection (HTTP 422, no supplierOrderId) releases claim for safe retry", async () => {
  const { db, claims, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-422-RETRY",
      telegramId: "546428556",
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING
    }
  ]);

  let supplierCalls = 0;
  const first = await runIdempotentOrderDispatch({
    orderId: "ORD-422-RETRY",
    vendor: "bulkepin",
    deps,
    dispatchFn: async () => {
      supplierCalls++;
      return { status: 422 };
    },
    finalizeFn: async () => {
      db.orders[0].fulfillmentState = FULFILLMENT_STATES.FAILED;
      db.orders[0].dispatchFailedPreCreation = true;
      return {
        order: db.orders[0],
        supplierOrderId: null,
        preCreationRejected: true
      };
    }
  });

  assert.equal(first.ok, true);
  assert.equal(first.claimReleased, true);
  assert.equal(claims.size, 0);

  const second = await runIdempotentOrderDispatch({
    orderId: "ORD-422-RETRY",
    vendor: "bulkepin",
    allowRetryAfterPreCreationFailure: true,
    deps,
    dispatchFn: async () => {
      supplierCalls++;
      return { supplierOrderId: "BE-RETRY-OK" };
    },
    finalizeFn: async ({ supplierOrderId }) => {
      db.orders[0].fulfillmentState = FULFILLMENT_STATES.COMPLETED;
      db.orders[0].status = "Delivered";
      db.orders[0].bulkepin = { orderId: supplierOrderId };
      return {
        order: db.orders[0],
        supplierOrderId,
        preCreationRejected: false
      };
    }
  });

  assert.equal(second.ok, true);
  assert.equal(supplierCalls, 2);
  assert.equal(db.orders[0].fulfillmentState, FULFILLMENT_STATES.COMPLETED);
});

test("6. Bulk E-Pin createOrder sends Idempotency-Key header + body and performs ZERO automatic retries on 503/timeout", async () => {
  const prevKey = process.env.BULK_EPIN_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.BULK_EPIN_API_KEY = "test_bulkepin_key_never_logged";

  let fetchCalls = 0;
  let capturedHeaders = null;
  let capturedBody = null;

  try {
    globalThis.fetch = async (_url, opts) => {
      fetchCalls++;
      capturedHeaders = opts.headers;
      capturedBody = JSON.parse(opts.body);
      return {
        ok: false,
        status: 503,
        text: async () => JSON.stringify({ error: "Upstream 503" })
      };
    };

    const payload = buildBulkEpinOrderParams(
      { kind: "topups", productKey: "pubg_mobile_auto", offerId: "60_uc", fieldKey: "player_id" },
      { targetAccount: "5123456789", quantity: 1, birrDropOrderId: "ORD-PUBG-NO-RETRY" }
    );
    const apiRes = await createBulkEpinOrder(payload);
    const interpreted = interpretBulkEpinOrderResponse(apiRes);

    assert.equal(fetchCalls, 1, "POST /orders MUST NOT auto-retry on HTTP 503");
    assert.equal(capturedHeaders["Idempotency-Key"], "birrdrop-ORD-PUBG-NO-RETRY");
    assert.equal(capturedBody.idempotency_key, "birrdrop-ORD-PUBG-NO-RETRY");
    assert.equal(interpreted.outcome, "processing");
    assert.equal(interpreted.transient, true);

    // Also verify zero retries on AbortError (timeout)
    fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      const err = new Error("Request aborted");
      err.name = "AbortError";
      throw err;
    };
    const timeoutRes = await createBulkEpinOrder(payload);
    assert.equal(fetchCalls, 1, "POST /orders MUST NOT auto-retry on timeout");
    assert.equal(timeoutRes.transient, true);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.BULK_EPIN_API_KEY;
    else process.env.BULK_EPIN_API_KEY = prevKey;
  }
});

test("7. Bulk E-Pin insufficient_balance holds order without refund, releases claim for single manual retry, then permanently locks", async () => {
  resetLocalIdempotencyKeysForTests();
  const { db, claims, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-BE-LOWBAL-1",
      telegramId: "546428556",
      productId: "pubg-mobile",
      packageId: "uc-60",
      productName: "PUBG Mobile",
      packageLabel: "60 UC",
      priceEtb: 250,
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING,
      holdReason: null,
      dispatchAttempts: 0,
      walletRefunded: false,
      refundedAt: null,
      refundTxId: null,
      bulkepin: {
        kind: "topups",
        productKey: "pubg_mobile_auto",
        offerId: "uc_60",
        orderId: null,
        status: "pending"
      }
    }
  ]);

  let supplierCalls = 0;
  let toppedUp = false;
  const mapping = {
    enabled: true,
    kind: "topups",
    productKey: "pubg_mobile_auto",
    offerId: "uc_60",
    fieldKey: "player_id"
  };

  const mockCreateOrder = async () => {
    supplierCalls++;
    if (!toppedUp) {
      return {
        ok: false,
        status: 402,
        transient: false,
        data: { ok: false, error: "insufficient_balance", message: "Insufficient reseller balance" }
      };
    }
    await new Promise((r) => setTimeout(r, 20));
    return {
      ok: true,
      status: 200,
      transient: false,
      data: {
        ok: true,
        order: {
          id: "BE-TOPUP-9001",
          status: "completed"
        }
      }
    };
  };

  // Step 1: Initial auto-buy encounters pre-creation insufficient_balance
  const first = await executeBulkEpinFulfillmentForOrder("ORD-BE-LOWBAL-1", mapping, "5123456789", {
    autoBuyMode: true,
    telegramId: "546428556",
    dispatchDeps: { ...deps, createOrder: mockCreateOrder, skipNotifications: true }
  });

  assert.equal(supplierCalls, 1);
  assert.equal(first.held, true);
  assert.equal(first.refunded, false, "MUST NOT auto-refund buyer ETB on insufficient supplier balance");
  assert.equal(first.claimReleased, true, "Must release 7-day claim ONLY on confirmed pre-creation rejection");
  assert.equal(claims.size, 0, "Claim key should be released so single manual admin retry can run");

  const heldOrder = db.orders[0];
  assert.equal(heldOrder.status, "Processing", "Buyer should see normal Processing status");
  assert.equal(heldOrder.fulfillmentState, FULFILLMENT_STATES.PENDING);
  assert.equal(heldOrder.holdReason, HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE);
  assert.equal(heldOrder.autoBuyFailed, true);
  assert.equal(heldOrder.autoBuyError, "Insufficient supplier balance");
  assert.equal(heldOrder.dispatchFailedPreCreation, true);
  assert.equal(heldOrder.walletRefunded, false);
  assert.equal(heldOrder.refundedAt, null);
  assert.equal(db.users[0].walletBalance, 1000, "Buyer wallet balance must remain untouched");
  assert.equal(db.users[0].transactions.length, 0);

  // Automatic/background dispatch without explicit admin retry flag MUST stay blocked
  const autoCheck = canTransitionToDispatching(heldOrder);
  assert.equal(autoCheck.allowed, false);
  assert.equal(autoCheck.code, "HELD_INSUFFICIENT_BALANCE");

  // Step 2: Admin tops up Bulk E-Pin balance and clicks Approve & Dispatch twice concurrently
  toppedUp = true;
  const invokeAdminRetry = () =>
    executeBulkEpinFulfillmentForOrder("ORD-BE-LOWBAL-1", mapping, "5123456789", {
      autoBuyMode: false,
      telegramId: "546428556",
      allowRetryAfterPreCreationFailure: true,
      dispatchDeps: { ...deps, createOrder: mockCreateOrder, skipNotifications: true }
    });

  const [retryA, retryB] = await Promise.all([invokeAdminRetry(), invokeAdminRetry()]);
  assert.equal(supplierCalls, 2, "Manual retry must invoke supplier strictly ONCE even on double-click");
  assert.equal([retryA.blocked, retryB.blocked].filter(Boolean).length, 1);
  assert.equal(claims.size, 1, "7-day claim key must stay permanently locked after manual dispatch");

  assert.equal(db.orders[0].status, "Delivered");
  assert.equal(db.orders[0].fulfillmentState, FULFILLMENT_STATES.COMPLETED);
  assert.equal(db.orders[0].holdReason, null);
  assert.equal(db.orders[0].autoBuyFailed, false);
  assert.equal(db.orders[0].autoBuyError, null);
  assert.equal(db.orders[0].bulkepin.orderId, "BE-TOPUP-9001");

  // Step 3: Delayed retry later MUST be hard-blocked with 409 ALREADY_DISPATCHED
  const delayedRetry = await invokeAdminRetry();
  assert.equal(delayedRetry.blocked, true);
  assert.equal(delayedRetry.alreadyDispatched, true);
  assert.equal(delayedRetry.status, 409);
  assert.equal(delayedRetry.code, "ALREADY_DISPATCHED");
  assert.equal(supplierCalls, 2, "Delayed retry must NEVER dispatch a second time");
});

test("8. CheapTools insufficient_balance holds order without refund, releases claim, and permanently locks after manual top-up retry (including on 503 timeout)", async () => {
  resetLocalIdempotencyKeysForTests();
  const { db, claims, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-CT-LOWBAL-1",
      telegramId: "546428556",
      productId: "gemini-pro-18m",
      packageId: "18m",
      productName: "Gemini AI Pro",
      packageLabel: "18 Months",
      priceEtb: 1450,
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING,
      holdReason: null,
      dispatchAttempts: 0,
      walletRefunded: false,
      refundedAt: null,
      refundTxId: null,
      cheaptools: {
        variantId: 360,
        quantity: 1,
        orderId: null,
        status: "pending"
      }
    }
  ]);

  let supplierCalls = 0;
  let mode = "low_balance";

  const mockCheapToolsPurchase = async () => {
    supplierCalls++;
    if (mode === "low_balance") {
      return {
        ok: false,
        status: 400,
        sandbox: false,
        data: {
          success: false,
          error: "insufficient_balance",
          message: "Insufficient balance in CheapTools reseller wallet"
        }
      };
    }
    await new Promise((r) => setTimeout(r, 20));
    return {
      ok: true,
      status: 200,
      sandbox: false,
      data: {
        success: true,
        data: {
          order_id: "CT-TOPUP-777",
          status: "completed",
          deliveries: [{ status: "delivered", delivered_code: "CT-CRED-ABC-123" }]
        }
      }
    };
  };

  // Step 1: Checkout auto-buy fails with HTTP 400 insufficient_balance (no order_id)
  const first = await executeCheapToolsFulfillmentForOrder("ORD-CT-LOWBAL-1", 360, {
    quantity: 1,
    customerEmail: "buyer@example.com",
    failureStatus: "Processing",
    autoBuyMode: true,
    telegramId: "546428556",
    dispatchDeps: { ...deps, placeCheapToolsPurchase: mockCheapToolsPurchase }
  });

  assert.equal(supplierCalls, 1);
  assert.equal(first.held, true);
  assert.equal(first.refunded, false, "MUST NOT auto-refund buyer ETB on CheapTools insufficient_balance");
  assert.equal(first.claimReleased, true, "Must release 7-day claim ONLY on confirmed pre-creation rejection");
  assert.equal(claims.size, 0);

  const heldOrder = db.orders[0];
  assert.equal(heldOrder.status, "Processing");
  assert.equal(heldOrder.fulfillmentState, FULFILLMENT_STATES.PENDING);
  assert.equal(heldOrder.holdReason, HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE);
  assert.equal(heldOrder.autoBuyFailed, true);
  assert.equal(heldOrder.autoBuyError, "Insufficient supplier balance");
  assert.equal(heldOrder.dispatchFailedPreCreation, true);
  assert.equal(heldOrder.walletRefunded, false);
  assert.equal(db.users[0].walletBalance, 1000, "Buyer wallet balance must remain untouched");
  assert.equal(db.users[0].transactions.length, 0);

  // Step 2: Admin tops up and triggers concurrent manual dispatch
  mode = "success";
  const invokeAdminRetry = () =>
    executeCheapToolsFulfillmentForOrder("ORD-CT-LOWBAL-1", 360, {
      quantity: 1,
      customerEmail: "buyer@example.com",
      failureStatus: "approved_failed",
      autoBuyMode: false,
      telegramId: "546428556",
      allowRetryAfterPreCreationFailure: true,
      dispatchDeps: { ...deps, placeCheapToolsPurchase: mockCheapToolsPurchase }
    });

  const [res1, res2] = await Promise.all([invokeAdminRetry(), invokeAdminRetry()]);
  assert.equal(supplierCalls, 2);
  assert.equal([res1.blocked, res2.blocked].filter(Boolean).length, 1);
  assert.equal(claims.size, 1, "7-day claim key must stay permanently locked after manual dispatch");
  assert.equal(db.orders[0].status, "Delivered");
  assert.equal(db.orders[0].fulfillmentState, FULFILLMENT_STATES.COMPLETED);
  assert.equal(db.orders[0].holdReason, null);
  assert.equal(db.orders[0].autoBuyFailed, false);
  assert.equal(db.orders[0].voucherCode, "CT-CRED-ABC-123");
  assert.equal(db.orders[0].cheaptoolsOrderId, "CT-TOPUP-777");

  // Step 3: Delayed retry MUST be hard-blocked
  const delayed = await invokeAdminRetry();
  assert.equal(delayed.blocked, true);
  assert.equal(delayed.alreadyDispatched, true);
  assert.equal(delayed.status, 409);
  assert.equal(supplierCalls, 2);

  // Step 4: Verify manual retry that hits a transient 503 stays permanently locked (never re-dispatches)
  const { db: db503, claims: claims503, deps: deps503 } = createInMemoryDispatchDeps([
    {
      id: "ORD-CT-LOWBAL-503",
      telegramId: "546428556",
      priceEtb: 1450,
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING,
      holdReason: HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE,
      dispatchAttempts: 1,
      dispatchFailedPreCreation: true,
      autoBuyFailed: true,
      autoBuyError: "Insufficient supplier balance",
      walletRefunded: false,
      cheaptools: { variantId: 360, quantity: 1, orderId: null, status: "held_insufficient_balance" }
    }
  ]);

  let calls503 = 0;
  const retry503 = () =>
    executeCheapToolsFulfillmentForOrder("ORD-CT-LOWBAL-503", 360, {
      quantity: 1,
      failureStatus: "Processing",
      autoBuyMode: true,
      telegramId: "546428556",
      allowRetryAfterPreCreationFailure: true,
      dispatchDeps: {
        ...deps503,
        placeCheapToolsPurchase: async () => {
          calls503++;
          return { ok: false, status: 503, sandbox: false, data: { error: "upstream_503" } };
        }
      }
    });

  const first503 = await retry503();
  assert.equal(calls503, 1);
  assert.equal(first503.claimReleased, false, "Claim MUST stay locked when manual retry hits HTTP 503");
  assert.equal(claims503.size, 1);
  assert.equal(db503.orders[0].fulfillmentState, FULFILLMENT_STATES.PROCESSING);
  assert.equal(db503.orders[0].holdReason, null);
  assert.equal(db503.orders[0].walletRefunded, false);

  const second503 = await retry503();
  assert.equal(second503.blocked, true);
  assert.equal(second503.status, 409);
  assert.equal(calls503, 1, "Must NEVER dispatch again after ambiguous 503 during manual retry");
});

test("9. Classifier strictly distinguishes pre-creation insufficient_balance from transient/order-created/non-balance errors", () => {
  // Deterministic pre-creation balance rejections -> true
  assert.equal(
    isInsufficientSupplierBalanceError({ status: 402, error: "", message: "" }),
    true
  );
  assert.equal(
    isInsufficientSupplierBalanceError({ status: 400, code: "insufficient_balance" }),
    true
  );
  assert.equal(
    isInsufficientSupplierBalanceError({ status: 422, message: "Not enough balance to pay" }),
    true
  );

  // Never classify when supplierOrderId already exists
  assert.equal(
    isInsufficientSupplierBalanceError({
      status: 402,
      code: "insufficient_balance",
      supplierOrderId: "BE-123"
    }),
    false
  );

  // Never classify transient 5xx, 429, 401, or network errors (status 0)
  for (const status of [0, 401, 429, 500, 502, 503, 504]) {
    assert.equal(
      isInsufficientSupplierBalanceError({ status, error: "insufficient_balance" }),
      false,
      `HTTP ${status} must never be treated as pre-creation insufficient balance`
    );
  }

  // Non-balance deterministic rejections remain non-held (so out_of_stock / invalid ID still refund)
  assert.equal(
    isInsufficientSupplierBalanceError({ status: 400, code: "out_of_stock", message: "Variant out of stock" }),
    false
  );
  const ct402 = interpretCheapToolsResponse({
    ok: false,
    status: 402,
    sandbox: false,
    data: { success: false, error: "insufficient_balance" }
  });
  assert.equal(ct402.outcome, "held");
  assert.equal(ct402.holdReason, HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE);
  assert.equal(ct402.preCreationRejected, true);
  assert.equal(ct402.explicitTerminalFailure, false);
});

test("10. CheapTools finalizeFn recovers a missing order from preTransition snapshot and persists a 7-day Redis dispatch receipt", async () => {
  const { db, claims, deps } = createInMemoryDispatchDeps([
    {
      id: "ORD-CT-RECOVER-1",
      telegramId: "1048065156",
      productName: "Adobe Express 12M",
      priceEtb: 500,
      status: "Processing",
      fulfillmentState: FULFILLMENT_STATES.PENDING,
      dispatchAttempts: 0,
      walletRefunded: false,
      cheaptools: { variantId: 544, quantity: 1, orderId: null, status: "pending" }
    }
  ]);

  const savedReceipts = new Map();
  const res = await executeCheapToolsFulfillmentForOrder("ORD-CT-RECOVER-1", 544, {
    quantity: 1,
    customerEmail: "buyer@example.com",
    failureStatus: "Processing",
    autoBuyMode: true,
    telegramId: "1048065156",
    dispatchDeps: {
      ...deps,
      setRedisDurableJson: async (key, value, ttl) => {
        savedReceipts.set(key, { value, ttl });
        return true;
      },
      placeCheapToolsPurchase: async () => {
        // Simulate a catastrophic external wipe removing ORD-CT-RECOVER-1 mid-flight while CheapTools succeeds
        db.orders = [];
        return {
          ok: true,
          status: 200,
          sandbox: false,
          data: {
            success: true,
            data: {
              order_id: "CT-2701-RECOVERED",
              status: "completed",
              total: 0.27,
              deliveries: [{ delivered_code: "https://redeem.adobe.com/recovered-link" }]
            }
          }
        };
      }
    }
  });

  assert.equal(res.blocked, undefined);
  assert.equal(res.order.id, "ORD-CT-RECOVER-1");
  assert.equal(res.order.status, "Delivered");
  assert.equal(res.order.cheaptoolsOrderId, "CT-2701-RECOVERED");
  assert.equal(res.order.voucherCode, "https://redeem.adobe.com/recovered-link");
  assert.equal(db.orders.length, 1, "Recovered order must be re-inserted into db.orders");
  assert.equal(db.orders[0].cheaptoolsOrderId, "CT-2701-RECOVERED");
  assert.equal(claims.size, 1, "7-day dispatch claim key must stay locked");

  const receipt = savedReceipts.get("birrdrop:dispatch:result:ORD-CT-RECOVER-1");
  assert.ok(receipt, "Expected 7-day durable Redis dispatch receipt");
  assert.equal(receipt.value.supplierOrderId, "CT-2701-RECOVERED");
  assert.equal(receipt.value.vendor, "cheaptools");
  assert.equal(receipt.value.status, "Delivered");
});
