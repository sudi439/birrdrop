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

  if (tg && (tg.initData || tg.initDataUnsafe?.user)) {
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
      user: tg.initDataUnsafe?.user || DEV_USER,
      tg
    };
  }

  return {
    isTelegram: false,
    initData: "",
    user: DEV_USER,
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
 * Format ETB amounts cleanly for Ethiopian buyers.
 */
export function formatEtb(value) {
  return `${Number(value || 0).toLocaleString("en-US")} ETB`;
}
