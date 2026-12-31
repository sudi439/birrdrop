const LEGACY_TOKEN_KEY = "birrdrop_admin_token";

// One-time cleanup: purge any legacy ADMIN_TOKEN previously saved in browser storage
try {
  if (typeof localStorage !== "undefined") localStorage.removeItem(LEGACY_TOKEN_KEY);
  if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(LEGACY_TOKEN_KEY);
} catch {
  // Ignore storage errors in restricted webviews
}

async function call(path, options = {}) {
  const res = await fetch(`/api/admin${path}`, {
    cache: "no-store",
    credentials: "include",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    if (data.retryAfterSec) err.retryAfterSec = Number(data.retryAfterSec);
    throw err;
  }
  return data;
}

async function callRoot(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    cache: "no-store",
    credentials: "include",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    if (data.retryAfterSec) err.retryAfterSec = Number(data.retryAfterSec);
    throw err;
  }
  return data;
}

export const checkAdminSession = () => call("/auth/session");
export const loginAdminWithTotp = (code) =>
  call("/auth/totp", { method: "POST", body: JSON.stringify({ code }) });
export const loginAdminWithRecoveryToken = (token) =>
  call("/auth/token", { method: "POST", body: JSON.stringify({ token }) });
export const logoutAdmin = () =>
  call("/auth/logout", { method: "POST", body: "{}" });

const post = (path, body) => call(path, { method: "POST", body: JSON.stringify(body || {}) });
const put = (path, body) => call(path, { method: "PUT", body: JSON.stringify(body || {}) });
const patch = (path, body) => call(path, { method: "PATCH", body: JSON.stringify(body || {}) });
const del = (path) => call(path, { method: "DELETE" });

