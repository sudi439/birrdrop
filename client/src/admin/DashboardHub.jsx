import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X
} from "lucide-react";

const etb = (n) => `${Number(n || 0).toLocaleString("en-US")} ETB`;

const isPendingDeposit = (status) => status === "pending" || status === "pending_review";

const isActionableOrder = (status) =>
  status === "Processing" ||
  status === "pending_approval" ||
  status === "Pending Fulfillment" ||
  status === "approved_failed" ||
  status === "Manual Review";

const isHeldForSupplierBalance = (o) =>
  Boolean(
    o &&
      o.status === "Processing" &&
      (o.holdReason === "insufficient_supplier_balance" ||
        o.bulkepin?.status === "held_insufficient_balance" ||
        o.cheaptools?.status === "held_insufficient_balance")
  );

const formatTime = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
};

export function formatRelativeSync(iso, nowMs = Date.now()) {
  if (!iso) return "Never";
  const ts = Date.parse(String(iso));
  if (!Number.isFinite(ts)) return "Never";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return diffSec < 10 ? "Just now" : `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

const isSameLocalDay = (iso, now) => {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
};

const getProductStock = (product) => {
  if (typeof product?.availableStock === "number" && Number.isFinite(product.availableStock)) {
    return Math.max(0, Math.floor(product.availableStock));
  }
  if (typeof product?.stock === "number" && Number.isFinite(product.stock)) {
    return Math.max(0, Math.floor(product.stock));
  }
  return 0;
};

const isApiSupplierProduct = (p) =>
  Boolean(
    p &&
      (p.supplierKey === "cheaptools" ||
        p.supplierKey === "fazercards" ||
        p.fulfillmentType === "auto_cheaptools" ||
        p.fulfillmentType === "auto_fazercards" ||
        Number(p.cheaptoolsVariantId) > 0 ||
        Boolean(p.fazercardsCategoryId))
  );

const getSupplierBadgeLabel = (p) => {
  if (p?.supplierKey === "cheaptools" || p?.fulfillmentType === "auto_cheaptools" || Number(p?.cheaptoolsVariantId) > 0) {
    return "CheapTools";
  }
  if (p?.supplierKey === "fazercards" || p?.fulfillmentType === "auto_fazercards" || p?.fazercardsCategoryId) {
    return "FazerCards";
  }
  return null;
};

const ORDER_STATUS_LABELS = {
  pending_approval: "Pending Approval",
  approved_failed: "Dispatch Failed",
  "Pending Fulfillment": "Pending",
  Processing: "Processing",
  "Manual Review": "Manual Review",
  Delivered: "Delivered",
  Refunded: "Refunded"
};

export default function DashboardHub({
  deposits = [],
  orders = [],
  users = [],
  products = [],
  busyId = null,
  maintenanceMode = false,
  savingMaintenance = false,
  stockSync = { lastSyncedAt: null, suppliers: {}, warnings: [] },
  syncingStock = false,
  onSyncStock,
  onToggleMaintenance,
  onJumpPendingDeposits,
  onJumpProcessingOrders,
  onJumpOrders,
  onJumpUsers,
  onApproveDeposit,
  onRejectDeposit,
  onViewProof,
  onApproveOrder,
  onRetryAutoBuy,
  onRejectOrder,
  onFulfillOrder,
  onRefundOrder,
  onOpenLaunchReset
}) {
  const [queueTab, setQueueTab] = useState("deposits");
  const [salesWindow, setSalesWindow] = useState("today");
  const [searchQuery, setSearchQuery] = useState("");
  const [dangerOpen, setDangerOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Tick every 30s so "Last synced: Xm ago" stays fresh
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // 1. Live computed KPIs & Queues
  const pendingDeposits = useMemo(
    () =>
      deposits
        .filter((d) => isPendingDeposit(d.status))
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)),
    [deposits]
  );

  const pendingDepositsEtb = useMemo(
    () => pendingDeposits.reduce((sum, d) => sum + Number(d.amount || 0), 0),
    [pendingDeposits]
  );

  const processingOrders = useMemo(
    () =>
      orders
        .filter((o) => isActionableOrder(o.status))
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)),
    [orders]
  );

  const heldBalanceOrders = useMemo(
    () => processingOrders.filter(isHeldForSupplierBalance),
    [processingOrders]
  );

  const todayStats = useMemo(() => {
    const now = new Date();
    let revenueEtb = 0;
    let count = 0;
    for (const o of orders) {
      if (o.status !== "Delivered") continue;
      if (isSameLocalDay(o.fulfilledAt || o.createdAt, now)) {
        revenueEtb += Number(o.priceEtb || 0);
        count++;
      }
    }
    return { revenueEtb, count };
  }, [orders]);

  const liabilityStats = useMemo(() => {
    let totalEtb = 0;
    let fundedCount = 0;
    for (const u of users) {
      const bal = Number(u.walletBalance || 0);
      if (Number.isFinite(bal) && bal > 0) {
        totalEtb += bal;
        fundedCount++;
      }
    }
    return { totalEtb: Number(totalEtb.toFixed(2)), fundedCount };
  }, [users]);

  // 3. 100% API-Driven Read-Only Low Stock / Out of Stock List (stock <= 3 or 0)
  const apiProducts = useMemo(() => products.filter(isApiSupplierProduct), [products]);

  const lowStockApiProducts = useMemo(() => {
    const sourceList = apiProducts.length > 0 ? apiProducts : products;
    return sourceList
      .filter((p) => {
        const stk = getProductStock(p);
        return Boolean(p?.outOfStock) || stk <= 3;
      })
      .sort((a, b) => {
        const sa = getProductStock(a);
        const sb = getProductStock(b);
        if (sa !== sb) return sa - sb;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });
  }, [apiProducts, products]);

  const syncWarnings = Array.isArray(stockSync?.warnings) ? stockSync.warnings : [];
  const lastSyncedLabel = formatRelativeSync(stockSync?.lastSyncedAt, nowTick);

  // 3b. Top Selling (Today / This Week)
  const topSelling = useMemo(() => {
    const now = new Date();
    const weekCutoff = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    const byProduct = new Map();

    for (const o of orders) {
      if (o.status !== "Delivered") continue;
      const tsIso = o.fulfilledAt || o.createdAt;
      const ts = new Date(tsIso || 0).getTime();
      if (Number.isNaN(ts)) continue;
      if (salesWindow === "today" && !isSameLocalDay(tsIso, now)) continue;
      if (salesWindow === "week" && ts < weekCutoff) continue;

      const key = String(o.productId || o.productName || "unknown");
      const name = String(o.productName || "Product");
      const prev = byProduct.get(key) || { key, name, units: 0, revenueEtb: 0 };
      prev.units += 1;
      prev.revenueEtb += Number(o.priceEtb || 0);
      byProduct.set(key, prev);
    }

    return [...byProduct.values()]
      .sort((a, b) => (b.revenueEtb !== a.revenueEtb ? b.revenueEtb - a.revenueEtb : b.units - a.units))
      .slice(0, 6);
  }, [orders, salesWindow]);

  // 4b. Quick Search (Telegram User ID, @username, buyer name, or Order ID)
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;
    const cleanHandle = q.replace(/^@/, "");

    const matchedUsers = users
      .filter((u) => {
        const tid = String(u.telegramId || "").toLowerCase();
        const uname = String(u.username || "").toLowerCase();
        const name = `${u.firstName || ""} ${u.lastName || ""}`.trim().toLowerCase();
        return tid.includes(cleanHandle) || uname.includes(cleanHandle) || name.includes(q);
      })
      .slice(0, 5);

    const matchedOrders = orders
      .filter((o) => {
        const oid = String(o.id || "").toLowerCase();
        const tid = String(o.telegramId || "").toLowerCase();
        const uname = String(o.username || "").toLowerCase();
        const target = String(o.targetAccount || "").toLowerCase();
        const prod = String(o.productName || "").toLowerCase();
        return (
          oid.includes(q) ||
          tid.includes(cleanHandle) ||
          uname.includes(cleanHandle) ||
          target.includes(q) ||
          prod.includes(q)
        );
      })
      .slice(0, 5);

    return { users: matchedUsers, orders: matchedOrders };
  }, [searchQuery, users, orders]);

  return (
    <div className="ops-hub" data-testid="admin-dashboard-hub">
      {heldBalanceOrders.length > 0 && (
        <div className="adm-hold-banner ops-hold-banner" role="alert" data-testid="ops-held-balance-alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <div className="ops-hold-banner-copy">
            <strong>
              {heldBalanceOrders.length}{" "}
              {heldBalanceOrders.length === 1 ? "order" : "orders"} waiting for supplier balance top-up.
            </strong>{" "}
            <span>
              Held safely in Processing (no buyer refund). Top up Bulk E-Pin or CheapTools, then click{" "}
              <b>Approve &amp; Dispatch</b>.
            </span>
          </div>
          <button
            type="button"
            className="ops-btn ops-btn-sm"
            onClick={() => setQueueTab("orders")}
          >
            View Queue
          </button>
        </div>
      )}

      {/* 1. Actionable KPI Strip (2x2 mobile / 4x1 desktop) */}
      <section className="ops-kpi-grid" aria-label="Operations metrics">
        <button
          type="button"
          className={`ops-kpi-card clickable ${pendingDeposits.length > 0 ? "alert" : ""}`}
          onClick={onJumpPendingDeposits}
          data-testid="kpi-pending-deposits"
        >
          <span className="ops-kpi-label">Pending Deposits</span>
          <strong className="ops-kpi-value">{pendingDeposits.length}</strong>
          <span className="ops-kpi-sub">
            {pendingDeposits.length > 0 ? `${etb(pendingDepositsEtb)} waiting` : "Queue clear"}
          </span>
        </button>

        <button
          type="button"
          className={`ops-kpi-card clickable ${processingOrders.length > 0 ? "alert" : ""}`}
          onClick={onJumpProcessingOrders}
          data-testid="kpi-processing-orders"
        >
          <span className="ops-kpi-label">Orders to Fulfill</span>
          <strong className="ops-kpi-value">{processingOrders.length}</strong>
          <span className="ops-kpi-sub">
            {processingOrders.length > 0 ? "Tap to open queue" : "All fulfilled"}
          </span>
        </button>

        <div className="ops-kpi-card" data-testid="kpi-today-revenue">
          <span className="ops-kpi-label">Today&rsquo;s Revenue</span>
          <strong className="ops-kpi-value">{etb(todayStats.revenueEtb)}</strong>
          <span className="ops-kpi-sub">
            {todayStats.count} delivered {todayStats.count === 1 ? "order" : "orders"} today
          </span>
        </div>

        <div className="ops-kpi-card" data-testid="kpi-user-liability">
          <span className="ops-kpi-label">Total User Liability</span>
          <strong className="ops-kpi-value">{etb(liabilityStats.totalEtb)}</strong>
          <span className="ops-kpi-sub">
            {liabilityStats.fundedCount} funded {liabilityStats.fundedCount === 1 ? "wallet" : "wallets"} · {users.length} users
          </span>
        </div>
      </section>

      {/* 2. Live Action Queue */}
      <section className="ops-card" aria-label="Live Action Queue" data-testid="ops-action-queue">
        <div className="ops-card-head">
          <div className="ops-card-title-group">
            <h2>Live Action Queue</h2>
            <p>Act on pending deposits and open orders directly from the dashboard.</p>
          </div>
          <div className="ops-tabs" role="tablist" aria-label="Action queue tabs">
            <button
              type="button"
              role="tab"
              aria-selected={queueTab === "deposits"}
              className={`ops-tab ${queueTab === "deposits" ? "on" : ""}`}
              onClick={() => setQueueTab("deposits")}
              data-testid="ops-queue-tab-deposits"
            >
              <span>Pending Deposits</span>
              <span className={`ops-tab-count ${pendingDeposits.length > 0 ? "hot" : ""}`}>
                {pendingDeposits.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={queueTab === "orders"}
              className={`ops-tab ${queueTab === "orders" ? "on" : ""}`}
              onClick={() => setQueueTab("orders")}
              data-testid="ops-queue-tab-orders"
            >
              <span>Processing Orders</span>
              <span className={`ops-tab-count ${processingOrders.length > 0 ? "hot" : ""}`}>
                {processingOrders.length}
              </span>
            </button>
          </div>
        </div>

        {queueTab === "deposits" ? (
          pendingDeposits.length === 0 ? (
            <div className="ops-empty" data-testid="ops-deposits-empty">
              <Check size={16} aria-hidden="true" />
              <span>All caught up — no pending deposits.</span>
            </div>
          ) : (
            <div className="ops-queue-list">
              {pendingDeposits.map((d) => {
                const isBusy = busyId === d.id;
                const hasReceipt = Boolean(d.hasReceiptProof || d.receiptProof);
                return (
                  <article className="ops-queue-item" key={d.id} data-testid={`ops-deposit-${d.id}`}>
                    <div className="ops-queue-main">
                      <div className="ops-queue-top">
                        <strong className="ops-amount">{etb(d.amount)}</strong>
                        <span className="ops-badge">{d.method || "Telebirr"}</span>
                        <span className="ops-time">{formatTime(d.createdAt)}</span>
                      </div>
                      <div className="ops-queue-meta">
                        <span className="ops-user-line">
                          <strong>{d.buyerName || d.userLabel || "Buyer"}</strong>
                          {d.username ? <span className="ops-muted"> @{d.username}</span> : null}
                          <span className="ops-muted"> · ID </span>
                          <code>{d.telegramId}</code>
                        </span>
                        <span className="ops-ref-line">
                          Ref: <code>{d.referenceId || "—"}</code>
                          {hasReceipt && (
                            <button
                              type="button"
                              className="ops-link-btn"
                              onClick={() => onViewProof?.(d)}
                              disabled={isBusy}
                            >
                              <ImageIcon size={12} aria-hidden="true" />
                              <span>Receipt</span>
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="ops-queue-actions">
                      <button
                        type="button"
                        className="ops-btn ops-btn-primary"
                        disabled={isBusy}
                        onClick={() => onApproveDeposit?.(d)}
                        data-testid={`ops-approve-deposit-${d.id}`}
                      >
                        {isBusy ? "Working…" : "Approve"}
                      </button>
                      <button
                        type="button"
                        className="ops-btn ops-btn-ghost-danger"
                        disabled={isBusy}
                        onClick={() => onRejectDeposit?.(d)}
                        data-testid={`ops-reject-deposit-${d.id}`}
                      >
                        Reject
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : processingOrders.length === 0 ? (
          <div className="ops-empty" data-testid="ops-orders-empty">
            <Check size={16} aria-hidden="true" />
            <span>All caught up — no processing orders.</span>
          </div>
        ) : (
          <div className="ops-queue-list">
            {processingOrders.map((o) => {
              const isBusy = busyId === o.id;
              const isHeldBalance = isHeldForSupplierBalance(o);
              const accountValue =
                o.targetAccount &&
                o.targetAccount !== "Instant Code" &&
                o.targetAccount !== "Instant Digital Delivery"
                  ? o.targetAccount
                  : o.customerEmail || "Digital Code";
              return (
                <article
                  className={`ops-queue-item ${isHeldBalance ? "ops-queue-item-held" : ""}`}
                  key={o.id}
                  data-testid={`ops-order-${o.id}`}
                >
                  <div className="ops-queue-main">
                    <div className="ops-queue-top">
                      <strong className="ops-prod-name">{o.productName}</strong>
                      <span className="ops-amount-sm">{etb(o.priceEtb)}</span>
                      <span className="ops-badge ops-badge-warn">
                        {ORDER_STATUS_LABELS[o.status] || o.status}
                      </span>
                      {isHeldBalance && (
                        <span
                          className="adm-p1-badge held"
                          data-testid={`ops-held-balance-${o.id}`}
                        >
                          Waiting for supplier top-up
                        </span>
                      )}
                      <span className="ops-time">{formatTime(o.createdAt)}</span>
                    </div>
                    <div className="ops-queue-meta">
                      <span>
                        {o.packageLabel ? `${o.packageLabel} · ` : ""}
                        Target: <code>{accountValue}</code>
                      </span>
                      <span className="ops-muted">
                        Order <code>{o.id}</code> · {o.buyerName || o.userLabel || "Buyer"} (ID{" "}
                        <code>{o.telegramId}</code>)
                      </span>
                    </div>
                  </div>
                  <div className="ops-queue-actions">
                    {isHeldBalance ? (
                      <>
                        <button
                          type="button"
                          className="ops-btn ops-btn-primary ct-approve-btn"
                          disabled={isBusy}
                          onClick={() => onApproveOrder?.(o)}
                          data-testid={`ops-dispatch-held-${o.id}`}
                        >
                          {isBusy ? "Working…" : "Approve & Dispatch"}
                        </button>
                        <button
                          type="button"
                          className="ops-btn ops-btn-sm"
                          disabled={isBusy}
                          onClick={() => onRetryAutoBuy?.(o)}
                          data-testid={`ops-retry-held-${o.id}`}
                        >
                          Retry Auto-Buy
                        </button>
                        <button
                          type="button"
                          className="ops-btn ops-btn-ghost-danger"
                          disabled={isBusy}
                          onClick={() => (onRejectOrder || onRefundOrder)?.(o)}
                          data-testid={`ops-refund-held-${o.id}`}
                        >
                          Refund / Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ops-btn ops-btn-primary"
                          disabled={isBusy}
                          onClick={() => onFulfillOrder?.(o)}
                          data-testid={`ops-deliver-order-${o.id}`}
                        >
                          {isBusy ? "Working…" : "Mark Delivered"}
                        </button>
                        <button
                          type="button"
                          className="ops-btn ops-btn-ghost-danger"
                          disabled={isBusy}
                          onClick={() => onRefundOrder?.(o)}
                          data-testid={`ops-refund-order-${o.id}`}
                        >
                          Refund
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. 100% API-Driven Live Inventory & Store Health (Read-Only Stock Alerts) */}
      <section className="ops-two-col" aria-label="API inventory and sales health">
        {/* Read-Only Low Stock / Out of Stock Alert List */}
        <div className="ops-card" data-testid="ops-low-stock">
          <div className="ops-card-head compact">
            <div className="ops-card-title-group">
              <div className="ops-title-inline">
                <h2>Low Stock / Out of Stock</h2>
                <span className={`ops-count-pill ${lowStockApiProducts.length > 0 ? "hot" : ""}`}>
                  {lowStockApiProducts.length}
                </span>
              </div>
              <p>Read-only live supplier alerts (stock ≤ 3 or 0).</p>
            </div>
            <div className="ops-sync-bar">
              <span className="ops-sync-ts" data-testid="ops-last-synced">
                Last synced: {lastSyncedLabel}
              </span>
              <button
                type="button"
                className="ops-btn ops-btn-sm"
                disabled={syncingStock}
                onClick={() => onSyncStock?.(false)}
                data-testid="ops-sync-stock-btn"
              >
                <RefreshCw size={12} className={syncingStock ? "spin" : ""} aria-hidden="true" />
                <span>{syncingStock ? "Syncing…" : "Sync API Stock"}</span>
              </button>
            </div>
          </div>

          {syncWarnings.length > 0 && (() => {
            const be503 = [];
            const others = [];
            for (const w of syncWarnings) {
              const sup = String(w?.supplier || w?.label || "").toLowerCase();
              const msg = String(w?.message || "");
              if (sup.includes("bulk") && /503|temporarily unavailable/i.test(msg)) {
                be503.push(msg);
              } else {
                others.push(`${w.label || w.supplier}: ${msg}`);
              }
            }
            const parts = [];
            if (be503.length === 1 && /temporarily unavailable/i.test(be503[0])) {
              parts.push(be503[0]);
            } else if (be503.length > 0) {
              parts.push(
                `Bulk Epin API temporarily unavailable (HTTP 503) — showing last known stock for ${be503.length} product${
                  be503.length === 1 ? "" : "s"
                }`
              );
            }
            parts.push(...others);
            const bannerText = parts.join(" · ");
            const needsSuffix = !/last known stock/i.test(bannerText);
            return (
              <div className="ops-sync-warn" role="status" data-testid="ops-sync-warning">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  {bannerText}
                  {needsSuffix ? " Showing last known stock." : ""}
                </span>
              </div>
            );
          })()}

          {lowStockApiProducts.length === 0 ? (
            <div className="ops-empty" data-testid="ops-low-stock-empty">
              <Check size={16} aria-hidden="true" />
              <span>All API-linked products stocked above 3 units.</span>
            </div>
          ) : (
            <div className="ops-stock-list">
              {lowStockApiProducts.map((p) => {
                const stk = getProductStock(p);
                const isApi = isApiSupplierProduct(p);
                const supplierName = getSupplierBadgeLabel(p);
                const supplierFailed =
                  (p.supplierKey && stockSync?.suppliers?.[p.supplierKey]?.status === "error") ||
                  false;
                return (
                  <div className="ops-stock-row" key={p.id} data-testid={`ops-stock-row-${p.id}`}>
                    <div className="ops-stock-info">
                      <strong>{p.name}</strong>
                      <div className="ops-stock-sub">
                        <span>{p.category || "Catalog"}</span>
                        {supplierName && <span className="ops-muted">· {supplierName}</span>}
                        {supplierFailed && (
                          <span className="ops-stale-warn" title="Supplier API failed on last sync">
                            <AlertTriangle size={11} aria-hidden="true" />
                            <span>Last known</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="ops-stock-readout">
                      {stk === 0 ? (
                        <span className="ops-stock-tag oos">0 left (Out of Stock)</span>
                      ) : (
                        <span className="ops-stock-tag low">
                          {stk.toLocaleString("en-US")} left
                        </span>
                      )}
                      {isApi && <span className="ops-api-tag">API</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Top Selling Today / This Week */}
        <div className="ops-card" data-testid="ops-top-selling">
          <div className="ops-card-head compact">
            <div className="ops-card-title-group">
              <h2>Top Selling</h2>
              <p>Ranked by delivered ETB revenue.</p>
            </div>
            <div className="ops-seg" role="group" aria-label="Top selling window">
              <button
                type="button"
                className={`ops-seg-btn ${salesWindow === "today" ? "on" : ""}`}
                onClick={() => setSalesWindow("today")}
              >
                Today
              </button>
              <button
                type="button"
                className={`ops-seg-btn ${salesWindow === "week" ? "on" : ""}`}
                onClick={() => setSalesWindow("week")}
              >
                This Week
              </button>
            </div>
          </div>

          {topSelling.length === 0 ? (
            <div className="ops-empty">
              <span>No delivered sales {salesWindow === "today" ? "today" : "in the last 7 days"}.</span>
            </div>
          ) : (
            <ol className="ops-rank-list">
              {topSelling.map((item, idx) => (
                <li className="ops-rank-row" key={item.key}>
                  <span className="ops-rank-num">#{idx + 1}</span>
                  <div className="ops-rank-main">
                    <strong>{item.name}</strong>
                    <span>
                      {item.units} {item.units === 1 ? "unit" : "units"} sold
                    </span>
                  </div>
                  <strong className="ops-rank-rev">{etb(item.revenueEtb)}</strong>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      {/* 4. Quick Admin Controls */}
      <section className="ops-card" aria-label="Quick Admin Controls" data-testid="ops-quick-controls">
        <div className="ops-card-head compact">
          <div className="ops-card-title-group">
            <h2>Quick Admin Controls</h2>
            <p>Pause checkouts immediately or inspect any buyer or order.</p>
          </div>
        </div>

        {/* Store Status Toggle */}
        <div className={`ops-status-bar ${maintenanceMode ? "paused" : "live"}`}>
          <div className="ops-status-copy">
            <div className="ops-status-title-row">
              <strong>Store Checkout Status</strong>
              <span
                className={`ops-status-badge ${maintenanceMode ? "paused" : "live"}`}
                data-testid="ops-store-status-badge"
              >
                {maintenanceMode ? "MAINTENANCE MODE" : "LIVE"}
              </span>
            </div>
            <p>
              {maintenanceMode
                ? "New checkouts are paused on the storefront. Existing wallet balances and orders remain accessible."
                : "Storefront is live and accepting checkouts normally."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={maintenanceMode}
            className={`ops-btn ${maintenanceMode ? "ops-btn-primary" : "ops-btn-ghost-danger"}`}
            disabled={savingMaintenance}
            onClick={onToggleMaintenance}
            data-testid="ops-toggle-maintenance-btn"
          >
            {savingMaintenance
              ? "Updating…"
              : maintenanceMode
              ? "Resume Live Store"
              : "Enable Maintenance Mode"}
          </button>
        </div>

        {/* Quick Search Bar */}
        <div className="ops-search-box">
          <div className="ops-search-input-wrap">
            <Search size={15} className="ops-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="ops-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Telegram User ID, @username, or Order ID…"
              data-testid="ops-quick-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                className="ops-search-clear"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {searchResults && (
            <div className="ops-search-results" data-testid="ops-quick-search-results">
              {searchResults.users.length === 0 && searchResults.orders.length === 0 ? (
                <div className="ops-search-empty">No matching users or orders found.</div>
              ) : (
                <>
                  {searchResults.users.length > 0 && (
                    <div className="ops-search-group">
                      <span className="ops-search-label">Users ({searchResults.users.length})</span>
                      {searchResults.users.map((u) => (
                        <div className="ops-search-row" key={u.telegramId}>
                          <div>
                            <strong>{`${u.firstName || ""} ${u.lastName || ""}`.trim() || "Buyer"}</strong>
                            {u.username ? <span className="ops-muted"> @{u.username}</span> : null}
                            <div className="ops-muted">
                              ID <code>{u.telegramId}</code> · {u.ordersCount ?? u.orderCount ?? 0} orders · Spent{" "}
                              {etb(u.totalSpent ?? 0)}
                            </div>
                          </div>
                          <div className="ops-search-right">
                            <strong className="ops-amount-sm">{etb(u.walletBalance)}</strong>
                            <button type="button" className="ops-btn ops-btn-sm" onClick={onJumpUsers}>
                              Buyers
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {searchResults.orders.length > 0 && (
                    <div className="ops-search-group">
                      <span className="ops-search-label">Orders ({searchResults.orders.length})</span>
                      {searchResults.orders.map((o) => (
                        <div className="ops-search-row" key={o.id}>
                          <div>
                            <strong>{o.productName}</strong>{" "}
                            <span className="ops-badge">{ORDER_STATUS_LABELS[o.status] || o.status}</span>
                            <div className="ops-muted">
                              <code>{o.id}</code> · {o.targetAccount || "Digital Code"} · ID <code>{o.telegramId}</code>
                            </div>
                          </div>
                          <div className="ops-search-right">
                            <strong className="ops-amount-sm">{etb(o.priceEtb)}</strong>
                            {isActionableOrder(o.status) ? (
                              <button
                                type="button"
                                className="ops-btn ops-btn-primary ops-btn-sm"
                                disabled={busyId === o.id}
                                onClick={() => onFulfillOrder?.(o)}
                              >
                                Mark Delivered
                              </button>
                            ) : (
                              <button type="button" className="ops-btn ops-btn-sm" onClick={onJumpOrders}>
                                Orders
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Danger Zone (Collapsed by Default at Bottom) */}
      <section className="ops-danger-accordion" aria-label="Danger Zone" data-testid="ops-danger-zone">
        <button
          type="button"
          className="ops-danger-toggle"
          aria-expanded={dangerOpen}
          onClick={() => setDangerOpen((prev) => !prev)}
          data-testid="ops-danger-zone-toggle"
        >
          <span className="ops-danger-toggle-left">
            <ShieldAlert size={15} aria-hidden="true" />
            <span>Danger Zone</span>
          </span>
          <span className="ops-danger-toggle-right">
            <span>{dangerOpen ? "Hide" : "Expand"}</span>
            {dangerOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </span>
        </button>

        {dangerOpen && (
          <div className="ops-danger-body" data-testid="ops-danger-zone-body">
            <div className="ops-danger-info">
              <strong>Reset Test Data for Launch</strong>
              <p>
                Resets all {users.length} user wallet balances to <b>0 ETB</b> (accounts and IDs kept
                intact), clears {orders.length} order(s), {deposits.length} deposit(s), and
                transaction history in Upstash Redis, and flushes the in-memory server cache. All{" "}
                {products.length} product(s), categories, pricing, and store settings stay untouched.
              </p>
            </div>
            <button
              type="button"
              className="ops-btn ops-btn-danger"
              onClick={onOpenLaunchReset}
              data-testid="ops-launch-reset-open-btn"
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Reset Test Data for Launch</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
