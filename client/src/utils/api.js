const API_BASE = "/api";
let telegramInitData = "";

export function setTelegramInitData(initData) {
  telegramInitData = String(initData || "");
}

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(telegramInitData ? { "X-Telegram-Init-Data": telegramInitData } : {}),
      ...(options.headers || {})
    }
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function authTelegram(payload) {
  return request("/auth/telegram", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function fetchProducts(category = "All", query = "") {
  const params = new URLSearchParams();
  if (category && category !== "All") params.set("category", category);
  if (query.trim()) params.set("q", query.trim());
  const qs = params.toString();
  return request(`/products${qs ? `?${qs}` : ""}`);
}

export function lookupAccount(productId, accountId) {
  return request("/lookup-account", {
    method: "POST",
    body: JSON.stringify({ productId, accountId })
  });
}

export function createOrder(payload) {
  return request("/orders", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function fetchOrders(telegramId) {
  return request(`/orders/${encodeURIComponent(telegramId)}`);
}

export function createDeposit(payload) {
  return request("/deposits", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function fetchDeposits(telegramId) {
  return request(`/deposits/${encodeURIComponent(telegramId)}`);
}

export function fetchPaymentAccounts() {
  return request("/settings/payment-accounts");
}

export function recordProductView(productId) {
  return request(`/products/${encodeURIComponent(productId)}/view`, {
    method: "POST"
  });
}

/* Gemini 3 Months Automated Reseller API (never exposes raw CDKs) */
export function fetchGeminiAvailability() {
  return request("/gemini/availability");
}

export function submitGeminiOrder(payload) {
  return request("/gemini/submit", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function syncGeminiOrders(payload) {
  return request("/gemini/sync", {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
}

export function cancelGeminiOrder(payload) {
  return request("/gemini/cancel", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

/* CheapTools Reseller API (CHEAPTOOLS_API_KEY stays strictly server-side) */
export function fetchCheapToolsCatalog() {
  return request("/cheaptools/catalog");
}

export function fetchCheapToolsOrderStatus(publicId, orderId = "") {
  const params = new URLSearchParams({ publicId: String(publicId) });
  if (orderId) params.set("orderId", String(orderId));
  return request(`/cheaptools/order-status?${params.toString()}`);
}

/* BirrDrop Standalone SDK Redemption Portal (/redeem) */
export function fetchRedeemStatus(code) {
  const params = new URLSearchParams({ code: String(code || "").trim() });
  return request(`/redeem/status?${params.toString()}`);
}

export function submitRedeemRequest(payload) {
  return request("/redeem/submit", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}
