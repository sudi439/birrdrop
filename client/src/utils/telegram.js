import { formatCustomerEtb } from "./pricing.js";

const DEV_USER = {
  id: 1001,
  first_name: "Sudais",
  username: "sudais_et"
};

const THEME_CHROME = {
  light: { header: "#FFFFFF", background: "#F4F6F8", bottomBar: "#FFFFFF" },
  dark: { header: "#14151B", background: "#121216", bottomBar: "#14151B" }
};

/**
 * Detect whether the app is actually running inside a Telegram Mini App WebView
 * (as opposed to a standalone mobile or desktop web browser).
 */
export function isTelegramMiniApp(win = typeof window !== "undefined" ? window : null) {
  const tg = win?.Telegram?.WebApp;
  if (!tg) return false;
  if (typeof tg.initData === "string" && tg.initData.trim().length > 0) return true;
  if (typeof tg.platform === "string" && tg.platform.trim() && tg.platform !== "unknown") {
    return true;
  }
  return false;
}

/**
 * Strict check for whether Telegram's native BackButton API is available inside an
 * active Telegram Mini App session (requires non-empty initData and Bot API >= 6.1).
 */
export function hasTelegramBackButton(tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null) {
  if (!tg) return false;
  const hasInitData = typeof tg.initData === "string" && tg.initData.trim().length > 0;
  if (!hasInitData) return false;
  if (!tg.BackButton || typeof tg.BackButton.show !== "function") return false;
  if (typeof tg.isVersionAtLeast === "function" && !tg.isVersionAtLeast("6.1")) return false;
  return true;
}

/**
 * Compute Telegram Mini App top/bottom safe-area pixel offsets from
 * tg.safeAreaInset and tg.contentSafeAreaInset.
 */
export function computeTelegramSafeArea(tg) {
  if (!tg) {
    return { top: 0, bottom: 0, isFullscreen: false };
  }
  const safeTop = Number(tg.safeAreaInset?.top || 0);
  const contentTop = Number(tg.contentSafeAreaInset?.top || 0);
  const safeBottom = Number(tg.safeAreaInset?.bottom || 0);
  const contentBottom = Number(tg.contentSafeAreaInset?.bottom || 0);
  const isFullscreen = Boolean(tg.isFullscreen);

  const rawTop = Math.max(0, Math.round((Number.isFinite(safeTop) ? safeTop : 0) + (Number.isFinite(contentTop) ? contentTop : 0)));
  // Fallback if Telegram flags isFullscreen before emitting non-zero insets on initial mount
  const top = isFullscreen ? rawTop || 92 : rawTop;
  const bottom = Math.max(
    0,
    Math.round((Number.isFinite(safeBottom) ? safeBottom : 0) + (Number.isFinite(contentBottom) ? contentBottom : 0))
  );

  return { top, bottom, isFullscreen };
}

/**
 * Apply Telegram safe-area CSS custom properties and body shell classes
 * strictly when running inside a Telegram Mini App.
 */
export function syncTelegramSafeArea(
  tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null,
  doc = typeof document !== "undefined" ? document : null
) {
  if (!doc) return { top: 0, bottom: 0, isFullscreen: false };
  const inTg = Boolean(tg && typeof tg.initData === "string" && tg.initData.trim().length > 0);
  const metrics = inTg ? computeTelegramSafeArea(tg) : { top: 0, bottom: 0, isFullscreen: false };

  doc.documentElement.style.setProperty("--tg-safe-top", `${metrics.top}px`);
  doc.documentElement.style.setProperty("--tg-safe-bottom", `${metrics.bottom}px`);
  if (doc.body) {
    doc.body.classList.toggle("is-tg-webapp", inTg);
    doc.body.classList.toggle("is-tg-fullscreen", inTg && metrics.isFullscreen);
  }
  return metrics;
}

/**
 * Initialize modern Telegram Mini App shell: ready, expand, safe fullscreen (8.0+),
 * disableVerticalSwipes, theme chrome sync, and reactive safe-area inset listeners.
 * Returns a cleanup callback to detach event listeners cleanly on unmount.
 */
