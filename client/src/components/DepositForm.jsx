import { useState } from "react";
import { copyText } from "../utils/telegram.js";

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

const QUICK_AMOUNTS = [500, 1000, 2000, 5000];

// Telebirr / CBE deposit form. Used by the Wallet tab; the header "+ Top up"
// button simply switches to that tab, so there is one deposit flow only.
export default function DepositForm({ submitting, onSubmitDeposit }) {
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
    <>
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
          <span className="account-label">1. Send money to {account.label}</span>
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
            2. Amount sent (ETB)
          </label>
          <div className="chips" role="group" aria-label="Quick amounts">
            {QUICK_AMOUNTS.map((a) => (
              <button
                key={a}
                type="button"
                className={`chip ${Number(amount) === a ? "on" : ""}`}
                onClick={() => {
                  setAmount(String(a));
                  setError("");
                }}
              >
                {a.toLocaleString("en-US")}
              </button>
            ))}
          </div>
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
            3. Transaction reference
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
    </>
  );
}
