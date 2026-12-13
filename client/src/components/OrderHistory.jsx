import { useState } from "react";
import { copyText, formatEtb } from "../utils/telegram.js";

export default function OrderHistory({ orders }) {
  const [copiedOrderId, setCopiedOrderId] = useState(null);

  const handleCopyVoucher = async (order) => {
    if (!order.voucherCode) return;
    const ok = await copyText(order.voucherCode);
    if (ok) {
      setCopiedOrderId(order.id);
      setTimeout(() => setCopiedOrderId(null), 1800);
    }
  };

  if (!orders.length) {
    return (
      <div className="empty">
        <strong>No orders yet</strong>
        Pick a top-up, gift card or subscription from the Store tab.
      </div>
    );
  }

  return (
    <ul className="orders" aria-label="Order history">
      {orders.map((order) => {
        const tone =
          order.status === "Delivered" ? "good" : order.status === "Refunded" ? "bad" : "wait";
        const isCopied = copiedOrderId === order.id;

        return (
          <li key={order.id} className="order">
            <div className="order-head">
              <div>
                <h3>{order.productName}</h3>
                <p>{order.packageLabel}</p>
              </div>
              <span className={`tag ${tone}`}>{order.status}</span>
            </div>

            {order.voucherCode && (
              <div className="voucher">
                <code>{order.voucherCode}</code>
                <button type="button" className="btn-small" onClick={() => handleCopyVoucher(order)}>
                  {isCopied ? "Copied" : "Copy"}
                </button>
              </div>
            )}

            {order.note && <p className="order-note">{order.note}</p>}

            <dl className="order-rows">
              <div>
                <dt>For</dt>
                <dd>
                  {order.targetAccount}
                  {order.verifiedNickname ? ` (${order.verifiedNickname})` : ""}
                </dd>
              </div>
              <div>
                <dt>Paid</dt>
                <dd>{formatEtb(order.priceEtb)}</dd>
              </div>
            </dl>

            <div className="order-foot">
              <span>{order.id}</span>
              <span>{new Date(order.createdAt).toLocaleString()}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
