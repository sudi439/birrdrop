import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { lookupAccount } from "../utils/api.js";
import { isCardOutOfStock } from "../utils/cardFormat.js";
import { formatEtb } from "../utils/telegram.js";
import Art from "./Art.jsx";

function isReadyForAutoLookup(product, value) {
  const v = value.trim();
  if (!v) return false;
  if (product.inputType === "email") {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  }
  const isGameUid =
    product.category === "Game Currencies" || /uid|player\s*id/i.test(product.inputLabel || "");
  if (isGameUid) {
    return /^\d{6,15}$/.test(v);
  }
  return v.length >= 3;
}

export default function PackageModal({
  product,
  initialPackageId,
  walletBalance,
  submitting,
  onClose,
  onBuy,
  onOpenWallet
}) {
  const activePackages = (product.packages || []).filter((p) => p && p.active !== false);
  const [selectedPkgId, setSelectedPkgId] = useState(() => {
    const preferred = activePackages.find(
      (p) => p.id === initialPackageId && !isCardOutOfStock(product, p)
    );
    if (preferred) return preferred.id;
    const firstAvail = activePackages.find((p) => !isCardOutOfStock(product, p));
    return (firstAvail || activePackages[0])?.id || "";
  });
  const [targetAccount, setTargetAccount] = useState("");
  const [localError, setLocalError] = useState("");

  const [verifying, setVerifying] = useState(false);
  const [verifiedAccount, setVerifiedAccount] = useState(null);
  const [verifyError, setVerifyError] = useState("");
  const lookupSeqRef = useRef(0);

  const selectedPkg =
    activePackages.find((pkg) => pkg.id === selectedPkgId) || activePackages[0] || null;
  const allOutOfStock =
    activePackages.length === 0 || activePackages.every((pkg) => isCardOutOfStock(product, pkg));
  const outOfStock = !selectedPkg || isCardOutOfStock(product, selectedPkg);
  const stock = outOfStock
    ? 0
    : Math.max(
        0,
        Math.floor(
          Number(
            selectedPkg?.stock !== undefined && selectedPkg?.stock !== null
              ? selectedPkg.stock
              : product.availableStock ?? product.stock ?? 0
          ) || 0
        )
      );
  const needsId = Boolean(product.requiresId ?? product.inputType !== "none");
  const insufficient = selectedPkg ? walletBalance < selectedPkg.priceEtb : false;
  const isVerified =
    !needsId ||
    Boolean(verifiedAccount && verifiedAccount.accountId === targetAccount.trim());

  const runLookup = useCallback(
    async (value) => {
      const clean = value.trim();
      if (!clean) {
        setVerifiedAccount(null);
        setVerifyError(`Please enter your ${product.inputLabel || "Account ID"}.`);
        return null;
      }

      const seq = ++lookupSeqRef.current;
      setVerifying(true);
      setVerifyError("");
      setVerifiedAccount(null);

      try {
        const res = await lookupAccount(product.id, clean);
        if (seq !== lookupSeqRef.current) return null;
        setVerifiedAccount(res.account);
        return res.account;
      } catch (err) {
        if (seq !== lookupSeqRef.current) return null;
        setVerifiedAccount(null);
        setVerifyError(err.message);
        return null;
      } finally {
        if (seq === lookupSeqRef.current) setVerifying(false);
      }
    },
    [product.id, product.inputLabel]
  );

  // Explicit lookup only: never auto-verify while typing or pasting.

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLocalError("");

    if (!selectedPkg || outOfStock) return;
    if (needsId && !targetAccount.trim()) {
      setLocalError(`Please enter your ${product.inputLabel || "Account ID"}.`);
      return;
    }
    if (needsId && !isVerified) {
      const verified = await runLookup(targetAccount);
      if (!verified) return;
    }
    if (insufficient) {
      setLocalError("Wallet balance is too low for this package. Please deposit ETB first.");
      return;
    }

    try {
      await onBuy({
        productId: product.id,
        packageId: selectedPkg.id,
        targetAccount: targetAccount.trim(),
        verifiedNickname: verifiedAccount?.nickname || ""
      });
    } catch (err) {
      setLocalError(err.message);
    }
  };

  const buttonLabel = outOfStock
    ? "Out of Stock"
    : submitting
    ? "Processing…"
    : needsId && verifying
    ? "Verifying account…"
    : needsId && !isVerified
    ? `Verify ${product.inputLabel || "Account ID"} to buy`
    : `Buy now · ${formatEtb(selectedPkg?.priceEtb || 0)}`;

  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-label={product.name}>
      <div className="sheet">
        <div className="sheet-head">
          <Art product={product} className="sheet-art" />
          <div className="sheet-title">
            <h2>{product.name}</h2>
            <p>{product.description}</p>
          </div>
          <button type="button" className="close" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {allOutOfStock ? (
            <p className="note warn">
              <strong>Out of Stock.</strong> This item is currently unavailable—check back soon.
            </p>
          ) : outOfStock ? (
            <p className="note warn">
              <strong>Out of Stock.</strong> This package is currently unavailable—choose another option below.
            </p>
          ) : null}

          <div className="label">Choose an amount</div>
          <div className="packages" role="radiogroup" aria-label="Packages">
            {activePackages.map((pkg) => {
              const pkgOos = isCardOutOfStock(product, pkg);
              const on = !pkgOos && pkg.id === selectedPkg?.id;
              return (
                <button
                  key={pkg.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={pkgOos}
                  className={`package ${on ? "on" : ""} ${pkgOos ? "is-oos" : ""}`}
                  onClick={() => {
                    if (pkgOos) return;
                    setSelectedPkgId(pkg.id);
                    setLocalError("");
                  }}
                >
                  <span className="radio" aria-hidden="true" />
                  <span className="package-main">
                    <span className="package-name">{pkg.label}</span>
                    {pkgOos ? (
                      <span className="pdp-pkg-badge oos">Out of Stock</span>
                    ) : (
                      pkg.tag && <span className="package-tag">{pkg.tag}</span>
                    )}
                  </span>
                  <span className="package-price">{formatEtb(pkg.priceEtb)}</span>
                </button>
              );
            })}
          </div>

          {!needsId ? (
            <p className="note ok">
              <strong>5–15 mins delivery.</strong> Delivered to your Orders tab after quick admin approval.
            </p>
          ) : (
            <div className="field">
              <label className="label" htmlFor="target-account-input">
                {product.inputLabel || "Player / Account ID"}
              </label>
              <div className="id-row">
                <input
                  id="target-account-input"
                  type={product.inputType === "email" ? "email" : "text"}
                  className="input"
                  disabled={outOfStock}
                  placeholder={product.inputPlaceholder || "Enter your ID"}
                  value={targetAccount}
                  onChange={(e) => {
                    setTargetAccount(e.target.value);
                    setVerifiedAccount(null);
                    setVerifyError("");
                    setLocalError("");
                  }}
                />
                <button
                  type="button"
                  className="btn-small"
                  disabled={outOfStock || verifying || !targetAccount.trim()}
                  onClick={() => runLookup(targetAccount)}
                >
                  {verifying ? "Checking…" : "Verify"}
                </button>
              </div>

              {verifying && (
                <div className="verify-status loading" role="status">
                  <Loader2 size={14} className="spin" />
                  <span>Looking up account nickname…</span>
                </div>
              )}

              {!verifying && verifiedAccount && (
                <div className="verify-box" role="status" data-testid="verified-account">
                  <span className="verify-check" aria-hidden="true">
                    <Check size={13} />
                  </span>
                  <div className="verify-info">
                    <span className="verify-kicker">Account verified</span>
                    <strong className="verify-nick">{verifiedAccount.nickname}</strong>
                    <span className="verify-sub">
                      {verifiedAccount.provider}
                      {verifiedAccount.region ? ` · ${verifiedAccount.region}` : ""}
                    </span>
                  </div>
                </div>
              )}

              {!verifying && verifyError && <p className="note warn verify-err">{verifyError}</p>}
            </div>
          )}

          <dl className="totals">
            <div>
              <dt>Availability</dt>
              <dd className={outOfStock ? "text-bad" : ""}>
                {outOfStock ? "Out of Stock" : `${stock} in stock`}
              </dd>
            </div>
            <div>
              <dt>Wallet balance</dt>
              <dd>{formatEtb(walletBalance)}</dd>
            </div>
            <div className="grand">
              <dt>You pay</dt>
              <dd>{formatEtb(selectedPkg?.priceEtb || 0)}</dd>
            </div>
          </dl>

          {!outOfStock && insufficient && (
            <div className="note warn split">
              <span>Need {formatEtb(selectedPkg.priceEtb - walletBalance)} more</span>
              <button type="button" className="btn-small" onClick={onOpenWallet}>
                Top up
              </button>
            </div>
          )}

          {localError && <p className="note warn">{localError}</p>}

          <button
            type="submit"
            className="btn-main"
            disabled={submitting || outOfStock || insufficient || (needsId && (!isVerified || verifying))}
          >
            {buttonLabel}
          </button>
        </form>
      </div>
    </div>
  );
}
