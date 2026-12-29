import { useEffect, useRef, useState } from "react";
import { AlertCircle, Send, X } from "lucide-react";
import { isTelegramMiniApp } from "../utils/telegram.js";

const ENV_GOOGLE_CLIENT_ID = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || "").trim();

export function GoogleSignInButton({
  clientId = ENV_GOOGLE_CLIENT_ID,
  label = "Continue with Google",
  onCredential,
  disabled = false
}) {
  const btnHostRef = useRef(null);
  const [gisReady, setGisReady] = useState(false);
  const [gisError, setGisError] = useState("");
  const effectiveClientId = String(clientId || ENV_GOOGLE_CLIENT_ID || "").trim();

  // Never load or invoke Google Identity Services inside Telegram's embedded WebView (403 disallowed_useragent)
  const inMiniApp = isTelegramMiniApp();

  useEffect(() => {
    if (inMiniApp || !effectiveClientId || disabled) return undefined;

    let cancelled = false;
    let attempts = 0;

    const initGis = () => {
      if (cancelled) return;
      const gsi = window.google?.accounts?.id;
      if (!gsi) {
        if (attempts < 25) {
          attempts++;
          window.setTimeout(initGis, 200);
        } else {
          setGisError("Google Sign-In script blocked by browser or privacy settings.");
        }
        return;
      }
      try {
        gsi.initialize({
          client_id: effectiveClientId,
          use_fedcm_for_prompt: true,
          callback: (response) => {
            if (response?.credential) {
              setGisError("");
              onCredential?.(response.credential);
            } else {
              setGisError("Google Sign-In did not return a credential.");
            }
          }
        });
        if (btnHostRef.current) {
          btnHostRef.current.innerHTML = "";
          const availableWidth = btnHostRef.current.clientWidth || btnHostRef.current.offsetWidth || 280;
          const clampedWidth = Math.floor(Math.min(360, Math.max(200, availableWidth)));
          gsi.renderButton(btnHostRef.current, {
            type: "standard",
            theme: "filled_black",
            size: "large",
            text: "continue_with",
            shape: "rectangular",
            logo_alignment: "left",
            width: clampedWidth
          });
        }
        setGisReady(true);
      } catch (err) {
        setGisError(err?.message || "Could not initialize Google Sign-In.");
      }
    };

    initGis();
    return () => {
      cancelled = true;
    };
  }, [inMiniApp, effectiveClientId, disabled, onCredential]);

  if (inMiniApp) return null;

  if (!effectiveClientId) {
    return (
      <button
        type="button"
        className="auth-provider-btn auth-google-fallback"
        disabled
        title="Set VITE_GOOGLE_CLIENT_ID / GOOGLE_CLIENT_ID to enable Google Sign-In"
        data-testid="auth-google-disabled"
      >
        <span className="auth-g-mark" aria-hidden="true">G</span>
        <span>{label} (Not configured)</span>
      </button>
    );
  }

  return (
    <div className="auth-google-wrap" data-testid="auth-google-wrap">
      <div
        ref={btnHostRef}
        className="auth-google-gis-host"
        aria-label={label}
      />
      {!gisReady && !gisError && (
        <button type="button" className="auth-provider-btn auth-google-fallback" disabled>
          <span className="auth-g-mark" aria-hidden="true">G</span>
          <span>Loading Google Sign-In…</span>
        </button>
      )}
      {gisError && (
        <p className="auth-inline-error" role="alert">
          <AlertCircle size={13} aria-hidden="true" />
          <span>{gisError}</span>
        </p>
      )}
    </div>
  );
}

export function AuthButtons({
  providers = { googleEnabled: Boolean(ENV_GOOGLE_CLIENT_ID), googleClientId: ENV_GOOGLE_CLIENT_ID, telegramOidcEnabled: false },
  nextPath = "/?tab=account",
  onGoogleCredential,
  busy = false,
  error = ""
}) {
  // Never show browser auth buttons inside Telegram Mini App WebView
  if (isTelegramMiniApp()) return null;

  const googleClientId = providers?.googleClientId || ENV_GOOGLE_CLIENT_ID;
  const telegramHref = `/api/auth/telegram/start?next=${encodeURIComponent(nextPath)}`;

  return (
    <div className="auth-btns-stack" data-testid="auth-buttons-stack">
      <GoogleSignInButton
        clientId={googleClientId}
        onCredential={onGoogleCredential}
        disabled={busy}
      />

      {providers?.telegramOidcEnabled ? (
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
          <span>Continue with Telegram (Not configured)</span>
        </button>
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
  onGoogleCredential,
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
          onGoogleCredential={onGoogleCredential}
          busy={busy}
          error={error}
        />
      </div>
    </div>
  );
}
