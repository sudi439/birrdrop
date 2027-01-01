import crypto from "crypto";
import {
  claimRedisIdempotencyKey as defaultClaimRedisIdempotencyKey,
  loadDb as defaultLoadDb,
  mutateDb as defaultMutateDb,
  releaseRedisIdempotencyKey as defaultReleaseRedisIdempotencyKey,
  setRedisDurableJson as defaultSetRedisDurableJson,
  withRedisLock as defaultWithRedisLock
} from "./db.js";

export const FULFILLMENT_STATES = Object.freeze({
  PENDING: "pending",
  DISPATCHING: "dispatching",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed"
});

export const HOLD_REASONS = Object.freeze({
  INSUFFICIENT_SUPPLIER_BALANCE: "insufficient_supplier_balance"
});

export const ORDER_DISPATCH_LOCK_TTL_SEC = 60;
export const ORDER_DISPATCH_CLAIM_TTL_SEC = 7 * 86_400; // 7 days

/**
 * Classifies an explicit, deterministic pre-creation insufficient/low supplier balance rejection.
 * Never returns true when a supplier order ID already exists or on transient/5xx/429/401 responses.
 */
export function isInsufficientSupplierBalanceError({
  status = 0,
  code = "",
  error = "",
  message = "",
  supplierOrderId = null
} = {}) {
  if (String(supplierOrderId || "").trim()) return false;
  const httpStatus = Number(status || 0);
  if (
    !Number.isFinite(httpStatus) ||
    httpStatus <= 0 ||
    httpStatus >= 500 ||
    httpStatus === 429 ||
    httpStatus === 401
  ) {
    return false;
  }
  if (httpStatus === 402) return true;
  const combined = `${code || ""} ${error || ""} ${message || ""}`.trim().toLowerCase();
  if (!combined) return false;
  if (/\b(?:insufficient_balance|insufficient_funds|low_balance)\b/i.test(combined)) {
    return true;
  }
  return /\b(?:insufficient[\s_-]*(?:supplier[\s_-]*)?(?:balance|funds|credit)|low[\s_-]*(?:supplier[\s_-]*)?balance|not[\s_-]*enough[\s_-]*(?:balance|funds|credit)|balance[\s_-]*(?:is[\s_-]*)?(?:too[\s_-]*low|insufficient|exceeded))\b/i.test(
    combined
  );
}

export function getExistingSupplierOrderId(order) {
  if (!order || typeof order !== "object") return null;
  const candidate =
    order.bulkepin?.orderId ||
    order.bulkepinOrderId ||
    order.fazercards?.orderId ||
    order.cheaptoolsOrderId ||
    order.cheaptools?.orderId ||
    null;
  const clean = String(candidate || "").trim();
  return clean || null;
}

/**
 * Strict order fulfillment state-machine guard.
 *
 * Allowed lifecycle:
 *   pending -> dispatching -> processing | completed | failed
 *
 * Rules:
 * - Never dispatch a terminal order (Delivered / Completed / Refunded / Cancelled / completed).
 * - Never dispatch an order that already has a supplier order ID on ANY vendor.
 * - Never dispatch an order already in `dispatching` or `processing`.
 * - Never re-dispatch an order that already claimed a supplier dispatch (`dispatchClaimedAt` or
 *   `dispatchAttempts > 0`) UNLESS `allowRetryAfterPreCreationFailure === true` AND the prior
 *   attempt recorded an explicit deterministic pre-creation rejection
 *   (`fulfillmentState === "failed" && dispatchFailedPreCreation === true`).
 */
