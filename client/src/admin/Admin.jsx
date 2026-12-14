import { useCallback, useEffect, useState } from "react";
import { adminApi, clearToken, getToken, setToken } from "./adminApi.js";
import ProductEditorModal from "./ProductEditorModal.jsx";
import Art from "../components/Art.jsx";
import "./admin.css";

const etb = (n) => `${Number(n || 0).toLocaleString("en-US")} ETB`;
const when = (iso) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function Login({ onDone }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    setToken(value.trim());
    try {
      await adminApi.summary();
      onDone();
    } catch (err) {
      clearToken();
      setError(err.status === 401 ? "That token isn't right." : err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="adm-login">
      <form onSubmit={submit}>
        <div className="wordmark">
          Birr<span>Drop</span> <small>admin</small>
        </div>
        <label className="label" htmlFor="admin-token">
          Admin token
        </label>
        <input
          id="admin-token"
          type="password"
          className="input"
          autoComplete="current-password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoFocus
        />
        {error && <p className="note warn">{error}</p>}
        <button type="submit" className="btn-main" disabled={busy || !value.trim()}>
          {busy ? "Checking…" : "Sign in"}
        </button>
        <p className="adm-hint">
          The token is <code>ADMIN_TOKEN</code> in <code>server/.env</code>.
        </p>
      </form>
    </div>
  );
}

function Stat({ label, value, hot }) {
  return (
    <div className={`adm-stat ${hot ? "hot" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

const TAG = { pending: "wait", approved: "good", rejected: "bad" };

export default function Admin() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [tab, setTab] = useState("deposits");
  const [showAll, setShowAll] = useState(false);
  const [summary, setSummary] = useState(null);
  const [deposits, setDeposits] = useState([]);
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [users, setUsers] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [message, setMessage] = useState(null);
  const [editingProduct, setEditingProduct] = useState(undefined); // undefined = closed, null = new, object = edit
  const [savingProduct, setSavingProduct] = useState(false);

  const flash = (text, isError = false) => {
    setMessage({ text, isError });
    window.clearTimeout(window.__admToast);
    window.__admToast = window.setTimeout(() => setMessage(null), 3500);
  };

  const signOut = useCallback(() => {
    clearToken();
    setAuthed(false);
  }, []);

  const load = useCallback(async () => {
    try {
      const [s, d, o, p, u] = await Promise.all([
        adminApi.summary(),
        adminApi.deposits(),
        adminApi.orders(),
        adminApi.products(),
        adminApi.users()
      ]);
      setSummary(s);
      setDeposits(d.deposits);
      setOrders(o.orders);
      setProducts(p.products || []);
      setUsers(u.users);
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message, true);
    }
  }, [signOut]);

  useEffect(() => {
    if (!authed) return undefined;
    load();
    const timer = window.setInterval(load, 15000);
    return () => window.clearInterval(timer);
  }, [authed, load]);

  const act = async (id, fn, okText) => {
    setBusyId(id);
    try {
      await fn();
      flash(okText);
      await load();
    } catch (err) {
      if (err.status === 401) signOut();
      else flash(err.message, true);
    } finally {
      setBusyId(null);
    }
  };

  const approve = (d) => {
    if (!window.confirm(`Credit ${etb(d.amount)} to ${d.userLabel}?\nRef: ${d.referenceId} (${d.method})`)) return;
    act(d.id, () => adminApi.approveDeposit(d.id), "Deposit approved, wallet credited.");
  };

  const reject = (d) => {
    if (!window.confirm(`Reject ${etb(d.amount)} from ${d.userLabel}?`)) return;
    act(d.id, () => adminApi.rejectDeposit(d.id), "Deposit rejected.");
  };

  const fulfill = (o) => {
    const note = window.prompt(`Mark "${o.productName} – ${o.packageLabel}" as delivered.\nOptional note for the buyer:`, "");
    if (note === null) return;
    act(o.id, () => adminApi.fulfillOrder(o.id, note), "Order marked as delivered.");
  };

  const refund = (o) => {
    const note = window.prompt(`Refund ${etb(o.priceEtb)} to ${o.userLabel}.\nReason (shown to the buyer):`, "");
    if (note === null) return;
    act(o.id, () => adminApi.refundOrder(o.id, note), "Order refunded to wallet.");
  };

  const handleSaveProduct = async (payload) => {
    setSavingProduct(true);
    try {
      if (editingProduct) {
        await adminApi.updateProduct(editingProduct.id, payload);
        flash(`Updated "${payload.name}".`);
      } else {
        await adminApi.createProduct(payload);
        flash(`Created "${payload.name}".`);
      }
      setEditingProduct(undefined);
      await load();
    } catch (err) {
      if (err.status === 401) {
        signOut();
        return;
      }
      throw err;
    } finally {
      setSavingProduct(false);
    }
  };

  const handleAdjustStock = (product, delta) => {
    const nextStock = Math.max(0, (product.stock ?? 0) + delta);
    act(
      product.id,
      () => adminApi.updateProduct(product.id, { stock: nextStock }),
      `${product.name} stock set to ${nextStock}.`
    );
  };

  const handleDeleteProduct = (product) => {
    if (!window.confirm(`Delete "${product.name}" from the storefront?`)) return;
    act(product.id, () => adminApi.deleteProduct(product.id), `Deleted "${product.name}".`);
  };

  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  const pendingOrders = orders.filter((o) => o.status === "Pending Fulfillment");
  const shownDeposits = showAll ? deposits : deposits.filter((d) => d.status === "pending");
  const shownOrders = showAll ? orders : pendingOrders;

  return (
    <div className="adm">
      <header className="adm-top">
        <div className="wordmark">
          Birr<span>Drop</span> <small>admin</small>
        </div>
        <div className="adm-top-actions">
          <button type="button" className="btn-small" onClick={load}>
            Refresh
          </button>
          <button type="button" className="btn-small" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>

      {message && <div className={`toast ${message.isError ? "error" : ""}`}>{message.text}</div>}

      <section className="adm-stats">
        <Stat label="Deposits to check" value={summary?.pendingDeposits ?? "–"} hot={summary?.pendingDeposits > 0} />
        <Stat label="Orders to fulfil" value={summary?.pendingOrders ?? "–"} hot={summary?.pendingOrders > 0} />
        <Stat label="Products" value={summary?.products ?? "–"} />
        <Stat label="Out of stock" value={summary?.outOfStock ?? "–"} hot={summary?.outOfStock > 0} />
        <Stat label="Sales" value={summary ? etb(summary.totalSales) : "–"} />
      </section>

      <div className="adm-bar">
        <div className="adm-tabs" role="tablist">
          {[
            ["deposits", "Deposits", summary?.pendingDeposits],
            ["orders", "Orders", summary?.pendingOrders],
            ["products", "Products", summary?.outOfStock],
            ["users", "Buyers", 0]
          ].map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={tab === key ? "on" : ""}
              onClick={() => setTab(key)}
            >
              {label}
              {n > 0 && <span className="tab-count">{n}</span>}
            </button>
          ))}
        </div>

        {tab === "products" ? (
          <div className="adm-bar-right">
            <button type="button" className="btn-small solid" onClick={() => setEditingProduct(null)}>
              + New product
            </button>
          </div>
        ) : tab !== "users" ? (
          <label className="adm-check">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            Show finished too
          </label>
        ) : null}
      </div>

      {tab === "deposits" && (
        <div className="adm-table-wrap">
          {shownDeposits.length === 0 ? (
            <p className="adm-empty">{showAll ? "No deposits yet." : "Nothing waiting. All deposits are handled."}</p>
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Buyer</th>
                  <th className="num">Amount</th>
                  <th>Method</th>
                  <th>Reference</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shownDeposits.map((d) => (
                  <tr key={d.id}>
                    <td>{when(d.createdAt)}</td>
                    <td>{d.userLabel}</td>
                    <td className="num strong">{etb(d.amount)}</td>
                    <td>{d.method}</td>
                    <td>
                      <code>{d.referenceId}</code>
                      {d.duplicateRef && <span className="adm-flag">Used more than once</span>}
                    </td>
                    <td>
                      <span className={`tag ${TAG[d.status]}`}>{d.status}</span>
                    </td>
                    <td className="adm-actions">
                      {d.status === "pending" && (
                        <>
                          <button type="button" className="btn-small solid" disabled={busyId === d.id} onClick={() => approve(d)}>
                            Approve
                          </button>
                          <button type="button" className="btn-small" disabled={busyId === d.id} onClick={() => reject(d)}>
                            Reject
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "orders" && (
        <div className="adm-table-wrap">
          {shownOrders.length === 0 ? (
            <p className="adm-empty">{showAll ? "No orders yet." : "Nothing to fulfil right now."}</p>
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Buyer</th>
                  <th>Product</th>
                  <th>Deliver to</th>
                  <th className="num">Paid</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shownOrders.map((o) => (
                  <tr key={o.id}>
                    <td>{when(o.createdAt)}</td>
                    <td>{o.userLabel}</td>
                    <td>
                      <span className="strong">{o.productName}</span>
                      <br />
                      <span className="adm-sub">{o.packageLabel}</span>
                    </td>
                    <td>
                      <code>{o.targetAccount}</code>
                      {o.verifiedNickname && (
                        <>
                          <br />
                          <span className="adm-sub">Verified: {o.verifiedNickname}</span>
                        </>
                      )}
                      {o.voucherCode && (
                        <>
                          <br />
                          <span className="adm-sub">{o.voucherCode}</span>
                        </>
                      )}
                    </td>
                    <td className="num">{etb(o.priceEtb)}</td>
                    <td>
                      <span
                        className={`tag ${o.status === "Delivered" ? "good" : o.status === "Refunded" ? "bad" : "wait"}`}
                      >
                        {o.status}
                      </span>
                    </td>
                    <td className="adm-actions">
                      {o.status === "Pending Fulfillment" && (
                        <>
                          <button type="button" className="btn-small solid" disabled={busyId === o.id} onClick={() => fulfill(o)}>
                            Mark delivered
                          </button>
                          <button type="button" className="btn-small" disabled={busyId === o.id} onClick={() => refund(o)}>
                            Refund
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "products" && (
        <div className="adm-table-wrap">
          {products.length === 0 ? (
            <p className="adm-empty">No products yet. Click &ldquo;+ New product&rdquo; to add one.</p>
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Category</th>
                  <th className="num">Price</th>
                  <th>Stock</th>
                  <th>ID Check</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {products.map((p) => {
                  const minPrice = p.packages?.length
                    ? Math.min(...p.packages.map((pkg) => pkg.priceEtb))
                    : 0;
                  const stockCount = p.stock ?? 0;
                  const needsId = Boolean(p.requiresId ?? p.inputType !== "none");

                  return (
                    <tr key={p.id}>
                      <td>
                        <div className="adm-prod-cell">
                          <Art product={p} className="adm-thumb" />
                          <div>
                            <span className="strong">{p.name}</span>
                            <br />
                            <span className="adm-sub">
                              {p.deliveryType} · {p.packages.length} {p.packages.length === 1 ? "option" : "options"}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td>{p.category}</td>
                      <td className="num strong">
                        {p.packages.length > 1 ? `from ${etb(minPrice)}` : etb(minPrice)}
                      </td>
                      <td>
                        <div className="adm-stock-cell">
                          <span className={`tag ${stockCount === 0 ? "bad" : stockCount <= 5 ? "wait" : "good"}`}>
                            {stockCount === 0 ? "Out of stock" : `${stockCount} left`}
                          </span>
                          <div className="adm-stock-step">
                            <button
                              type="button"
                              className="btn-tiny"
                              disabled={busyId === p.id || stockCount <= 0}
                              onClick={() => handleAdjustStock(p, -1)}
                              aria-label={`Decrease stock for ${p.name}`}
                            >
                              −
                            </button>
                            <button
                              type="button"
                              className="btn-tiny"
                              disabled={busyId === p.id}
                              onClick={() => handleAdjustStock(p, 1)}
                              aria-label={`Increase stock for ${p.name}`}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </td>
                      <td>
                        {needsId ? (
                          <span className="adm-sub strong">{p.inputLabel || "Required"}</span>
                        ) : (
                          <span className="adm-sub">None</span>
                        )}
                      </td>
                      <td className="adm-actions">
                        <button
                          type="button"
                          className="btn-small"
                          disabled={busyId === p.id}
                          onClick={() => setEditingProduct(p)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn-small danger"
                          disabled={busyId === p.id}
                          onClick={() => handleDeleteProduct(p)}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "users" && (
        <div className="adm-table-wrap">
          {users.length === 0 ? (
            <p className="adm-empty">No buyers yet.</p>
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Buyer</th>
                  <th>Telegram ID</th>
                  <th className="num">Wallet</th>
                  <th className="num">Orders</th>
                  <th className="num">Spent</th>
                  <th>Joined</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.telegramId}>
                    <td>
                      <span className="strong">{[u.firstName, u.lastName].filter(Boolean).join(" ")}</span>
                      {u.username && <span className="adm-sub"> @{u.username}</span>}
                    </td>
                    <td>
                      <code>{u.telegramId}</code>
                    </td>
                    <td className="num strong">{etb(u.walletBalance)}</td>
                    <td className="num">{u.ordersCount}</td>
                    <td className="num">{etb(u.totalSpent)}</td>
                    <td>{when(u.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {editingProduct !== undefined && (
        <ProductEditorModal
          product={editingProduct}
          saving={savingProduct}
          onClose={() => setEditingProduct(undefined)}
          onSave={handleSaveProduct}
        />
      )}
    </div>
  );
}