export function setupTelegramMiniAppShell(
  tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null,
  theme = "dark"
) {
  if (!tg) return () => {};

  const hasInitData = typeof tg.initData === "string" && tg.initData.trim().length > 0;

  try {
    if (typeof tg.ready === "function") tg.ready();
    if (typeof tg.expand === "function") tg.expand();
  } catch {
    // Ignore outside strict Telegram containers
  }

  if (!hasInitData) {
    syncTelegramSafeArea(null);
    return () => {};
  }

  try {
    if (
      typeof tg.requestFullscreen === "function" &&
      typeof tg.isVersionAtLeast === "function" &&
      tg.isVersionAtLeast("8.0")
    ) {
      tg.requestFullscreen();
    }
  } catch {
    // Gracefully fall back to expand() on older/unsupported Telegram clients
  }

  try {
    if (typeof tg.disableVerticalSwipes === "function") {
      tg.disableVerticalSwipes();
    }
  } catch {
    // Ignore if unsupported
  }

  applyAppTheme(theme);
  syncTelegramSafeArea(tg);

  const onInsetChange = () => {
    syncTelegramSafeArea(tg);
  };

  const events = [
    "fullscreenChanged",
    "safeAreaChanged",
    "contentSafeAreaChanged",
    "viewportChanged"
  ];

  if (typeof tg.onEvent === "function") {
    for (const ev of events) {
      try {
        tg.onEvent(ev, onInsetChange);
      } catch {
        // Ignore unsupported events on older Telegram versions
      }
    }
  }

  return () => {
    if (typeof tg.offEvent === "function") {
      for (const ev of events) {
        try {
          tg.offEvent(ev, onInsetChange);
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  };
}

/**
 * Sync DOM theme attribute, browser theme-color meta tag, and Telegram Mini App chrome.
 */
export function applyAppTheme(theme = "light") {
  const mode = theme === "dark" ? "dark" : "light";
  const palette = THEME_CHROME[mode];

  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", palette.header);
  }

  const tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null;
  if (tg && (tg.initData || tg.initDataUnsafe?.user)) {
    try {
      if (typeof tg.setHeaderColor === "function") tg.setHeaderColor(palette.header);
      if (typeof tg.setBackgroundColor === "function") tg.setBackgroundColor(palette.background);
      if (typeof tg.setBottomBarColor === "function") tg.setBottomBarColor(palette.bottomBar);
    } catch {
      // Ignore WebApp styling calls outside strict Telegram containers
    }
  }
}

/**
 * Initialize Telegram WebApp SDK when available, falling back to a realistic dev buyer in browser.
 */
export function initTelegramApp() {
  const tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null;

  if (tg && isTelegramMiniApp()) {
    try {
      tg.ready();
      tg.expand();
      const savedTheme =
        typeof window !== "undefined" && window.localStorage?.getItem("birrdrop_theme") === "light"
          ? "light"
          : "dark";
      applyAppTheme(savedTheme);
    } catch {
      // Ignore WebApp styling calls outside strict Telegram containers
    }

    return {
      isTelegram: true,
      initData: tg.initData || "",
      user: tg.initDataUnsafe?.user || null,
      isMockUser: false,
      tg
    };
  }

  // Gate mock preview user strictly behind local dev + explicit opt-in so production
  // NEVER leaks a fake profile ("Sudais / Browser preview") to signed-out web visitors.
  const allowDevMock =
    Boolean(import.meta.env.DEV) &&
    String(import.meta.env.VITE_ENABLE_MOCK_USER || "").toLowerCase() === "true";

  return {
    isTelegram: false,
    initData: "",
    user: allowDevMock ? DEV_USER : null,
    isMockUser: allowDevMock,
    tg: null
  };
}

/**
 * Copy text safely with Clipboard API and textarea fallback.
 */
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.focus();
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Format ETB amounts cleanly for Ethiopian buyers (shared single source of truth).
 */
export function formatEtb(value) {
  return formatCustomerEtb(value);
}
