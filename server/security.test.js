import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolate test environment completely from local server/db.json and external Redis/Blob.
process.env.VERCEL = "1";
process.env.BIRRDROP_DISABLE_LISTEN = "1";
process.env.ADMIN_TOKEN = "test-admin-token-9f8e7d6c";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.BOT_TOKEN;

const TMP_DB_PATH = path.join(os.tmpdir(), "birrdrop-db.json");
try {
  fs.unlinkSync(TMP_DB_PATH);
} catch {
  // ignore if absent
}

const { default: app } = await import("./index.js");
const { getStorageStatus, loadDb, loadReceiptProofRecord, mutateDb, saveReceiptProofRecord } =
  await import("./db.js");

let server;
let baseUrl;

function signTelegramInitData(userObj, botToken, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams();
  params.set("auth_date", String(authDate));
  params.set("query_id", "AAHdF6IQAAAAAN0XohDhrOrc");
  params.set("user", JSON.stringify(userObj));

  const pairs = [];
  for (const [k, v] of params.entries()) {
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto.createHmac("sha256", secretKey).update(pairs.join("\n")).digest("hex");
  params.set("hash", hash);
  return params.toString();
}

async function api(pathname, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    fs.unlinkSync(TMP_DB_PATH);
  } catch {
    // ignore
  }
});

test("0. Fresh DB never auto-seeds or auto-imports products on startup", async () => {
  const freshDb = await loadDb({ bypassCache: true });
  assert.equal(freshDb.products.length, 0, "Fresh DB must start with 0 products (no auto-seeding)");
  assert.equal(freshDb.migrations?.autoImportDisabled, true);

  // Seed one explicit manual test product for subsequent security tests
  await mutateDb((db) => {
    db.products.push({
      id: "manual-test-prod",
      name: "Manual Test Product",
      category: "Game Passes",
      region: "Global",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      stock: 10,
      visible: true,
      packages: [{ id: "manual-pkg-1", label: "Standard Pack", priceEtb: 250, active: true }]
    });
    return { save: true };
  });
});