export const adminApi = {
  checkAdminSession,
  loginAdminWithTotp,
  loginAdminWithRecoveryToken,
  logoutAdmin,
  snapshot: () => call("/snapshot"),
  summary: () => call("/summary"),
  getSettings: () => call("/settings"),
  updateSettings: (payload) => patch("/settings", payload),
  getPaymentAccounts: () => call("/settings/payment-accounts"),
  savePaymentAccounts: (payload) => put("/settings/payment-accounts", payload),
  launchReset: (confirmation = "RESET") => post("/launch-reset", { confirmation }),
  deposits: () => call("/deposits"),
  orders: () => call("/orders"),
  users: () => call("/users"),
  adjustUserBalance: (id, payload) => post(`/users/${encodeURIComponent(id)}/balance`, payload),
  setUserStatus: (id, payload) => post(`/users/${encodeURIComponent(id)}/status`, payload),
  products: () => call("/products"),
  syncStock: ({ force = false } = {}) => call(force ? "/sync-stock?force=true" : "/sync-stock"),
  exportSourcePrices: (supplier = "all", visibility = "live") =>
    call(
      `/products/source-prices?supplier=${encodeURIComponent(
        supplier || "all"
      )}&visibility=${encodeURIComponent(visibility || "live")}&_ts=${Date.now()}`,
      {
        cache: "no-store",
        headers: {
          "Cache-Control": "no-store",
          Pragma: "no-cache"
        }
      }
    ),
  getSupplierVisibility: () => call("/supplier-visibility"),
  setSupplierVisibility: (payload) => post("/supplier-visibility", payload),
  unimportHiddenSuppliers: (supplier = "all") => post("/suppliers/unimport-hidden", { supplier }),
  bulkProducts: (payload) => post("/products/bulk", payload),
  createProduct: (payload) => post("/products", payload),
  updateProduct: (id, payload) => put(`/products/${encodeURIComponent(id)}`, payload),
  restockProduct: (id, payload) => patch(`/products/${encodeURIComponent(id)}/stock`, payload),
  duplicateProduct: (id) => post(`/products/${encodeURIComponent(id)}/duplicate`),
  announceProduct: (id) => post(`/products/${encodeURIComponent(id)}/announce`),
  deleteProduct: (id) => del(`/products/${encodeURIComponent(id)}`),
  removeAllProducts: (confirmation = "DELETE_ALL") =>
    call("/products", { method: "DELETE", body: JSON.stringify({ confirmation }) }),
  categories: () => call("/categories"),
  createCategory: (payload) => post("/categories", payload),
  updateCategory: (id, payload) => put(`/categories/${encodeURIComponent(id)}`, payload),
  reorderCategories: (orderedIds) => put("/categories/reorder", { orderedIds }),
  deleteCategory: (id) => del(`/categories/${encodeURIComponent(id)}`),
  storefrontFilters: () => call("/storefront-filters"),
  createStorefrontFilter: (payload) => post("/storefront-filters", payload),
  updateStorefrontFilter: (id, payload) => put(`/storefront-filters/${encodeURIComponent(id)}`, payload),
  reorderStorefrontFilters: (orderedIds) => put("/storefront-filters/reorder", { orderedIds }),
  deleteStorefrontFilter: (id) => del(`/storefront-filters/${encodeURIComponent(id)}`),
  agentChat: (messages) => post("/agent", { messages }),
  agentConfirm: (pendingAction) => post("/agent/confirm", { pendingAction }),
  approveDeposit: (id, payload = {}) => post(`/deposits/${encodeURIComponent(id)}/approve`, payload),
  rejectDeposit: (id) => post(`/deposits/${encodeURIComponent(id)}/reject`),
  approveOrder: (id, payload = {}) => post(`/orders/${encodeURIComponent(id)}/approve`, payload),
  retryAutoBuyOrder: (id) => post(`/orders/${encodeURIComponent(id)}/retry-autobuy`),
  rejectOrder: (id, note = "") => post(`/orders/${encodeURIComponent(id)}/reject`, { note }),
  processOrder: (id, note) => post(`/orders/${encodeURIComponent(id)}/process`, { note }),
  fulfillOrder: (id, note, voucherCode = "") =>
    post(`/orders/${encodeURIComponent(id)}/fulfill`, { note, voucherCode }),
  refundOrder: (id, note) => post(`/orders/${encodeURIComponent(id)}/refund`, { note }),
  geminiManage: (refresh = true) => callRoot(`/gemini/cdk-manage?refresh=${refresh ? "true" : "false"}`),
  geminiAction: (payload) =>
    callRoot("/gemini/cdk-manage", { method: "POST", body: JSON.stringify(payload || {}) }),
  geminiSyncAll: () =>
    callRoot("/gemini/sync", { method: "POST", body: JSON.stringify({ all: true }) }),
  cheaptoolsCatalog: () => callRoot("/cheaptools/catalog"),
  cheaptoolsProductDetails: ({
    id = "",
    slug = "",
    variantId = null,
    productId = null,
    title = "",
    hasWarranty = null,
    warrantyDurationDays = null
  } = {}) => {
    const pathId = String(id || variantId || slug || productId || "").trim();
    const params = new URLSearchParams();
    if (slug) params.set("slug", String(slug));
    if (variantId) params.set("variantId", String(variantId));
    if (productId) params.set("productId", String(productId));
    if (title) params.set("title", String(title));
    if (typeof hasWarranty === "boolean") params.set("hasWarranty", hasWarranty ? "1" : "0");
    if (warrantyDurationDays !== null && warrantyDurationDays !== undefined && Number(warrantyDurationDays) >= 0) {
      params.set("warrantyDurationDays", String(warrantyDurationDays));
    }
    const qs = params.toString();
    const base = pathId
      ? `/cheaptools/product-details/${encodeURIComponent(pathId)}`
      : "/cheaptools/product-details";
    return call(qs ? `${base}?${qs}` : base);
  },
  cheaptoolsBalance: () => callRoot("/cheaptools/balance"),
  cheaptoolsOrders: () => callRoot("/cheaptools/orders"),
  cheaptoolsSyncAllOrders: () => callRoot("/cheaptools/orders/sync-all", { method: "POST", body: "{}" }),
  cheaptoolsSync: (payload = {}) =>
    callRoot("/cheaptools/sync", { method: "POST", body: JSON.stringify(payload) }),
  cheaptoolsSaveConfig: (payload = {}) => post("/cheaptools/config", payload),
  cheaptoolsImportAvailable: (payload = {}) =>
    post("/cheaptools/import-available", { ...payload, manualConfirm: true }),
  cheaptoolsRemoveSelected: (variantIds = []) => post("/cheaptools/remove-selected", { variantIds }),
  cheaptoolsRemoveAll: () => post("/cheaptools/remove-all", {}),
  cheaptoolsOrderStatus: (publicId, orderId = "") =>
    callRoot(
      `/cheaptools/order-status?publicId=${encodeURIComponent(publicId)}${
        orderId ? `&orderId=${encodeURIComponent(orderId)}` : ""
      }`
    ),
  fazercardsMe: () => call("/fazercards/me"),
  fazercardsCatalog: ({ kind = "all", category_id = "", q = "", refresh = false } = {}) => {
    const params = new URLSearchParams();
    if (kind) params.set("kind", kind);
    if (category_id) params.set("category_id", category_id);
    if (q) params.set("q", q);
    if (refresh) params.set("refresh", "true");
    return callRoot(`/fazercards/catalog?${params.toString()}`);
  },
  fazercardsSync: (payload = {}) =>
    callRoot("/fazercards/sync", { method: "POST", body: JSON.stringify(payload) }),
  fazercardsOrders: () => callRoot("/fazercards/orders"),
  fazercardsSyncAllOrders: () =>
    callRoot("/fazercards/orders/sync-all", { method: "POST", body: "{}" }),
  fazercardsSaveConfig: (payload) => post("/fazercards/config", payload),
  fazercardsMapProduct: (payload) =>
    post("/fazercards/map-product", { ...(payload || {}), manualConfirm: true }),
  fazercardsImportPopular: () => post("/fazercards/import-popular", { manualConfirm: true }),
  fazercardsImportAll: (payload = {}) =>
    post("/fazercards/import-all", { ...payload, manualConfirm: true }),
  fazercardsRemoveSelected: (categoryIds = []) =>
    post("/fazercards/remove-selected", { categoryIds }),
  fazercardsRemoveAll: () => post("/fazercards/remove-all", {}),
  fazercardsSyncOrder: (orderId) => post("/fazercards/sync-order", { orderId }),
  fazercardsFulfillOrder: (payload) =>
    callRoot("/orders/fulfill", { method: "POST", body: JSON.stringify(payload || {}) }),
  retryFulfillment: (payload) =>
    callRoot("/orders/fulfill", { method: "POST", body: JSON.stringify(payload || {}) }),
  bulkepinPing: () => callRoot("/bulkepin/ping"),
  bulkepinBalance: (refresh = false) =>
    callRoot(`/bulkepin/balance${refresh ? "?refresh=1" : ""}`),
  bulkepinCatalog: ({ kind = "topups", id = "", search = "", refresh = false } = {}) => {
    const params = new URLSearchParams();
    if (kind) params.set("kind", kind);
    if (id) params.set("id", id);
    if (search) params.set("search", search);
    if (refresh) params.set("refresh", "1");
    return callRoot(`/bulkepin/catalog?${params.toString()}`);
  },
  bulkepinSync: (payload = {}) =>
    callRoot("/bulkepin/sync", { method: "POST", body: JSON.stringify(payload || {}) }),
  bulkepinImport: (payload = {}) =>
    callRoot("/bulkepin/import", { method: "POST", body: JSON.stringify(payload || {}) }),
  bulkepinSaveConfig: (payload = {}) =>
    callRoot("/bulkepin/config", { method: "POST", body: JSON.stringify(payload || {}) }),
  bulkepinOrders: () => callRoot("/bulkepin/orders"),
  bulkepinSyncAllOrders: () =>
    callRoot("/bulkepin/orders/sync-all", { method: "POST", body: "{}" }),
  bulkepinSyncOrder: (orderId) =>
    callRoot("/bulkepin/sync-order", { method: "POST", body: JSON.stringify({ orderId }) })
};
