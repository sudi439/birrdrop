import { useEffect, useRef, useState } from "react";
import { AlertCircle, Send, X } from "lucide-react";
import { isTelegramMiniApp } from "../utils/telegram.js";

const ENV_GOOGLE_CLIENT_ID = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || "").trim();

// Module-level GIS initialization guard: initialize() runs at most once per client ID
// and dispatches through a mutable latest-callback ref so prop identity changes never
// tear down or re-initialize the Google iframe.
let initializedGisClientId = "";
let activeCredentialHandler = null;
let activeErrorHandler = null;

function getActiveGisTheme() {
  if (typeof document === "undefined") return "filled_black";
  return document.documentElement.dataset.theme === "light" ? "outline" : "filled_black";
}

function ensureGisInitialized(gsi, clientId) {
  if (initializedGisClientId === clientId) return;
  gsi.initialize({
    client_id: clientId,
    auto_select: false,
    itp_support: true,
    callback: (response) => {
      if (response?.credential) {
        activeErrorHandler?.("");
        activeCredentialHandler?.(response.credential);
      } else {
        activeErrorHandler?.("Google Sign-In did not return a credential.");
      }
    }
  });
  initializedGisClientId = clientId;
}

export function GoogleSignInButton({
  clientId = ENV_GOOGLE_CLIENT_ID,
  label = "Continue with Google",
  onCredential,
  disabled = false
}) {
  const wrapRef = useRef(null);
  const slotRef = useRef(null);
  const btnHostRef = useRef(null);
  const onCredentialRef = useRef(onCredential);
  const lastRenderedWidthRef = useRef(0);
  const lastRenderedThemeRef = useRef("");
  const resizeTimerRef = useRef(null);
  const [gisReady, setGisReady] = useState(false);
  const [gisError, setGisError] = useState("");
  const effectiveClientId = String(clientId || ENV_GOOGLE_CLIENT_ID || "").trim();

  // Keep latest callback in ref without re-running GIS mount effect
  onCredentialRef.current = onCredential;

  // Never load or invoke Google Identity Services inside Telegram's embedded WebView (403 disallowed_useragent)
  const inMiniApp = isTelegramMiniApp();

  useEffect(() => {
    if (inMiniApp || !effectiveClientId) return undefined;

    activeCredentialHandler = (cred) => onCredentialRef.current?.(cred);
    activeErrorHandler = (msg) => setGisError(msg);

    let cancelled = false;
    let attempts = 0;
    let pollTimer = null;
    let resizeObserver = null;
    let themeObserver = null;

    const renderGisButton = (force = false) => {
      if (cancelled || !btnHostRef.current || !slotRef.current) return;
      const gsi = window.google?.accounts?.id;
      if (!gsi) return;

      const measured = Math.floor(
        slotRef.current.getBoundingClientRect().width ||
          slotRef.current.clientWidth ||
          0
      );
      // Skip when hidden (e.g., user switched to another tab) so GIS iframe stays mounted untouched
      if (measured < 50) return;
      // Google GIS renderButton supports width up to 400px (min ~200px)
      const clampedWidth = Math.min(400, Math.max(200, measured));
      const gisTheme = getActiveGisTheme();
      const widthDelta = Math.abs(clampedWidth - lastRenderedWidthRef.current);

      if (
        !force &&
        lastRenderedThemeRef.current === gisTheme &&
        widthDelta <= 4
      ) {
        return;
      }

      lastRenderedWidthRef.current = clampedWidth;
      lastRenderedThemeRef.current = gisTheme;

      btnHostRef.current.innerHTML = "";
      gsi.renderButton(btnHostRef.current, {
        type: "standard",
        theme: gisTheme,
        size: "large",
        text: "continue_with",
        shape: "rectangular",
        logo_alignment: "left",
        width: clampedWidth
      });

      // Google's cross-origin GIS iframe document defaults to light color-scheme.
      // Explicitly setting color-scheme: light + transparent background restores
      // transparent compositing in Chromium/Android Chrome dark mode (no forced white box).
      const iframe = btnHostRef.current.querySelector("iframe");
      if (iframe) {
        iframe.style.colorScheme = "light";
        iframe.style.background = "transparent";
        iframe.style.border = "0";
        iframe.style.display = "block";
        const markLoaded = () => {
          if (!cancelled) setGisReady(true);
        };
        iframe.addEventListener("load", markLoaded, { once: true });
        window.setTimeout(markLoaded, 1600);
      } else {
        setGisReady(true);
      }
    };

    const scheduleResizeRender = () => {
      if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = window.setTimeout(() => {
        resizeTimerRef.current = null;
        renderGisButton(false);
      }, 150);
    };

    const initGis = () => {
      if (cancelled) return;
      const gsi = window.google?.accounts?.id;
      if (!gsi) {
        if (attempts < 25) {
          attempts++;
          pollTimer = window.setTimeout(initGis, 200);
        } else {
          setGisError("Google Sign-In script blocked by browser or privacy settings.");
        }
        return;
      }
      try {
        ensureGisInitialized(gsi, effectiveClientId);
        renderGisButton(true);

        if (typeof ResizeObserver === "function" && slotRef.current) {
          resizeObserver = new ResizeObserver(() => {
            scheduleResizeRender();
          });
          resizeObserver.observe(slotRef.current);
        }

        if (typeof MutationObserver === "function" && typeof document !== "undefined") {
          themeObserver = new MutationObserver(() => {
            renderGisButton(false);
          });
          themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme"]
          });
        }
      } catch (err) {
        setGisError(err?.message || "Could not initialize Google Sign-In.");
      }
    };

    initGis();
    return () => {
      cancelled = true;
      if (pollTimer) window.clearTimeout(pollTimer);
      if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
    };
  }, [inMiniApp, effectiveClientId]);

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
    <div
      ref={wrapRef}
      className={`auth-google-wrap ${disabled ? "is-disabled" : ""}`}
      data-testid="auth-google-wrap"
    >
      <div ref={slotRef} className="auth-google-slot" data-testid="auth-google-slot">
        <div
          ref={btnHostRef}
          className="auth-google-gis-host"
          aria-label={label}
        />
        {!gisReady && !gisError && (
          <div className="auth-google-placeholder" aria-hidden="true">
            <span className="auth-g-mark">G</span>
            <span>Loading Google Sign-In…</span>
          </div>
        )}
      </div>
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
  error = "",
  showLinkNote = false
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
          showLinkNote
        />
      </div>
    </div>
  );
}
