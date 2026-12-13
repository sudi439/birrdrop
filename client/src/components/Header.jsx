import { formatEtb } from "../utils/telegram.js";

export default function Header({ user, walletBalance, onOpenWallet }) {
  const name = user?.first_name || "friend";
  const initial = name.slice(0, 1).toUpperCase();

  return (
    <header className="topbar">
      <div className="topbar-row">
        <div className="wordmark">
          Birr<span>Drop</span>
        </div>

        <div className="user-chip">
          <span className="user-avatar" aria-hidden="true">
            {initial}
          </span>
          <span className="user-text">
            <strong>
              <span lang="am">ሰላም</span>, {name}
            </strong>
            {user?.username ? <em>@{user.username}</em> : null}
          </span>
        </div>
      </div>

      <button
        type="button"
        className="wallet-bar"
        onClick={onOpenWallet}
        data-testid="wallet-balance"
        aria-label="Open wallet and add funds"
      >
        <span className="wallet-meta">
          <span className="balance-label">ETB Wallet</span>
          <span className="balance-amount">{formatEtb(walletBalance)}</span>
        </span>
        <span className="wallet-cta">
          <span aria-hidden="true">+</span> Top up
        </span>
      </button>
    </header>
  );
}
