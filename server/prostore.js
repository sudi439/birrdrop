import crypto from "crypto";
import { metric } from "@vercel/functions";
import { loadDb, mutateDb } from "./db.js";

const DEFAULT_PROSTORE_BASE = "https://api.renqis.online/api/reseller/v1";

export const getProstoreBaseUrl = () =>
  String(process.env.PROSTORE_API_BASE || DEFAULT_PROSTORE_BASE).replace(/\/+$/, "");

export const getProstoreApiKey = () => String(process.env.PROSTORE_API_KEY || "").trim();

function extractCredentialValue(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : JSON.stringify(item)))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof value === "object") {
    const direct = value.code || value.key || value.pin || value.credential || value.value;
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    return JSON.stringify(value);
  }
  return String(value).trim();
}

export function normalizeProstoreProduct(raw) {
  if (!raw || typeof raw !== "object") return null;
  const productId = Number(raw.productId ?? raw.product_id ?? raw.id);
  if (!Number.isFinite(productId) || productId <= 0) return null;

  const title = String(raw.title ?? raw.name ?? `Product #${productId}`).trim();
  const price = Number(raw.price ?? raw.unitPrice ?? raw.wholesalePrice ?? 0);
  const stockRaw = raw.stock ?? raw.quantity ?? raw.availableStock ?? raw.available ?? 0;
  const stock = Number.isFinite(Number(stockRaw)) ? Math.max(0, Math.floor(Number(stockRaw))) : 0;
  const inStock =
    typeof raw.inStock === "boolean"
      ? raw.inStock && stock > 0
      : typeof raw.in_stock === "boolean"
      ? raw.in_stock && stock > 0
      : stock > 0;

  return {
    productId,
    title,
    price: Number.isFinite(price) ? price : 0,
    currency: String(raw.currency || "USD"),
    stock,
    inStock,
    category: raw.category ? String(raw.category) : null,
    description: raw.description ? String(raw.description) : null
  };
}