export function canTransitionToDispatching(
  order,
  { allowRetryAfterPreCreationFailure = false } = {}
) {
  if (!order || typeof order !== "object") {
    return { allowed: false, code: "ORDER_NOT_FOUND", reason: "Order not found." };
  }

  const status = String(order.status || "").trim();
  if (
    status === "Delivered" ||
    status === "Completed" ||
    status === "Refunded" ||
    status === "Cancelled" ||
    order.walletRefunded === true
  ) {
    return {
      allowed: false,
      code: "ORDER_TERMINAL",
      reason: `Order is already ${status || "finalized"} and cannot be dispatched again.`
    };
  }

  const existingSupplierId = getExistingSupplierOrderId(order);
  if (existingSupplierId) {
    return {
      allowed: false,
      code: "SUPPLIER_ORDER_EXISTS",
      supplierOrderId: existingSupplierId,
      reason: `Order was already dispatched to supplier (${existingSupplierId}). Check order status instead of re-sending.`
    };
  }

  const state = String(order.fulfillmentState || "").trim().toLowerCase();
  if (state === FULFILLMENT_STATES.COMPLETED) {
    return {
      allowed: false,
      code: "ORDER_TERMINAL",
      reason: "Order fulfillment is already completed."
    };
  }
  if (state === FULFILLMENT_STATES.DISPATCHING) {
    return {
      allowed: false,
      code: "ALREADY_DISPATCHING",
      reason: "Order dispatch is already in progress or unconfirmed. Check supplier dashboard before taking manual action."
    };
  }
  if (state === FULFILLMENT_STATES.PROCESSING) {
    return {
      allowed: false,
      code: "ALREADY_DISPATCHED",
      reason: "Order was already dispatched to supplier and is awaiting confirmation."
    };
  }

  const isHeldForSupplierBalance =
    order.holdReason === HOLD_REASONS.INSUFFICIENT_SUPPLIER_BALANCE;

  if (isHeldForSupplierBalance && allowRetryAfterPreCreationFailure !== true) {
    return {
      allowed: false,
      code: "HELD_INSUFFICIENT_BALANCE",
      reason: "Order is held awaiting supplier balance top-up and manual admin dispatch."
    };
  }

  const confirmedPreCreationRetryAllowed =
    allowRetryAfterPreCreationFailure === true &&
    order.dispatchFailedPreCreation === true &&
    (state === FULFILLMENT_STATES.FAILED ||
      (state === FULFILLMENT_STATES.PENDING && isHeldForSupplierBalance));

  if (state === FULFILLMENT_STATES.FAILED && !confirmedPreCreationRetryAllowed) {
    return {
      allowed: false,
      code: "ALREADY_FAILED",
      reason: "Order already failed after dispatch attempt; verify supplier dashboard before manual intervention."
    };
  }

  const hadPriorDispatchAttempt = Boolean(
    order.dispatchClaimedAt ||
      Number(order.dispatchAttempts || 0) > 0 ||
      order.bulkepin?.dispatchedAt ||
      order.bulkepin?.submittedAt ||
      order.fazercards?.dispatchedAt ||
      order.cheaptools?.dispatchedAt
  );
  if (hadPriorDispatchAttempt && !confirmedPreCreationRetryAllowed) {
    return {
      allowed: false,
      code: "ALREADY_DISPATCHED",
      reason: "Order already has a prior supplier dispatch attempt without a confirmed pre-creation rejection."
    };
  }

  return { allowed: true };
}

export function resolveNextFulfillmentState(outcome) {
  const norm = String(outcome || "").trim().toLowerCase();
  if (norm === "delivered" || norm === "completed") {
    return FULFILLMENT_STATES.COMPLETED;
  }
  if (norm === "held") {
    return FULFILLMENT_STATES.PENDING;
  }
  if (norm === "failed") {
    return FULFILLMENT_STATES.FAILED;
  }
  return FULFILLMENT_STATES.PROCESSING;
}

/**
 * Atomic, fail-closed supplier dispatch coordinator.
 *
 * Guarantees the supplier order-creation API (`dispatchFn`) can NEVER be invoked twice
 * for the same BirrDrop order ID, even across concurrent serverless invocations, timeouts,
 * Vercel 30s kills, Redis write hiccups, webhooks, pollers, or delayed admin retries:
 *
 *   1. Acquires short-TTL execution mutex `birrdrop:lock:order-dispatch:<orderId>` (fail-closed).
 *   2. Acquires 7-day persistent idempotency claim `birrdrop:dispatch:claimed:<orderId>` via
 *      atomic Redis `SET NX EX` (fail-closed).
 *   3. Atomically verifies & transitions DB state `pending -> dispatching` BEFORE calling `dispatchFn`.
 *   4. Invokes `dispatchFn` ONCE (zero automatic HTTP retries).
 *   5. Transitions DB state `dispatching -> completed | processing | failed` via `finalizeFn`.
 *      The 7-day claim key is ONLY released if `finalizeFn` explicitly confirms a deterministic
 *      pre-creation rejection (`preCreationRejected === true && !supplierOrderId`). On timeouts,
 *      5xx, ambiguous responses, crashes, or accepted orders, the claim key STAYS SET.
 */
