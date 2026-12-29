import { useState } from "react";
import { AlertCircle, Send, X } from "lucide-react";
import { isTelegramMiniApp } from "../utils/telegram.js";

function GoogleGIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      aria-hidden="true"
      className="auth-google-icon"
    >
      <path
        fill="#4285F4"
        d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"
      />
      <path
        fill="#FBBC05"
        d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"
      />
    </svg>
  );
}

export function buildGoogleStartHref({ returnTo = "/?tab=account", mode = "login", linkToken = "" } = {}) {
  const params = new URLSearchParams();
  if (mode === "link") params.set("mode", "link");
  if (returnTo) params.set("returnTo", returnTo);
  if (linkToken) params.set("link_token", linkToken);
  return `/api/auth/google/start?${params.toString()}`;
}

export function GoogleSignInButton({
  enabled = true,
  label = "Continue with Google",
  returnTo = "/?tab=account",
  mode = "login",
  linkToken = "",
  disabled = false
}) {
  const [redirecting, setRedirecting] = useState(false);

  // Never launch Google OAuth inside Telegram's embedded WebView (403 disallowed_useragent)
  if (isTelegramMiniApp()) return null;

  const isDisabled = disabled || redirecting || enabled === false;
  const href = buildGoogleStartHref({ returnTo, mode, linkToken });

  const handleClick = () => {
    if (isDisabled) return;
    setRedirecting(true);
    window.location.assign(href);
  };

  return (
    <button
      type="button"
      className="auth-provider-btn auth-google-btn"
      onClick={handleClick}
      disabled={isDisabled}
      aria-busy={redirecting || undefined}
      title={enabled === false ? "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable Google Sign-In" : undefined}
      data-testid={enabled === false ? "auth-google-disabled" : "auth-google-btn"}
    >
      <GoogleGIcon />
      <span>{redirecting ? "Redirecting to Google…" : label}</span>
    </button>
  );
}

export function AuthButtons({
  providers = { googleEnabled: true, telegramOidcEnabled: true },
  nextPath = "/?tab=account",
  busy = false,
  error = "",
  showLinkNote = false
}) {
  // Never show browser auth buttons inside Telegram Mini App WebView
  if (isTelegramMiniApp()) return null;

  const telegramHref = `/api/auth/telegram/start?next=${encodeURIComponent(nextPath)}`;

  return (
    <div className="auth-btns-stack" data-testid="auth-buttons-stack">
      <GoogleSignInButton
        enabled={providers?.googleEnabled !== false}
        returnTo={nextPath}
        disabled={busy}
      />

      <div className="auth-divider" aria-hidden="true">
        <span>or</span>
      </div>

      {providers?.telegramOidcEnabled !== false ? (
        <a
          href={telegramHref}
          className={`auth-provider-btn auth-tg-btn ${busy ? "disabled" : ""}`}
          aria-disabled={busy || undefined}
          data-testid="auth-telegram-btn"
        >
          <Send size={15} strokeWidth={2.2} aria-hidden="true" />
          <span>Continue with Telegram</span>
        </a>
      ) : (
        <button
          type="button"
          className="auth-provider-btn auth-tg-btn"
          disabled
          title="Set TELEGRAM_CLIENT_ID and TELEGRAM_CLIENT_SECRET to enable browser Telegram Sign-In"
          data-testid="auth-telegram-disabled"
        >
          <Send size={15} strokeWidth={2.2} aria-hidden="true" />
          <span>Continue with Telegram</span>
        </button>
      )}

      {showLinkNote && (
        <p className="auth-link-note">
          Link Telegram and Google later to share one wallet and order history.
        </p>
      )}

      {error && (
        <p className="auth-inline-error" role="alert" data-testid="auth-inline-error">
          <AlertCircle size={13} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

export function SignInModal({
  open,
  onClose,
  providers,
  nextPath = "/?tab=account",
  busy = false,
  error = ""
}) {
  if (!open || isTelegramMiniApp()) return null;

  return (
    <div
      className="auth-modal-scrim"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      data-testid="signin-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose?.();
      }}
    >
      <div className="auth-modal-card">
        <div className="auth-modal-head">
          <div>
            <h2 id="auth-modal-title">Sign in to BirrDrop</h2>
            <p>Access your ETB wallet, live orders, and redeem codes.</p>
          </div>
          <button
            type="button"
            className="auth-modal-close"
            onClick={onClose}
            disabled={busy}
            aria-label="Close sign in dialog"
          >
            <X size={16} strokeWidth={2.2} />
          </button>
        </div>

        <AuthButtons
          providers={providers}
          nextPath={nextPath}
          busy={busy}
          error={error}
          showLinkNote
        />
      </div>
    </div>
  );
}
