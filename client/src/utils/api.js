const isCapacitorNative =
  typeof window !== "undefined" &&
  Boolean(
    window.Capacitor?.isNativePlatform?.() ||
      window.location?.protocol === "capacitor:"
  );
const API_BASE =
  import.meta.env.VITE_API_BASE ||
  (isCapacitorNative ? "https://birrdrop.vercel.app/api" : "/api");
const SESSION_STORAGE_KEY = "birrdrop_buyer_session";
let telegramInitData = "";
let buyerSessionToken = "";

try {
  if (typeof window !== "undefined" && window.sessionStorage) {
    buyerSessionToken = String(window.sessionStorage.getItem(SESSION_STORAGE_KEY) || "");
  }
} catch {
  buyerSessionToken = "";
}

export function setTelegramInitData(initData) {
  telegramInitData = String(initData || "");
}

export function setBuyerSessionToken(token) {
  buyerSessionToken = String(token || "");
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      if (buyerSessionToken) {
        window.sessionStorage.setItem(SESSION_STORAGE_KEY, buyerSessionToken);
      } else {
        window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage restrictions
  }
}

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(telegramInitData ? { "X-Telegram-Init-Data": telegramInitData } : {}),
      ...(buyerSessionToken ? { "X-Buyer-Session": buyerSessionToken } : {}),
      ...(options.headers || {})
    }
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/telegram") {
      setBuyerSessionToken("");
    }
    const err = new Error(data.message || data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || (data.error === "AUTH_REQUIRED" ? "AUTH_REQUIRED" : undefined);
    throw err;
  }
  return data;
}

export async function authTelegram(payload) {
  let data;
  try {
    data = await request("/auth/telegram", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  } catch (err) {
    if (buyerSessionToken) {
      setBuyerSessionToken("");
      data = await request("/auth/telegram", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    } else {
      throw err;
    }
  }
  if (data && typeof data.sessionToken === "string" && data.sessionToken) {
    setBuyerSessionToken(data.sessionToken);
  }
  return data;
}

export function fetchAuthProviders() {
  return request("/auth/providers");
}

export function fetchAuthMe() {
  return request("/auth/me");
}

export async function authWithGoogle(credential) {
  const data = await request("/auth/google", {
    method: "POST",
    body: JSON.stringify({ credential })
  });
  if (data && typeof data.sessionToken === "string" && data.sessionToken) {
    setBuyerSessionToken(data.sessionToken);
  }
  return data;
}

export function startGoogleLink() {
  return request("/auth/link/google/start", {
    method: "POST",
    body: "{}"
  });
}

export async function completeGoogleLink({ credential, linkToken = "" }) {
  const data = await request("/auth/link/google/complete", {
    method: "POST",
    body: JSON.stringify({ credential, ...(linkToken ? { linkToken } : {}) })
  });
  if (data && typeof data.sessionToken === "string" && data.sessionToken) {
    setBuyerSessionToken(data.sessionToken);
  }
  return data;
}

export async function logoutSession() {
  setBuyerSessionToken("");
  return request("/auth/logout", {
    method: "POST",
    body: "{}"
  });
}

export function fetchCategories() {
  return request("/categories", {
    cache: "default"
  });
}

export function fetchProducts(category = "All", query = "", { categoryId = "", fresh = false } = {}) {
  const params = new URLSearchParams();
  if (categoryId && categoryId !== "all") params.set("categoryId", categoryId);
  if (category && category !== "All") params.set("category", category);
  if (query.trim()) params.set("q", query.trim());
  if (fresh) params.set("fresh", "1");
  const qs = params.toString();
  if (fresh || query.trim()) {
    return request(`/products${qs ? `?${qs}` : ""}`, {
      cache: "no-store",
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache"
      }
    });
  }
  return request(`/products${qs ? `?${qs}` : ""}`, {
    cache: "default"
  });
}

export function lookupAccount(productId, accountIdOrPayload) {
  const payload =
    accountIdOrPayload && typeof accountIdOrPayload === "object"
      ? { productId, ...accountIdOrPayload }
      : { productId, accountId: accountIdOrPayload };
  return request("/lookup-account", {
    method: "POST",
    body: JSON.stringify(payload)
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

export function fetchOrderLiveStatus(orderId) {
  return request(`/orders/${encodeURIComponent(orderId)}/status`);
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