export async function runIdempotentOrderDispatch({
  orderId,
  vendor = "supplier",
  allowRetryAfterPreCreationFailure = false,
  onBeforeDispatch = null,
  dispatchFn,
  finalizeFn,
  deps = {}
} = {}) {
  const cleanOrderId = String(orderId || "").trim();
  const cleanVendor = String(vendor || "supplier").trim().toLowerCase();
  if (!cleanOrderId) {
    return { ok: false, blocked: true, status: 400, code: "INVALID_ORDER_ID", error: "Order ID is required." };
  }
  if (typeof dispatchFn !== "function" || typeof finalizeFn !== "function") {
    throw new Error("runIdempotentOrderDispatch requires dispatchFn and finalizeFn.");
  }

  const withRedisLock = deps.withRedisLock || defaultWithRedisLock;
  const claimRedisIdempotencyKey = deps.claimRedisIdempotencyKey || defaultClaimRedisIdempotencyKey;
  const releaseRedisIdempotencyKey = deps.releaseRedisIdempotencyKey || defaultReleaseRedisIdempotencyKey;
  const setRedisDurableJson = deps.setRedisDurableJson || defaultSetRedisDurableJson;
  const mutateDb = deps.mutateDb || defaultMutateDb;
  const loadDb = deps.loadDb || defaultLoadDb;

  const safeOrderKey = cleanOrderId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const execLockKey = `birrdrop:lock:order-dispatch:${safeOrderKey}`;
  const claimKey = `birrdrop:dispatch:claimed:${safeOrderKey}`;
  const dispatchToken = `dsp-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;

  const lockRes = await withRedisLock(execLockKey, ORDER_DISPATCH_LOCK_TTL_SEC, async () => {
    // Layer 2: Persistent atomic single-dispatch claim (SET NX EX 7d) BEFORE touching supplier
    const claim = await claimRedisIdempotencyKey(claimKey, dispatchToken, ORDER_DISPATCH_CLAIM_TTL_SEC);
    if (claim.unavailable) {
      console.error(
        `[order-dispatch] blocked_storage_busy orderId=${cleanOrderId} vendor=${cleanVendor} reason=claim_unavailable`
      );
      return {
        ok: false,
        blocked: true,
        unavailable: true,
        status: 503,
        code: "STORAGE_BUSY",
        error: "Storage temporarily busy — refusing supplier dispatch to prevent duplicates."
      };
    }
    if (!claim.claimed) {
      const snap = await loadDb({ bypassCache: true }).catch(() => null);
      const existingOrder = snap?.orders?.find((o) => String(o.id) === cleanOrderId) || null;
      const existingUser = existingOrder
        ? snap?.users?.find((u) => String(u.telegramId) === String(existingOrder.telegramId))
        : null;
      console.warn(
        `[order-dispatch] duplicate_blocked orderId=${cleanOrderId} vendor=${cleanVendor} existingStatus=${existingOrder?.status || "unknown"} existingFulfillmentState=${existingOrder?.fulfillmentState || "unknown"} supplierOrderId=${getExistingSupplierOrderId(existingOrder) || "none"}`
      );
      return {
        ok: false,
        blocked: true,
        alreadyDispatched: true,
        status: 409,
        code: "ALREADY_DISPATCHED",
        order: existingOrder,
        walletBalance: existingUser ? existingUser.walletBalance : null,
        error: "Order was already dispatched to supplier. Check supplier status instead of re-sending."
      };
    }

    // Layer 3: Strict persistent DB state transition pending -> dispatching BEFORE calling supplier
    let preTransition;
    try {
      preTransition = await mutateDb((db) => {
        const order = (db.orders || []).find((o) => String(o.id) === cleanOrderId);
        if (!order) {
          return { save: false, allowed: false, status: 404, code: "ORDER_NOT_FOUND", error: "Order not found." };
        }
        const check = canTransitionToDispatching(order, { allowRetryAfterPreCreationFailure });
        if (!check.allowed) {
          const user = (db.users || []).find((u) => String(u.telegramId) === String(order.telegramId));
          return {
            save: false,
            allowed: false,
            status: 409,
            code: check.code,
            error: check.reason,
            order,
            walletBalance: user ? user.walletBalance : null
          };
        }

        const nowIso = new Date().toISOString();
        order.fulfillmentState = FULFILLMENT_STATES.DISPATCHING;
        order.dispatchToken = dispatchToken;
        order.dispatchClaimedAt = nowIso;
        order.dispatchVendor = cleanVendor;
        order.dispatchAttempts = (Number(order.dispatchAttempts) || 0) + 1;
        order.dispatchFailedPreCreation = false;
        order.holdReason = null;
        order.status = "Processing";
        order.processingAt = order.processingAt || nowIso;

        if (typeof onBeforeDispatch === "function") {
          const hookRes = onBeforeDispatch(db, order, nowIso);
          if (hookRes && hookRes.error) {
            return {
              save: false,
              allowed: false,
              status: hookRes.status || 400,
              code: hookRes.code || "PRE_DISPATCH_REJECTED",
              error: hookRes.error,
              releaseClaim: true
            };
          }
        }

        return {
          save: true,
          allowed: true,
          order: structuredClone(order)
        };
      });
    } catch (err) {
      // Failed BEFORE reaching supplier -> safe to release our newly-acquired claim token
      await releaseRedisIdempotencyKey(claimKey, dispatchToken).catch(() => {});
      console.error(
        `[order-dispatch] pre_transition_failed orderId=${cleanOrderId} vendor=${cleanVendor} err=${err?.message || err}`
      );
      return {
        ok: false,
        blocked: true,
        unavailable: true,
        status: 503,
        code: "STORAGE_BUSY",
        error: "Could not lock order state before dispatch. Please retry."
      };
    }

    if (!preTransition?.allowed) {
      const keepClaim =
        preTransition?.code === "ALREADY_DISPATCHED" ||
        preTransition?.code === "ALREADY_DISPATCHING" ||
        preTransition?.code === "SUPPLIER_ORDER_EXISTS";
      if (!keepClaim || preTransition?.releaseClaim) {
        await releaseRedisIdempotencyKey(claimKey, dispatchToken).catch(() => {});
      }
      return {
        ok: false,
        blocked: true,
        alreadyDispatched: preTransition?.status === 409,
        status: preTransition?.status || 409,
        code: preTransition?.code || "DISPATCH_BLOCKED",
        order: preTransition?.order || null,
        walletBalance: preTransition?.walletBalance ?? null,
        error: preTransition?.error || "Order cannot be dispatched."
      };
    }

    console.log(
      `[order-dispatch] dispatching orderId=${cleanOrderId} vendor=${cleanVendor} attempt=${preTransition.order.dispatchAttempts} token=${dispatchToken}`
    );

    // Step 4: Call supplier API ONCE (no automatic POST retries)
    let dispatchResult;
    try {
      dispatchResult = await dispatchFn({
        order: preTransition.order,
        dispatchToken
      });
    } catch (err) {
      // Ambiguous transport/runtime exception AFTER attempting supplier call -> KEEP claim set!
      console.error(
        `[order-dispatch] dispatch_exception orderId=${cleanOrderId} vendor=${cleanVendor} token=${dispatchToken} claimKept=true err=${err?.message || err}`
      );
      throw err;
    }

    // Step 5: Persist terminal/processing outcome
    const finalized = await finalizeFn(dispatchResult, {
      order: preTransition.order,
      dispatchToken
    });

    const supplierOrderId = finalized?.supplierOrderId || getExistingSupplierOrderId(finalized?.order);
    const canReleaseClaim =
      finalized?.preCreationRejected === true && !supplierOrderId;

    if (supplierOrderId) {
      const receiptKey = `birrdrop:dispatch:result:${safeOrderKey}`;
      await setRedisDurableJson(
        receiptKey,
        {
          orderId: cleanOrderId,
          vendor: cleanVendor,
          supplierOrderId,
          dispatchToken,
          status: finalized?.order?.status || null,
          fulfillmentState: finalized?.order?.fulfillmentState || null,
          recordedAt: new Date().toISOString()
        },
        ORDER_DISPATCH_CLAIM_TTL_SEC
      ).catch(() => {});
    }

    if (canReleaseClaim) {
      await releaseRedisIdempotencyKey(claimKey, dispatchToken).catch(() => {});
    }

    console.log(
      `[order-dispatch] finalized orderId=${cleanOrderId} vendor=${cleanVendor} token=${dispatchToken} state=${finalized?.order?.fulfillmentState || "unknown"} status=${finalized?.order?.status || "unknown"} supplierOrderId=${supplierOrderId || "none"} claimReleased=${canReleaseClaim}`
    );

    return {
      ok: true,
      blocked: false,
      dispatchToken,
      claimReleased: canReleaseClaim,
      ...finalized
    };
  });

  if (!lockRes.locked) {
    if (lockRes.unavailable) {
      return {
        ok: false,
        blocked: true,
        unavailable: true,
        status: 503,
        code: "STORAGE_BUSY",
        error: "Storage temporarily busy — refusing supplier dispatch to prevent duplicates."
      };
    }
    return {
      ok: false,
      blocked: true,
      alreadyDispatched: true,
      status: 409,
      code: "DISPATCH_IN_PROGRESS",
      error: "Order dispatch is already in progress. Please wait."
    };
  }

  return lockRes.value;
}
