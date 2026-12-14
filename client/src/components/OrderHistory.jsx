import { useMemo, useState } from "react";
import { Check, Clock, Copy, RefreshCw, Search, X } from "lucide-react";
import { formatEtb, copyText } from "../utils/telegram.js";

const isOpenStatus = (status) => status === "Pending Fulfillment" || status === "Processing";

const STATUS_META = {
  "Pending Fulfillment": { label: "Queued", tone: "wait" },
  Processing: { label: "Processing", tone: "info" },
  Delivered: { label: "Delivered", tone: "good" },
  Refunded: { label: "Refunded", tone: "bad" }
};

function shortTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getTrackingSteps(order) {
  const status = order.status;
  if (status === "Refunded") {
    return [
      { key: "placed", label: "Placed", state: "done", time: shortTime(order.createdAt) },
      { key: "processing", label: "Reviewed", state: "done", time: shortTime(order.processingAt) },
      { key: "refunded", label: "Refunded", state: "bad", time: shortTime(order.refundedAt) }
    ];
  }
  if (status === "Delivered") {
    return [
      { key: "placed", label: "Placed", state: "done", time: shortTime(order.createdAt) },
      { key: "processing", label: "Processed", state: "done", time: shortTime(order.processingAt) },
      {
        key: "delivered",
        label: "Delivered",
        state: "done",
        time: shortTime(order.fulfilledAt || order.createdAt)
      }
    ];
  }
  if (status === "Processing") {
    return [
      { key: "placed", label: "Placed", state: "done", time: shortTime(order.createdAt) },
      { key: "processing", label: "Processing", state: "active", time: shortTime(order.processingAt) },
      { key: "delivered", label: "Delivered", state: "pending", time: "" }
    ];
  }
  return [
    { key: "placed", label: "Placed", state: "done", time: shortTime(order.createdAt) },
    { key: "processing", label: "In Queue", state: "active", time: "" },
    { key: "delivered", label: "Delivered", state: "pending", time: "" }
  ];
}

function getTrackingCaption(order) {
  if (order.status === "Pending Fulfillment") {
    return "Order received — waiting in queue for admin fulfillment.";
  }
  if (order.status === "Processing") {
    return "Admin is actively processing your top-up or activation now.";
  }
  if (order.status === "Delivered") {
    return order.voucherCode
      ? "Instant code delivered — copy your redeem code below."
      : "Delivered to your account.";
  }
  if (order.status === "Refunded") {
    return `Order cancelled — ${formatEtb(order.priceEtb)} was returned to your BirrDrop wallet.`;
  }
  return "";
}

