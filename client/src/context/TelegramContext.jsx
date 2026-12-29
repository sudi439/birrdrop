import { createContext, useContext, useEffect, useMemo } from "react";
import { applyAppTheme } from "../utils/telegram.js";

export const FALLBACK_MOCK_USER = {
  id: 1001,
  first_name: "Sudais",
  last_name: "",
  username: "sudais_et",
  photo_url: null
};

const TelegramContext = createContext({
  tg: null,
  isTelegram: false,
  isMockUser: true,
  initData: "",
  user: FALLBACK_MOCK_USER
});

function normalizeUser(raw) {
  if (!raw || raw.id === undefined || raw.id === null) return null;
  return {
    id: String(raw.id),
    first_name: String(raw.first_name || "Buyer"),
    last_name: String(raw.last_name || ""),
    username: String(raw.username || "").replace(/^@/, ""),
    photo_url: raw.photo_url || null,
    language_code: raw.language_code || null
  };
}

function parseUserFromInitData(initData) {
  if (!initData) return null;
  try {
    const params = new URLSearchParams(initData);
    const userRaw = params.get("user");
    if (!userRaw) return null;
    return normalizeUser(JSON.parse(userRaw));
  } catch {
    return null;
  }
}

function resolveBrowserPreviewUser() {
  if (typeof window !== "undefined") {
    try {
      const params = new URLSearchParams(window.location.search);
      const qId = params.get("tg_id");
      if (qId && qId.trim()) {
        return normalizeUser({
          id: qId.trim(),
          first_name: params.get("tg_first") || "Preview",
          last_name: params.get("tg_last") || "",
          username: params.get("tg_user") || `buyer_${qId.trim()}`
        });
      }
    } catch {
      // Ignore malformed query strings
    }
  }
  return normalizeUser(FALLBACK_MOCK_USER);
}

function readTelegramSession() {
  const tg = typeof window !== "undefined" ? window.Telegram?.WebApp || null : null;
  const initData = tg?.initData || "";
  const unsafeUser = normalizeUser(tg?.initDataUnsafe?.user);
  const parsedUser = unsafeUser || parseUserFromInitData(initData);

  if (tg && parsedUser) {
    return {
      tg,
      isTelegram: true,
      isMockUser: false,
      initData,
      user: parsedUser
    };
  }

  // Gate mock preview user strictly behind local DEV + explicit opt-in so production
  // NEVER leaks a fake profile ("Sudais / Browser preview") to signed-out web visitors.
  const allowDevMock =
    Boolean(import.meta.env.DEV) &&
    String(import.meta.env.VITE_ENABLE_MOCK_USER || "").toLowerCase() === "true";

  return {
    tg: null,
    isTelegram: false,
    isMockUser: allowDevMock,
    initData: "",
    user: allowDevMock ? resolveBrowserPreviewUser() : null
  };
}

export function TelegramProvider({ children }) {
  const session = useMemo(() => readTelegramSession(), []);

  useEffect(() => {
    const webApp = session.tg || (typeof window !== "undefined" ? window.Telegram?.WebApp : null);
    if (!webApp) return;

    try {
      if (typeof webApp.ready === "function") webApp.ready();
      if (typeof webApp.expand === "function") webApp.expand();
      if (session.isTelegram) {
        const savedTheme =
          typeof window !== "undefined" && window.localStorage?.getItem("birrdrop_theme") === "light"
            ? "light"
            : "dark";
        applyAppTheme(savedTheme);
      }
    } catch {
      // Ignore WebApp styling errors outside strict Telegram clients
    }
  }, [session]);

  return <TelegramContext.Provider value={session}>{children}</TelegramContext.Provider>;
}

export function useTelegram() {
  return useContext(TelegramContext);
}