async function callProstoreApi(endpointPath, { method = "GET", headers = {}, body = undefined, timeoutMs = 15000 } = {}) {
  const apiKey = getProstoreApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      data: { ok: false, error: "prostore_not_configured", message: "PROSTORE_API_KEY is not configured on the server." },
      timeout: false
    };
  }

  const url = `${getProstoreBaseUrl()}${endpointPath}`;
  const reqHeaders = {
    Accept: "application/json",
    "X-API-Key": apiKey,
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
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
    return { ok: res.ok, status: res.status, data, timeout: false };
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    return {
      ok: false,
      status: 504,
      data: {
        ok: false,
        error: isAbort ? "supplier_timeout" : "supplier_network_error",
        message: isAbort ? "ProStore API request timed out." : err?.message || "Network error contacting ProStore."
      },
      timeout: true
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchProstoreCatalog() {
  const startedAt = performance.now();
  const apiKey = getProstoreApiKey();
  if (!apiKey) {
    return {
      status: 503,
      body: {
        ok: false,
        configured: false,
        balance: 0,
        currency: "USD",
        products: [],
        error: "PROSTORE_API_KEY is not configured on the server."
      }
    };
  }

  const [productsRes, balanceRes] = await Promise.all([
    callProstoreApi("/products", { method: "GET", timeoutMs: 12000 }),
    callProstoreApi("/account/balance", { method: "GET", timeoutMs: 12000 })
  ]);

  metric("prostore.duration_ms", performance.now() - startedAt);

  if (!productsRes.ok && !balanceRes.ok) {
    metric("prostore.catalog_fetched", 1, { outcome: "error" });
    return {
      status: productsRes.status || 502,
      body: {
        ok: false,
        configured: true,
        balance: 0,
        currency: "USD",
        products: [],
        error:
          productsRes.data?.message ||
          productsRes.data?.error ||
          balanceRes.data?.message ||
          "Failed to load ProStore catalog."
      }
    };
  }

  const rawProducts = Array.isArray(productsRes.data)
    ? productsRes.data
    : Array.isArray(productsRes.data?.products)
    ? productsRes.data.products
    : Array.isArray(productsRes.data?.items)
    ? productsRes.data.items
    : Array.isArray(productsRes.data?.data)
    ? productsRes.data.data
    : [];

  const products = rawProducts.map(normalizeProstoreProduct).filter(Boolean);

  const balRoot =
    balanceRes.data?.account && typeof balanceRes.data.account === "object"
      ? balanceRes.data.account
      : balanceRes.data?.data && typeof balanceRes.data.data === "object"
      ? balanceRes.data.data
      : balanceRes.data || {};
  const balanceNum = Number(balRoot.balance ?? balRoot.availableBalance ?? balRoot.amount ?? 0);
  const balance = Number.isFinite(balanceNum) ? balanceNum : 0;
  const currency = String(balRoot.currency || "USD");

  metric("prostore.catalog_fetched", 1, { outcome: "success" });
  return {
    status: 200,
    body: {
      ok: true,
      configured: true,
      balance,
      currency,
      products
    }
  };
}

export async function placeProstoreOrder({ birrDropOrderId, prostoreProductId, quantity = 1 }) {
  const startedAt = performance.now();
  const orderKey = String(birrDropOrderId || "").trim();
  const productId = Number(prostoreProductId);
  const qty = Math.max(1, Math.floor(Number(quantity || 1)));

  if (!orderKey) {
    return {
      ok: false,
      status: 400,
      data: { ok: false, error: "invalid_order_id", message: "birrDropOrderId is required." }
    };
  }
  if (!Number.isFinite(productId) || productId <= 0) {
    return {
      ok: false,
      status: 400,
      data: { ok: false, error: "invalid_product_id", message: "prostoreProductId must be a valid positive number." }
    };
  }

  const res = await callProstoreApi("/orders", {
    method: "POST",
    headers: {
      "X-Idempotency-Key": orderKey
    },
    body: {
      productId,
      quantity: qty
    },
    timeoutMs: 18000
  });

  metric("prostore.duration_ms", performance.now() - startedAt);
  metric("prostore.order_created", 1, {
    outcome: res.ok ? "success" : res.status === 409 ? "conflict" : "error"
  });
  return res;
}

export async function getProstoreOrderStatus(orderCode) {
  const startedAt = performance.now();
  const cleanCode = String(orderCode || "").trim();
  if (!cleanCode) {
    return {
      ok: false,
      status: 400,
      data: { ok: false, error: "missing_order_code", message: "orderCode query parameter is required." }
    };
  }

  const res = await callProstoreApi(`/orders/${encodeURIComponent(cleanCode)}`, {
    method: "GET",
    timeoutMs: 12000
  });

  metric("prostore.duration_ms", performance.now() - startedAt);
  metric("prostore.order_status_checked", 1, { outcome: res.ok ? "success" : "error" });
  return res;
}

export function interpretProstoreResponse(apiRes) {
  const data = apiRes?.data || {};
  const supplierOrder =
    data.order && typeof data.order === "object"
      ? data.order
      : data.data?.order && typeof data.data.order === "object"
      ? data.data.order
      : data.orderCode || data.status
      ? data
      : null;

  const supplierStatus = String(supplierOrder?.status || data.status || "").toLowerCase();
  const orderCode = String(supplierOrder?.orderCode || data.orderCode || "").trim() || null;
  const value = extractCredentialValue(supplierOrder?.value ?? data.value ?? null) || null;
  const errorCode = String(data.error || data.code || "").trim() || null;
  const errorMessage =
    String(data.message || data.detail || (errorCode ? `Supplier returned ${errorCode}` : "")).trim() || null;

  if (apiRes.ok && (data.ok !== false) && supplierStatus === "completed") {
    return {
      outcome: "delivered",
      orderCode,
      value,
      supplierStatus: "completed",
      error: null,
      message: null,
      httpStatus: apiRes.status
    };
  }

  if (
    supplierStatus === "pending" ||
    supplierStatus === "processing" ||
    (apiRes.status === 409 && errorCode === "supplier_purchase_pending")
  ) {
    return {
      outcome: "pending",
      orderCode,
      value: null,
      supplierStatus: "pending",
      error: errorCode,
      message: errorMessage,
      httpStatus: apiRes.status
    };
  }

  return {
    outcome: "manual_review",
    orderCode,
    value: null,
    supplierStatus: supplierStatus || "failed",
    error: errorCode || `http_${apiRes.status || 502}`,
    message: errorMessage || "Supplier could not fulfill the order automatically.",
    httpStatus: apiRes.status || 502
  };
}

export function applyProstoreResultToOrder(order, interpreted) {
  const nowIso = new Date().toISOString();
  order.fulfillmentType = "auto_prostore";
  order.prostore = {
    ...(order.prostore || {}),
    orderCode: interpreted.orderCode || order.prostore?.orderCode || null,
    status: interpreted.outcome === "delivered" ? "completed" : interpreted.outcome,
    value: interpreted.value || order.prostore?.value || null,
    error: interpreted.error || null,
    message: interpreted.message || null,
    httpStatus: interpreted.httpStatus || null,
    updatedAt: nowIso
  };

  if (interpreted.outcome === "delivered") {
    order.status = "Delivered";
    order.fulfilledAt = order.fulfilledAt || nowIso;
    if (interpreted.value) {
      order.voucherCode = interpreted.value;
    }
    order.note = "Delivered automatically via ProStore.";
    return;
  }

  if (interpreted.outcome === "pending") {
    order.status = "Processing";
    order.processingAt = order.processingAt || nowIso;
    order.note = "Supplier is preparing your digital credential — tap Refresh Status in a moment.";
    return;
  }

  // Supplier error -> Manual Review (NEVER auto-refund!)
  order.status = "Manual Review";
  order.note =
    "Payment confirmed. Automated delivery hit a supplier issue and has been queued for fast admin review.";
}

export async function syncBirrDropOrderWithProstore(orderCode, explicitOrderId = null) {
  const statusRes = await getProstoreOrderStatus(orderCode);
  const interpreted = interpretProstoreResponse(statusRes);

  let updatedOrder = null;
  if (statusRes.ok || interpreted.outcome === "pending" || interpreted.outcome === "delivered") {
    const dbRes = await mutateDb((db) => {
      const target = db.orders.find(
        (o) =>
          (explicitOrderId && o.id === explicitOrderId) ||
          (o.prostore?.orderCode && String(o.prostore.orderCode) === String(orderCode))
      );
      if (!target) return { save: false, order: null };
      if (interpreted.outcome === "delivered" || interpreted.outcome === "pending") {
        applyProstoreResultToOrder(target, interpreted);
        return { save: true, order: target };
      }
      return { save: false, order: target };
    });
    updatedOrder = dbRes.order;
  }

  return {
    httpStatus: statusRes.status,
    upstream: statusRes.data,
    interpreted,
    birrDropOrder: updatedOrder
  };
}

/**
 * Standalone / Express handler for GET /api/prostore-catalog
 */
export async function handleProstoreCatalog(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  const result = await fetchProstoreCatalog();
  if (result.status === 200) {
    res.removeHeader?.("Pragma");
    res.removeHeader?.("Expires");
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=30");
  } else {
    res.setHeader("Cache-Control", "no-store");
  }
  return res.status(result.status).json(result.body);
}

/**
 * Standalone / Express handler for POST /api/prostore-order
 */
export async function handleProstoreOrder(req, res, { isAdminRequest } = {}) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const body = req.body || {};
  const { birrDropOrderId, prostoreProductId, quantity = 1 } = body;

  // Guard against anonymous calls draining ProStore USD balance:
  // allow Admin Bearer token OR a verified existing BirrDrop order in db.orders.
  const isAdmin = Boolean(isAdminRequest && isAdminRequest(req));
  if (!isAdmin) {
    const db = await loadDb();
    const matchedOrder = db.orders.find((o) => o.id === String(birrDropOrderId || ""));
    if (!matchedOrder) {
      return res.status(401).json({
        ok: false,
        error: "unauthorized",
        message: "Valid BirrDrop order or admin authorization is required."
      });
    }
  }

  const apiRes = await placeProstoreOrder({ birrDropOrderId, prostoreProductId, quantity });
  return res.status(apiRes.status).json(apiRes.data);
}

/**
 * Standalone / Express handler for GET /api/prostore-order-status?orderCode=...
 */
export async function handleProstoreOrderStatus(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const orderCode = String(req.query?.orderCode || "").trim();
  const orderId = String(req.query?.orderId || "").trim() || null;
  if (!orderCode) {
    return res.status(400).json({ ok: false, error: "missing_order_code", message: "orderCode query parameter is required." });
  }

  const synced = await syncBirrDropOrderWithProstore(orderCode, orderId);
  res.setHeader("Cache-Control", "no-store");
  return res.status(synced.httpStatus).json({
    ...(synced.upstream && typeof synced.upstream === "object" ? synced.upstream : {}),
    birrDropOrder: synced.birrDropOrder || undefined
  });
}

function cleanTitle(raw) {
  return String(raw || "")
    .replace(/[\u200B-\u200F\u2060-\u206F\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function slugifyProduct(value) {
  return (
    cleanTitle(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "prostore-item"
  );
}

function guessProstoreCategory(title = "", rawCategory = "") {
  const text = `${title} ${rawCategory}`.toLowerCase();
  if (/uc|diamond|robux|vbuck|valorant|cp|coin|top[- ]?up|pubg|free fire/i.test(text)) {
    return "Game Currencies";
  }
  if (/xbox|psn|playstation|steam|nintendo|gift|card|pass|voucher|itunes|apple gift/i.test(text)) {
    return "Game Passes";
  }
  return "Subscriptions";
}

function suggestEtbPrice(usdPrice, rate = 200, margin = 1.25) {
  const n = Number(usdPrice);
  if (!Number.isFinite(n) || n <= 0) return 250;
  return Math.ceil(n * rate * margin);
}

export async function bulkImportAvailableProstoreProducts({ rate = 200, margin = 1.25 } = {}) {
  const catalogRes = await fetchProstoreCatalog();
  if (catalogRes.status !== 200 || !catalogRes.body?.ok) {
    return {
      status: catalogRes.status || 502,
      body: {
        ok: false,
        error: catalogRes.body?.error || "Failed to fetch live ProStore catalog."
      }
    };
  }

  const availableItems = (catalogRes.body.products || []).filter(
    (item) => item && item.inStock === true && Number(item.stock || 0) > 0
  );

  const result = await mutateDb((db) => {
    const existingByProstoreId = new Map();
    const usedIds = new Set(db.products.map((p) => p.id));

    for (const prod of db.products) {
      const pid = Number(prod.prostoreProductId);
      if (Number.isFinite(pid) && pid > 0) {
        existingByProstoreId.set(pid, prod);
      }
    }

    const imported = [];
    let updatedExisting = 0;

    for (const item of availableItems) {
      const pid = Number(item.productId);
      const existing = existingByProstoreId.get(pid);
      if (existing) {
        if (existing.stock !== item.stock) {
          existing.stock = item.stock;
          updatedExisting++;
        }
        continue;
      }

      const title = cleanTitle(item.title) || `ProStore Product #${pid}`;
      const category = guessProstoreCategory(title, item.category || "");
      const priceEtb = suggestEtbPrice(item.price, rate, margin);
      let id = slugifyProduct(title);
      if (usedIds.has(id)) {
        id = `${id}-${pid}`;
      }
      if (usedIds.has(id)) {
        id = `${id}-${crypto.randomInt(10, 99)}`;
      }
      usedIds.add(id);

      const created = {
        id,
        name: title,
        category,
        productType: null,
        fulfillmentType: "auto_prostore",
        prostoreProductId: pid,
        badge: "Instant",
        deliveryType: "Instant Code",
        requiresId: false,
        inputType: "none",
        inputLabel: null,
        inputPlaceholder: null,
        stock: item.stock,
        accent: "#ff3b30",
        voucherPrefix: null,
        imageUrl: null,
        description:
          item.description ||
          `${title} — instant automated delivery straight to your BirrDrop Orders tab.`,
        packages: [
          {
            id: `${id}-ps-${pid}`,
            label: title,
            priceEtb,
            tag: "Instant"
          }
        ]
      };

      db.products.push(created);
      existingByProstoreId.set(pid, created);
      imported.push({
        id: created.id,
        name: created.name,
        category: created.category,
        prostoreProductId: pid,
        priceEtb,
        stock: created.stock
      });
    }

    return {
      save: imported.length > 0 || updatedExisting > 0,
      imported,
      skippedAlreadyLinked: availableItems.length - imported.length,
      updatedExisting,
      totalAvailableInProstore: availableItems.length,
      totalStoreProducts: db.products.length
    };
  });

  metric("prostore.bulk_imported", result.imported.length, { outcome: "success" });

  return {
    status: 200,
    body: {
      ok: true,
      importedCount: result.imported.length,
      skippedCount: result.skippedAlreadyLinked,
      updatedExisting: result.updatedExisting,
      totalAvailableInProstore: result.totalAvailableInProstore,
      totalStoreProducts: result.totalStoreProducts,
      imported: result.imported
    }
  };
}

export function registerProstoreRoutes(app, { wrap, requireAdmin, isAdminRequest }) {
  app.get(
    "/api/prostore-catalog",
    wrap(async (req, res) => handleProstoreCatalog(req, res))
  );

  app.post(
    "/api/prostore-order",
    wrap(async (req, res) => handleProstoreOrder(req, res, { isAdminRequest }))
  );

  app.get(
    "/api/prostore-order-status",
    wrap(async (req, res) => handleProstoreOrderStatus(req, res))
  );

  app.post(
    "/api/admin/prostore/import-available",
    requireAdmin,
    wrap(async (req, res) => {
      const body = req.body || {};
      const rate = Number(body.rate) > 0 ? Number(body.rate) : 200;
      const margin = Number(body.margin) > 0 ? Number(body.margin) : 1.25;
      const out = await bulkImportAvailableProstoreProducts({ rate, margin });
      return res.status(out.status).json(out.body);
    })
  );
}
