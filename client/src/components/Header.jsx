import { useEffect, useRef } from "react";
import { ArrowLeft, CircleUser, Headset, LogIn, Moon, Plus, ReceiptText, Search, Store, Sun, Wallet, X } from "lucide-react";
import { formatEtb, isTelegramMiniApp } from "../utils/telegram.js";
import BrandWordmark from "./BrandWordmark.jsx";
import { openSupportChat } from "./SupportFab.jsx";

const DESKTOP_TABS = [
  { key: "store", label: "Store", Icon: Store },
  { key: "wallet", label: "Wallet", Icon: Wallet },
  { key: "orders", label: "Orders", Icon: ReceiptText },
  { key: "account", label: "Account", Icon: CircleUser }
];

// A/B layout toggle:
// true  -> Compact inline wallet pill inside the top navbar row
// false -> Original full-width "ETB WALLET" card row below the header
const USE_COMPACT_HEADER_WALLET = true;

export default function Header({
  walletBalance,
  isSignedIn = true,
  onOpenSignIn = null,
  onOpenWallet,
  onTopUp,
  activeTab = "store",
  onChangeTab = null,
  hasActiveOrders = false,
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

        <div className="topbar-desktop-search" role="search">
          <Search size={16} strokeWidth={2.1} className="topbar-desktop-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="topbar-desktop-search-input"
            placeholder="Search games, gift cards, AI tools..."
            aria-label="Search games, gift cards, AI tools"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            data-testid="desktop-search-input"
          />
          {hasSearch && (
            <button
              type="button"
              className="topbar-desktop-search-clear"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
            >
              <X size={14} strokeWidth={2.4} />
            </button>
          )}
        </div>

        <div className="topbar-actions">
          {onChangeTab && (
            <nav className="topbar-desktop-nav" aria-label="Primary navigation">
              {DESKTOP_TABS.map(({ key, label, Icon }) => {
                const on = activeTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`topbar-nav-link ${on ? "on" : ""}`}
                    aria-current={on ? "page" : undefined}
                    onClick={() => onChangeTab(key)}
                  >
                    <Icon size={15} strokeWidth={on ? 2.25 : 1.9} aria-hidden="true" />
                    <span>{label}</span>
                    {key === "orders" && hasActiveOrders && (
                      <span className="topbar-nav-dot" aria-label="Orders in progress" />
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {USE_COMPACT_HEADER_WALLET && (isSignedIn || isTelegramMiniApp()) && (
            <div
              role="button"
              tabIndex={0}
              className={`wallet-pill ${!isSignedIn ? "wallet-pill--desktop-signed-out" : ""}`}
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

          {!isSignedIn && (
            <button
              type="button"
              className="topbar-desktop-signin"
              onClick={() =>
                onOpenSignIn
                  ? onOpenSignIn()
                  : onChangeTab
                  ? onChangeTab("account")
                  : onOpenWallet?.()
              }
              data-testid="desktop-signin-btn"
            >
              <LogIn size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Sign in</span>
            </button>
          )}

          <button
            type="button"
            className="topbar-desktop-support"
            onClick={() => openSupportChat()}
            aria-label="Contact BirrDrop support"
            data-testid="desktop-support-btn"
          >
            <Headset size={14} strokeWidth={2.1} aria-hidden="true" />
            <span>Support</span>
          </button>

          <button
            type="button"
            className={`icon-btn topbar-mobile-search-btn ${searchOpen || hasSearch ? "on" : ""}`}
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
            placeholder="Search PUBG, Netflix, PSN…"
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
