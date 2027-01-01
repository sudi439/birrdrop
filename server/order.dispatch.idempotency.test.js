import assert from "node:assert/strict";
import test from "node:test";
import {
  FULFILLMENT_STATES,
  canTransitionToDispatching,
  runIdempotentOrderDispatch
} from "./orderDispatch.js";
import {
  buildBulkEpinOrderParams,
  createOrder as createBulkEpinOrder,
  interpretBulkEpinOrderResponse
} from "./bulkepin.js";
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
