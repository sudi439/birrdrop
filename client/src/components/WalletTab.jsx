import { LogIn } from "lucide-react";
import DepositForm from "./DepositForm.jsx";
import { AuthButtons } from "./AuthButtons.jsx";
import { WalletBalanceSkeleton } from "./Skeletons.jsx";
import { formatEtb } from "../utils/telegram.js";

const DEPOSIT_STATUS_META = {
  approved: { label: "Credited", cls: "credited" },
  pending: { label: "Under Review", cls: "pending" },
  pending_review: { label: "Under Review", cls: "pending" },
  rejected: { label: "Rejected", cls: "rejected" }
};

function shortRef(ref) {
  const s = String(ref || "").trim();
  if (!s) return "—";
  // Strip protocol/host if a full URL was stored
  const cleaned = s.replace(/^https?:\/\/[^/]+\//i, "");
  if (cleaned.length <= 14) return cleaned;
  return `${cleaned.slice(0, 6)}…${cleaned.slice(-5)}`;
}

function fmtShortDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric"
    });
  } catch {
    return "—";
  }
}

export default function WalletTab({
  walletBalance,
  deposits = [],
  submitting,
  loading = false,
  isSignedIn = true,
  providers = {},
  authBusy = false,
  onGoogleCredential = null,
  onSignIn = null,
  onSubmitDeposit
}) {
  const pendingCount = deposits.filter(
    (d) => d.status === "pending" || d.status === "pending_review"
  ).length;

  return (
    <div className="wlt-page" data-testid="wallet-page">
      {/* 1. Balance Card */}
      {loading && isSignedIn ? (
        <WalletBalanceSkeleton />
      ) : (
        <section className="wlt-card wlt-balance-card" aria-label="Wallet balance">
          <span className="wlt-balance-label">Available balance</span>
          <strong className="wlt-balance-amount" data-testid="wallet-tab-balance">
            {formatEtb(walletBalance)}
          </strong>
          {pendingCount > 0 && (
            <span className="wlt-balance-pending">
              {pendingCount} deposit{pendingCount === 1 ? "" : "s"} under review
            </span>
          )}
        </section>
      )}

      {/* 2–6. Deposit Form Card */}
      <section
        className={`wlt-card ${!isSignedIn ? "wlt-topup-desktop-gated" : ""}`}
        id="wallet-topup-section"
        aria-label="Add funds"
      >
        <div className="wlt-card-head">
          <h2>Top up wallet</h2>
          <span>2-step verification</span>
        </div>
        <DepositForm submitting={submitting} onSubmitDeposit={onSubmitDeposit} />
      </section>

      {/* Desktop-only How to deposit card (fills left column cleanly when signed in) */}
      {isSignedIn && (
        <section className="wlt-howto-desktop" aria-label="How to deposit">
          <h3>How to deposit</h3>
          <ol className="wlt-howto-steps">
            <li>
              <span className="wlt-howto-num">1</span>
              <span>
                Send your ETB amount via <strong>Telebirr</strong> using the receiver details above.
              </span>
            </li>
            <li>
              <span className="wlt-howto-num">2</span>
              <span>
                Paste your <strong>Transaction ID / receipt link</strong> or upload/paste a{" "}
                <strong>receipt screenshot</strong>.
              </span>
            </li>
            <li>
              <span className="wlt-howto-num">3</span>
              <span>Your wallet balance updates once the deposit is verified.</span>
            </li>
          </ol>
        </section>
      )}

      {/* Desktop-only signed-out gate (hides Telebirr receiver details & form until signed in) */}
      {!isSignedIn && (
        <section
          className="wlt-signin-gate-desktop"
          aria-label="Sign in to top up your wallet"
          data-testid="desktop-wallet-signin-gate"
        >
          <h2>Sign in to top up your wallet</h2>
          <p>Sign in to view Telebirr deposit details and track your deposits.</p>
          <AuthButtons
            providers={providers}
            nextPath="/?tab=wallet"
            onGoogleCredential={onGoogleCredential}
            busy={authBusy}
          />
        </section>
      )}

      {/* 7. Recent Deposits List */}
      <section className="wlt-section" aria-label="Recent deposits">
        <div className="wlt-section-head">
          <h2>Recent deposits</h2>
          <span>{deposits.length}</span>
        </div>

        {deposits.length === 0 ? (
          <div className="wlt-empty" data-testid="wallet-empty-deposits">
            <strong>No deposits yet</strong>
            <p>Your Telebirr top-ups will appear here.</p>
          </div>
        ) : (
          <ul className="wlt-deposit-list" data-testid="wallet-deposits-list">
            {deposits.map((dep) => {
              const meta = DEPOSIT_STATUS_META[dep.status] || DEPOSIT_STATUS_META.pending;
              const displayRef = dep.verifiedReference || dep.referenceId;
              return (
                <li key={dep.id} className="wlt-deposit-row">
                  <span className="wlt-dep-amt">
                    +{Number(dep.amount || 0).toLocaleString("en-US")} ETB
                  </span>
                  <span className="wlt-dep-method">{dep.method}</span>
                  <span className="wlt-dep-ref" title={displayRef}>
                    {shortRef(displayRef)}
                  </span>
                  <span className="wlt-dep-date">{fmtShortDate(dep.createdAt)}</span>
                  <span className={`wlt-dep-pill ${meta.cls}`}>{meta.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
