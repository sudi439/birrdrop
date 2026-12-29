import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  ExternalLink,
  Link2,
  Loader2,
  LogOut,
  Send,
  ShieldCheck
} from "lucide-react";
import { formatEtb, isTelegramMiniApp } from "../utils/telegram.js";
import { AuthButtons, GoogleSignInButton } from "./AuthButtons.jsx";

// Set VITE_SUPPORT_USERNAME in client/.env (or Vercel env vars) to your support handle.
const SUPPORT_USERNAME = String(import.meta.env.VITE_SUPPORT_USERNAME || "Sudywork").replace(/^@/, "");

function openSupport() {
  const url = `https://t.me/${SUPPORT_USERNAME}`;
  const tg = window.Telegram?.WebApp;
  // The Telegram SDK object exists in normal browsers too (and would navigate the
  // page away), so only use it when we are really inside Telegram.
  if (tg?.initData && typeof tg.openTelegramLink === "function") {
    tg.openTelegramLink(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function Avatar({ user, name }) {
  const [broken, setBroken] = useState(false);
  const initial = name.slice(0, 1).toUpperCase();
  const src = user?.avatar || user?.photo_url;
  if (src && !broken) {
    return <img className="me-avatar" src={src} alt="" onError={() => setBroken(true)} />;
  }
  return (
    <span className="me-avatar" aria-hidden="true">
      {initial}
    </span>
  );
}

function Accordion({ id, open, onToggle, Icon, title, sub, children }) {
  return (
    <div className={`me-item ${open ? "open" : ""}`}>
      <button
        type="button"
        className="me-row"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={onToggle}
      >
        <span className="me-row-icon">
          <Icon size={18} aria-hidden="true" />
        </span>
        <span className="me-row-text">
          <strong>{title}</strong>
          <small>{sub}</small>
        </span>
        <ChevronDown size={18} className="me-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div id={`${id}-panel`} className="me-panel">
          {children}
        </div>
      )}
    </div>
  );
}

export default function AccountTab({
  user,
  walletBalance,
  orders = [],
  isMockUser = false,
  isSignedIn = false,
  providers = {},
  authBusy = false,
  authError = "",
  linkToken = "",
  onGoogleCredential = null,
  onStartGoogleLink = null,
  onCompleteGoogleLink = null,
  onLogout = null
}) {
  const [open, setOpen] = useState(null);
  const [showBrowserGoogleLink, setShowBrowserGoogleLink] = useState(false);
  const [linkingProvider, setLinkingProvider] = useState(null);
  const inMiniApp = isTelegramMiniApp();
  const toggle = (key) => setOpen((cur) => (cur === key ? null : key));

  const name =
    user?.name ||
    [user?.first_name || user?.firstName, user?.last_name || user?.lastName]
      .filter(Boolean)
      .join(" ") ||
    "Buyer";

  const telegramLinked = Boolean(
    user?.telegramLinked || (user?.telegram_id && /^\d+$/.test(String(user.telegram_id))) || (inMiniApp && user?.id)
  );
  const googleLinked = Boolean(user?.googleLinked);

  const handleSubtitle = user?.username
    ? `@${user.username}`
    : user?.email
    ? user.email
    : "No username set";

  const metaLine = telegramLinked && googleLinked
    ? `Telegram ID ${user?.telegram_id || user?.id} · Google linked`
    : telegramLinked
    ? `Telegram ID ${user?.telegram_id || user?.id} · ${isMockUser ? "Local dev preview" : "Telegram verified"}`
    : googleLinked
    ? `Google account${user?.email ? ` · ${user.email}` : ""}`
    : "";

  return (
    <div className="me-page">
      <div className="page-head">
        <h1>Account</h1>
        <p className="me-sub--mobile">Your Telegram profile, quick help and support.</p>
        <p className="me-sub--desktop">Manage your profile, linked logins, and support.</p>
      </div>

      {authError && (
        <div className="me-alert-banner" role="alert" data-testid="account-auth-error">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{authError}</span>
        </div>
      )}

      {linkToken && !inMiniApp && (
        <section className="me-link-handoff-card" data-testid="google-link-handoff-card">
          <div className="me-link-handoff-head">
            <Link2 size={16} aria-hidden="true" />
            <strong>Link Google to your Telegram account</strong>
          </div>
          <p>
            Sign in with Google below to attach it to your existing BirrDrop Telegram wallet and orders.
          </p>
          <GoogleSignInButton
            clientId={providers?.googleClientId}
            label="Link Google account"
            onCredential={(cred) => onCompleteGoogleLink?.(cred, linkToken)}
            disabled={authBusy}
          />
        </section>
      )}

      <div className="me-grid">
        <div className="me-col-left">
          {!isSignedIn || !user ? (
            <section className="me-signin-card" aria-label="Sign in" data-testid="account-signin-card">
              <h2>Sign in to your account</h2>
              <p>Access your ETB wallet, live order tracking, and redeem codes across devices.</p>
              <AuthButtons
                providers={providers}
                nextPath="/?tab=account"
                onGoogleCredential={onGoogleCredential}
                busy={authBusy}
              />
            </section>
          ) : (
            <>
              <section className="me-card" aria-label="Profile" data-testid="account-profile-card">
                <Avatar user={user} name={name} />
                <div className="me-who">
                  <strong className="me-name">{name}</strong>
                  <span className="me-handle">{handleSubtitle}</span>
                  {metaLine && <span className="me-id">{metaLine}</span>}
                </div>
              </section>

              <section className="me-stats" aria-label="Quick stats">
                <div className="me-stat">
                  <span>Total orders</span>
                  <b data-testid="account-orders">{orders.length}</b>
                </div>
                <div className="me-stat">
                  <span>ETB balance</span>
                  <b data-testid="account-balance">{formatEtb(walletBalance)}</b>
                </div>
              </section>

              <section className="me-linked-card" aria-label="Linked accounts" data-testid="account-linked-card">
                <h3>Linked accounts</h3>

                <div className="me-linked-row">
                  <div className="me-linked-meta">
                    <strong>Telegram</strong>
                    <span>
                      {telegramLinked
                        ? user?.username
                          ? `Linked (@${user.username})`
                          : `Linked (ID ${user?.telegram_id || user?.id})`
                        : "Not linked"}
                    </span>
                  </div>
                  {telegramLinked ? (
                    <span className="me-linked-pill on">
                      <CheckCircle2 size={12} aria-hidden="true" />
                      <span>Linked</span>
                    </span>
                  ) : providers?.telegramOidcEnabled ? (
                    <a
                      href="/api/auth/telegram/start?intent=link&next=/?tab=account"
                      className={`me-link-action-btn ${linkingProvider === "telegram" ? "is-busy" : ""}`}
                      aria-busy={linkingProvider === "telegram" ? "true" : undefined}
                      onClick={(e) => {
                        if (linkingProvider) {
                          e.preventDefault();
                          return;
                        }
                        setLinkingProvider("telegram");
                      }}
                      data-testid="account-link-telegram-btn"
                    >
                      {linkingProvider === "telegram" ? (
                        <Loader2 size={12} className="spin" aria-hidden="true" />
                      ) : (
                        <Send size={12} aria-hidden="true" />
                      )}
                      <span>{linkingProvider === "telegram" ? "Linking…" : "Link Telegram"}</span>
                    </a>
                  ) : (
                    <span className="me-linked-pill">Unavailable</span>
                  )}
                </div>

                <div className="me-linked-row">
                  <div className="me-linked-meta">
                    <strong>Google</strong>
                    <span>
                      {googleLinked
                        ? user?.email || "Linked"
                        : inMiniApp
                        ? "Link in external browser"
                        : "Not linked"}
                    </span>
                  </div>
                  {googleLinked ? (
                    <span className="me-linked-pill on">
                      <CheckCircle2 size={12} aria-hidden="true" />
                      <span>Linked</span>
                    </span>
                  ) : inMiniApp ? (
                    <button
                      type="button"
                      className="me-link-action-btn"
                      disabled={authBusy || linkingProvider === "google"}
                      aria-busy={authBusy || linkingProvider === "google" ? "true" : undefined}
                      onClick={async () => {
                        if (authBusy || linkingProvider) return;
                        setLinkingProvider("google");
                        try {
                          await onStartGoogleLink?.();
                        } finally {
                          setLinkingProvider(null);
                        }
                      }}
                      data-testid="miniapp-link-google-btn"
                    >
                      {authBusy || linkingProvider === "google" ? (
                        <Loader2 size={12} className="spin" aria-hidden="true" />
                      ) : (
                        <ExternalLink size={12} aria-hidden="true" />
                      )}
                      <span>
                        {authBusy || linkingProvider === "google" ? "Linking…" : "Link Google account"}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="me-link-action-btn"
                      disabled={authBusy || linkingProvider === "google" || !providers?.googleEnabled}
                      aria-busy={authBusy || linkingProvider === "google" ? "true" : undefined}
                      onClick={() => setShowBrowserGoogleLink((v) => !v)}
                      data-testid="browser-link-google-btn"
                    >
                      {authBusy || linkingProvider === "google" ? (
                        <Loader2 size={12} className="spin" aria-hidden="true" />
                      ) : (
                        <Link2 size={12} aria-hidden="true" />
                      )}
                      <span>
                        {authBusy || linkingProvider === "google"
                          ? "Linking…"
                          : providers?.googleEnabled
                          ? "Link Google account"
                          : "Unavailable"}
                      </span>
                    </button>
                  )}
                </div>

                {showBrowserGoogleLink && !googleLinked && !inMiniApp && (
                  <div className="me-inline-google-link">
                    <GoogleSignInButton
                      clientId={providers?.googleClientId}
                      label="Link Google account"
                      onCredential={(cred) => {
                        setShowBrowserGoogleLink(false);
                        onCompleteGoogleLink?.(cred, "");
                      }}
                      disabled={authBusy}
                    />
                  </div>
                )}
              </section>

              {!inMiniApp && (
                <button
                  type="button"
                  className="me-signout-btn"
                  disabled={authBusy}
                  onClick={() => onLogout?.()}
                  data-testid="account-signout-btn"
                >
                  <LogOut size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              )}
            </>
          )}
        </div>

        <div className="me-col-right">
          <div className="section-head">
            <h2>Help &amp; support</h2>
          </div>

          <div className="me-list">
            <Accordion
              id="how"
              open={open === "how"}
              onToggle={() => toggle("how")}
              Icon={CircleHelp}
              title="How to buy / redeem codes"
              sub="Three quick steps"
            >
              <ol className="me-steps">
                <li>
                  <strong>Add money.</strong> Open the Wallet tab, send Telebirr to the account shown, then submit
                  your transaction reference. Your balance is credited once we confirm the payment.
                </li>
                <li>
                  <strong>Pick and pay.</strong> Choose an item in the Store. For game top-ups and subscriptions, enter your
                  Player ID or email and check the nickname shown matches your account before you pay.
                </li>
                <li>
                  <strong>Get it.</strong> Gift cards and passes show a code in the Orders tab right away, so tap Copy and
                  redeem it on the official Xbox, PlayStation or Steam redeem page. Top-ups and subscriptions stay
                  &ldquo;Pending&rdquo; until we complete them.
                </li>
              </ol>
            </Accordion>

            <div className="me-item">
              <button type="button" className="me-row" onClick={openSupport}>
                <span className="me-row-icon">
                  <Send size={18} aria-hidden="true" />
                </span>
                <span className="me-row-text">
                  <strong>Contact support on Telegram</strong>
                  <small>@{SUPPORT_USERNAME}</small>
                </span>
              </button>
            </div>

            <Accordion
              id="terms"
              open={open === "terms"}
              onToggle={() => toggle("terms")}
              Icon={ShieldCheck}
              title="Terms &amp; refund policy"
              sub="Please read before buying"
            >
              <ul className="me-terms">
                <li>Deposits are added to your wallet after we confirm the payment. Deposits we can&rsquo;t match to a payment are rejected and not credited.</li>
                <li>Check your Player ID or email before paying. Once a top-up or code is delivered it can&rsquo;t be reversed.</li>
                <li>Gift card and pass codes are delivered within 5–15 mins after quick admin approval and are final once shown. If a code doesn&rsquo;t work, contact support.</li>
                <li>If we can&rsquo;t complete a pending top-up or subscription, the full price is refunded to your wallet.</li>
                <li>Wallet balance is for purchases in BirrDrop only.</li>
              </ul>
              <div className="me-legal-links">
                <a href="/privacy" data-testid="account-privacy-link">
                  Privacy Policy
                </a>
                <span>·</span>
                <a href="/terms">Full Terms &amp; Refund Policy</a>
              </div>
            </Accordion>

            <div className="me-item">
              <a href="/privacy" className="me-row me-row-link" data-testid="account-privacy-row">
                <span className="me-row-icon">
                  <ShieldCheck size={18} aria-hidden="true" />
                </span>
                <span className="me-row-text">
                  <strong>Privacy Policy</strong>
                  <small>How we handle your account and order data</small>
                </span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
