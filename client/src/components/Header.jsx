import { useEffect, useRef } from "react";
import { ArrowLeft, Moon, Plus, Search, Sun, Wallet, X } from "lucide-react";
import { formatEtb } from "../utils/telegram.js";
import BrandWordmark from "./BrandWordmark.jsx";

// A/B layout toggle:
// true  -> Compact inline wallet pill inside the top navbar row
// false -> Original full-width "ETB WALLET" card row below the header
const USE_COMPACT_HEADER_WALLET = true;

export default function Header({
  walletBalance,
  onOpenWallet,
  onTopUp,
  showBack = false,
  onBack = null,
  searchOpen,
  onToggleSearch,
  searchQuery,
  onSearchChange,
  theme,
  onToggleTheme
}) {
  const headerRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof document === "undefined") return undefined;
    const syncHeight = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) {
        document.documentElement.style.setProperty("--header-h", `${h}px`);
      }
    };
    syncHeight();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(syncHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", syncHeight);
    return () => window.removeEventListener("resize", syncHeight);
  }, [searchOpen]);

  useEffect(() => {
    if (searchOpen) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [searchOpen]);

  const isDark = theme === "dark";
  const hasSearch = Boolean(searchQuery?.trim());

  const handleWalletKeyDown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpenWallet?.();
    }
  };

  const handleTopUpClick = (e) => {
    e.stopPropagation();
    if (onTopUp) onTopUp();
    else onOpenWallet?.();
  };

  return (
    <header
      ref={headerRef}
      className={`topbar ${USE_COMPACT_HEADER_WALLET ? "topbar--compact" : ""}`}
    >
      <div className="topbar-row">
        <div className="topbar-left">
          {showBack && (
            <button
              type="button"
              className="hdr-back-btn"
              onClick={onBack}
              aria-label="Go back"
              data-testid="header-back-btn"
            >
              <ArrowLeft size={18} strokeWidth={2.3} aria-hidden="true" />
            </button>
          )}
          <BrandWordmark />
        </div>

        <div className="topbar-actions">
          {USE_COMPACT_HEADER_WALLET && (
            <div
              role="button"
              tabIndex={0}
              className="wallet-pill"
              onClick={onOpenWallet}
              onKeyDown={handleWalletKeyDown}
              data-testid="wallet-balance"
              aria-label={`Wallet balance ${formatEtb(walletBalance)}. Open wallet`}
            >
              <Wallet size={15} strokeWidth={2.1} className="wallet-pill-icon" aria-hidden="true" />
              <span className="wallet-pill-balance">{formatEtb(walletBalance)}</span>
              <button
                type="button"
                className="wallet-pill-plus"
                onClick={handleTopUpClick}
                aria-label="Top up ETB wallet"
                data-testid="wallet-pill-topup"
              >
                <Plus size={13} strokeWidth={3} aria-hidden="true" />
              </button>
            </div>
          )}

          <button
            type="button"
            className={`icon-btn ${searchOpen || hasSearch ? "on" : ""}`}
            onClick={onToggleSearch}
            aria-label={searchOpen ? "Close search" : "Search products"}
            aria-expanded={searchOpen}
            data-testid="header-search-toggle"
          >
            {searchOpen ? <X size={17} strokeWidth={2.25} /> : <Search size={17} strokeWidth={2.25} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            data-testid="header-theme-toggle"
          >
            {isDark ? <Sun size={17} strokeWidth={2.25} /> : <Moon size={17} strokeWidth={2.25} />}
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="header-search-wrap">
          <Search size={15} className="header-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            className="header-search-input"
            placeholder="Search PUBG UC, ChatGPT, Netflix..."
            aria-label="Search products"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onToggleSearch();
            }}
          />
          {hasSearch && (
            <button
              type="button"
              className="header-search-clear"
              onClick={() => {
                onSearchChange("");
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
            >
              <X size={14} strokeWidth={2.4} />
            </button>
          )}
        </div>
      )}

      {!USE_COMPACT_HEADER_WALLET && (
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
            <Plus size={14} strokeWidth={2.8} aria-hidden="true" />
            <span>Top up</span>
          </span>
        </button>
      )}
    </header>
  );
}
