import { formatCustomerEtb } from "./pricing.js";

const DEV_USER = {
  id: 1001,
  first_name: "Sudais",
  username: "sudais_et"
};

const THEME_CHROME = {
  light: { header: "#FFFFFF", background: "#F4F6F8", bottomBar: "#FFFFFF" },
  dark: { header: "#16171D", background: "#121216", bottomBar: "#16171D" }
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

let themeTransitionTimer = null;

/**
 * Sync DOM theme attribute, browser theme-color meta tag, and Telegram Mini App chrome.
 * Pass `{ animate: true }` only on user-triggered toggles (never on initial boot).
 */
export function applyAppTheme(theme = "light", { animate = false } = {}) {
  const mode = theme === "dark" ? "dark" : "light";
  const palette = THEME_CHROME[mode];

  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (animate) {
      root.classList.add("theme-transitioning");
      if (themeTransitionTimer) window.clearTimeout(themeTransitionTimer);
      themeTransitionTimer = window.setTimeout(() => {
        root.classList.remove("theme-transitioning");
        themeTransitionTimer = null;
      }, 180);
    }
    root.dataset.theme = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", palette.header);
  }

  const tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null;
  if (tg && (isTelegramMiniApp() || tg.initData || tg.initDataUnsafe?.user)) {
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