export default function OrderHistory({ orders, onRefresh, refreshing = false, lastSyncedAt = null }) {
  const [copiedKey, setCopiedKey] = useState(null);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");

  const copyValue = async (key, text) => {
    if (!text) return;
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    }
  };

  const counts = useMemo(
    () => ({
      all: orders.length,
      active: orders.filter((o) => isOpenStatus(o.status)).length,
      delivered: orders.filter((o) => o.status === "Delivered").length,
      refunded: orders.filter((o) => o.status === "Refunded").length
    }),
    [orders]
  );

  const visibleOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      if (filter === "active" && !isOpenStatus(o.status)) return false;
      if (filter === "delivered" && o.status !== "Delivered") return false;
      if (filter === "refunded" && o.status !== "Refunded") return false;
      if (!q) return true;
      return (
        o.id.toLowerCase().includes(q) ||
        o.productName.toLowerCase().includes(q) ||
        o.packageLabel.toLowerCase().includes(q) ||
        String(o.targetAccount || "").toLowerCase().includes(q)
      );
    });
  }, [orders, filter, query]);

  return (
    <div className="orders-wrap">
      <div className="track-bar">
        <div className="track-bar-info">
          <span className={`track-pulse ${counts.active > 0 ? "live" : ""}`} aria-hidden="true" />
          <div>
            <strong>
              {counts.active > 0
                ? `${counts.active} order${counts.active === 1 ? "" : "s"} in progress · Live updates`
                : "All orders up to date"}
            </strong>
            <small>
              {lastSyncedAt
                ? `Updated ${shortTime(lastSyncedAt.toISOString())}`
                : "Syncing live status…"}
            </small>
          </div>
        </div>
        {onRefresh && (
          <button
            type="button"
            className="btn-small track-refresh"
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw size={13} className={refreshing ? "spin" : ""} />
            <span>{refreshing ? "Checking" : "Refresh"}</span>
          </button>
        )}
      </div>

      {orders.length > 0 && (
        <>
          <div className="order-filters" role="tablist" aria-label="Filter orders">
            {[
              ["all", "All", counts.all],
              ["active", "In progress", counts.active],
              ["delivered", "Delivered", counts.delivered],
              ...(counts.refunded > 0 ? [["refunded", "Refunded", counts.refunded]] : [])
            ].map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`chip ${filter === key ? "on" : ""}`}
                onClick={() => setFilter(key)}
              >
                {label} ({count})
              </button>
            ))}
          </div>

          <div className="order-search">
            <Search size={15} className="order-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input order-search-input"
              placeholder="Track by Order ID (ORD-...) or product..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </>
      )}

      {!orders.length ? (
        <div className="empty">
          <strong>No orders yet</strong>
          Pick a top-up, gift card or subscription from the Store tab.
        </div>
      ) : visibleOrders.length === 0 ? (
        <div className="empty tight">
          <strong>No matching orders</strong>
          Try clearing your search or switching the status filter.
        </div>
      ) : (
        <ul className="orders" aria-label="Order history">
          {visibleOrders.map((order) => {
            const meta = STATUS_META[order.status] || { label: order.status, tone: "wait" };
            const steps = getTrackingSteps(order);
            const caption = getTrackingCaption(order);
            const copiedVoucher = copiedKey === `v:${order.id}`;
            const copiedId = copiedKey === `id:${order.id}`;

            return (
              <li key={order.id} className={`order ${isOpenStatus(order.status) ? "order-live" : ""}`}>
                <div className="order-head">
                  <div>
                    <h3>{order.productName}</h3>
                    <p>{order.packageLabel}</p>
                  </div>
                  <span className={`tag ${meta.tone}`}>{meta.label}</span>
                </div>

                <div className="tracker" aria-label={`Tracking steps for ${order.id}`}>
                  <ol className="track-steps">
                    {steps.map((step) => (
                      <li key={step.key} className={`track-step ${step.state}`}>
                        <span className="track-dot" aria-hidden="true">
                          {step.state === "done" ? (
                            <Check size={11} />
                          ) : step.state === "bad" ? (
                            <X size={11} />
                          ) : (
                            <Clock size={11} />
                          )}
                        </span>
                        <span className="track-label">{step.label}</span>
                        <span className="track-time">{step.time || "—"}</span>
                      </li>
                    ))}
                  </ol>
                  {caption && <p className="track-caption">{caption}</p>}
                </div>

                {order.voucherCode && (
                  <div className="voucher">
                    <code>{order.voucherCode}</code>
                    <button
                      type="button"
                      className="btn-small"
                      onClick={() => copyValue(`v:${order.id}`, order.voucherCode)}
                    >
                      {copiedVoucher ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}

                {order.note && (
                  <p className="order-note">
                    <strong>Admin update:</strong> {order.note}
                  </p>
                )}

                <dl className="order-rows">
                  <div>
                    <dt>For</dt>
                    <dd>
                      {order.targetAccount}
                      {order.verifiedNickname ? ` (${order.verifiedNickname})` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>Method</dt>
                    <dd>{order.deliveryType || "Digital Delivery"}</dd>
                  </div>
                  <div>
                    <dt>Paid</dt>
                    <dd>{formatEtb(order.priceEtb)}</dd>
                  </div>
                </dl>

                <div className="order-foot">
                  <button
                    type="button"
                    className="order-id-btn"
                    onClick={() => copyValue(`id:${order.id}`, order.id)}
                    title="Copy Order ID"
                  >
                    <span>{copiedId ? "Copied ID" : order.id}</span>
                    <Copy size={11} />
                  </button>
                  <span>{new Date(order.createdAt).toLocaleString()}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
