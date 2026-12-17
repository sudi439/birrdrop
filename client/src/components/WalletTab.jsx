import { useMemo } from "react";
import DepositForm from "./DepositForm.jsx";
import { formatEtb } from "../utils/telegram.js";

const DEPOSIT_TAG = {
  pending: { text: "Checking", cls: "wait" },
  approved: { text: "Approved", cls: "good" },
  rejected: { text: "Rejected", cls: "bad" }
};

// One chronological list: deposits (money in), purchases (money out) and refunds.
function buildTransactions(deposits, orders) {
  const rows = [];

  for (const d of deposits) {
    rows.push({
      id: d.id,
      at: d.createdAt,
      title: `Deposit via ${d.method}`,
      sub: `Ref ${d.referenceId}`,
      amount: d.amount,
      direction: "in",
      settled: d.status === "approved",
      tag: DEPOSIT_TAG[d.status] || DEPOSIT_TAG.pending
    });
  }

  for (const o of orders) {
    rows.push({
      id: o.id,
      at: o.createdAt,
      title: o.productName,
      sub: o.packageLabel,
      amount: o.priceEtb,
      direction: "out",
      settled: true,
      tag: null
    });
    if (o.status === "Refunded" && o.refundedAt) {
      rows.push({
        id: `${o.id}-refund`,
        at: o.refundedAt,
        title: `Refund · ${o.productName}`,
        sub: o.packageLabel,
        amount: o.priceEtb,
        direction: "in",
        settled: true,
        tag: null
      });
    }
  }

  return rows.sort((a, b) => new Date(b.at) - new Date(a.at));
}

const fmtWhen = (iso) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function WalletTab({ walletBalance, deposits, orders, submitting, onSubmitDeposit }) {
  const rows = useMemo(() => buildTransactions(deposits, orders), [deposits, orders]);
  const pendingCount = deposits.filter((d) => d.status === "pending").length;

  return (
    <>
      <div className="page-head">
        <h1>Wallet</h1>
        <p>Top up in birr, then spend it on anything in the store.</p>
      </div>

      <section className="wallet-card" aria-label="Wallet balance">
        <span className="wallet-card-label">ETB wallet balance</span>
        <strong className="wallet-card-amount" data-testid="wallet-tab-balance">
          {formatEtb(walletBalance)}
        </strong>
        <span className="wallet-card-note">
          {pendingCount > 0
            ? `${pendingCount} deposit${pendingCount === 1 ? "" : "s"} being checked`
            : "Ready to spend"}
        </span>
      </section>

      <section className="panel" id="wallet-topup-section" aria-label="Add money">
        <h2 className="panel-title">Add money</h2>
        <DepositForm submitting={submitting} onSubmitDeposit={onSubmitDeposit} />
      </section>

      <div className="section-head">
        <h2>Transactions</h2>
        <span>{rows.length}</span>
      </div>

      {rows.length === 0 ? (
        <div className="empty tight">
          <strong>No activity yet</strong>
          Your deposits and purchases will show up here.
        </div>
      ) : (
        <ul className="tx-list" aria-label="Transaction history">
          {rows.map((row) => (
            <li key={row.id} className="tx">
              <div className="tx-main">
                <span className="tx-title">{row.title}</span>
                <span className="tx-sub">
                  {row.sub} · {fmtWhen(row.at)}
                </span>
              </div>
              <div className="tx-side">
                <span className={`tx-amt ${row.direction} ${row.settled ? "" : "dim"}`}>
                  {row.direction === "in" ? "+" : "−"}
                  {Number(row.amount).toLocaleString("en-US")} ETB
                </span>
                {row.tag && <span className={`tag ${row.tag.cls}`}>{row.tag.text}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
