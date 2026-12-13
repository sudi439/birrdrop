const DEV_USER = {
  id: 1001,
  first_name: "Sudais",
  username: "sudais_et"
};

/**
 * Initialize Telegram WebApp SDK when available, falling back to a realistic dev buyer in browser.
 */
export function initTelegramApp() {
  const tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null;

  if (tg && (tg.initData || tg.initDataUnsafe?.user)) {
    try {
      tg.ready();
      tg.expand();
      if (typeof tg.setHeaderColor === "function") {
        tg.setHeaderColor("#4A2511");
      }
      if (typeof tg.setBackgroundColor === "function") {
        tg.setBackgroundColor("#f3ede2");
      }
      if (typeof tg.setBottomBarColor === "function") {
        tg.setBottomBarColor("#f3ede2");
      }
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
