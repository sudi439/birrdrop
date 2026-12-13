import { useState } from "react";
import { X } from "lucide-react";
import { copyText, formatEtb } from "../utils/telegram.js";

const PAYMENT_ACCOUNTS = {
  Telebirr: {
    label: "Telebirr",
    accountName: "BirrDrop Digital ET",
    accountNumber: "0911 24 88 90"
  },
  CBE: {
    label: "Commercial Bank of Ethiopia",
    accountName: "BirrDrop Digital Trading",
    accountNumber: "1000482910457"
  }
};

export default function WalletModal({
  deposits,
  submitting,
  onClose,
  onSubmitDeposit
}) {
  const [method, setMethod] = useState("Telebirr");
  const [amount, setAmount] = useState("2000");
  const [referenceId, setReferenceId] = useState("");
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [error, setError] = useState("");

  const account = PAYMENT_ACCOUNTS[method];

  const handleCopyAccount = async () => {
    const clean = account.accountNumber.replace(/\s+/g, "");
    const ok = await copyText(clean);
    if (ok) {
      setCopiedAccount(true);
      setTimeout(() => setCopiedAccount(false), 1800);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      setError("Enter a valid deposit amount in ETB.");
      return;
    }
    if (!referenceId.trim()) {
      setError("Enter your Telebirr or CBE Transaction Reference.");
      return;
    }

    try {
      await onSubmitDeposit({
        amount: num,
        method,
        referenceId: referenceId.trim()
      });
      setReferenceId("");
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-label="Deposit ETB">
      <div className="sheet">
        <div className="sheet-head">
          <div className="sheet-title">
            <h2>Add money</h2>
            <p>Send the amount, then paste the transaction reference so we can credit your wallet.</p>
          </div>
          <button type="button" className="close" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="segmented" role="tablist" aria-label="Payment method">
          {["Telebirr", "CBE"].map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={method === m}
              className={method === m ? "on" : ""}
              onClick={() => setMethod(m)}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="account">
          <div className="account-info">
            <span className="account-label">{account.label}</span>
            <span className="account-number">{account.accountNumber}</span>
            <span className="account-name">{account.accountName}</span>
          </div>
          <button type="button" className="btn-small" onClick={handleCopyAccount}>
            {copiedAccount ? "Copied" : "Copy"}
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label className="label" htmlFor="deposit-amount">
              Amount (ETB)
            </label>
            <input
              id="deposit-amount"
              type="number"
              min="10"
              step="1"
              inputMode="numeric"
              className="input"
              placeholder="e.g. 2000"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setError("");
              }}
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="deposit-ref">
              Transaction reference
            </label>
            <input
              id="deposit-ref"
              type="text"
              className="input"
              placeholder={method === "Telebirr" ? "e.g. TB-982341" : "e.g. FT25108X92"}
              value={referenceId}
              onChange={(e) => {
                setReferenceId(e.target.value);
                setError("");
              }}
            />
          </div>

          {error && <p className="note warn">{error}</p>}

          <button type="submit" className="btn-main" disabled={submitting}>
            {submitting ? "Sending…" : "Submit deposit"}
          </button>
        </form>

        {deposits.length > 0 && (
          <div className="history">
            <div className="label">Recent deposits</div>
            <ul>
              {deposits.map((dep) => (
                <li key={dep.id}>
                  <div>
                    <div className="history-main">
                      {formatEtb(dep.amount)} <span>via {dep.method}</span>
                    </div>
                    <div className="history-sub">Ref {dep.referenceId}</div>
                  </div>
                  {dep.status === "approved" ? (
                    <span className="tag good">Credited</span>
                  ) : dep.status === "rejected" ? (
                    <span className="tag bad">Rejected</span>
                  ) : (
                    <span className="tag wait">Checking</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