test("1. All /api/admin/* routes reject unauthenticated and wrong-token requests with 401", async () => {
  const adminEndpoints = [
    ["GET", "/api/admin/snapshot"],
    ["GET", "/api/admin/categories"],
    ["GET", "/api/admin/storefront-filters"],
    ["PUT", "/api/admin/settings/payment-accounts"],
    ["POST", "/api/admin/deposits/DEP-FAKE/approve"],
    ["POST", "/api/admin/deposits/DEP-FAKE/reject"],
    ["POST", "/api/admin/orders/ORD-FAKE/refund"],
    ["POST", "/api/admin/products"],
    ["POST", "/api/admin/agent"],
    ["POST", "/api/admin/agent/confirm"],
    ["POST", "/api/admin/launch-reset"],
    ["GET", "/api/admin/sync-stock"],
    ["POST", "/api/admin/users/990001/balance"],
    ["POST", "/api/admin/users/990001/status"],
    ["GET", "/api/admin/users"]
  ];

  for (const [method, pathname] of adminEndpoints) {
    const noAuth = await api(pathname, {
      method,
      body: method === "GET" ? undefined : {}
    });
    assert.equal(noAuth.status, 401, `${method} ${pathname} must return 401 without token`);

    const badAuth = await api(pathname, {
      method,
      headers: { Authorization: "Bearer wrong-token" },
      body: method === "GET" ? undefined : {}
    });
    assert.equal(badAuth.status, 401, `${method} ${pathname} must return 401 with invalid token`);
  }

  const valid = await api("/api/admin/snapshot", {
    headers: { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` }
  });
  assert.equal(valid.status, 200);
});

test("2. Buyer financial overrides (price: 1, balance: 999999) are rejected with 403", async () => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.BOT_TOKEN;

  // Attempt to inject walletBalance during auth
  const authSpoof1 = await api("/api/auth/telegram", {
    method: "POST",
    body: { balance: 999999, user: { id: 7001, first_name: "Attacker" } }
  });
  assert.equal(authSpoof1.status, 403);

  const authSpoof2 = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 7001, first_name: "Attacker", walletBalance: 999999 } }
  });
  assert.equal(authSpoof2.status, 403);

  // Legitimate bootstrap gets signed session token and 0 balance
  const authOk = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 7001, first_name: "Buyer7001", username: "buyer7001" } }
  });
  assert.equal(authOk.status, 200);
  assert.equal(authOk.data.user.walletBalance, 0);
  assert.ok(authOk.data.sessionToken, "Expected signed sessionToken");
  const sessionHeader = { "X-Buyer-Session": authOk.data.sessionToken };

  const db = await loadDb({ bypassCache: true });
  const product = db.products.find((p) => p.packages && p.packages.length > 0 && (p.stock ?? 0) > 0);
  assert.ok(product, "Expected at least one seeded in-stock product");
  const pkg = product.packages[0];

  // Attempt price / total / balance overrides in POST /api/orders
  for (const extra of [{ price: 1 }, { priceEtb: 1 }, { total: 1 }, { balance: 999999 }, { walletBalance: 999999 }]) {
    const res = await api("/api/orders", {
      method: "POST",
      headers: sessionHeader,
      body: {
        telegramId: "7001",
        productId: product.id,
        packageId: pkg.id,
        targetAccount: "123456789",
        ...extra
      }
    });
    assert.equal(res.status, 403, `Expected 403 for override ${JSON.stringify(extra)}`);
  }

  // Attempt balance override in POST /api/deposits
  const depSpoof = await api("/api/deposits", {
    method: "POST",
    headers: sessionHeader,
    body: {
      telegramId: "7001",
      amount: 500,
      walletBalance: 999999,
      method: "Telebirr",
      referenceId: "TB-OVERRIDE-1"
    }
  });
  assert.equal(depSpoof.status, 403);

  // Confirm wallet is still 0
  const freshDb = await loadDb({ bypassCache: true });
  const user = freshDb.users.find((u) => String(u.telegramId) === "7001");
  assert.equal(user.walletBalance, 0);
});

test("3. Negative, zero, NaN, and invalid deposit amounts & checkout quantities return 400", async () => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  const authOk = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 7002, first_name: "Buyer7002" } }
  });
  const sessionHeader = { "X-Buyer-Session": authOk.data.sessionToken };

  for (const badAmount of [-500, -1, 0, "NaN", "Infinity", null, true, 100_000_000]) {
    const res = await api("/api/deposits", {
      method: "POST",
      headers: sessionHeader,
      body: {
        telegramId: "7002",
        amount: badAmount,
        method: "Telebirr",
        referenceId: "TB-BAD-AMT"
      }
    });
    assert.equal(res.status, 400, `Expected 400 for deposit amount ${String(badAmount)}`);
  }

  const db = await loadDb({ bypassCache: true });
  const product = db.products.find((p) => p.packages?.length > 0 && (p.stock ?? 0) > 0);
  const pkg = product.packages[0];

  for (const badQty of [-1, 0, 2, 1.5, "NaN", true]) {
    const res = await api("/api/orders", {
      method: "POST",
      headers: sessionHeader,
      body: {
        telegramId: "7002",
        productId: product.id,
        packageId: pkg.id,
        quantity: badQty,
        targetAccount: "123456789"
      }
    });
    assert.equal(res.status, 400, `Expected 400 for order quantity ${String(badQty)}`);
  }
});

test("4. Telegram initData HMAC verification & signed session block identity spoofing", async () => {
  const TEST_BOT_TOKEN = "987654321:TEST_TELEGRAM_BOT_SECRET_TOKEN";
  process.env.TELEGRAM_BOT_TOKEN = TEST_BOT_TOKEN;

  try {
    const user9001 = { id: 9001, first_name: "RealUser", username: "real_9001" };
    const validInitData = signTelegramInitData(user9001, TEST_BOT_TOKEN);

    // Valid HMAC succeeds
    const authRes = await api("/api/auth/telegram", {
      method: "POST",
      headers: { "X-Telegram-Init-Data": validInitData },
      body: { initData: validInitData }
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.data.authMode, "hmac");
    assert.equal(String(authRes.data.user.telegramId), "9001");

    // Tampered hash fails with 401
    const tamperedInitData = validInitData.replace(/hash=[0-9a-f]{64}/, `hash=${"a".repeat(64)}`);
    const tamperedRes = await api("/api/auth/telegram", {
      method: "POST",
      body: { initData: tamperedInitData }
    });
    assert.equal(tamperedRes.status, 401);

    // Expired auth_date (>24h ago) fails with 401
    const expiredInitData = signTelegramInitData(
      user9001,
      TEST_BOT_TOKEN,
      Math.floor(Date.now() / 1000) - 90000
    );
    const expiredRes = await api("/api/auth/telegram", {
      method: "POST",
      body: { initData: expiredInitData }
    });
    assert.equal(expiredRes.status, 401);

    // Unauthenticated order attempt fails with 401
    const unauthOrder = await api("/api/orders", {
      method: "POST",
      body: { telegramId: "9001", productId: "pubg-uc", packageId: "pubg-60" }
    });
    assert.equal(unauthOrder.status, 401);

    // Cross-user spoofing (authenticated as 9001, requesting 7001's orders or spending 7001's wallet) returns 403
    const crossOrders = await api("/api/orders/7001", {
      headers: { "X-Telegram-Init-Data": validInitData }
    });
    assert.equal(crossOrders.status, 403);

    const crossSpend = await api("/api/orders", {
      method: "POST",
      headers: { "X-Telegram-Init-Data": validInitData },
      body: { telegramId: "7001", productId: "pubg-uc", packageId: "pubg-60", targetAccount: "555" }
    });
    assert.equal(crossSpend.status, 403);

    // Tampered X-Buyer-Session fails with 401
    const fakeSession = `${Buffer.from(JSON.stringify({ id: "9001", verified: true, exp: 9999999999 })).toString("base64url")}.${"b".repeat(64)}`;
    const badSessRes = await api("/api/orders/9001", {
      headers: { "X-Buyer-Session": fakeSession }
    });
    assert.equal(badSessRes.status, 401);
  } finally {
    delete process.env.TELEGRAM_BOT_TOKEN;
  }
});

test("5. Concurrent double-spend checkout lock allows only 1 order and never produces negative balance", async () => {
  const TEST_BOT_TOKEN = "987654321:TEST_TELEGRAM_BOT_SECRET_TOKEN";
  process.env.TELEGRAM_BOT_TOKEN = TEST_BOT_TOKEN;

  try {
    const buyer = { id: 9100, first_name: "RaceBuyer", username: "race_buyer" };
    const initData = signTelegramInitData(buyer, TEST_BOT_TOKEN);

    const authRes = await api("/api/auth/telegram", {
      method: "POST",
      headers: { "X-Telegram-Init-Data": initData },
      body: { initData }
    });
    assert.equal(authRes.status, 200);

    // Seed a deterministic in-stock product priced at 500 ETB and give buyer exactly 500 ETB
    await mutateDb((db) => {
      db.products.unshift({
        id: "sec-test-item",
        name: "Security Test Pass",
        category: "Game Passes",
        region: "Global",
        deliveryType: "Instant Code",
        requiresId: false,
        inputType: "none",
        stock: 10,
        visible: true,
        packages: [{ id: "sec-pkg-500", label: "500 ETB Pack", priceEtb: 500, active: true }]
      });
      const u = db.users.find((x) => String(x.telegramId) === "9100");
      u.walletBalance = 500;
      return { save: true };
    });

    // Fire 3 concurrent checkout requests simultaneously for a 500 ETB item when balance is 500 ETB
    const responses = await Promise.all([
      api("/api/orders", {
        method: "POST",
        headers: { "X-Telegram-Init-Data": initData },
        body: { productId: "sec-test-item", packageId: "sec-pkg-500" }
      }),
      api("/api/orders", {
        method: "POST",
        headers: { "X-Telegram-Init-Data": initData },
        body: { productId: "sec-test-item", packageId: "sec-pkg-500" }
      }),
      api("/api/orders", {
        method: "POST",
        headers: { "X-Telegram-Init-Data": initData },
        body: { productId: "sec-test-item", packageId: "sec-pkg-500" }
      })
    ]);

    const succeeded = responses.filter((r) => r.status === 201);
    const rejected = responses.filter((r) => r.status === 409 || r.status === 400);
    assert.equal(succeeded.length, 1, `Expected exactly 1 order to succeed, got ${succeeded.length}`);
    assert.equal(rejected.length, 2, "Expected the other 2 concurrent orders to be rejected");
    assert.equal(succeeded[0].data.order.priceEtb, 500);

    const freshDb = await loadDb({ bypassCache: true });
    const u = freshDb.users.find((x) => String(x.telegramId) === "9100");
    assert.equal(u.walletBalance, 0, "Wallet balance must be 0 and never negative");
    const matchingOrders = freshDb.orders.filter((o) => String(o.telegramId) === "9100" && o.productId === "sec-test-item");
    assert.equal(matchingOrders.length, 1);
  } finally {
    delete process.env.TELEGRAM_BOT_TOKEN;
  }
});

test("6. Concurrent double-credit deposit approval lock credits wallet exactly once", async () => {
  await mutateDb((db) => {
    db.users.push({
      telegramId: "9200",
      firstName: "DepositUser",
      lastName: "",
      username: "dep_user",
      walletBalance: 0,
      createdAt: new Date().toISOString()
    });
    db.deposits.unshift({
      id: "DEP-RACE-9200",
      telegramId: "9200",
      buyerName: "DepositUser",
      amount: 1000,
      method: "Telebirr",
      referenceId: "TB-RACE-9200",
      phase1Passed: true,
      verificationStatus: "phase1_passed",
      status: "pending_review",
      createdAt: new Date().toISOString()
    });
    return { save: true };
  });

  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const results = await Promise.all([
    api("/api/admin/deposits/DEP-RACE-9200/approve", { method: "POST", headers: adminHeaders }),
    api("/api/admin/deposits/DEP-RACE-9200/approve", { method: "POST", headers: adminHeaders }),
    api("/api/admin/deposits/DEP-RACE-9200/approve", { method: "POST", headers: adminHeaders })
  ]);

  const approved = results.filter((r) => r.status === 200);
  const blocked = results.filter((r) => r.status === 409 || r.status === 400);
  assert.equal(approved.length, 1, `Expected exactly 1 approval, got ${approved.length}`);
  assert.equal(blocked.length, 2);

  const freshDb = await loadDb({ bypassCache: true });
  const u = freshDb.users.find((x) => String(x.telegramId) === "9200");
  assert.equal(u.walletBalance, 1000, "Wallet must be credited exactly once (1000 ETB)");
});

test("7. Malformed JSON returns sanitized 400 without stack trace or env leakage", async () => {
  const res = await api("/api/auth/telegram", {
    method: "POST",
    body: "{ invalid json"
  });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, "Invalid JSON request body.");
  assert.equal(res.data.stack, undefined);
});

test("8. Automatic supplier imports are blocked without manualConfirm and sync-curated never adds items", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const beforeCount = (await loadDb({ bypassCache: true })).products.length;

  for (const pathname of [
    "/api/admin/cheaptools/import-available",
    "/api/admin/fazercards/import-all",
    "/api/admin/fazercards/import-popular",
    "/api/admin/fazercards/map-product"
  ]) {
    const res = await api(pathname, {
      method: "POST",
      headers: adminHeaders,
      body: {}
    });
    assert.equal(res.status, 403, `${pathname} must reject calls without manualConfirm: true`);
  }

  const syncCurated = await api("/api/admin/fazercards/sync-curated", {
    method: "POST",
    headers: adminHeaders,
    body: {}
  });
  assert.equal(syncCurated.status, 200);
  assert.equal(syncCurated.data.autoImportDisabled, true);
  assert.equal(syncCurated.data.importedCount, 0);

  const afterCount = (await loadDb({ bypassCache: true })).products.length;
  assert.equal(afterCount, beforeCount, "No products may be added automatically");
});

test("9. Admin product PDP fields (deliveryMode, region, deliveryTime, howItWorks, importantNotes) persist cleanly", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const putRes = await api("/api/admin/products/manual-test-prod", {
    method: "PUT",
    headers: adminHeaders,
    body: {
      name: "Manual Test Product",
      category: "Subscriptions",
      deliveryType: "subscription",
      region: "US",
      deliveryTime: "5–15 mins",
      description: "Custom subscription summary.",
      howItWorks: ["Pick your plan", "Enter email", "Receive invite"],
      importantNotes: "Requires US-compatible account.",
      stock: 8,
      packages: [{ id: "manual-pkg-1", label: "1 Month", priceEtb: 450, active: true }]
    }
  });
  assert.equal(putRes.status, 200, JSON.stringify(putRes.data));
  assert.equal(putRes.data.product.deliveryMode, "subscription");
  assert.equal(putRes.data.product.region, "US");
  assert.equal(putRes.data.product.deliveryTime, "5–15 mins");
  assert.deepEqual(putRes.data.product.howItWorks, ["Pick your plan", "Enter email", "Receive invite"]);
  assert.equal(putRes.data.product.importantNotes, "Requires US-compatible account.");

  // Confirm storefront /api/products immediately exposes the updated product & PDP fields
  const catRes = await api("/api/products");
  assert.equal(catRes.status, 200);
  const live = catRes.data.products.find((p) => p.id === "manual-test-prod");
  assert.ok(live, "Admin-updated product must stay visible on storefront");
  assert.equal(live.region, "US");
  assert.equal(live.deliveryTime, "5–15 mins");
  assert.deepEqual(live.howItWorks, ["Pick your plan", "Enter email", "Receive invite"]);
});

test("10. Product redeemUrl validates https://, defaults Gemini CDK orders to serviceactivation.id, and reflects Admin updates on orders", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // Non-https URLs must be rejected with 400
  for (const badUrl of ["http://example.com/redeem", "javascript:alert(1)", "not-a-url"]) {
    const badRes = await api("/api/admin/products/manual-test-prod", {
      method: "PUT",
      headers: adminHeaders,
      body: {
        name: "Manual Test Product",
        category: "Subscriptions",
        redeemUrl: badUrl,
        stock: 8,
        packages: [{ id: "manual-pkg-1", label: "1 Month", priceEtb: 450, active: true }]
      }
    });
    assert.equal(badRes.status, 400, `Expected 400 for invalid redeemUrl ${badUrl}`);
  }

  // Valid https:// URL saves cleanly on Netflix / custom product
  const okRes = await api("/api/admin/products/manual-test-prod", {
    method: "PUT",
    headers: adminHeaders,
    body: {
      name: "Manual Test Product",
      category: "Subscriptions",
      redeemUrl: "https://www.netflix.com/redeem",
      stock: 8,
      packages: [{ id: "manual-pkg-1", label: "1 Month", priceEtb: 450, active: true }]
    }
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.data.product.redeemUrl, "https://www.netflix.com/redeem");

  // Seed a Gemini CDK delivered order (no custom redeemUrl) and a manual-test-prod delivered order
  const authRes = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 9300, first_name: "RedeemBuyer", username: "redeem_buyer" } }
  });
  const sessionHeader = { "X-Buyer-Session": authRes.data.sessionToken };

  await mutateDb((db) => {
    db.products.push({
      id: "cdk-gemini-pro-3m-test",
      name: "CDK Gemini Pro 3M",
      category: "Subscriptions",
      region: "Global",
      deliveryType: "Instant Code",
      requiresId: false,
      inputType: "none",
      stock: 10,
      visible: true,
      packages: [{ id: "gem-pkg-1", label: "3 Months", priceEtb: 620, active: true }]
    });
    db.orders.unshift(
      {
        id: "ORD-GEM-9300",
        telegramId: "9300",
        productId: "cdk-gemini-pro-3m-test",
        productName: "CDK Gemini Pro 3M",
        packageId: "gem-pkg-1",
        packageLabel: "3 Months",
        priceEtb: 620,
        status: "Delivered",
        voucherCode: "G3M-TEST-1234",
        createdAt: new Date().toISOString()
      },
      {
        id: "ORD-NF-9300",
        telegramId: "9300",
        productId: "manual-test-prod",
        productName: "Manual Test Product",
        packageId: "manual-pkg-1",
        packageLabel: "1 Month",
        priceEtb: 450,
        status: "Delivered",
        voucherCode: "NF-CODE-9999",
        createdAt: new Date().toISOString()
      }
    );
    return { save: true };
  });

  const ordersRes = await api("/api/orders/9300", { headers: sessionHeader });
  assert.equal(ordersRes.status, 200);
  const gemOrder = ordersRes.data.orders.find((o) => o.id === "ORD-GEM-9300");
  const nfOrder = ordersRes.data.orders.find((o) => o.id === "ORD-NF-9300");
  assert.equal(gemOrder.redeemUrl, "https://redeem.serviceactivation.id/");
  assert.equal(nfOrder.redeemUrl, "https://www.netflix.com/redeem");
});

test("11. Automatic redeemUrl extraction covers supplier payloads, descriptions (ignoring images & birrdrop), and returns null for direct UID top-ups", async () => {
  const { resolveRedeemUrl, detectAutoRedeemUrlForProduct } = await import("./redeemUrl.js");
  const { interpretCheapToolsResponse } = await import("./cheaptools.js");
  const { interpretFazerCardsOrderResponse } = await import("./fazercards.js");

  // Case A: Supplier API payload URL extraction (CheapTools + FazerCards)
  const ctInterpreted = interpretCheapToolsResponse({
    ok: true,
    status: 200,
    data: {
      success: true,
      data: {
        order_id: "CT-991",
        status: "fulfilled",
        activation_url: "https://portal.cheapnetpass.com/redeem",
        deliveries: [{ delivered_code: "CNP-ABCD-1234" }]
      }
    }
  });
  assert.equal(ctInterpreted.redeemUrl, "https://portal.cheapnetpass.com/redeem");

  const fcInterpreted = interpretFazerCardsOrderResponse({
    ok: true,
    status: 200,
    data: {
      ok: true,
      order: {
        id: "FC-992",
        status: "completed",
        payload: {
          code: "NF-PIN-7788",
          redeem_url: "https://www.netflix.com/redeem"
        }
      }
    }
  });
  assert.equal(fcInterpreted.redeemUrl, "https://www.netflix.com/redeem");

  // Case B: Description extraction ignores image URLs and BirrDrop's own domain, prefers primary portal over /docs
  const apiGatewayProd = {
    id: "claude-api-gw-test",
    name: "100$ API Claude 30D (FW)",
    category: "Subscriptions",
    deliveryMode: "redeem_code",
    deliveryType: "Instant Code",
    requiresId: false,
    inputType: "none",
    stock: 15,
    visible: true,
    description:
      "Banner: https://cdn.example.com/claude.png\nShop: https://birrdrop.vercel.app/\n1. Register at https://www.fableaiapi.com\n2. Read docs at https://www.fableaiapi.com/docs",
    packages: [{ id: "api-gw-1", label: "30 Days", priceEtb: 4800, active: true }]
  };
  assert.equal(detectAutoRedeemUrlForProduct(apiGatewayProd), "https://www.fableaiapi.com/");

  // Case C: Direct UID Top-Up (PUBG / Free Fire) returns null (no redemption website button)
  const pubgUidProd = {
    id: "pubg-uc-uid-test",
    name: "PUBG Mobile UC",
    category: "Game Currencies",
    deliveryMode: "uid_topup",
    deliveryType: "UID Top-Up",
    fazercardsKind: "topup",
    requiresId: true,
    inputType: "uid",
    stock: 50,
    visible: true,
    description: "Direct PUBG UC top-up. See https://example.com/guide.png for UID screenshot.",
    packages: [{ id: "pubg-60", label: "60 UC", priceEtb: 250, active: true }]
  };
  assert.equal(detectAutoRedeemUrlForProduct(pubgUidProd), null);
  assert.equal(
    resolveRedeemUrl(
      {
        id: "ORD-PUBG-9301",
        productId: "pubg-uc-uid-test",
        productName: "PUBG Mobile UC",
        deliveryType: "UID Top-Up",
        status: "Delivered",
        fazercards: { kind: "topup" }
      },
      pubgUidProd
    ),
    null
  );

  // Case D: End-to-end API verification on /api/orders/:telegramId & /api/admin/snapshot
  const authRes = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 9301, first_name: "AutoRedeemBuyer", username: "auto_redeem" } }
  });
  const sessionHeader = { "X-Buyer-Session": authRes.data.sessionToken };
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  await mutateDb((db) => {
    db.products.push(apiGatewayProd, pubgUidProd);
    db.orders.unshift(
      {
        id: "ORD-API-9301",
        telegramId: "9301",
        productId: "claude-api-gw-test",
        productName: "100$ API Claude 30D (FW)",
        packageId: "api-gw-1",
        packageLabel: "30 Days",
        priceEtb: 4800,
        status: "Delivered",
        voucherCode: "SK-LIVE-CLAUDE-123",
        createdAt: new Date().toISOString()
      },
      {
        id: "ORD-SUPPLIER-9301",
        telegramId: "9301",
        productId: "claude-api-gw-test",
        productName: "100$ API Claude 30D (FW)",
        packageId: "api-gw-1",
        packageLabel: "30 Days",
        priceEtb: 4800,
        status: "Delivered",
        voucherCode: "CNP-ABCD-1234",
        supplierRedeemUrl: "https://portal.cheapnetpass.com/redeem",
        createdAt: new Date().toISOString()
      },
      {
        id: "ORD-PUBG-9301",
        telegramId: "9301",
        productId: "pubg-uc-uid-test",
        productName: "PUBG Mobile UC",
        packageId: "pubg-60",
        packageLabel: "60 UC",
        priceEtb: 250,
        deliveryType: "UID Top-Up",
        status: "Delivered",
        fazercards: { kind: "topup" },
        createdAt: new Date().toISOString()
      }
    );
    return { save: true };
  });

  const ordersRes = await api("/api/orders/9301", { headers: sessionHeader });
  assert.equal(ordersRes.status, 200);
  const apiOrder = ordersRes.data.orders.find((o) => o.id === "ORD-API-9301");
  const supplierOrder = ordersRes.data.orders.find((o) => o.id === "ORD-SUPPLIER-9301");
  const pubgOrder = ordersRes.data.orders.find((o) => o.id === "ORD-PUBG-9301");
  assert.equal(apiOrder.redeemUrl, "https://www.fableaiapi.com/");
  assert.equal(supplierOrder.redeemUrl, "https://portal.cheapnetpass.com/redeem");
  assert.equal(pubgOrder.redeemUrl, null);

  // Admin snapshot includes detectedRedeemUrl for live preview inside Product Editor
  const snapRes = await api("/api/admin/snapshot", { headers: adminHeaders });
  assert.equal(snapRes.status, 200);
  const snapApiProd = snapRes.data.products.find((p) => p.id === "claude-api-gw-test");
  const snapPubgProd = snapRes.data.products.find((p) => p.id === "pubg-uc-uid-test");
  assert.equal(snapApiProd.detectedRedeemUrl, "https://www.fableaiapi.com/");
  assert.equal(snapPubgProd.detectedRedeemUrl, null);
});

test("12. Single source of truth availableStock matches 1-to-1 between Storefront /api/products and Admin across PUBG, CheapTools, Gemini CDK, OOS, and live updates", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  await mutateDb((db) => {
    db.reseller_cdks = [
      { id: "cdk-1", cdk: "G3M-ACTIVE-1", status: "active", remaining_uses: 3 },
      { id: "cdk-2", cdk: "G3M-ACTIVE-2", status: "active", remaining_uses: 4 },
      { id: "cdk-3", cdk: "G3M-DEPLETED", status: "depleted", remaining_uses: 0 }
    ];
    db.products.push(
      {
        id: "stock-pubg-multi",
        name: "PUBG Mobile Multi-Pkg",
        category: "Game Currencies",
        deliveryType: "UID Top-Up",
        fulfillmentType: "auto_fazercards",
        fazercardsCategoryId: "pubg_mobile_auto",
        fazercardsKind: "topup",
        requiresId: true,
        inputType: "uid",
        stock: 999, // intentionally stale top-level stock; must sum active packages = 25 + 10 + 0 + 15 = 50
        visible: true,
        packages: [
          { id: "p-60", label: "60 UC", priceEtb: 220, stock: 25, inStock: true, active: true },
          { id: "p-325", label: "325 UC", priceEtb: 1100, stock: 10, inStock: true, active: true },
          { id: "p-660", label: "660 UC", priceEtb: 2200, stock: 0, inStock: false, active: true, tag: "Out of Stock" },
          { id: "p-1800", label: "1800 UC", priceEtb: 5500, stock: 15, inStock: true, active: true },
          { id: "p-disabled", label: "Disabled", priceEtb: 999, stock: 100, inStock: true, active: false }
        ]
      },
      {
        id: "stock-cheaptools-one",
        name: "Claude Pro CheapTools Stock",
        category: "Subscriptions",
        deliveryType: "Instant Code",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 901,
        requiresId: false,
        inputType: "none",
        stock: 51,
        visible: true,
        packages: [{ id: "ct-1", label: "1 Month", priceEtb: 1200, stock: 51, inStock: true, active: true }]
      },
      {
        id: "gemini-pro-3m",
        name: "Gemini Pro 3 Months",
        category: "Subscriptions",
        productType: "gemini-3m",
        deliveryType: "Subscription Activation",
        requiresId: false,
        inputType: "none",
        stock: 99, // intentionally stale; live reseller_cdks pool has 3 + 4 = 7
        visible: true,
        packages: [{ id: "gem-3m-1", label: "3 Months", priceEtb: 600, active: true }]
      },
      {
        id: "stock-oos-supplier",
        name: "Out Of Stock Supplier Item",
        category: "Subscriptions",
        deliveryType: "Instant Code",
        requiresId: false,
        inputType: "none",
        stock: 12, // intentionally stale while supplierInStock is false -> must be 0 everywhere
        supplierInStock: false,
        visible: true,
        packages: [{ id: "oos-1", label: "1 Month", priceEtb: 500, active: true }]
      }
    );
    return { save: true };
  });

  const [storeRes, snapRes] = await Promise.all([
    api("/api/products"),
    api("/api/admin/snapshot", { headers: adminHeaders })
  ]);
  assert.equal(storeRes.status, 200);
  assert.equal(snapRes.status, 200);

  const checkParity = (id, expectedStock) => {
    const s = storeRes.data.products.find((p) => p.id === id);
    const a = snapRes.data.products.find((p) => p.id === id);
    assert.ok(s, `Storefront missing ${id}`);
    assert.ok(a, `Admin missing ${id}`);
    assert.equal(s.availableStock, expectedStock, `Storefront availableStock mismatch for ${id}`);
    assert.equal(s.stock, expectedStock, `Storefront stock mismatch for ${id}`);
    assert.equal(a.availableStock, expectedStock, `Admin availableStock mismatch for ${id}`);
    assert.equal(a.stock, expectedStock, `Admin stock mismatch for ${id}`);
    assert.equal(s.inStock, expectedStock > 0);
    assert.equal(a.inStock, expectedStock > 0);
    return { s, a };
  };

  const { s: pubgStore } = checkParity("stock-pubg-multi", 50);
  checkParity("stock-cheaptools-one", 51);
  checkParity("gemini-pro-3m", 7);
  checkParity("stock-oos-supplier", 0);

  // Per-package OOS check on PUBG multi-pkg
  const p660 = pubgStore.packages.find((p) => p.id === "p-660");
  assert.equal(p660.stock, 0);
  assert.equal(p660.inStock, false);

  // Live Admin stock update immediately reflects on BOTH Storefront and Admin
  const updRes = await api("/api/admin/products/stock-pubg-multi", {
    method: "PUT",
    headers: adminHeaders,
    body: { stock: 42 }
  });
  assert.equal(updRes.status, 200);
  assert.equal(updRes.data.product.availableStock, 42);

  const [storeAfter, snapAfter] = await Promise.all([
    api("/api/products"),
    api("/api/admin/snapshot", { headers: adminHeaders })
  ]);
  assert.equal(
    storeAfter.data.products.find((p) => p.id === "stock-pubg-multi").availableStock,
    42
  );
  assert.equal(
    snapAfter.data.products.find((p) => p.id === "stock-pubg-multi").availableStock,
    42
  );
});

test("13. Admin source-prices export endpoint enforces auth, groups by supplier, computes margins, and returns live stock", async () => {
  const unauthRes = await api("/api/admin/products/source-prices");
  assert.equal(unauthRes.status, 401);

  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  await mutateDb((db) => {
    const ct = db.products.find((p) => p.id === "stock-cheaptools-one");
    if (ct && ct.packages?.[0]) {
      ct.manualPriceLock = true;
      ct.packages[0].wholesaleUsd = 4.5;
    }
    const fc = db.products.find((p) => p.id === "stock-pubg-multi");
    if (fc && fc.packages?.[0]) fc.packages[0].wholesaleUsd = 0.85;
    return { save: true };
  });

  const allRes = await api("/api/admin/products/source-prices?supplier=all", { headers: adminHeaders });
  assert.equal(allRes.status, 200);
  assert.ok(allRes.data.summary.totalProducts >= 4);
  assert.ok(Array.isArray(allRes.data.groups));

  // Verify CheapTools-only filter
  const ctRes = await api("/api/admin/products/source-prices?supplier=cheaptools", { headers: adminHeaders });
  assert.equal(ctRes.status, 200);
  assert.equal(ctRes.data.groups.length, 1);
  assert.equal(ctRes.data.groups[0].key, "cheaptools");
  const ctRow = ctRes.data.groups[0].rows.find((r) => r.productId === "stock-cheaptools-one");
  assert.ok(ctRow);
  assert.equal(ctRow.wholesaleUsd, 4.5);
  assert.equal(ctRow.retailEtb, 1200);
  assert.equal(ctRow.costEtb, 900); // 4.5 * 200
  assert.equal(ctRow.marginEtb, 300); // 1200 - 900
  assert.equal(ctRow.marginPct, 33.3);
  assert.equal(ctRow.stock, 51);

  // Verify FazerCards-only filter
  const fcRes = await api("/api/admin/products/source-prices?supplier=fazercards", { headers: adminHeaders });
  assert.equal(fcRes.status, 200);
  assert.equal(fcRes.data.groups.length, 1);
  assert.equal(fcRes.data.groups[0].key, "fazercards");

  // Ensure no secrets leaked in JSON payload
  const raw = JSON.stringify(allRes.data);
  assert.ok(!raw.includes("webhookSecret") && !raw.includes(process.env.ADMIN_TOKEN));
});

test("14. Public storefront GET /api/products NEVER leaks wholesaleUsd or supplier source costs", async () => {
  const pubRes = await api("/api/products");
  assert.equal(pubRes.status, 200);
  assert.ok(Array.isArray(pubRes.data.products) && pubRes.data.products.length > 0);
  for (const prod of pubRes.data.products) {
    assert.equal(prod.wholesaleUsd, undefined, `Public product ${prod.id} leaked wholesaleUsd`);
    assert.equal(prod.costUsd, undefined, `Public product ${prod.id} leaked costUsd`);
    assert.equal(prod.sourceUsd, undefined, `Public product ${prod.id} leaked sourceUsd`);
    for (const pkg of prod.packages || []) {
      assert.equal(pkg.wholesaleUsd, undefined, `Public package ${pkg.id} leaked wholesaleUsd`);
      assert.equal(pkg.costUsd, undefined, `Public package ${pkg.id} leaked costUsd`);
      assert.equal(pkg.sourceUsd, undefined, `Public package ${pkg.id} leaked sourceUsd`);
    }
  }
});

test("15. Supplier Visibility Kill-Switch hides supplier products from storefront, blocks stale checkout with 0 wallet deduction, keeps manual/Gemini live, and restores cleanly", async () => {
  // 1. Unauthenticated toggle must fail with 401
  const unauth = await api("/api/admin/supplier-visibility", {
    method: "POST",
    body: { cheaptools: true }
  });
  assert.equal(unauth.status, 401);

  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // Create a funded buyer session to test stale checkout guard
  const authRes = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 9400, first_name: "KillSwitchBuyer", username: "ks_buyer" } }
  });
  const sessionHeader = { "X-Buyer-Session": authRes.data.sessionToken };
  await mutateDb((db) => {
    const u = db.users.find((x) => String(x.telegramId) === "9400");
    if (u) u.walletBalance = 5000;
    return { save: true };
  });

  // 2. Toggle Hide CheapTools ON
  const hideCt = await api("/api/admin/supplier-visibility", {
    method: "POST",
    headers: adminHeaders,
    body: { cheaptools: true }
  });
  assert.equal(hideCt.status, 200);
  assert.equal(hideCt.data.supplierVisibility.hideCheapTools, true);
  assert.equal(hideCt.data.supplierVisibility.hideFazerCards, false);

  const storeAfterCt = await api("/api/products");
  assert.equal(storeAfterCt.status, 200);
  assert.equal(
    storeAfterCt.data.products.find((p) => p.id === "stock-cheaptools-one"),
    undefined,
    "CheapTools product must be hidden from storefront"
  );
  assert.ok(
    storeAfterCt.data.products.find((p) => p.id === "stock-pubg-multi"),
    "FazerCards product must remain live when only CheapTools is hidden"
  );
  assert.ok(
    storeAfterCt.data.products.find((p) => p.id === "gemini-pro-3m"),
    "Gemini CDK product must remain live when CheapTools is hidden"
  );

  // Admin snapshot still keeps CheapTools product visible for management with supplierHidden: true
  const snapCt = await api("/api/admin/snapshot", { headers: adminHeaders });
  const adminCtProd = snapCt.data.products.find((p) => p.id === "stock-cheaptools-one");
  assert.ok(adminCtProd);
  assert.equal(adminCtProd.supplierHidden, true);

  // Stale checkout for paused CheapTools product is blocked with 503 and ZERO wallet deduction
  const staleCtOrder = await api("/api/orders", {
    method: "POST",
    headers: sessionHeader,
    body: { productId: "stock-cheaptools-one", packageId: "ct-1" }
  });
  assert.equal(staleCtOrder.status, 503);
  assert.match(staleCtOrder.data.error, /temporarily unavailable/i);

  const dbAfterBlocked = await loadDb({ bypassCache: true });
  assert.equal(
    dbAfterBlocked.users.find((x) => String(x.telegramId) === "9400").walletBalance,
    5000,
    "Blocked checkout must not deduct wallet balance"
  );

  // 3. Toggle Hide FazerCards ON too
  const hideFc = await api("/api/admin/supplier-visibility", {
    method: "POST",
    headers: adminHeaders,
    body: { fazercards: true }
  });
  assert.equal(hideFc.status, 200);
  assert.equal(hideFc.data.supplierVisibility.hideFazerCards, true);

  const storeAfterBoth = await api("/api/products");
  assert.equal(storeAfterBoth.data.products.find((p) => p.id === "stock-cheaptools-one"), undefined);
  assert.equal(storeAfterBoth.data.products.find((p) => p.id === "stock-pubg-multi"), undefined);
  assert.ok(
    storeAfterBoth.data.products.find((p) => p.id === "gemini-pro-3m"),
    "Manual / Gemini CDK products must remain 100% live when both suppliers are hidden"
  );

  const staleFcOrder = await api("/api/orders", {
    method: "POST",
    headers: sessionHeader,
    body: { productId: "stock-pubg-multi", packageId: "p-60", targetAccount: "5123456789" }
  });
  assert.equal(staleFcOrder.status, 503);

  // 4. Restore BOTH suppliers OFF -> all products reappear with original prices & stock intact
  const restoreBoth = await api("/api/admin/supplier-visibility", {
    method: "POST",
    headers: adminHeaders,
    body: { cheaptools: false, fazercards: false }
  });
  assert.equal(restoreBoth.status, 200);
  assert.equal(restoreBoth.data.supplierVisibility.hideCheapTools, false);
  assert.equal(restoreBoth.data.supplierVisibility.hideFazerCards, false);

  const storeRestored = await api("/api/products");
  const restoredCt = storeRestored.data.products.find((p) => p.id === "stock-cheaptools-one");
  const restoredFc = storeRestored.data.products.find((p) => p.id === "stock-pubg-multi");
  assert.ok(restoredCt && restoredCt.availableStock === 51 && restoredCt.packages[0].priceEtb === 1200);
  assert.ok(restoredFc && restoredFc.availableStock === 42);
});

test("16. Admin bulk products endpoint requires auth, updates visibility/category atomically, and snapshot includes pricingRates", async () => {
  // Unauthenticated bulk request rejected with 401
  const unauth = await api("/api/admin/products/bulk", {
    method: "POST",
    body: { ids: ["stock-cheaptools-one"], action: "hide" }
  });
  assert.equal(unauth.status, 401);

  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // Invalid action rejected with 400
  const badAction = await api("/api/admin/products/bulk", {
    method: "POST",
    headers: adminHeaders,
    body: { ids: ["stock-cheaptools-one"], action: "delete_all" }
  });
  assert.equal(badAction.status, 400);

  // Bulk hide 2 products atomically
  const hideRes = await api("/api/admin/products/bulk", {
    method: "POST",
    headers: adminHeaders,
    body: { ids: ["stock-cheaptools-one", "stock-pubg-multi"], action: "hide" }
  });
  assert.equal(hideRes.status, 200);
  assert.equal(hideRes.data.updatedCount, 2);

  const storeHidden = await api("/api/products");
  assert.equal(storeHidden.data.products.find((p) => p.id === "stock-cheaptools-one"), undefined);
  assert.equal(storeHidden.data.products.find((p) => p.id === "stock-pubg-multi"), undefined);

  // Bulk show + bulk category move
  const showRes = await api("/api/admin/products/bulk", {
    method: "POST",
    headers: adminHeaders,
    body: { ids: ["stock-cheaptools-one", "stock-pubg-multi"], action: "show" }
  });
  assert.equal(showRes.status, 200);
  assert.equal(showRes.data.updatedCount, 2);

  const catRes = await api("/api/admin/products/bulk", {
    method: "POST",
    headers: adminHeaders,
    body: { ids: ["stock-cheaptools-one"], action: "set_category", category: "AI & Productivity" }
  });
  assert.equal(catRes.status, 200);
  assert.equal(catRes.data.updatedCount, 1);

  const snapRes = await api("/api/admin/snapshot", { headers: adminHeaders });
  assert.equal(snapRes.status, 200);
  assert.equal(
    snapRes.data.products.find((p) => p.id === "stock-cheaptools-one")?.category,
    "AI & Productivity"
  );
  assert.ok(snapRes.data.pricingRates);
  assert.ok(Number(snapRes.data.pricingRates.cheaptools) > 0);
  assert.ok(Number(snapRes.data.pricingRates.fazercards) > 0);
});

test("17. Deposit security hardening: offline canonical URL dedup, SHA-256 image dedup, unverified approve guard, and approve-time duplicate block", async () => {
  const { extractCanonicalReferenceOffline, extractReferenceTokens } = await import("./linksEt.js");
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // Fix 4: Offline canonical reference extraction matches Telebirr & CBE URLs to bare IDs
  assert.equal(
    extractCanonicalReferenceOffline("https://transactioninfo.ethiotelecom.et/receipt/DBR89FLAJE"),
    "DBR89FLAJE"
  );
  assert.equal(
    extractCanonicalReferenceOffline("https://apps.cbe.com.et:100/?id=FT25123ABCDE12345678"),
    "FT25123ABCDE12345678"
  );
  assert.ok(
    extractReferenceTokens("https://apps.cbe.com.et:100/?id=FT25123ABCDE12345678").includes("FT25123ABCDE")
  );
  assert.deepEqual(extractReferenceTokens("RECEIPT-22-510"), []);

  // Create a funded buyer session
  const authRes = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 9500, first_name: "SecDepBuyer", username: "sec_dep_buyer" } }
  });
  const sessionHeader = { "X-Buyer-Session": authRes.data.sessionToken };

  // Fix 4 end-to-end: Submit bare ref while links.et key is unset (offline fallback), then re-submit full Telebirr URL -> blocked with 409!
  const prevLinksKey = process.env.LINKS_ET_API_KEY;
  delete process.env.LINKS_ET_API_KEY;
  try {
    const depBare = await api("/api/deposits", {
      method: "POST",
      headers: sessionHeader,
      body: { amount: 500, method: "Telebirr", referenceId: "OFFLINE9988" }
    });
    assert.equal(depBare.status, 201);
    assert.equal(depBare.data.deposit.referenceId, "OFFLINE9988");

    const depUrlDup = await api("/api/deposits", {
      method: "POST",
      headers: sessionHeader,
      body: {
        amount: 500,
        method: "Telebirr",
        referenceId: "https://transactioninfo.ethiotelecom.et/receipt/OFFLINE9988"
      }
    });
    assert.equal(depUrlDup.status, 409, "URL form of same bare ref must be blocked offline with 409");

    // Fix 2 end-to-end: Same screenshot image SHA-256 submitted twice during offline/outage fallback -> 409!
    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const imgPayload = {
      dataUrl: `data:image/png;base64,${tinyPngBase64}`,
      fileName: "shot1.png"
    };
    const depImg1 = await api("/api/deposits", {
      method: "POST",
      headers: sessionHeader,
      body: { amount: 300, method: "Telebirr", receiptImage: imgPayload }
    });
    assert.equal(depImg1.status, 201);

    const depImg2 = await api("/api/deposits", {
      method: "POST",
      headers: sessionHeader,
      body: { amount: 300, method: "Telebirr", receiptImage: { ...imgPayload, fileName: "shot2.png" } }
    });
    assert.equal(depImg2.status, 409, "Identical receipt image SHA-256 must be blocked with 409");

    // Fix 3: Approving an unverified (phase1Passed: false) deposit WITHOUT forceApproveUnverified -> 409!
    const unverifiedId = depBare.data.deposit.id;
    const blockedUnverified = await api(`/api/admin/deposits/${unverifiedId}/approve`, {
      method: "POST",
      headers: adminHeaders
    });
    assert.equal(blockedUnverified.status, 409);
    assert.equal(blockedUnverified.data.requiresForceConfirm, true);

    // Approving WITH explicit forceApproveUnverified: true succeeds and credits 500 ETB
    const forcedOk = await api(`/api/admin/deposits/${unverifiedId}/approve`, {
      method: "POST",
      headers: adminHeaders,
      body: { forceApproveUnverified: true }
    });
    assert.equal(forcedOk.status, 200);
    assert.equal(forcedOk.data.deposit.approvedUnverifiedOverride, true);
    assert.equal(forcedOk.data.walletBalance, 500);

    // Fix 1 & Fix 2 at approve time: Seed two pending deposits duplicating the already-approved ref & image hash -> both blocked with 409!
    const approvedImgId = depImg1.data.deposit.id;
    const approveImgOk = await api(`/api/admin/deposits/${approvedImgId}/approve`, {
      method: "POST",
      headers: adminHeaders,
      body: { forceApproveUnverified: true }
    });
    assert.equal(approveImgOk.status, 200);
    const imgSha = approveImgOk.data.deposit.receiptImageSha256;
    assert.ok(imgSha && imgSha.length === 64);

    await mutateDb((db) => {
      db.deposits.unshift(
        {
          id: "DEP-DUP-REF-9500",
          telegramId: "9500",
          buyerName: "SecDepBuyer",
          amount: 500,
          method: "Telebirr",
          referenceId: "https://transactioninfo.ethiotelecom.et/receipt/OFFLINE9988",
          phase1Passed: true,
          verificationStatus: "phase1_passed",
          status: "pending_review",
          createdAt: new Date().toISOString()
        },
        {
          id: "DEP-DUP-IMG-9500",
          telegramId: "9500",
          buyerName: "SecDepBuyer",
          amount: 300,
          method: "Telebirr",
          referenceId: "RECEIPT-99-999",
          receiptImageSha256: imgSha,
          phase1Passed: true,
          verificationStatus: "phase1_passed",
          status: "pending_review",
          createdAt: new Date().toISOString()
        }
      );
      return { save: true };
    });

    const dupRefApprove = await api("/api/admin/deposits/DEP-DUP-REF-9500/approve", {
      method: "POST",
      headers: adminHeaders
    });
    assert.equal(dupRefApprove.status, 409);
    assert.equal(dupRefApprove.data.code, "DUPLICATE_APPROVED_REFERENCE");

    const dupImgApprove = await api("/api/admin/deposits/DEP-DUP-IMG-9500/approve", {
      method: "POST",
      headers: adminHeaders
    });
    assert.equal(dupImgApprove.status, 409);
    assert.equal(dupImgApprove.data.code, "DUPLICATE_APPROVED_IMAGE");

    // Verify wallet balance was NOT double-credited (must stay 500 + 300 = 800 ETB)
    const freshDb = await loadDb({ bypassCache: true });
    assert.equal(freshDb.users.find((u) => String(u.telegramId) === "9500").walletBalance, 800);
  } finally {
    if (prevLinksKey !== undefined) process.env.LINKS_ET_API_KEY = prevLinksKey;
  }
});

test("18. Admin summary activeProducts counts only storefront-visible, in-stock products (respecting visible: false and Supplier Kill Switch)", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // Add a hidden in-stock CheapTools product and verify it does NOT inflate activeProducts
  await mutateDb((db) => {
    db.products.push({
      id: "kpi-hidden-ct-item",
      name: "Hidden CheapTools In-Stock Test",
      category: "Subscriptions",
      deliveryType: "Instant Code",
      fulfillmentType: "auto_cheaptools",
      cheaptoolsVariantId: 9991,
      requiresId: false,
      inputType: "none",
      stock: 40,
      visible: false,
      packages: [{ id: "kpi-h-1", label: "1 Month", priceEtb: 400, stock: 40, inStock: true, active: true }]
    });
    return { save: true };
  });

  const [storeBefore, snapBefore] = await Promise.all([
    api("/api/products"),
    api("/api/admin/snapshot", { headers: adminHeaders })
  ]);
  assert.equal(storeBefore.status, 200);
  assert.equal(snapBefore.status, 200);

  const visibleInStoreBefore = storeBefore.data.products.length;
  const activeInStoreBefore = storeBefore.data.products.filter((p) => p.availableStock > 0).length;
  assert.equal(snapBefore.data.summary.visibleProducts, visibleInStoreBefore);
  assert.equal(snapBefore.data.summary.activeProducts, activeInStoreBefore);
  assert.equal(
    snapBefore.data.summary.visibleProducts + snapBefore.data.summary.hiddenProducts,
    snapBefore.data.summary.products
  );
  assert.ok(snapBefore.data.summary.hiddenProducts >= 1);

  // Enable CheapTools kill switch and verify activeProducts & visibleProducts drop accordingly
  try {
    const ksOn = await api("/api/admin/supplier-visibility", {
      method: "POST",
      headers: adminHeaders,
      body: { cheaptools: true }
    });
    assert.equal(ksOn.status, 200);

    const [storeAfter, snapAfter] = await Promise.all([
      api("/api/products"),
      api("/api/admin/snapshot", { headers: adminHeaders })
    ]);
    assert.equal(snapAfter.data.summary.visibleProducts, storeAfter.data.products.length);
    assert.equal(
      snapAfter.data.summary.activeProducts,
      storeAfter.data.products.filter((p) => p.availableStock > 0).length
    );
    assert.ok(snapAfter.data.summary.activeProducts < activeInStoreBefore);
    assert.ok(snapAfter.data.summary.hiddenProducts > snapBefore.data.summary.hiddenProducts);
  } finally {
    await api("/api/admin/supplier-visibility", {
      method: "POST",
      headers: adminHeaders,
      body: { cheaptools: false }
    });
  }
});

test("19. Per-game /api/lookup-account verifies PUBG, Free Fire, Mobile Legends (live FazerCards) and Genshin/Blood Strike (honest format-only fallback)", async () => {
  await mutateDb((db) => {
    db.products.push(
      {
        id: "uid-pubg-test",
        name: "PUBG Mobile (Manual)",
        category: "Game Currencies",
        deliveryType: "UID Top-Up",
        requiresId: true,
        inputType: "uid",
        region: "Global",
        visible: true,
        stock: 20,
        packages: [{ id: "up-1", label: "60 UC", priceEtb: 220, stock: 20, active: true }]
      },
      {
        id: "uid-ff-test",
        name: "Free Fire (MENA)",
        category: "Game Currencies",
        deliveryType: "UID Top-Up",
        requiresId: true,
        inputType: "uid",
        region: "MENA",
        visible: true,
        stock: 20,
        packages: [{ id: "uf-1", label: "100 Diamonds", priceEtb: 200, stock: 20, active: true }]
      },
      {
        id: "uid-mlbb-test",
        name: "Mobile Legends (Global)",
        category: "Game Currencies",
        deliveryType: "UID Top-Up",
        requiresId: true,
        inputType: "uid",
        fazercardsExtraFieldKey: "server_id",
        region: "Global",
        visible: true,
        stock: 20,
        packages: [{ id: "um-1", label: "86 Diamonds", priceEtb: 300, stock: 20, active: true }]
      },
      {
        id: "uid-genshin-test",
        name: "Genshin Impact (Global)",
        category: "Game Currencies",
        deliveryType: "UID Top-Up",
        requiresId: true,
        inputType: "uid",
        fazercardsExtraFieldKey: "server",
        region: "Global",
        visible: true,
        stock: 20,
        packages: [{ id: "ug-1", label: "60 Genesis Crystals", priceEtb: 250, stock: 20, active: true }]
      },
      {
        id: "uid-bs-test",
        name: "Blood Strike (Global)",
        category: "Game Currencies",
        deliveryType: "UID Top-Up",
        requiresId: true,
        inputType: "uid",
        region: "Global",
        visible: true,
        stock: 20,
        packages: [{ id: "ub-1", label: "100 Gold", priceEtb: 210, stock: 20, active: true }]
      }
    );
    return { save: true };
  });

  const prevFazerKey = process.env.FAZERCARDS_API_KEY;
  const origFetch = global.fetch;
  const capturedCalls = [];
  process.env.FAZERCARDS_API_KEY = "test_fazer_key";

  global.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes("/topups/validate-id")) {
      const body = JSON.parse(init.body);
      capturedCalls.push(body);
      if (body.category_id === "pubg_mobile" && body.fields.player_id === "5123456789") {
        return new Response(JSON.stringify({ ok: true, valid: true, player_name: "SudaisPUBG", region: "Global" }), { status: 200 });
      }
      if (body.category_id === "pubg_mobile") {
        return new Response(JSON.stringify({ ok: true, valid: false }), { status: 200 });
      }
      if (body.category_id === "free_fire" && body.fields.player_id === "2481920341") {
        return new Response(JSON.stringify({ ok: true, valid: true, player_name: "KalebFF", region: "MENA" }), { status: 200 });
      }
      if (body.category_id === "mobile_legends" && body.fields.player_id === "123456789" && body.fields.zone_id === "1234") {
        return new Response(JSON.stringify({ ok: true, valid: true, player_name: "AddisMLBB", region: "Global" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, valid: false }), { status: 200 });
    }
    return origFetch(url, init);
  };

  try {
    // 1. PUBG Mobile valid + invalid
    const pubgOk = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-pubg-test", userId: " 5123456789 " }
    });
    assert.equal(pubgOk.status, 200);
    assert.equal(pubgOk.data.account.nickname, "SudaisPUBG");
    assert.equal(pubgOk.data.account.formatOnly, false);

    const pubgBad = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-pubg-test", userId: "9999999999" }
    });
    assert.equal(pubgBad.status, 404);

    // 2. Free Fire MENA valid (uses exact free_fire slug & returns region from FazerCards)
    const ffOk = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-ff-test", userId: "2481920341", region: "MENA" }
    });
    assert.equal(ffOk.status, 200);
    assert.equal(ffOk.data.account.nickname, "KalebFF");
    const ffCall = capturedCalls.find((c) => c.category_id === "free_fire");
    assert.equal(ffCall.fields.player_id, "2481920341");

    // 3. Mobile Legends (strips parentheses on zoneId & passes both player_id and zone_id)
    const mlOk = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-mlbb-test", userId: "123456789", zoneId: "(1234)" }
    });
    assert.equal(mlOk.status, 200);
    assert.equal(mlOk.data.account.nickname, "AddisMLBB");
    assert.equal(mlOk.data.account.accountId, "123456789 (1234)");

    const mlBadZone = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-mlbb-test", userId: "123456789", zoneId: "12" }
    });
    assert.equal(mlBadZone.status, 400);

    // 4. Genshin Impact (format-only fallback, never fabricates fake nickname)
    const giOk = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-genshin-test", userId: "701234567", server: "Europe" }
    });
    assert.equal(giOk.status, 200);
    assert.equal(giOk.data.account.formatOnly, true);
    assert.equal(giOk.data.account.nickname, null);
    assert.equal(giOk.data.account.accountId, "701234567 (Europe)");

    // 5. Blood Strike (single User ID, format-only fallback)
    const bsOk = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-bs-test", userId: "1234567890" }
    });
    assert.equal(bsOk.status, 200);
    assert.equal(bsOk.data.account.formatOnly, true);
    assert.equal(bsOk.data.account.nickname, null);

    // 6. Never hide 401/403/missing-key errors behind "ID format valid" on live-lookup games
    global.fetch = async (url, init) => {
      if (String(url).includes("/topups/validate-id")) {
        return new Response(JSON.stringify({ ok: false, error: "API key expired or quota exceeded" }), { status: 403 });
      }
      return origFetch(url, init);
    };
    const pubg403 = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-pubg-test", userId: "5123456789" }
    });
    assert.equal(pubg403.status, 502);
    assert.match(pubg403.data.error, /expired|quota/i);

    delete process.env.FAZERCARDS_API_KEY;
    const pubgNoKey = await api("/api/lookup-account", {
      method: "POST",
      body: { productId: "uid-pubg-test", userId: "5123456789" }
    });
    assert.equal(pubgNoKey.status, 503);
    assert.match(pubgNoKey.data.error, /not configured/i);
  } finally {
    global.fetch = origFetch;
    if (prevFazerKey === undefined) delete process.env.FAZERCARDS_API_KEY;
    else process.env.FAZERCARDS_API_KEY = prevFazerKey;
  }
});

test("20. Out-of-stock products stay visible on storefront (no 24h auto-hide), restock flips back to In Stock, and visible FazerCards games (8 Ball Pool) appear on storefront", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const { syncOutOfStockTimestamps } = await import("./stock.js");

  const t0 = Date.now() - 2 * 60 * 60 * 1000;
  const t26h = Date.now() - 26 * 60 * 60 * 1000;

  await mutateDb((db) => {
    db.products.push(
      {
        id: "oos-lifecycle-item",
        name: "Spotify OOS Visibility Test",
        category: "Subscriptions",
        deliveryType: "Instant Code",
        requiresId: false,
        inputType: "none",
        visible: true,
        stock: 5,
        packages: [{ id: "oos-lc-1", label: "1 Month", priceEtb: 350, stock: 5, inStock: true, active: true }]
      },
      {
        id: "oos-manual-hidden-item",
        name: "Manually Hidden Restock Test",
        category: "Subscriptions",
        deliveryType: "Instant Code",
        requiresId: false,
        inputType: "none",
        visible: false, // manually hidden by admin
        stock: 0,
        outOfStockSince: new Date(t26h).toISOString(),
        autoHidden: true,
        packages: [{ id: "oos-mh-1", label: "1 Month", priceEtb: 350, stock: 0, inStock: false, active: true }]
      },
      {
        id: "8-ball-pool-test",
        name: "8 Ball Pool",
        category: "Game Currencies",
        fulfillmentType: "auto_fazercards",
        fazercardsKind: "topup",
        fazercardsCategoryId: "8_ball_pool",
        deliveryType: "UID Top-Up",
        requiresId: true,
        inputType: "uid",
        visible: true,
        stock: 50,
        packages: [{ id: "8bp-t1", label: "50 Cash", priceEtb: 400, stock: 50, inStock: true, active: true }]
      }
    );
    return { save: true };
  });

  // State 1: Product drops to Out of Stock -> stays visible on storefront with autoHidden: false
  await mutateDb((db) => {
    const p = db.products.find((x) => x.id === "oos-lifecycle-item");
    p.stock = 0;
    p.supplierInStock = false;
    p.packages[0].stock = 0;
    p.packages[0].inStock = false;
    syncOutOfStockTimestamps(p, { inStock: false, nowMs: t0, db });
    syncOutOfStockTimestamps(p, { inStock: false, nowMs: t0 + 60 * 60 * 1000, db });
    return { save: true };
  });

  const store1 = await api("/api/products");
  const storeP1 = store1.data.products.find((p) => p.id === "oos-lifecycle-item");
  assert.ok(storeP1, "OOS product must stay visible on storefront");
  assert.equal(storeP1.inStock, false);
  assert.equal(storeP1.autoHidden, false);

  // Visible FazerCards game outside the old 21-slug allowlist (8 Ball Pool) must appear on storefront!
  const store8bp = store1.data.products.find((p) => p.id === "8-ball-pool-test");
  assert.ok(store8bp, "Visible 8 Ball Pool game must appear on storefront /api/products");
  assert.equal(store8bp.availableStock, 50);

  // State 2: Even after 26 hours OOS (with stale autoHidden: true), product MUST remain visible on storefront
  await mutateDb((db) => {
    const p = db.products.find((x) => x.id === "oos-lifecycle-item");
    p.outOfStockSince = new Date(t26h).toISOString();
    p.autoHidden = true;
    p.packages[0].outOfStockSince = new Date(t26h).toISOString();
    p.packages[0].autoHidden = true;
    return { save: true };
  });

  const [store26h, snap26h] = await Promise.all([
    api("/api/products"),
    api("/api/admin/snapshot", { headers: adminHeaders })
  ]);
  const storeP2 = store26h.data.products.find((p) => p.id === "oos-lifecycle-item");
  assert.ok(storeP2, "24h+ OOS product must remain visible on storefront with Out of Stock badge");
  assert.equal(storeP2.inStock, false);
  assert.equal(storeP2.autoHidden, false);
  const adminP2 = snap26h.data.products.find((p) => p.id === "oos-lifecycle-item");
  assert.equal(adminP2.autoHidden, false);

  // State 3: Supplier restocks -> flips cleanly back to In Stock, while manually hidden stays hidden
  await mutateDb((db) => {
    const p = db.products.find((x) => x.id === "oos-lifecycle-item");
    p.stock = 12;
    p.supplierInStock = true;
    p.packages[0].stock = 12;
    p.packages[0].inStock = true;
    syncOutOfStockTimestamps(p, { inStock: true, db });

    const mh = db.products.find((x) => x.id === "oos-manual-hidden-item");
    mh.stock = 8;
    mh.supplierInStock = true;
    mh.packages[0].stock = 8;
    mh.packages[0].inStock = true;
    syncOutOfStockTimestamps(mh, { inStock: true, db });
    return { save: true };
  });

  const [storeRestocked, snapRestocked] = await Promise.all([
    api("/api/products"),
    api("/api/admin/snapshot", { headers: adminHeaders })
  ]);
  const storeP3 = storeRestocked.data.products.find((p) => p.id === "oos-lifecycle-item");
  assert.ok(storeP3, "Restocked product must be visible on storefront");
  assert.equal(storeP3.inStock, true);
  assert.equal(storeP3.outOfStockSince, null);
  assert.equal(storeP3.autoHidden, false);

  assert.equal(
    storeRestocked.data.products.find((p) => p.id === "oos-manual-hidden-item"),
    undefined,
    "Manually hidden product must stay hidden even after supplier restock"
  );
  const adminMh = snapRestocked.data.products.find((p) => p.id === "oos-manual-hidden-item");
  assert.equal(adminMh.visible, false);
  assert.equal(adminMh.autoHidden, false);
  assert.equal(adminMh.outOfStockSince, null);
});

test("21. Admin Automation toggles: persisted GET/PATCH /api/admin/settings, Auto-Deposit (API verify + fallback + dup block), and Auto-Buy (auto-deliver + failure fallback + Retry Auto-Buy)", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // 1. Auth guard + default values
  const unauthGet = await api("/api/admin/settings");
  assert.equal(unauthGet.status, 401);
  const unauthPatch = await api("/api/admin/settings", {
    method: "PATCH",
    body: { autoApproveDeposits: true }
  });
  assert.equal(unauthPatch.status, 401);

  const defGet = await api("/api/admin/settings", { headers: adminHeaders });
  assert.equal(defGet.status, 200);
  assert.equal(defGet.data.autoApproveDeposits, false);
  assert.equal(defGet.data.autoBuyOrders, false);

  // 2. Toggle ON and verify persistence across GET + snapshot
  const patchOn = await api("/api/admin/settings", {
    method: "PATCH",
    headers: adminHeaders,
    body: { autoApproveDeposits: true, autoBuyOrders: true }
  });
  assert.equal(patchOn.status, 200);
  assert.equal(patchOn.data.autoApproveDeposits, true);
  assert.equal(patchOn.data.autoBuyOrders, true);
  assert.ok(patchOn.data.updatedAt);

  const snapAfterPatch = await api("/api/admin/snapshot", { headers: adminHeaders });
  assert.equal(snapAfterPatch.data.automationSettings.autoApproveDeposits, true);
  assert.equal(snapAfterPatch.data.automationSettings.autoBuyOrders, true);

  // Create buyer + FazerCards test product
  const authRes = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 9600, first_name: "AutoBuyer", username: "auto_buyer" } }
  });
  const buyerHeaders = { "X-Buyer-Session": authRes.data.sessionToken };

  await mutateDb((db) => {
    const u = db.users.find((x) => String(x.telegramId) === "9600");
    if (u) u.walletBalance = 1000;
    db.products.push({
      id: "autobuy-fc-test",
      name: "PUBG Mobile AutoBuy Test",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      fulfillmentType: "auto_fazercards",
      fazercardsKind: "topup",
      fazercardsCategoryId: "pubg_mobile_auto",
      fazercardsCardId: "60_uc",
      fazercardsFieldKey: "player_id",
      requiresId: true,
      inputType: "uid",
      visible: true,
      stock: 10,
      packages: [
        {
          id: "ab-60uc",
          label: "60 UC",
          priceEtb: 220,
          stock: 10,
          inStock: true,
          active: true,
          fazercardsCategoryId: "pubg_mobile_auto",
          fazercardsCardId: "60_uc",
          fazercardsKind: "topup"
        }
      ]
    });
    return { save: true };
  });

  const prevLinksKey = process.env.LINKS_ET_API_KEY;
  const prevFazerKey = process.env.FAZERCARDS_API_KEY;
  const origFetch = global.fetch;
  process.env.LINKS_ET_API_KEY = "vk_test_auto";
  process.env.FAZERCARDS_API_KEY = "fc_test_auto";

  let fcMode = "success";
  global.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes("links.et/api/verify")) {
      const body = JSON.parse(init.body || "{}");
      if (body.reference === "TELE-AUTO-PASS-1") {
        return new Response(
          JSON.stringify({
            ok: true,
            providerKey: "telebirr",
            receiverCheck: { match: true, account: "match", name: "match", receiver: "BirrDrop Digital ET" },
            amountCheck: { match: true, result: "exact", expected: 500, paid: 500, difference: 0 },
            receipt: {
              source: "telebirr-html",
              receiptNo: "TELE-AUTO-PASS-1",
              amount: "500.00 Birr",
              settledAmount: 500,
              receiverAccount: "0940****65",
              receiverName: "BirrDrop Digital ET"
            }
          }),
          { status: 200 }
        );
      }
      if (body.reference === "TELE-AUTO-MISMATCH-1") {
        const exp = Number(body.expect?.amount || 0);
        const isExact = Math.abs(exp - 300) <= 0.01;
        return new Response(
          JSON.stringify({
            ok: true,
            providerKey: "telebirr",
            receiverCheck: { match: true, account: "match", name: "match", receiver: "BirrDrop Digital ET" },
            amountCheck: {
              match: isExact,
              result: isExact ? "exact" : "under",
              expected: exp,
              paid: 300,
              difference: 300 - exp
            },
            receipt: {
              source: "telebirr-html",
              receiptNo: "TELE-AUTO-MISMATCH-1",
              amount: "300.00 Birr",
              settledAmount: 300,
              receiverAccount: "0940****65",
              receiverName: "BirrDrop Digital ET"
            }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: false, error: "service_unavailable" }), { status: 503 });
    }
    if (urlStr.includes("reseller.fazercards.com") && urlStr.includes("/order")) {
      if (fcMode === "success") {
        return new Response(
          JSON.stringify({
            ok: true,
            order_id: "FC-AUTO-999",
            status: "completed",
            cards: [{ code: "UC-DELIVERED-999" }]
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ ok: false, error: "Insufficient supplier balance" }),
        { status: 402 }
      );
    }
    return origFetch(url, init);
  };

  try {
    // 3A. Auto-Deposit PASS -> atomically credits wallet & marks Approved (Auto - API Verified)
    const depPass = await api("/api/deposits", {
      method: "POST",
      headers: buyerHeaders,
      body: { amount: 500, method: "Telebirr", referenceId: "TELE-AUTO-PASS-1" }
    });
    assert.equal(depPass.status, 201);
    assert.equal(depPass.data.autoApproved, true);
    assert.equal(depPass.data.deposit.status, "approved");
    assert.equal(depPass.data.walletBalance, 1500); // 1000 + 500

    // 3B. Duplicate TX ID -> blocked immediately (409), wallet unchanged
    const depDup = await api("/api/deposits", {
      method: "POST",
      headers: buyerHeaders,
      body: { amount: 500, method: "Telebirr", referenceId: "TELE-AUTO-PASS-1" }
    });
    assert.equal(depDup.status, 409);

    // 3C. Valid receipt + mistyped amount -> returns retryable 422, ZERO pending ticket, TX NOT locked
    const depTypo = await api("/api/deposits", {
      method: "POST",
      headers: buyerHeaders,
      body: { amount: 500, method: "Telebirr", referenceId: "TELE-AUTO-MISMATCH-1" }
    });
    assert.equal(depTypo.status, 422);
    assert.equal(depTypo.data.code, "AMOUNT_MISMATCH_RETRY");
    assert.match(depTypo.data.error, /correct the amount and try again/i);

    const snapAfterTypo = await api("/api/admin/snapshot", { headers: adminHeaders });
    assert.equal(
      snapAfterTypo.data.deposits.find((d) => d.referenceId === "TELE-AUTO-MISMATCH-1"),
      undefined,
      "Amount typo must NOT create an Admin pending ticket or lock the TX ID"
    );

    // 3D. User corrects amount to 300 and resubmits same TX ID -> auto-approves immediately!
    const depFixed = await api("/api/deposits", {
      method: "POST",
      headers: buyerHeaders,
      body: { amount: 300, method: "Telebirr", referenceId: "TELE-AUTO-MISMATCH-1" }
    });
    assert.equal(depFixed.status, 201);
    assert.equal(depFixed.data.autoApproved, true);
    assert.equal(depFixed.data.deposit.status, "approved");
    assert.equal(depFixed.data.walletBalance, 1800); // 1500 + 300

    // 3E. API unavailable (503) -> routes cleanly to Pending (Manual Review) with reason, ZERO wallet credit
    const depApiDown = await api("/api/deposits", {
      method: "POST",
      headers: buyerHeaders,
      body: { amount: 400, method: "Telebirr", referenceId: "TELE-API-DOWN-1" }
    });
    assert.equal(depApiDown.status, 201);
    assert.equal(depApiDown.data.autoApproved, false);
    assert.equal(depApiDown.data.deposit.status, "pending_review");
    assert.equal(depApiDown.data.walletBalance, 1800);
    const snapAfterApiDown = await api("/api/admin/snapshot", { headers: adminHeaders });
    const adminApiDownDep = snapAfterApiDown.data.deposits.find(
      (d) => d.referenceId === "TELE-API-DOWN-1"
    );
    assert.equal(adminApiDownDep.manualReviewReason, "API unavailable");

    // 4A. Auto-Buy ON + supplier success -> auto-delivers (Delivered + autoFulfilled: true)
    fcMode = "success";
    const ordOk = await api("/api/orders", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "autobuy-fc-test", packageId: "ab-60uc", userId: "5123456789" }
    });
    assert.equal(ordOk.status, 201);
    assert.equal(ordOk.data.order.status, "Delivered");
    assert.equal(ordOk.data.order.autoFulfilled, true);
    assert.equal(ordOk.data.order.fazercards, undefined, "Customer response must not expose supplier metadata");
    assert.equal(ordOk.data.order.note, "Delivered automatically by BirrDrop.");
    const dbAfterOk = await loadDb({ bypassCache: true });
    const storedOk = dbAfterOk.orders.find((o) => o.id === ordOk.data.order.id);
    assert.equal(storedOk.fazercards.orderId, "FC-AUTO-999");

    // 4B. Auto-Buy ON + supplier failure -> auto-refunds exact ETB, restores stock, marks Refunded with autoBuyError logged for admin
    const balBeforeFail = ordOk.data.walletBalance;
    fcMode = "fail";
    const ordFail = await api("/api/orders", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "autobuy-fc-test", packageId: "ab-60uc", userId: "5123456789" }
    });
    assert.equal(ordFail.status, 201);
    assert.equal(ordFail.data.order.status, "Refunded");
    assert.equal(ordFail.data.refunded, true);
    assert.equal(ordFail.data.walletBalance, balBeforeFail, "Exact ETB deducted must be auto-refunded on supplier failure");
    assert.equal(ordFail.data.order.autoBuyFailed, undefined);
    assert.match(ordFail.data.order.note, /refunded to your BirrDrop wallet/i);
    const dbAfterFail = await loadDb({ bypassCache: true });
    const storedFail = dbAfterFail.orders.find((o) => o.id === ordFail.data.order.id);
    assert.equal(storedFail.status, "Refunded");
    assert.equal(storedFail.walletRefunded, true);
    assert.equal(storedFail.autoBuyFailed, true);
    assert.equal(ordFail.data.order.autoBuyError, undefined);
    assert.match(storedFail.autoBuyError, /balance|supplier/i);

    // Retry Auto-Buy safely rejects an already-refunded order (cannot deliver free product)
    fcMode = "success";
    const retryRes = await api(`/api/admin/orders/${ordFail.data.order.id}/retry-autobuy`, {
      method: "POST",
      headers: adminHeaders
    });
    assert.equal(retryRes.status, 400);
  } finally {
    global.fetch = origFetch;
    if (prevLinksKey === undefined) delete process.env.LINKS_ET_API_KEY;
    else process.env.LINKS_ET_API_KEY = prevLinksKey;
    if (prevFazerKey === undefined) delete process.env.FAZERCARDS_API_KEY;
    else process.env.FAZERCARDS_API_KEY = prevFazerKey;
    await api("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: { autoApproveDeposits: false, autoBuyOrders: false }
    });
  }
});

test("22. POST /api/admin/suppliers/unimport-hidden removes ONLY hidden supplier products while preserving live products and order history", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  const unauth = await api("/api/admin/suppliers/unimport-hidden", {
    method: "POST",
    body: { supplier: "all" }
  });
  assert.equal(unauth.status, 401);

  let ordersBeforeCount = 0;
  await mutateDb((db) => {
    ordersBeforeCount = db.orders.length;
    db.products.push(
      {
        id: "unimp-ct-hidden",
        name: "Hidden CheapTools Item",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 8801,
        visible: false,
        stock: 10,
        packages: [{ id: "u-1", label: "1M", priceEtb: 300, stock: 10, active: true }]
      },
      {
        id: "unimp-fc-hidden",
        name: "Hidden FazerCards Item",
        category: "Game Currencies",
        fulfillmentType: "auto_fazercards",
        fazercardsCategoryId: "hidden_game_test",
        visible: false,
        stock: 10,
        packages: [{ id: "u-2", label: "100 Coins", priceEtb: 200, stock: 10, active: true }]
      },
      {
        id: "unimp-fc-live",
        name: "Live FazerCards Item",
        category: "Game Currencies",
        fulfillmentType: "auto_fazercards",
        fazercardsCategoryId: "live_game_test",
        visible: true,
        stock: 10,
        packages: [{ id: "u-3", label: "100 Coins", priceEtb: 200, stock: 10, active: true }]
      }
    );
    return { save: true };
  });

  const res = await api("/api/admin/suppliers/unimport-hidden", {
    method: "POST",
    headers: adminHeaders,
    body: { supplier: "all" }
  });
  assert.equal(res.status, 200);
  assert.ok(res.data.unimportedCheapTools >= 1);
  assert.ok(res.data.unimportedFazerCards >= 1);
  assert.equal(res.data.totalRemoved, res.data.unimportedCheapTools + res.data.unimportedFazerCards);

  const freshDb = await loadDb({ bypassCache: true });
  assert.equal(freshDb.products.find((p) => p.id === "unimp-ct-hidden"), undefined);
  assert.equal(freshDb.products.find((p) => p.id === "unimp-fc-hidden"), undefined);
  assert.ok(freshDb.products.find((p) => p.id === "unimp-fc-live"), "Live product must remain untouched");
  assert.equal(freshDb.orders.length, ordersBeforeCount, "Order history must never be deleted");
});

test("23. CheapTools Auto-Buy parser never marks pending/null-code items Delivered or leaks raw JSON, and sync flips to Delivered when code arrives", async () => {
  const {
    interpretCheapToolsResponse,
    applyCheapToolsResultToOrder,
    isRawSupplierJson,
    syncBirrDropOrderWithCheapTools
  } = await import("./cheaptools.js");

  // 1. Pending / delayed CheapTools item even if top-level status says completed
  const pendingInterpreted = interpretCheapToolsResponse({
    ok: true,
    status: 200,
    sandbox: false,
    data: {
      success: true,
      data: {
        order_id: "CT-2612-Y2KDI",
        status: "completed",
        deliveries: [{ item_id: 799, status: "pending", delivered_code: null }]
      }
    }
  });
  assert.equal(pendingInterpreted.outcome, "pending");
  assert.equal(pendingInterpreted.deliveredCode, null);
  assert.equal(pendingInterpreted.orderId, "CT-2612-Y2KDI");

  const pendingOrder = {
    id: "ORD-CT-PENDING-1",
    telegramId: "990023",
    productName: "ChatGPT Plus 1M",
    status: "Processing",
    voucherCode: null,
    cheaptoolsOrderId: null
  };
  applyCheapToolsResultToOrder(pendingOrder, pendingInterpreted, { autoBuyMode: true });
  assert.equal(pendingOrder.status, "Processing");
  assert.equal(pendingOrder.cheaptoolsOrderId, "CT-2612-Y2KDI");
  assert.equal(pendingOrder.voucherCode, null);
  assert.equal(pendingOrder.cheaptools.deliveredCode, null);
  assert.equal(pendingOrder.note, "Order confirmed — preparing your digital item.");
  assert.equal(
    isRawSupplierJson('{"item_id":799,"status":"pending","delivered_code":null}'),
    true
  );

  // 2. Instant / completed item with clean delivered_code
  const instantInterpreted = interpretCheapToolsResponse({
    ok: true,
    status: 200,
    sandbox: false,
    data: {
      success: true,
      data: {
        order_id: "CT-2612-INST1",
        status: "completed",
        deliveries: [{ item_id: 800, status: "delivered", delivered_code: "XXXX-YYYY" }]
      }
    }
  });
  assert.equal(instantInterpreted.outcome, "delivered");
  assert.equal(instantInterpreted.deliveredCode, "XXXX-YYYY");

  const instantOrder = {
    id: "ORD-CT-INSTANT-1",
    telegramId: "990023",
    productName: "Canva Pro 3M",
    status: "Processing",
    voucherCode: null
  };
  applyCheapToolsResultToOrder(instantOrder, instantInterpreted, { autoBuyMode: true });
  assert.equal(instantOrder.status, "Delivered");
  assert.equal(instantOrder.voucherCode, "XXXX-YYYY");
  assert.equal(instantOrder.note, "Delivered automatically by BirrDrop.");

  // 3. Poll / Sync flips pending order from Processing -> Delivered once delivered_code is populated
  await mutateDb((db) => {
    db.orders.push(pendingOrder);
    return { save: true };
  });

  const prevCtKey = process.env.CHEAPTOOLS_API_KEY;
  const origFetch = global.fetch;
  globalThis.__BIRRDROP_SKIP_TG_NOTIFY__ = true;
  process.env.CHEAPTOOLS_API_KEY = "ct_test_key";

  global.fetch = async (url) => {
    if (String(url).includes("/orders/CT-2612-Y2KDI")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            order_id: "CT-2612-Y2KDI",
            status: "completed",
            deliveries: [
              { item_id: 799, status: "delivered", delivered_code: "CLEAN-CODE-9999" }
            ]
          }
        }),
        { status: 200 }
      );
    }
    return origFetch(url);
  };

  try {
    const synced = await syncBirrDropOrderWithCheapTools("CT-2612-Y2KDI", "ORD-CT-PENDING-1");
    assert.equal(synced.birrDropOrder.status, "Delivered");
    assert.equal(synced.birrDropOrder.voucherCode, "CLEAN-CODE-9999");
    assert.equal(synced.birrDropOrder.note, "Delivered automatically by BirrDrop.");
    assert.equal(synced.newlyDelivered, true);

    // 4. Security: /api/cheaptools/order-status blocks unauthenticated requests (401)
    const unauthStatus = await api("/api/cheaptools/order-status?publicId=CT-2612-Y2KDI");
    assert.equal(unauthStatus.status, 401);

    // 5. Legacy recovery: an order stuck in Delivered with raw JSON voucherCode is still polled by syncPendingCheapToolsOrders
    const { syncPendingCheapToolsOrders } = await import("./cheaptools.js");
    await mutateDb((db) => {
      db.orders.push({
        id: "ORD-CT-LEGACY-JSON",
        telegramId: "990023",
        productName: "Legacy Item",
        status: "Delivered",
        voucherCode: '{"item_id":799,"status":"pending","delivered_code":null}',
        cheaptoolsOrderId: "CT-2612-Y2KDI",
        cheaptools: { orderId: "CT-2612-Y2KDI" }
      });
      return { save: true };
    });
    const bg = await syncPendingCheapToolsOrders({ telegramId: "990023", minIntervalMs: 0 });
    assert.ok(bg.checked >= 1);
    const dbAfter = await loadDb({ bypassCache: true });
    const recovered = dbAfter.orders.find((o) => o.id === "ORD-CT-LEGACY-JSON");
    assert.equal(recovered.status, "Delivered");
    assert.equal(recovered.voucherCode, "CLEAN-CODE-9999");

    // 6. Legacy customer order note sanitization removes CheapTools/FazerCards/supplier IDs on customer endpoints
    const { sanitizeCustomerOrderNote } = await import("./index.js");
    assert.equal(
      sanitizeCustomerOrderNote("Delivered automatically via CheapTools."),
      "Delivered automatically by BirrDrop."
    );
    assert.equal(
      sanitizeCustomerOrderNote("Delivered automatically via FazerCards — copy your code below."),
      "Delivered automatically by BirrDrop — copy your code below."
    );
    assert.equal(
      sanitizeCustomerOrderNote("Order placed with supplier — awaiting delivery (usually 1–2 hours)."),
      "Order confirmed — preparing your digital item."
    );
    assert.equal(
      sanitizeCustomerOrderNote("Auto-Buy Failed: CheapTools balance low"),
      "Unable to complete automatically — our team is reviewing your order."
    );
  } finally {
    global.fetch = origFetch;
    globalThis.__BIRRDROP_SKIP_TG_NOTIFY__ = false;
    if (prevCtKey === undefined) delete process.env.CHEAPTOOLS_API_KEY;
    else process.env.CHEAPTOOLS_API_KEY = prevCtKey;
  }
});

test("24. roundToNiceEtb and supplier USD->ETB pricing round up cleanly across all 3 tiers", async () => {
  const { roundToNiceEtb, calculateNiceEtbPrice } = await import("./pricing.js");
  const { computeEtbPrice } = await import("./fazercards.js");

  // Under 500 ETB -> nearest 10 ETB (up)
  assert.equal(roundToNiceEtb(181), 190);
  assert.equal(roundToNiceEtb(342), 350);
  assert.equal(roundToNiceEtb(200), 200);
  assert.equal(roundToNiceEtb(491), 500);

  // 500 to 2,999 ETB -> nearest 50 ETB (up)
  assert.equal(roundToNiceEtb(500), 500);
  assert.equal(roundToNiceEtb(612), 650);
  assert.equal(roundToNiceEtb(1230), 1250);
  assert.equal(roundToNiceEtb(2960), 3000);

  // 3,000 ETB and above -> nearest 100 ETB (up)
  assert.equal(roundToNiceEtb(3000), 3000);
  assert.equal(roundToNiceEtb(4520), 4600);
  assert.equal(roundToNiceEtb(7840), 7900);

  // Floating point noise does not over-round exact multiples
  assert.equal(roundToNiceEtb(1.1 * 200), 220);
  assert.equal(roundToNiceEtb(0), 0);
  assert.equal(roundToNiceEtb(-50), 0);

  // USD -> ETB with rate 200 + 0% / percent / flat markup
  assert.equal(calculateNiceEtbPrice(1.89, { rate: 200, markupValue: 0 }), 380);
  assert.equal(calculateNiceEtbPrice(0.905, { rate: 200, markupMode: "percent", markupValue: 0 }), 190);
  assert.equal(calculateNiceEtbPrice(3.06, { rate: 200, markupMode: "percent", markupValue: 0 }), 650);
  assert.equal(calculateNiceEtbPrice(22.6, { rate: 200, markupMode: "percent", markupValue: 0 }), 4600);
  assert.equal(computeEtbPrice(1.89, { exchangeRateEtb: 200, markupMode: "percent", markupValue: 0 }), 380);
  assert.equal(computeEtbPrice(2.5, { exchangeRateEtb: 200, markupMode: "percent", markupValue: 25 }), 650);
  assert.equal(computeEtbPrice(1.0, { exchangeRateEtb: 200, markupMode: "flat", markupValue: 55 }), 260);

  // Verify 0% markup persists cleanly on both CheapTools & FazerCards Save & Reprice All
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  await mutateDb((db) => {
    db.products.push({
      id: "zero-markup-ct-test",
      name: "Zero Markup CT Item",
      category: "Subscriptions",
      fulfillmentType: "auto_cheaptools",
      cheaptoolsVariantId: 99901,
      visible: true,
      stock: 5,
      priceEtb: 999,
      packages: [{ id: "zm-ct-1", label: "1M", priceEtb: 999, wholesaleUsd: 1.89, stock: 5, active: true }]
    });
    return { save: true };
  });

  const ctCfg = await api("/api/admin/cheaptools/config", {
    method: "POST",
    headers: adminHeaders,
    body: { exchangeRateEtb: 200, markupMode: "percent", markupValue: 0, recalculatePrices: true }
  });
  assert.equal(ctCfg.status, 200);
  assert.equal(ctCfg.data.pricingConfig.markupValue, 0);
  assert.ok(ctCfg.data.repricedPackages >= 1);

  const dbAfterCt = await loadDb({ bypassCache: true });
  const repricedCt = dbAfterCt.products.find((p) => p.id === "zero-markup-ct-test");
  assert.equal(repricedCt.packages[0].priceEtb, 380);
  assert.equal(repricedCt.priceEtb, 380);

  const fcCfg = await api("/api/admin/fazercards/config", {
    method: "POST",
    headers: adminHeaders,
    body: { exchangeRateEtb: 200, markupMode: "percent", markupValue: 0, recalculatePrices: true }
  });
  assert.equal(fcCfg.status, 200);
  assert.equal(fcCfg.data.config.markupValue, 0);
  assert.equal(fcCfg.data.config.profitMarginPct, 0);

  // Verify Launch Promo Banner toggle persists in /api/admin/settings and reflects in /api/products
  const prodDefault = await api("/api/products");
  assert.equal(prodDefault.data.launchPromo?.enabled, true);

  const promoOff = await api("/api/admin/settings", {
    method: "PATCH",
    headers: adminHeaders,
    body: { launchPromoEnabled: false }
  });
  assert.equal(promoOff.status, 200);
  assert.equal(promoOff.data.launchPromoEnabled, false);

  const prodOff = await api("/api/products");
  assert.equal(prodOff.data.launchPromo?.enabled, false);

  // Restore Launch Promo ON
  await api("/api/admin/settings", {
    method: "PATCH",
    headers: adminHeaders,
    body: { launchPromoEnabled: true }
  });
});

test("Launch reset zeros user balances, clears orders/deposits/history, and preserves catalog & settings", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // Snapshot products, categories, and settings before seeding test financial data
  await mutateDb((db) => {
    db.users.push(
      {
        telegramId: "990001",
        firstName: "LaunchTesterA",
        username: "launch_a",
        walletBalance: 1250,
        transactions: [{ id: "tx-u1", amount: 1250 }],
        createdAt: "2026-12-01T00:00:00.000Z"
      },
      {
        telegramId: "990002",
        firstName: "LaunchTesterB",
        username: "launch_b",
        walletBalance: 400,
        createdAt: "2026-12-02T00:00:00.000Z"
      }
    );
    db.orders.push({
      id: "ORD-LAUNCH-TEST-1",
      telegramId: "990001",
      productId: "manual-test-prod",
      productName: "Manual Test Product",
      priceEtb: 250,
      status: "Delivered",
      createdAt: new Date().toISOString()
    });
    db.deposits.push({
      id: "DEP-LAUNCH-TEST-1",
      telegramId: "990001",
      amount: 1500,
      method: "Telebirr",
      referenceId: "TESTREF9901",
      status: "approved",
      createdAt: new Date().toISOString()
    });
    db.redemptions.push({ id: "RED-LAUNCH-1", orderId: "ORD-LAUNCH-TEST-1" });
    db.transactions = [{ id: "TX-TOP-1", amount: 1500 }];
    db.settings.paymentAccounts = {
      telebirr: { accountName: "BirrDrop Official", phoneNumber: "0911223344" },
      cbe: { accountName: "BirrDrop CBE", accountNumber: "1000123456789" },
      updatedAt: "2026-12-20T00:00:00.000Z"
    };
    return { save: true };
  });

  // Prime in-memory read cache before reset
  const beforeDb = await loadDb({ bypassCache: false });
  const beforeProductsSnapshot = JSON.stringify(beforeDb.products);
  const beforeSettingsSnapshot = JSON.stringify(beforeDb.settings);
  const beforeUserIds = beforeDb.users.map((u) => String(u.telegramId));
  assert.ok(beforeDb.orders.length >= 1);
  assert.ok(beforeDb.deposits.length >= 1);

  // 1. Missing or invalid confirmation is rejected with 400 without mutating data
  const missingConfirm = await api("/api/admin/launch-reset", {
    method: "POST",
    headers: adminHeaders,
    body: {}
  });
  assert.equal(missingConfirm.status, 400);

  const lowercaseConfirm = await api("/api/admin/launch-reset", {
    method: "POST",
    headers: adminHeaders,
    body: { confirmation: "reset" }
  });
  assert.equal(lowercaseConfirm.status, 400);

  const stillIntact = await loadDb({ bypassCache: true });
  assert.ok(stillIntact.orders.length >= 1);

  // 2. Valid confirmation resets balances & clears orders/deposits/history while preserving catalog & settings
  const resetRes = await api("/api/admin/launch-reset", {
    method: "POST",
    headers: adminHeaders,
    body: { confirmation: "RESET" }
  });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.data.ok, true);
  assert.equal(resetRes.data.summary.usersPreserved, beforeUserIds.length);
  assert.ok(resetRes.data.summary.usersBalancesReset >= 2);
  assert.ok(resetRes.data.summary.ordersCleared >= 1);
  assert.ok(resetRes.data.summary.depositsCleared >= 1);
  assert.ok(resetRes.data.summary.transactionsCleared >= 2);
  assert.equal(resetRes.data.summary.productsPreserved, beforeDb.products.length);

  // 3. Cached read (bypassCache: false) must immediately reflect the reset state
  const afterCachedDb = await loadDb({ bypassCache: false });
  assert.deepEqual(
    afterCachedDb.users.map((u) => String(u.telegramId)),
    beforeUserIds,
    "User accounts and IDs must stay intact"
  );
  for (const user of afterCachedDb.users) {
    assert.equal(user.walletBalance, 0, `User ${user.telegramId} walletBalance must be reset to 0`);
  }
  const testerA = afterCachedDb.users.find((u) => String(u.telegramId) === "990001");
  assert.equal(testerA.firstName, "LaunchTesterA");
  assert.equal(testerA.username, "launch_a");
  assert.deepEqual(testerA.transactions, []);

  assert.deepEqual(afterCachedDb.orders, []);
  assert.deepEqual(afterCachedDb.deposits, []);
  assert.deepEqual(afterCachedDb.redemptions, []);
  assert.deepEqual(afterCachedDb.transactions, []);

  assert.equal(
    JSON.stringify(afterCachedDb.products),
    beforeProductsSnapshot,
    "Products and pricing must remain completely untouched"
  );
  assert.equal(
    JSON.stringify(afterCachedDb.settings),
    beforeSettingsSnapshot,
    "Categories, filters, payment accounts, and store settings must remain completely untouched"
  );
});

test("Maintenance mode blocks new checkouts with 503 and inline quick restock updates stock & cache immediately", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  // 1. Unauthorized restock is rejected with 401
  const noAuthRestock = await api("/api/admin/products/manual-test-prod/stock", {
    method: "PATCH",
    body: { delta: 5 }
  });
  assert.equal(noAuthRestock.status, 401);

  // 2. Quick restock sets stock to 0, then increments +7, immediately visible via GET /api/products
  const oosRes = await api("/api/admin/products/manual-test-prod/stock", {
    method: "PATCH",
    headers: adminHeaders,
    body: { stock: 0 }
  });
  assert.equal(oosRes.status, 200);
  assert.equal(oosRes.data.stock, 0);

  const restockRes = await api("/api/admin/products/manual-test-prod/stock", {
    method: "PATCH",
    headers: adminHeaders,
    body: { delta: 7 }
  });
  assert.equal(restockRes.status, 200);
  assert.equal(restockRes.data.stock, 7);

  const prodAfterRestock = await api("/api/products");
  const manualItem = (prodAfterRestock.data.products || []).find((p) => p.id === "manual-test-prod");
  assert.equal(manualItem.availableStock, 7);

  // 3. Authenticate buyer via /api/auth/telegram, fund wallet, and toggle Maintenance Mode ON
  const authBuyer = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 990001, first_name: "MaintTester", username: "maint_tester" } }
  });
  assert.equal(authBuyer.status, 200);
  const buyerHeaders = { "X-Buyer-Session": authBuyer.data.sessionToken };

  await mutateDb((db) => {
    const existing = db.users.find((u) => String(u.telegramId) === "990001");
    if (existing) existing.walletBalance = 1000;
    else db.users.push({ telegramId: "990001", firstName: "MaintTester", walletBalance: 1000 });
    return { save: true };
  });

  const maintOn = await api("/api/admin/settings", {
    method: "PATCH",
    headers: adminHeaders,
    body: { maintenanceMode: true }
  });
  assert.equal(maintOn.status, 200);
  assert.equal(maintOn.data.maintenanceMode, true);

  const publicDuringMaint = await api("/api/products");
  assert.equal(publicDuringMaint.data.maintenanceMode, true);

  // Checkout must be blocked with 503 and 0 wallet deduction
  const blockedOrder = await api("/api/orders", {
    method: "POST",
    headers: buyerHeaders,
    body: {
      telegramId: "990001",
      productId: "manual-test-prod",
      packageId: "manual-pkg-1"
    }
  });
  assert.equal(blockedOrder.status, 503);
  const dbDuringMaint = await loadDb({ bypassCache: true });
  assert.equal(
    dbDuringMaint.users.find((u) => String(u.telegramId) === "990001").walletBalance,
    1000,
    "Wallet must not be deducted while Maintenance Mode is active"
  );

  // 4. Resume Live Store -> checkout works normally again
  const maintOff = await api("/api/admin/settings", {
    method: "PATCH",
    headers: adminHeaders,
    body: { maintenanceMode: false }
  });
  assert.equal(maintOff.status, 200);
  assert.equal(maintOff.data.maintenanceMode, false);

  const okOrder = await api("/api/orders", {
    method: "POST",
    headers: buyerHeaders,
    body: {
      telegramId: "990001",
      productId: "manual-test-prod",
      packageId: "manual-pkg-1"
    }
  });
  assert.equal(okOrder.status, 201);
  assert.equal(okOrder.data.walletBalance, 1000 - Number(manualItem.packages[0].priceEtb));
});

test("GET /api/admin/sync-stock syncs live CheapTools stock, caches for 60s, and preserves last known stock on supplier error", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const prevCtKey = process.env.CHEAPTOOLS_API_KEY;
  process.env.CHEAPTOOLS_API_KEY = "test-ct-sync-key";

  await mutateDb((db) => {
    db.products.push(
      {
        id: "ct-sync-live-item",
        name: "CT Sync Live Item",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 77001,
        visible: true,
        stock: 2,
        inStock: true,
        packages: [{ id: "ct-sync-p1", label: "1M", priceEtb: 450, stock: 2, inStock: true, active: true }]
      },
      {
        id: "ct-sync-oos-item",
        name: "CT Sync OOS Item",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 77002,
        visible: true,
        stock: 9,
        inStock: true,
        packages: [{ id: "ct-sync-p2", label: "1M", priceEtb: 500, stock: 9, inStock: true, active: true }]
      }
    );
    return { save: true };
  });

  const realFetch = globalThis.fetch;
  let ctCallCount = 0;
  let simulateFailure = false;

  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.includes("cheaptools.shop")) {
      ctCallCount++;
      if (simulateFailure) {
        return new Response(JSON.stringify({ error: "Upstream supplier 503" }), {
          status: 503,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 700,
              name: "CT Sync Pack",
              slug: "ct-sync-pack",
              variants: [
                { id: 77001, name: "1M", price: "2.00", in_stock: true, available_count: 14 },
                { id: 77002, name: "1M OOS", price: "2.50", in_stock: false, available_count: 0 }
              ]
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return realFetch(url, opts);
  };

  try {
    // 1. Live sync updates exact stock & inStock in DB and returns lastSyncedAt
    const sync1 = await api("/api/admin/sync-stock?force=true", { headers: adminHeaders });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.data.ok, true);
    assert.equal(sync1.data.cached, false);
    assert.ok(sync1.data.lastSyncedAt);
    const callsAfterFirstSync = ctCallCount;
    assert.ok(callsAfterFirstSync >= 1);

    const dbAfterSync = await loadDb({ bypassCache: false });
    const liveProd = dbAfterSync.products.find((p) => p.id === "ct-sync-live-item");
    const oosProd = dbAfterSync.products.find((p) => p.id === "ct-sync-oos-item");
    assert.equal(liveProd.stock, 14);
    assert.equal(liveProd.inStock, true);
    assert.equal(oosProd.stock, 0);
    assert.equal(oosProd.inStock, false);

    // 2. Second call within 60s TTL returns cached response without hitting supplier API again
    const syncCached = await api("/api/admin/sync-stock", { headers: adminHeaders });
    assert.equal(syncCached.status, 200);
    assert.equal(syncCached.data.cached, true);
    assert.equal(ctCallCount, callsAfterFirstSync, "60s TTL cache must avoid re-hitting supplier API");

    // 3. Supplier API failure returns non-blocking warning and preserves last known stock (14)
    simulateFailure = true;
    const syncWarn = await api("/api/admin/sync-stock?force=true", { headers: adminHeaders });
    assert.equal(syncWarn.status, 200);
    assert.equal(syncWarn.data.ok, true);
    assert.ok(Array.isArray(syncWarn.data.warnings) && syncWarn.data.warnings.length >= 1);
    assert.equal(syncWarn.data.suppliers.cheaptools.status, "error");

    const dbAfterFail = await loadDb({ bypassCache: true });
    assert.equal(
      dbAfterFail.products.find((p) => p.id === "ct-sync-live-item").stock,
      14,
      "Last known stock must be preserved when supplier API fails"
    );
  } finally {
    globalThis.fetch = realFetch;
    if (prevCtKey === undefined) delete process.env.CHEAPTOOLS_API_KEY;
    else process.env.CHEAPTOOLS_API_KEY = prevCtKey;
  }
});

test("Admin buyer balance adjustments prevent negative balance, log history, and blocking enforces checkout & deposit blocks", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

  const authRes = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 995501, first_name: "BuyerHub", last_name: "Tester", username: "buyer_hub_et" } }
  });
  assert.equal(authRes.status, 200);
  const buyerHeaders = { "X-Buyer-Session": authRes.data.sessionToken };

  // 1. Credit +500 ETB with note
  const creditRes = await api("/api/admin/users/995501/balance", {
    method: "POST",
    headers: adminHeaders,
    body: { type: "credit", amount: 500, note: "Manual refund" }
  });
  assert.equal(creditRes.status, 200);
  assert.equal(creditRes.data.ok, true);
  assert.equal(creditRes.data.walletBalance, 500);
  assert.equal(creditRes.data.transaction.type, "credit");
  assert.equal(creditRes.data.transaction.note, "Manual refund");

  // Cached read immediately sees updated balance & logged transaction
  const cachedAfterCredit = await loadDb({ bypassCache: false });
  const uCredit = cachedAfterCredit.users.find((u) => String(u.telegramId) === "995501");
  assert.equal(uCredit.walletBalance, 500);
  assert.equal(uCredit.transactions[0].note, "Manual refund");

  // 2. Debit -150 ETB with note
  const debitRes = await api("/api/admin/users/995501/balance", {
    method: "POST",
    headers: adminHeaders,
    body: { type: "debit", amount: 150, note: "Deposit fix" }
  });
  assert.equal(debitRes.status, 200);
  assert.equal(debitRes.data.walletBalance, 350);
  assert.equal(debitRes.data.user.transactions.length, 2);

  // 3. Over-debit (> 350 ETB) rejected with 400 and never produces negative balance
  const overDebit = await api("/api/admin/users/995501/balance", {
    method: "POST",
    headers: adminHeaders,
    body: { type: "debit", amount: 400, note: "Too much" }
  });
  assert.equal(overDebit.status, 400);
  const afterOver = await loadDb({ bypassCache: true });
  assert.equal(afterOver.users.find((u) => String(u.telegramId) === "995501").walletBalance, 350);

  // 4. Credit extra so buyer can afford checkout, then block user -> blocks BOTH deposits and orders with 403
  await api("/api/admin/users/995501/balance", {
    method: "POST",
    headers: adminHeaders,
    body: { type: "credit", amount: 500, note: "Top up for block test" }
  });

  const blockRes = await api("/api/admin/users/995501/status", {
    method: "POST",
    headers: adminHeaders,
    body: { isBlocked: true }
  });
  assert.equal(blockRes.status, 200);
  assert.equal(blockRes.data.isBlocked, true);
  assert.equal(blockRes.data.user.isBlocked, true);

  const blockedDep = await api("/api/deposits", {
    method: "POST",
    headers: buyerHeaders,
    body: {
      telegramId: "995501",
      amount: 200,
      method: "Telebirr",
      referenceId: "BLOCKEDREF995501"
    }
  });
  assert.equal(blockedDep.status, 403);
  assert.equal(blockedDep.data.code, "USER_BLOCKED");

  const blockedOrder = await api("/api/orders", {
    method: "POST",
    headers: buyerHeaders,
    body: {
      telegramId: "995501",
      productId: "manual-test-prod",
      packageId: "manual-pkg-1"
    }
  });
  assert.equal(blockedOrder.status, 403);
  assert.equal(blockedOrder.data.code, "USER_BLOCKED");

  // 5. Unblock user -> checkout works again cleanly
  const unblockRes = await api("/api/admin/users/995501/status", {
    method: "POST",
    headers: adminHeaders,
    body: { isBlocked: false }
  });
  assert.equal(unblockRes.status, 200);
  assert.equal(unblockRes.data.isBlocked, false);

  const okOrder = await api("/api/orders", {
    method: "POST",
    headers: buyerHeaders,
    body: {
      telegramId: "995501",
      productId: "manual-test-prod",
      packageId: "manual-pkg-1"
    }
  });
  assert.equal(okOrder.status, 201);
});

test("PDF price list matches live storefront product page 1-for-1 across custom overrides, synced API items, durations, OOS, hidden items, and ASCII sanitization", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const { buildPriceListPdfData, sanitizePdfText } = await import(
    "../client/src/admin/exportSourcePricesPdf.js"
  );
  const { formatCustomerEtb } = await import("../client/src/utils/pricing.js");

  await mutateDb((db) => {
    db.products.push(
      // 1. Synced CheapTools API product with emojis/em-dash & wholesaleUsd (custom locked retail price)
      {
        id: "pdf-parity-chatgpt",
        name: "🔥 ChatGPT Plus — Shared ✨",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 88101,
        manualPriceLock: true,
        visible: true,
        stock: 14,
        inStock: true,
        packages: [
          {
            id: "chatgpt-1m",
            label: "1 Month",
            priceEtb: 1450,
            wholesaleUsd: 5.5,
            stock: 14,
            inStock: true,
            active: true
          }
        ]
      },
      // 2. Multi-duration product (1M / 3M / 12M) + disabled package that must be skipped
      {
        id: "pdf-parity-canva",
        name: "Canva Pro Team",
        category: "Subscriptions",
        visible: true,
        stock: 20,
        inStock: true,
        packages: [
          { id: "canva-12m", label: "12 Months", priceEtb: 2900, stock: 8, inStock: true, active: true },
          { id: "canva-1m", label: "1 Month", priceEtb: 350, stock: 7, inStock: true, active: true },
          { id: "canva-3m", label: "3 Months", priceEtb: 900, stock: 5, inStock: true, active: true },
          { id: "canva-old", label: "Legacy Plan", priceEtb: 9999, stock: 5, inStock: true, active: false }
        ]
      },
      // 3. Sale / override price product (normal 900 ETB -> active sale 650 ETB)
      {
        id: "pdf-parity-spotify",
        name: "Spotify Premium",
        category: "Subscriptions",
        visible: true,
        stock: 6,
        inStock: true,
        packages: [
          {
            id: "spot-1m",
            label: "1 Month",
            priceEtb: 900,
            salePriceEtb: 650,
            stock: 6,
            inStock: true,
            active: true
          }
        ]
      },
      // 4. Out-of-stock live product
      {
        id: "pdf-parity-oos",
        name: "Netflix 4K Slot",
        category: "Subscriptions",
        visible: true,
        stock: 0,
        inStock: false,
        packages: [
          { id: "nf-1m", label: "1 Month", priceEtb: 750, stock: 0, inStock: false, active: true }
        ]
      },
      // 5. Hidden product (must be excluded from live PDF)
      {
        id: "pdf-parity-hidden",
        name: "Hidden Internal Item",
        category: "Subscriptions",
        visible: false,
        stock: 10,
        inStock: true,
        packages: [
          { id: "hid-1", label: "Hidden Pack", priceEtb: 500, stock: 10, inStock: true, active: true }
        ]
      }
    );
    return { save: true };
  });

  // Fetch BOTH live storefront products AND live PDF report with no-store
  const [storeRes, pdfReportRes] = await Promise.all([
    api("/api/products"),
    api("/api/admin/products/source-prices?supplier=all&visibility=live", { headers: adminHeaders })
  ]);
  assert.equal(storeRes.status, 200);
  assert.equal(pdfReportRes.status, 200);

  const pdfData = buildPriceListPdfData(pdfReportRes.data);
  const allPdfRows = pdfData.groups.flatMap((g) => g.rows);
  const pdfByOptionKey = new Map(allPdfRows.map((r) => [r.optionKey, r]));

  // Hidden product and disabled package must NEVER appear in the live PDF
  assert.equal(pdfByOptionKey.has("pdf-parity-hidden::hid-1"), false);
  assert.equal(pdfByOptionKey.has("pdf-parity-canva::canva-old"), false);

  // Verify 1-for-1 raw ETB price, formatted label, and stock parity across all 5 test cases
  const expectedKeys = [
    "pdf-parity-chatgpt::chatgpt-1m",
    "pdf-parity-canva::canva-1m",
    "pdf-parity-canva::canva-3m",
    "pdf-parity-canva::canva-12m",
    "pdf-parity-spotify::spot-1m",
    "pdf-parity-oos::nf-1m"
  ];

  const storeByOptionKey = new Map();
  for (const prod of storeRes.data.products || []) {
    for (const pkg of prod.packages || []) {
      storeByOptionKey.set(`${prod.id}::${pkg.id}`, { prod, pkg });
    }
  }

  for (const key of expectedKeys) {
    const storeItem = storeByOptionKey.get(key);
    const pdfRow = pdfByOptionKey.get(key);
    assert.ok(storeItem, `Storefront missing ${key}`);
    assert.ok(pdfRow, `PDF missing ${key}`);

    // Exact 1-for-1 numeric selling price & availability match
    assert.equal(pdfRow.priceEtb, storeItem.pkg.priceEtb, `Price mismatch on ${key}`);
    assert.equal(pdfRow.inStock, Boolean(storeItem.pkg.inStock), `inStock mismatch on ${key}`);
    assert.equal(pdfRow.stock, Number(storeItem.pkg.stock), `stock mismatch on ${key}`);
    assert.ok(
      pdfRow.formattedPrice.startsWith(formatCustomerEtb(storeItem.pkg.priceEtb)),
      `Formatted label mismatch on ${key}: got ${pdfRow.formattedPrice}`
    );

    // Strict plain ASCII verification (zero garbled emojis/em-dashes in PDF text)
    assert.equal(/^[\x20-\x7E]+$/.test(pdfRow.displayName), true, `Non-ASCII in displayName: ${pdfRow.displayName}`);
    assert.equal(/^[\x20-\x7E]+$/.test(pdfRow.formattedPrice), true, `Non-ASCII in price: ${pdfRow.formattedPrice}`);
    assert.equal(/^[\x20-\x7E]+$/.test(pdfRow.availabilityLabel), true);
  }

  // Spot-check specific expectations
  assert.equal(pdfByOptionKey.get("pdf-parity-chatgpt::chatgpt-1m").displayName, "ChatGPT Plus - Shared");
  assert.equal(pdfByOptionKey.get("pdf-parity-chatgpt::chatgpt-1m").priceEtb, 1450);
  assert.equal(pdfByOptionKey.get("pdf-parity-spotify::spot-1m").priceEtb, 650);
  assert.equal(pdfByOptionKey.get("pdf-parity-spotify::spot-1m").formattedPrice, "650 ETB (was 900 ETB)");
  assert.equal(pdfByOptionKey.get("pdf-parity-oos::nf-1m").availabilityLabel, "Out of Stock");
  assert.equal(sanitizePdfText("🔥 Promo — 1 Month · VIP ✨"), "Promo - 1 Month | VIP");
});

test("ensureFreshSupplierStock enforces 120s TTL, preserves custom retail ETB while updating stock/cost, and /api/cron/sync-suppliers verifies CRON_SECRET", async () => {
  const prevCronSecret = process.env.CRON_SECRET;
  const prevCtKey = process.env.CHEAPTOOLS_API_KEY;
  process.env.CRON_SECRET = "birrdrop-cron-secret-test-9922";
  process.env.CHEAPTOOLS_API_KEY = "test-ct-cron-key";

  const { clearLocalSupplierSyncMeta } = await import("./db.js");
  clearLocalSupplierSyncMeta();

  // 1. /api/cron/sync-suppliers rejects missing and wrong Bearer secret with 401
  const noCronAuth = await api("/api/cron/sync-suppliers");
  assert.equal(noCronAuth.status, 401);
  const badCronAuth = await api("/api/cron/sync-suppliers", {
    headers: { Authorization: "Bearer wrong-cron-secret" }
  });
  assert.equal(badCronAuth.status, 401);

  // Seed a CheapTools product with custom live retail price (1450 ETB) that must stay untouched
  const realFetch = globalThis.fetch;
  let ctUpstreamHits = 0;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.includes("cheaptools.shop")) {
      ctUpstreamHits++;
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 881,
              name: "ChatGPT Plus",
              slug: "chatgpt-plus",
              variants: [
                { id: 88101, name: "1 Month", price: "6.25", in_stock: true, available_count: 19 }
              ]
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return realFetch(url, opts);
  };

  try {
    // 2. Authorized cron run triggers live supplier sync, updates stock (19) & wholesaleUsd (6.25), preserves retail (1450)
    const cronOk = await api("/api/cron/sync-suppliers", {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    assert.equal(cronOk.status, 200);
    assert.equal(cronOk.data.ok, true);
    assert.ok(cronOk.data.lastSyncedAt);
    const hitsAfterCron = ctUpstreamHits;
    assert.ok(hitsAfterCron >= 1);

    const dbAfterCron = await loadDb({ bypassCache: true });
    const cg = dbAfterCron.products.find((p) => p.id === "pdf-parity-chatgpt");
    assert.equal(cg.stock, 19);
    assert.equal(cg.inStock, true);
    assert.equal(cg.wholesaleUsd, 6.25);
    assert.equal(cg.packages[0].priceEtb, 1450, "Custom retail ETB selling price must stay preserved");

    // 3. Subsequent storefront GET /api/products within 120s TTL must NOT re-hit CheapTools upstream!
    const storeRes = await api("/api/products");
    assert.equal(storeRes.status, 200);
    assert.ok(storeRes.data.stockSyncedAt);
    assert.equal(ctUpstreamHits, hitsAfterCron, "Fresh 120s TTL must skip duplicate upstream supplier API calls");
  } finally {
    globalThis.fetch = realFetch;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    if (prevCtKey === undefined) delete process.env.CHEAPTOOLS_API_KEY;
    else process.env.CHEAPTOOLS_API_KEY = prevCtKey;
  }
});

test("Internal Profit Report PDF computes Buy USD, Buy ETB, Selling ETB, Profit ETB, Margin %, dynamic rate, manual cost fallback, and flags <=0 profit", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const { buildPriceListPdfData } = await import("../client/src/admin/exportSourcePricesPdf.js");

  await mutateDb((db) => {
    db.cheaptoolsConfig = { ...(db.cheaptoolsConfig || {}), exchangeRateEtb: 200 };
    db.fazercardsConfig = { ...(db.fazercardsConfig || {}), exchangeRateEtb: 200 };
    db.products.push(
      // 1. Exact Netflix Premium 4K UHD 1M verification case (custom locked 300 ETB retail)
      {
        id: "profit-test-netflix-1m",
        name: "Netflix Premium 4K UHD 1M",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 91001,
        manualPriceLock: true,
        visible: true,
        stock: 1,
        inStock: true,
        packages: [
          {
            id: "nf-4k-1m",
            label: "1 Month",
            priceEtb: 300,
            wholesaleUsd: 1.2,
            stock: 1,
            inStock: true,
            active: true
          }
        ]
      },
      // 2. Manual non-USD product with saved ETB cost (no wholesaleUsd -> no NaN)
      {
        id: "profit-test-manual-etb",
        name: "Local Manual Voucher",
        category: "Subscriptions",
        visible: true,
        stock: 5,
        inStock: true,
        packages: [
          {
            id: "man-etb-1",
            label: "Standard",
            priceEtb: 550,
            costEtb: 400,
            stock: 5,
            inStock: true,
            active: true
          }
        ]
      },
      // 3. Underpriced item (negative profit) that must be flagged in red & summary footer
      {
        id: "profit-test-underpriced",
        name: "Underpriced Test Sub",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 91002,
        manualPriceLock: true,
        visible: true,
        stock: 3,
        inStock: true,
        packages: [
          {
            id: "under-1",
            label: "1M",
            priceEtb: 380,
            wholesaleUsd: 2.0,
            stock: 3,
            inStock: true,
            active: true
          }
        ]
      }
    );
    return { save: true };
  });

  const reportRes = await api("/api/admin/products/source-prices?supplier=all&visibility=live", {
    headers: adminHeaders
  });
  assert.equal(reportRes.status, 200);

  const pdfData = buildPriceListPdfData(reportRes.data);
  assert.equal(pdfData.exchangeRate, 200);
  assert.equal(pdfData.exchangeRateLabel, "Exchange Rate: 1 USD = 200 ETB");

  const allRows = pdfData.groups.flatMap((g) => g.rows);
  const byKey = new Map(allRows.map((r) => [r.optionKey, r]));

  // Verify Netflix Premium 4K UHD 1M exact numbers
  const nf = byKey.get("profit-test-netflix-1m::nf-4k-1m");
  assert.ok(nf);
  assert.equal(nf.displayName, "Netflix Premium 4K UHD 1M");
  assert.equal(nf.stockLabel, "1 left");
  assert.equal(nf.formattedBuyUsd, "$1.20");
  assert.equal(nf.buyPriceEtb, 240);
  assert.equal(nf.formattedBuyEtb, "240 ETB");
  assert.equal(nf.sellingPriceEtb, 300);
  assert.equal(nf.formattedPrice, "300 ETB");
  assert.equal(nf.profitEtb, 60);
  assert.equal(nf.formattedProfitEtb, "+60 ETB");
  assert.equal(nf.marginPct, 20.0);
  assert.equal(nf.formattedMarginPct, "20.0%");
  assert.equal(nf.isUnderpriced, false);

  // Verify manual ETB-only product (no wholesaleUsd -> "-" and safe profit)
  const man = byKey.get("profit-test-manual-etb::man-etb-1");
  assert.ok(man);
  assert.equal(man.formattedBuyUsd, "-");
  assert.equal(man.formattedBuyEtb, "400 ETB");
  assert.equal(man.formattedProfitEtb, "+150 ETB");
  assert.equal(man.formattedMarginPct, "27.3%");

  // Verify underpriced item flagged in red & summary footer
  const under = byKey.get("profit-test-underpriced::under-1");
  assert.ok(under);
  assert.equal(under.formattedBuyUsd, "$2.00");
  assert.equal(under.formattedBuyEtb, "400 ETB");
  assert.equal(under.formattedPrice, "380 ETB");
  assert.equal(under.formattedProfitEtb, "-20 ETB");
  assert.equal(under.formattedMarginPct, "-5.3%");
  assert.equal(under.isUnderpriced, true);
  assert.ok(pdfData.summary.underpricedCount >= 1);
  assert.ok(pdfData.summary.underpricedItems.some((i) => i.optionKey === "profit-test-underpriced::under-1"));
  assert.ok(Number.isFinite(pdfData.summary.avgProfitEtb));

  // Verify dynamic exchange rate (never hardcoded 200)
  await mutateDb((db) => {
    db.cheaptoolsConfig.exchangeRateEtb = 210;
    db.fazercardsConfig.exchangeRateEtb = 210;
    return { save: true };
  });
  const report210 = await api("/api/admin/products/source-prices?supplier=all&visibility=live", {
    headers: adminHeaders
  });
  const pdf210 = buildPriceListPdfData(report210.data);
  assert.equal(pdf210.exchangeRate, 210);
  assert.equal(pdf210.exchangeRateLabel, "Exchange Rate: 1 USD = 210 ETB");
  const nf210 = pdf210.groups.flatMap((g) => g.rows).find((r) => r.optionKey === "profit-test-netflix-1m::nf-4k-1m");
  assert.equal(nf210.formattedBuyEtb, "252 ETB");
  assert.equal(nf210.formattedProfitEtb, "+48 ETB");
  assert.equal(nf210.formattedMarginPct, "16.0%");
});

test("Audit fixes: locked supplier catalogs, fail-closed env webhooks, salePriceEtb checkout, secondary checkout guards, CheapTools auto-refund, hex order IDs, prod auth fail-closed, and 503 on Redis outage", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const prevCtSecret = process.env.CHEAPTOOLS_WEBHOOK_SECRET;
  const prevFcSecret = process.env.FAZERCARDS_WEBHOOK_SECRET;
  const prevCtKey = process.env.CHEAPTOOLS_API_KEY;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevBotToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevBotToken2 = process.env.BOT_TOKEN;
  const prevUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const origFetch = global.fetch;

  try {
    // 1A. Supplier catalog routes require Admin auth
    const ctPub = await api("/api/cheaptools/catalog");
    assert.equal(ctPub.status, 401);
    const fcPub = await api("/api/fazercards/catalog");
    assert.equal(fcPub.status, 401);

    // 1B. Webhooks fail closed (401) when env secret is unset (even if DB has a legacy fazercardsConfig.webhookSecret)
    delete process.env.CHEAPTOOLS_WEBHOOK_SECRET;
    delete process.env.FAZERCARDS_WEBHOOK_SECRET;
    await mutateDb((db) => {
      db.fazercardsConfig = { ...(db.fazercardsConfig || {}), webhookSecret: "legacy-db-secret-must-be-ignored" };
      return { save: true };
    });

    const ctWhNoSecret = await api("/api/webhooks/cheaptools", {
      method: "POST",
      body: { event: "webhook.test" }
    });
    assert.equal(ctWhNoSecret.status, 401);

    const fcWhNoSecret = await api("/api/webhooks/fazercards", {
      method: "POST",
      body: { event: "webhook.test" }
    });
    assert.equal(fcWhNoSecret.status, 401);

    // Valid env secret + valid HMAC succeeds; invalid signature returns 401
    process.env.CHEAPTOOLS_WEBHOOK_SECRET = "ct-env-secret-test";
    process.env.FAZERCARDS_WEBHOOK_SECRET = "fc-env-secret-test";
    const testBodyStr = JSON.stringify({ event: "webhook.test" });
    const ctSig = "sha256=" + crypto.createHmac("sha256", "ct-env-secret-test").update(testBodyStr, "utf8").digest("hex");
    const fcSig = "sha256=" + crypto.createHmac("sha256", "fc-env-secret-test").update(testBodyStr, "utf8").digest("hex");

    const ctWhBad = await api("/api/webhooks/cheaptools", {
      method: "POST",
      headers: { "x-webhook-signature": "sha256=0000" },
      body: { event: "webhook.test" }
    });
    assert.equal(ctWhBad.status, 401);
    const ctWhOk = await api("/api/webhooks/cheaptools", {
      method: "POST",
      headers: { "x-webhook-signature": ctSig },
      body: { event: "webhook.test" }
    });
    assert.equal(ctWhOk.status, 200);

    const fcWhBad = await api("/api/webhooks/fazercards", {
      method: "POST",
      headers: { "x-webhook-signature": "sha256=0000" },
      body: { event: "webhook.test" }
    });
    assert.equal(fcWhBad.status, 401);
    const fcWhOk = await api("/api/webhooks/fazercards", {
      method: "POST",
      headers: { "x-webhook-signature": fcSig },
      body: { event: "webhook.test" }
    });
    assert.equal(fcWhOk.status, 200);

    // 2A. POST /api/orders charges salePriceEtb & generates hex Order ID
    const buyerAuth = await api("/api/auth/telegram", {
      method: "POST",
      body: { user: { id: 881234, first_name: "AuditBuyer", username: "audit_buyer" } }
    });
    assert.equal(buyerAuth.status, 200);
    const buyerHeaders = { "x-buyer-session": buyerAuth.data.sessionToken };

    await mutateDb((db) => {
      const u = db.users.find((x) => String(x.telegramId) === "881234");
      u.walletBalance = 1000;
      u.isBlocked = false;
      db.products = db.products.filter(
        (p) => !["audit-sale-prod", "audit-ct-autobuy", "audit-fc-fulfill", "audit-gemini-prod"].includes(p.id)
      );
      db.products.push(
        {
          id: "audit-sale-prod",
          name: "Sale Item Test",
          category: "Subscriptions",
          visible: true,
          stock: 5,
          requiresId: false,
          inputType: "none",
          deliveryType: "Instant Code",
          fulfillmentType: "manual",
          packages: [{ id: "sale-1m", label: "1 Month", priceEtb: 500, salePriceEtb: 320, active: true }]
        },
        {
          id: "audit-ct-autobuy",
          name: "CheapTools Fail Refund Test",
          category: "Subscriptions",
          visible: true,
          stock: 4,
          supplierStock: 4,
          supplierInStock: true,
          requiresId: false,
          inputType: "none",
          deliveryType: "Instant Code",
          fulfillmentType: "auto_cheaptools",
          cheaptoolsVariantId: 778899,
          packages: [{ id: "ct-1m", label: "1 Month", priceEtb: 250, active: true }]
        },
        {
          id: "audit-fc-fulfill",
          name: "PUBG Mobile",
          category: "Games & Passes",
          visible: true,
          stock: 4,
          supplierInStock: true,
          requiresId: true,
          inputType: "uid",
          deliveryType: "UID Top-Up",
          fulfillmentType: "auto_fazercards",
          fazercardsKind: "topup",
          fazercardsCategoryId: "pubg_mobile",
          fazercardsFieldKey: "player_id",
          packages: [
            { id: "fc-60", label: "60 UC", priceEtb: 200, salePriceEtb: 170, fazercardsCardId: "pubg-60", active: true }
          ]
        },
        {
          id: "audit-gemini-prod",
          name: "Gemini Pro 3M",
          category: "Subscriptions",
          productType: "gemini-3m",
          visible: true,
          stock: 3,
          packages: [{ id: "gem-3m", label: "3 Months", priceEtb: 600, salePriceEtb: 500, active: true }]
        }
      );
      db.geminiConfig = { ...(db.geminiConfig || {}), simulationMode: true, simulatedUses: 3 };
      return { save: true };
    });

    const saleOrder = await api("/api/orders", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "audit-sale-prod", packageId: "sale-1m" }
    });
    assert.equal(saleOrder.status, 201);
    assert.equal(saleOrder.data.order.priceEtb, 320, "Must charge salePriceEtb (320), not raw priceEtb (500)");
    assert.equal(saleOrder.data.walletBalance, 680);
    assert.match(saleOrder.data.order.id, /^ORD-\d+-[0-9A-F]{6}$/);

    // 2B. POST /api/orders/fulfill respects autoBuyOrders: false -> stays pending_approval & charges salePriceEtb
    await api("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: { autoBuyOrders: false, maintenanceMode: false }
    });
    const fulfillPending = await api("/api/orders/fulfill", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "audit-fc-fulfill", packageId: "fc-60", targetAccount: "5123456789" }
    });
    assert.equal(fulfillPending.status, 201);
    assert.equal(fulfillPending.data.outcome, "pending_approval");
    assert.equal(fulfillPending.data.order.status, "pending_approval");
    assert.equal(fulfillPending.data.order.priceEtb, 170);
    assert.equal(fulfillPending.data.walletBalance, 510);
    assert.match(fulfillPending.data.order.id, /^ORD-\d+-[0-9A-F]{6}$/);

    // 2C. maintenanceMode blocks POST /api/orders/fulfill and POST /api/gemini/submit with 503
    await api("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: { maintenanceMode: true }
    });
    const fcMaint = await api("/api/orders/fulfill", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "audit-fc-fulfill", packageId: "fc-60", targetAccount: "5123456789" }
    });
    assert.equal(fcMaint.status, 503);
    assert.equal(fcMaint.data.code, "MAINTENANCE_MODE");

    const gemMaint = await api("/api/gemini/submit", {
      method: "POST",
      headers: buyerHeaders,
      body: {
        productId: "audit-gemini-prod",
        packageId: "gem-3m",
        email: "demo@gmail.com",
        password: "Password123!",
        verification_method: "backup_code",
        backup_code_1: "12345678",
        backup_code_2: "87654321"
      }
    });
    assert.equal(gemMaint.status, 503);
    assert.equal(gemMaint.data.code, "MAINTENANCE_MODE");

    await api("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: { maintenanceMode: false }
    });

    // 2D. Blocked user rejected with 403 USER_BLOCKED on POST /api/orders/fulfill & POST /api/gemini/submit
    await api("/api/admin/users/881234/status", {
      method: "POST",
      headers: adminHeaders,
      body: { isBlocked: true }
    });
    const fcBlocked = await api("/api/orders/fulfill", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "audit-fc-fulfill", packageId: "fc-60", targetAccount: "5123456789" }
    });
    assert.equal(fcBlocked.status, 403);
    assert.equal(fcBlocked.data.code, "USER_BLOCKED");

    const gemBlocked = await api("/api/gemini/submit", {
      method: "POST",
      headers: buyerHeaders,
      body: {
        productId: "audit-gemini-prod",
        packageId: "gem-3m",
        email: "demo@gmail.com",
        password: "Password123!",
        verification_method: "backup_code",
        backup_code_1: "12345678",
        backup_code_2: "87654321"
      }
    });
    assert.equal(gemBlocked.status, 403);
    assert.equal(gemBlocked.data.code, "USER_BLOCKED");

    await api("/api/admin/users/881234/status", {
      method: "POST",
      headers: adminHeaders,
      body: { isBlocked: false }
    });

    // 4. CheapTools Auto-Buy timeout/error automatically refunds exact ETB & restores stock
    process.env.CHEAPTOOLS_API_KEY = "ct-test-key";
    await api("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: { autoBuyOrders: true }
    });
    global.fetch = async (url, init) => {
      if (String(url).includes("cheaptools.shop")) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      return origFetch(url, init);
    };

    const ctTimeoutOrder = await api("/api/orders", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "audit-ct-autobuy", packageId: "ct-1m" }
    });
    assert.equal(ctTimeoutOrder.status, 201);
    assert.equal(ctTimeoutOrder.data.order.status, "Refunded");
    assert.equal(ctTimeoutOrder.data.refunded, true);
    assert.equal(ctTimeoutOrder.data.walletBalance, 510, "Full 250 ETB must be auto-refunded on CheapTools timeout");
    const dbAfterCt = await loadDb({ bypassCache: true });
    const storedCt = dbAfterCt.orders.find((o) => o.id === ctTimeoutOrder.data.order.id);
    assert.equal(storedCt.walletRefunded, true);
    assert.equal(storedCt.autoBuyFailed, true);
    assert.match(storedCt.autoBuyError, /timed out|timeout/i);
    const ctProdAfter = dbAfterCt.products.find((p) => p.id === "audit-ct-autobuy");
    assert.equal(ctProdAfter.stock, 4, "Stock must be restored on auto-refund");
    global.fetch = origFetch;

    // 5B. POST /api/auth/telegram fails closed with 503 in production when TELEGRAM_BOT_TOKEN is missing
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.BOT_TOKEN;
    process.env.NODE_ENV = "production";
    const prodNoBot = await api("/api/auth/telegram", {
      method: "POST",
      body: { user: { id: 999888, first_name: "Spoof" } }
    });
    assert.equal(prodNoBot.status, 503);
    assert.equal(prodNoBot.data.sessionToken, undefined);

    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;

    // 3B. Transient Upstash Redis lock outage returns 503 (not 409)
    process.env.UPSTASH_REDIS_REST_URL = "https://upstash.invalid.local";
    process.env.UPSTASH_REDIS_REST_TOKEN = "fake-token";
    global.fetch = async (url, init) => {
      if (String(url).includes("upstash.invalid.local")) {
        throw new Error("ECONNRESET");
      }
      return origFetch(url, init);
    };
    const redisOutageRes = await api("/api/orders", {
      method: "POST",
      headers: buyerHeaders,
      body: { productId: "audit-sale-prod", packageId: "sale-1m" }
    });
    assert.equal(redisOutageRes.status, 503);
    assert.match(redisOutageRes.data.error, /Storage temporarily busy/i);
  } finally {
    global.fetch = origFetch;
    if (prevCtSecret === undefined) delete process.env.CHEAPTOOLS_WEBHOOK_SECRET;
    else process.env.CHEAPTOOLS_WEBHOOK_SECRET = prevCtSecret;
    if (prevFcSecret === undefined) delete process.env.FAZERCARDS_WEBHOOK_SECRET;
    else process.env.FAZERCARDS_WEBHOOK_SECRET = prevFcSecret;
    if (prevCtKey === undefined) delete process.env.CHEAPTOOLS_API_KEY;
    else process.env.CHEAPTOOLS_API_KEY = prevCtKey;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevBotToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prevBotToken;
    if (prevBotToken2 === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = prevBotToken2;
    if (prevUpstashUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = prevUpstashUrl;
    if (prevUpstashToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = prevUpstashToken;
    await api("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: { autoBuyOrders: false, maintenanceMode: false }
    });
  }
});

test("Vercel Blob completely removed: zero @vercel/blob dependencies, imports, or runtime calls even if BLOB_READ_WRITE_TOKEN is set", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

  // 1. Neither package.json nor server/package.json depends on @vercel/blob
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const serverPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "server", "package.json"), "utf8"));
  assert.equal(rootPkg.dependencies?.["@vercel/blob"], undefined);
  assert.equal(serverPkg.dependencies?.["@vercel/blob"], undefined);

  // 2. Zero @vercel/blob imports or BLOB_READ_WRITE_TOKEN checks across server/ and client/src/
  const walkJs = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === "node_modules" || ent.name === "dist") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkJs(full));
      else if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(ent.name) && ent.name !== "security.test.js") {
        out.push(full);
      }
    }
    return out;
  };
  const sourceFiles = [
    ...walkJs(path.join(repoRoot, "server")),
    ...walkJs(path.join(repoRoot, "client", "src"))
  ];
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, "utf8");
    assert.ok(!content.includes("@vercel/blob"), `Unexpected @vercel/blob reference in ${filePath}`);
    assert.ok(
      !content.includes("BLOB_READ_WRITE_TOKEN"),
      `Unexpected BLOB_READ_WRITE_TOKEN reference in ${filePath}`
    );
  }

  // 3. Even if BLOB_READ_WRITE_TOKEN is still set in Vercel env vars, runtime never selects vercel-blob or calls Blob
  const prevBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
  try {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_leftover_token";
    const status = getStorageStatus();
    assert.notEqual(status.mode, "vercel-blob");

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    const savedProof = await saveReceiptProofRecord("DEP-NO-BLOB-1", {
      buf: tinyPng,
      base64Body: tinyPng.toString("base64"),
      mimeType: "image/png",
      ext: "png",
      fileName: "test.png"
    });
    assert.notEqual(savedProof.storage, "vercel-blob");
    assert.equal(savedProof.storage, "inline");

    // Legacy vercel-blob proof records return null cleanly instead of calling Vercel Blob get()
    const legacyBlobLoaded = await loadReceiptProofRecord("DEP-LEGACY-BLOB", {
      storage: "vercel-blob",
      pathname: "receipts/old.jpg",
      blobUrl: "https://example.public.blob.vercel-storage.com/receipts/old.jpg"
    });
    assert.equal(legacyBlobLoaded, null);

    // /api/admin/migrate-from-blob returns 401 unauthenticated and 410 Gone when authenticated
    const unauthMig = await api("/api/admin/migrate-from-blob", { method: "POST" });
    assert.equal(unauthMig.status, 401);
    const authMig = await api("/api/admin/migrate-from-blob", { method: "POST", headers: adminHeaders });
    assert.equal(authMig.status, 410);
  } finally {
    if (prevBlobToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = prevBlobToken;
  }
});

test("Full product descriptions (300+ chars, multi-line, nested HTML) persist uncut across manual import, CheapTools single-import, sync healing, Admin API, Storefront API, and PDP parser", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const { getProductDetails, parseDescriptionBlocks } = await import("../client/src/utils/productDetails.js");

  const longMultiLineDesc = [
    "ChatGPT Plus & Pro Private Workspace Plan — full access to GPT-5, o3 reasoning, Sora video generation, Deep Research, and custom GPTs.",
    "",
    "Features:",
    "- Dedicated private seat on your personal email address (never shared with other buyers)",
    "- Priority speed during peak Ethiopian evening hours with zero rate throttling",
    "- Full file uploads, Python data analysis, image generation, and voice mode enabled",
    "",
    "Activation Instructions:",
    "1. Complete checkout in ETB using your funded BirrDrop wallet balance.",
    "2. Copy your activation code from the BirrDrop Orders tab and open https://birrdrop.example.com/activate/long-path/with-parameters?plan=plus-annual.",
    "3. Sign in and confirm your seat is active within 5 minutes — contact @BirrDropBot support if you need help."
  ].join("\n");
  assert.ok(longMultiLineDesc.length > 500, "Test description must exceed 500 characters");

  const eighteenSteps = Array.from({ length: 18 }, (_, i) => `Step ${i + 1}: Detailed activation instruction line number ${i + 1}`);
  const longNotes =
    "Full 30-day warranty included for all verified accounts. Do not change billing region settings or remove team invite email before activation completes. Contact @BirrDropBot support with your Order ID if any issue occurs during your subscription period.";

  // 1. Manual product creation via POST /api/admin/products saves full uncut description & all 18 steps
  const createRes = await api("/api/admin/products", {
    method: "POST",
    headers: adminHeaders,
    body: {
      name: "Long Description Verification Item",
      category: "Subscriptions",
      stock: 5,
      visible: true,
      requiresId: false,
      inputType: "none",
      deliveryType: "redeem_code",
      description: longMultiLineDesc,
      howItWorks: eighteenSteps,
      importantNotes: longNotes,
      packages: [{ label: "1 Month", priceEtb: 850 }]
    }
  });
  assert.equal(createRes.status, 201);
  const createdId = createRes.data.product.id;
  assert.equal(createRes.data.product.description, longMultiLineDesc);
  assert.equal(createRes.data.product.howItWorks.length, 18);
  assert.equal(createRes.data.product.importantNotes, longNotes);

  // Confirm DB, Admin API, Storefront API, and client PDP parser all retain 100% of text
  const dbFresh = await loadDb({ bypassCache: true });
  const stored = dbFresh.products.find((p) => p.id === createdId);
  assert.equal(stored.description, longMultiLineDesc);

  const adminProds = await api("/api/admin/products", { headers: adminHeaders });
  assert.equal(adminProds.status, 200);
  const inAdmin = adminProds.data.products.find((p) => p.id === createdId);
  assert.equal(inAdmin.description, longMultiLineDesc);

  const storeProds = await api("/api/products");
  assert.equal(storeProds.status, 200);
  const inStore = storeProds.data.products.find((p) => p.id === createdId);
  assert.equal(inStore.description, longMultiLineDesc);

  const pdpDetails = getProductDetails(inStore);
  assert.equal(pdpDetails.overview, longMultiLineDesc);
  const { blocks } = parseDescriptionBlocks(pdpDetails.overview, inStore.name);
  const renderedCombined = blocks
    .map((b) => (b.items ? b.items.join("\n") : b.pairs ? b.pairs.map((x) => `${x.label}: ${x.value}`).join("\n") : b.text))
    .join("\n");
  assert.ok(renderedCombined.includes("Dedicated private seat on your personal email address"));
  assert.ok(renderedCombined.includes("https://birrdrop.example.com/activate/long-path/with-parameters?plan=plus-annual"));
  assert.ok(renderedCombined.includes("contact @BirrDropBot support if you need help."));

  // 2. Category description > 200 chars is not clipped
  const longCatDesc = "A".repeat(260) + " end-marker";
  const catRes = await api("/api/admin/categories", {
    method: "POST",
    headers: adminHeaders,
    body: { name: "Long Desc Cat", description: longCatDesc }
  });
  assert.equal(catRes.status, 201);
  assert.equal(catRes.data.category.description, longCatDesc);
  await api(`/api/admin/categories/${encodeURIComponent(catRes.data.category.id)}`, {
    method: "DELETE",
    headers: adminHeaders
  });

  // 3. CheapTools single-item manual import & auto-sync heal truncated "..." descriptions (even with nested <div> HTML)
  const origFetch = global.fetch;
  const prevCtKey = process.env.CHEAPTOOLS_API_KEY;
  process.env.CHEAPTOOLS_API_KEY = "ct-desc-test-key";
  const fullSupplierHtml = `
    <html><body>
      <div class="pdp-overview-text">
        <div class="inner-wrap"><p>First paragraph of full supplier description with complete feature breakdown and activation guide.</p></div>
        <div class="inner-wrap"><p>Second paragraph after nested div proving balanced div parsing never truncates early — final verification token END_FULL_DESC_99.</p></div>
      </div>
    </body></html>
  `;
  try {
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("cheaptools.shop/products/netflix-full-slug")) {
        return new Response(fullSupplierHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      if (s.includes("cheaptools.shop/api/v1/products")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 9901,
                name: "Netflix 4K Full Test",
                slug: "netflix-full-slug",
                subtitle: "First paragraph of full supplier description...",
                has_warranty: true,
                warranty_duration_days: 30,
                variants: [{ id: 990101, name: "1 Month", price_usd: 1.5, in_stock: true, available_count: 8 }]
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (s.includes("cheaptools.shop/api/v1/balance")) {
        return new Response(JSON.stringify({ wallet_balance_usd: 50 }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return origFetch(url, init);
    };

    const ctSingleImport = await api("/api/admin/products", {
      method: "POST",
      headers: adminHeaders,
      body: {
        name: "Netflix 4K Single Import",
        category: "Subscriptions",
        stock: 8,
        visible: true,
        requiresId: false,
        inputType: "none",
        deliveryType: "redeem_code",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsVariantId: 990101,
        cheaptoolsSlug: "netflix-full-slug",
        description: "First paragraph of full supplier description...",
        packages: [{ label: "1 Month", priceEtb: 350 }]
      }
    });
    assert.equal(ctSingleImport.status, 201);
    assert.ok(
      ctSingleImport.data.product.description.includes("END_FULL_DESC_99"),
      "Single-item CheapTools import must resolve full untruncated description including text after nested <div>"
    );

    // 4. Existing synced CheapTools product with truncated "..." heals automatically on sync-stock
    await mutateDb((db) => {
      const p = db.products.find((x) => x.id === ctSingleImport.data.product.id);
      p.description = "First paragraph of full supplier description...";
      p.manualDescriptionLock = false;
      return { save: true };
    });
    const syncRes = await api("/api/admin/sync-stock?force=true", { headers: adminHeaders });
    assert.equal(syncRes.status, 200);
    const afterHealDb = await loadDb({ bypassCache: true });
    const healedProd = afterHealDb.products.find((x) => x.id === ctSingleImport.data.product.id);
    assert.ok(
      healedProd.description.includes("END_FULL_DESC_99"),
      "ensureFreshSupplierStock must automatically heal existing truncated CheapTools descriptions"
    );

    await api(`/api/admin/products/${encodeURIComponent(ctSingleImport.data.product.id)}`, {
      method: "DELETE",
      headers: adminHeaders
    });
  } finally {
    global.fetch = origFetch;
    if (prevCtKey === undefined) delete process.env.CHEAPTOOLS_API_KEY;
    else process.env.CHEAPTOOLS_API_KEY = prevCtKey;
    await api(`/api/admin/products/${encodeURIComponent(createdId)}`, {
      method: "DELETE",
      headers: adminHeaders
    });
  }
});

test("FazerCards GET API retries once on transient timeout/5xx and coalesces concurrent account checks (while POST never retries)", async () => {
  const { callFazerCardsApi, clearFazerCardsCache, fetchFazerCardsAccount } = await import("./fazercards.js");
  const origFetch = global.fetch;
  const prevKey = process.env.FAZERCARDS_API_KEY;
  process.env.FAZERCARDS_API_KEY = "fc-retry-test-key";
  clearFazerCardsCache();

  let meAttempts = 0;
  let balanceAttempts = 0;
  let postAttempts = 0;

  try {
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/me")) {
        meAttempts++;
        if (meAttempts === 1) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        return new Response(JSON.stringify({ login: "birrdrop_fc", plan: "Pro", balance: 42.75 }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("/balance")) {
        balanceAttempts++;
        if (balanceAttempts === 1) {
          return new Response(JSON.stringify({ error: "Upstream busy" }), {
            status: 503,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ balance: "42.7500", currency: "USD" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("/account/webhook")) {
        return new Response(JSON.stringify({ webhook: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("/orders/test-no-retry")) {
        postAttempts++;
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      return origFetch(url, init);
    };

    // Concurrent calls coalesce into one retryable upstream cycle (even if /me times out, /balance retries & succeeds)
    const [acc1, acc2] = await Promise.all([fetchFazerCardsAccount(), fetchFazerCardsAccount()]);
    assert.equal(acc1.ok, true);
    assert.equal(acc1.balance, 42.75);
    assert.equal(acc2.balance, 42.75);
    assert.equal(meAttempts, 1, "Heavy GET /me should fail fast without triggering 30s function timeout");
    assert.equal(balanceAttempts, 2, "GET /balance should retry once after initial 503");

    // Subsequent call within 20s TTL hits account cache without extra upstream traffic
    const acc3 = await fetchFazerCardsAccount();
    assert.equal(acc3.balance, 42.75);
    assert.equal(meAttempts, 1);

    // POST must never auto-retry
    const postRes = await callFazerCardsApi("/orders/test-no-retry", {
      method: "POST",
      body: { id: "1" },
      timeoutMs: 2000
    });
    assert.equal(postRes.ok, false);
    assert.equal(postAttempts, 1, "POST requests must never auto-retry");
  } finally {
    global.fetch = origFetch;
    clearFazerCardsCache();
    if (prevKey === undefined) delete process.env.FAZERCARDS_API_KEY;
    else process.env.FAZERCARDS_API_KEY = prevKey;
  }
});

test("Supplier sync matches by stable SKU/ID across title renames, updates baseCostUsd, and dynamically recalculates ETB on sync, storefront, and OOS items", async () => {
  const adminHeaders = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };
  const prevCtKey = process.env.CHEAPTOOLS_API_KEY;
  const prevFcKey = process.env.FAZERCARDS_API_KEY;
  process.env.CHEAPTOOLS_API_KEY = "test-ct-dynamic-key";
  process.env.FAZERCARDS_API_KEY = "test-fc-dynamic-key";

  const { calculateNiceEtbPrice } = await import("./pricing.js");
  const { clearFazerCardsCache } = await import("./fazercards.js");
  const { clearLocalSupplierSyncMeta } = await import("./db.js");
  clearFazerCardsCache();
  clearLocalSupplierSyncMeta();

  await mutateDb((db) => {
    db.cheaptoolsConfig = {
      ...(db.cheaptoolsConfig || {}),
      exchangeRateEtb: 200,
      markupMode: "percent",
      markupValue: 25
    };
    db.fazercardsConfig = {
      ...(db.fazercardsConfig || {}),
      exchangeRateEtb: 200,
      markupMode: "percent",
      markupValue: 20
    };
    db.products.push(
      // 1. CheapTools item matched by cheaptoolsVariantId even when supplier renames title & raises USD cost
      {
        id: "dyn-ct-rename-var",
        name: "ChatGPT Plus 1M",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsProductId: 7701,
        cheaptoolsVariantId: 77011,
        cheaptoolsSlug: "chatgpt-plus-1m-dyn",
        visible: true,
        stock: 5,
        inStock: true,
        baseCostUsd: 2.0,
        wholesaleUsd: 2.0,
        priceEtb: 500,
        packages: [
          {
            id: "ct-dyn-1",
            label: "1 Month",
            priceEtb: 500,
            baseCostUsd: 2.0,
            wholesaleUsd: 2.0,
            stock: 5,
            inStock: true,
            active: true
          }
        ]
      },
      // 2. CheapTools item where supplier recreated variant ID but kept stable cheaptoolsSlug & renamed title
      {
        id: "dyn-ct-rename-slug",
        name: "Canva Pro 1M",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsProductId: 7702,
        cheaptoolsVariantId: 999999,
        cheaptoolsSlug: "canva-pro-1m-dyn",
        visible: true,
        stock: 3,
        inStock: true,
        baseCostUsd: 1.0,
        wholesaleUsd: 1.0,
        priceEtb: 250,
        packages: [
          {
            id: "ct-dyn-2",
            label: "1 Month",
            priceEtb: 250,
            baseCostUsd: 1.0,
            wholesaleUsd: 1.0,
            stock: 3,
            inStock: true,
            active: true
          }
        ]
      },
      // 3. Out-of-stock CheapTools item with an old stale multiplied price (must recalculate dynamically, never stay stale)
      {
        id: "dyn-ct-oos-stale",
        name: "Old Stale OOS Item",
        category: "Subscriptions",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsProductId: 7703,
        cheaptoolsVariantId: 77031,
        cheaptoolsSlug: "old-stale-oos-item",
        visible: true,
        stock: 0,
        inStock: false,
        baseCostUsd: 2.0,
        wholesaleUsd: 2.0,
        priceEtb: 9990,
        packages: [
          {
            id: "ct-dyn-oos",
            label: "1 Month",
            priceEtb: 9990,
            baseCostUsd: 2.0,
            wholesaleUsd: 2.0,
            stock: 0,
            inStock: false,
            active: true
          }
        ]
      },
      // 4. FazerCards item matched by fazercardsCategoryId + fazercardsCardId across offer rename & USD cost increase
      {
        id: "dyn-fc-rename",
        name: "PUBG Mobile UC",
        category: "Game Top-Ups",
        fulfillmentType: "auto_fazercards",
        fazercardsCategoryId: "pubg_dyn",
        visible: true,
        stock: 10,
        inStock: true,
        packages: [
          {
            id: "fc-dyn-60",
            label: "60 UC",
            fazercardsCardId: "uc_60_global",
            priceEtb: 240,
            baseCostUsd: 1.0,
            wholesaleUsd: 1.0,
            stock: 10,
            inStock: true,
            active: true
          }
        ]
      }
    );
    return { save: true };
  });

  const origFetch = global.fetch;
  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes("cheaptools.shop")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 7701,
              name: "ChatGPT Plus 1 Month (Renamed v2)",
              slug: "chatgpt-plus-1m-dyn",
              variants: [
                { id: 77011, name: "1 Month Pro", price: "3.00", in_stock: true, available_count: 11 }
              ]
            },
            {
              id: 7799,
              name: "Canva Pro Team 1 Month (Renamed)",
              slug: "canva-pro-1m-dyn",
              variants: [
                { id: 77991, name: "1M", price: "1.50", in_stock: true, available_count: 8 }
              ]
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s.includes("fazercards") && s.includes("/topups/offers")) {
      return new Response(
        JSON.stringify({
          offers: [
            {
              card_id: "uc_60_global",
              name: "PUBG 60 UC Instant (Renamed)",
              price: 1.5,
              in_stock: true,
              stock: 25
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return origFetch(url, init);
  };

  try {
    // 1. Trigger CheapTools sync (default now recalculates dynamic ETB prices)
    const ctSync = await api("/api/cheaptools/sync", {
      method: "POST",
      headers: adminHeaders,
      body: {}
    });
    assert.equal(ctSync.status, 200);
    assert.equal(ctSync.data.ok, true);

    const expectedCtVarEtb = calculateNiceEtbPrice(3.0, {
      rate: 200,
      markupMode: "percent",
      markupValue: 25
    });
    const expectedCtSlugEtb = calculateNiceEtbPrice(1.5, {
      rate: 200,
      markupMode: "percent",
      markupValue: 25
    });
    const expectedCtOosEtb = calculateNiceEtbPrice(2.0, {
      rate: 200,
      markupMode: "percent",
      markupValue: 25
    });

    const dbAfterCt = await loadDb({ bypassCache: true });
    const varItem = dbAfterCt.products.find((p) => p.id === "dyn-ct-rename-var");
    assert.equal(varItem.inStock, true, "Renamed CheapTools item must remain linked & in stock");
    assert.equal(varItem.stock, 11);
    assert.equal(varItem.baseCostUsd, 3.0);
    assert.equal(varItem.wholesaleUsd, 3.0);
    assert.equal(varItem.packages[0].baseCostUsd, 3.0);
    assert.equal(varItem.packages[0].priceEtb, expectedCtVarEtb);

    const slugItem = dbAfterCt.products.find((p) => p.id === "dyn-ct-rename-slug");
    assert.equal(slugItem.inStock, true, "Slug fallback must re-link recreated variant ID cleanly");
    assert.equal(slugItem.cheaptoolsVariantId, 77991);
    assert.equal(slugItem.stock, 8);
    assert.equal(slugItem.baseCostUsd, 1.5);
    assert.equal(slugItem.packages[0].priceEtb, expectedCtSlugEtb);

    const oosItem = dbAfterCt.products.find((p) => p.id === "dyn-ct-oos-stale");
    assert.equal(oosItem.inStock, false);
    assert.equal(oosItem.packages[0].priceEtb, expectedCtOosEtb, "OOS item must not keep stale 9990 ETB price");

    // 2. Trigger FazerCards sync -> keeps SKU linked across offer rename & recalculates ETB from new $1.50 cost
    const fcSync = await api("/api/fazercards/sync", {
      method: "POST",
      headers: adminHeaders,
      body: {}
    });
    assert.equal(fcSync.status, 200);
    assert.equal(fcSync.data.ok, true);

    const expectedFcEtb = calculateNiceEtbPrice(1.5, {
      rate: 200,
      markupMode: "percent",
      markupValue: 20
    });
    const dbAfterFc = await loadDb({ bypassCache: true });
    const fcItem = dbAfterFc.products.find((p) => p.id === "dyn-fc-rename");
    assert.equal(fcItem.inStock, true);
    assert.equal(fcItem.packages[0].baseCostUsd, 1.5);
    assert.equal(fcItem.packages[0].wholesaleUsd, 1.5);
    assert.equal(fcItem.packages[0].priceEtb, expectedFcEtb);

    // 3. Changing exchange rate dynamically updates storefront GET /api/products immediately without leaking baseCostUsd
    await mutateDb((db) => {
      db.cheaptoolsConfig.exchangeRateEtb = 220;
      return { save: true };
    });
    const expectedCtVarAt220 = calculateNiceEtbPrice(3.0, {
      rate: 220,
      markupMode: "percent",
      markupValue: 25
    });
    const storeRes = await api("/api/products");
    assert.equal(storeRes.status, 200);
    const storeVar = storeRes.data.products.find((p) => p.id === "dyn-ct-rename-var");
    assert.ok(storeVar);
    assert.equal(storeVar.packages[0].priceEtb, expectedCtVarAt220);
    assert.equal(storeVar.baseCostUsd, undefined, "Public storefront must never leak baseCostUsd");
    assert.equal(storeVar.packages[0].baseCostUsd, undefined, "Public package must never leak baseCostUsd");
  } finally {
    global.fetch = origFetch;
    clearFazerCardsCache();
    if (prevCtKey === undefined) delete process.env.CHEAPTOOLS_API_KEY;
    else process.env.CHEAPTOOLS_API_KEY = prevCtKey;
    if (prevFcKey === undefined) delete process.env.FAZERCARDS_API_KEY;
    else process.env.FAZERCARDS_API_KEY = prevFcKey;
  }
});

test("FazerCards & CheapTools webhooks accept hex/sha256 signatures, map success strings to Delivered, and buyer /api/orders/:orderId/status polls Processing orders with cooldown", async () => {
  const prevFcSecret = process.env.FAZERCARDS_WEBHOOK_SECRET;
  const prevCtSecret = process.env.CHEAPTOOLS_WEBHOOK_SECRET;
  const prevFcKey = process.env.FAZERCARDS_API_KEY;
  process.env.FAZERCARDS_WEBHOOK_SECRET = "fc_test_secret_987654";
  process.env.CHEAPTOOLS_WEBHOOK_SECRET = "ct_test_secret_987654";
  process.env.FAZERCARDS_API_KEY = "fc_live_poll_key";

  const buyerAuth = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 981100, first_name: "PollBuyer", username: "poll_buyer" } }
  });
  const otherAuth = await api("/api/auth/telegram", {
    method: "POST",
    body: { user: { id: 981101, first_name: "OtherBuyer", username: "other_buyer" } }
  });
  const buyerHeaders = { "X-Buyer-Session": buyerAuth.data.sessionToken };
  const otherHeaders = { "X-Buyer-Session": otherAuth.data.sessionToken };

  await mutateDb((db) => {
    db.orders.push(
      {
        id: "ORD-FC-WH-1",
        telegramId: "981100",
        productId: "pubg-uc",
        productName: "PUBG Mobile 60 UC",
        packageId: "p-60",
        priceEtb: 240,
        status: "Processing",
        fulfillmentType: "auto_fazercards",
        fazercards: { orderId: "fc-ord-wh-1", status: "processing" },
        createdAt: new Date().toISOString()
      },
      {
        id: "ORD-CT-WH-1",
        telegramId: "981100",
        productId: "chatgpt-plus",
        productName: "ChatGPT Plus 1M",
        packageId: "ct-1",
        priceEtb: 750,
        status: "Processing",
        fulfillmentType: "auto_cheaptools",
        cheaptoolsOrderId: "CT-ORD-WH-1",
        cheaptools: { orderId: "CT-ORD-WH-1", status: "pending" },
        createdAt: new Date().toISOString()
      },
      {
        id: "ORD-FC-POLL-1",
        telegramId: "981100",
        productId: "pubg-uc",
        productName: "PUBG Mobile 325 UC",
        packageId: "p-325",
        priceEtb: 1100,
        status: "Processing",
        fulfillmentType: "auto_fazercards",
        fazercards: { orderId: "fc-ord-poll-1", status: "processing" },
        createdAt: new Date().toISOString()
      }
    );
    return { save: true };
  });

  const origFetch = global.fetch;
  let fcPollHits = 0;
  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes("fazercards") && s.includes("/orders/fc-ord-poll-1")) {
      fcPollHits++;
      return new Response(
        JSON.stringify({
          ok: true,
          order: { id: "fc-ord-poll-1", status: "fulfilled" }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return origFetch(url, init);
  };

  try {
    // 1. FazerCards webhook accepts bare hex signature & maps `success` -> Delivered
    const fcPayload = JSON.stringify({
      event: "order.status_changed",
      event_id: "evt-fc-bare-hex-1",
      data: { order_id: "fc-ord-wh-1", status: "success" }
    });
    const fcBareHex = crypto
      .createHmac("sha256", process.env.FAZERCARDS_WEBHOOK_SECRET)
      .update(fcPayload, "utf8")
      .digest("hex");
    const fcWhRes = await fetch(`${baseUrl}/api/webhooks/fazercards`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": fcBareHex
      },
      body: fcPayload
    });
    assert.equal(fcWhRes.status, 200);
    const fcWhData = await fcWhRes.json();
    assert.equal(fcWhData.status, "Delivered");

    // 2. CheapTools webhook maps `order.delivered` + `status: "completed"` -> Delivered
    const ctPayload = JSON.stringify({
      event: "order.delivered",
      order_id: "CT-ORD-WH-1",
      reference: "ORD-CT-WH-1",
      status: "completed",
      delivered_credentials: ["GIFT-CODE-ABCD-1234"]
    });
    const ctSig = `sha256=${crypto
      .createHmac("sha256", process.env.CHEAPTOOLS_WEBHOOK_SECRET)
      .update(ctPayload, "utf8")
      .digest("hex")}`;
    const ctWhRes = await fetch(`${baseUrl}/api/webhooks/cheaptools`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CheapTools-Signature": ctSig
      },
      body: ctPayload
    });
    assert.equal(ctWhRes.status, 200);
    const ctWhData = await ctWhRes.json();
    assert.equal(ctWhData.status, "Delivered");

    // 3. Buyer-side GET /api/orders/:orderId/status blocks other buyers with 404
    const forbiddenPoll = await api("/api/orders/ORD-FC-POLL-1/status", {
      headers: otherHeaders
    });
    assert.equal(forbiddenPoll.status, 404);
    assert.equal(fcPollHits, 0);

    // 4. Owner polls Processing order -> fetches live FazerCards status, updates Redis to Delivered
    const poll1 = await api("/api/orders/ORD-FC-POLL-1/status", {
      headers: buyerHeaders
    });
    assert.equal(poll1.status, 200);
    assert.equal(poll1.data.polled, true);
    assert.equal(poll1.data.order.status, "Delivered");
    assert.equal(fcPollHits, 1);

    // 5. Subsequent poll on now-Delivered order makes ZERO supplier API calls
    const poll2 = await api("/api/orders/ORD-FC-POLL-1/status", {
      headers: buyerHeaders
    });
    assert.equal(poll2.status, 200);
    assert.equal(poll2.data.polled, false);
    assert.equal(poll2.data.order.status, "Delivered");
    assert.equal(fcPollHits, 1, "Terminal Delivered order must never re-poll supplier API");
  } finally {
    global.fetch = origFetch;
    if (prevFcSecret === undefined) delete process.env.FAZERCARDS_WEBHOOK_SECRET;
    else process.env.FAZERCARDS_WEBHOOK_SECRET = prevFcSecret;
    if (prevCtSecret === undefined) delete process.env.CHEAPTOOLS_WEBHOOK_SECRET;
    else process.env.CHEAPTOOLS_WEBHOOK_SECRET = prevCtSecret;
    if (prevFcKey === undefined) delete process.env.FAZERCARDS_API_KEY;
    else process.env.FAZERCARDS_API_KEY = prevFcKey;
  }
});
