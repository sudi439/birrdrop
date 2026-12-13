const KEY = "birrdrop_admin_token";

export const getToken = () => sessionStorage.getItem(KEY) || "";
export const setToken = (t) => sessionStorage.setItem(KEY, t);
export const clearToken = () => sessionStorage.removeItem(KEY);

async function call(path, options = {}) {
  const res = await fetch(`/api/admin${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getToken()}`
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const post = (path, body) => call(path, { method: "POST", body: JSON.stringify(body || {}) });
const put = (path, body) => call(path, { method: "PUT", body: JSON.stringify(body || {}) });
const del = (path) => call(path, { method: "DELETE" });

export const adminApi = {
  summary: () => call("/summary"),
  deposits: () => call("/deposits"),
  orders: () => call("/orders"),
  users: () => call("/users"),
  products: () => call("/products"),
  createProduct: (payload) => post("/products", payload),
  updateProduct: (id, payload) => put(`/products/${encodeURIComponent(id)}`, payload),
  deleteProduct: (id) => del(`/products/${encodeURIComponent(id)}`),
  approveDeposit: (id) => post(`/deposits/${encodeURIComponent(id)}/approve`),
  rejectDeposit: (id) => post(`/deposits/${encodeURIComponent(id)}/reject`),
  fulfillOrder: (id, note) => post(`/orders/${encodeURIComponent(id)}/fulfill`, { note }),
  refundOrder: (id, note) => post(`/orders/${encodeURIComponent(id)}/refund`, { note })
};
