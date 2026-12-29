import { Headset } from "lucide-react";
import { isTelegramMiniApp } from "../utils/telegram.js";

// Set VITE_SUPPORT_USERNAME in client/.env (or Vercel env vars) to customize the Telegram support handle.
export const SUPPORT_USERNAME =
  String(import.meta.env.VITE_SUPPORT_USERNAME || "Fourth233")
    .trim()
    .replace(/^@/, "") || "Fourth233";

export const SUPPORT_TELEGRAM_URL = `https://t.me/${SUPPORT_USERNAME}`;

export function openSupportChat(orderId = null) {
  const url = orderId
    ? `${SUPPORT_TELEGRAM_URL}?text=${encodeURIComponent(
        `Hi BirrDrop Support, I need help with order ${orderId}.`
      )}`
    : SUPPORT_TELEGRAM_URL;

  const tg = typeof window !== "undefined" ? window.Telegram?.WebApp : null;
  if (isTelegramMiniApp() && typeof tg?.openTelegramLink === "function") {
    tg.openTelegramLink(url);
    return;
  }
  const w = window.open(url, "_blank", "noopener,noreferrer");
  if (!w) window.location.assign(url);
}

export default function SupportFab({ orderId = null }) {
  return (
    <button
      type="button"
      className="support-fab"
      onClick={() => openSupportChat(orderId)}
      aria-label="Customer support on Telegram"
      title={`Contact support (@${SUPPORT_USERNAME})`}
      data-testid="support-fab"
    >
      <Headset size={22} strokeWidth={2.1} aria-hidden="true" />
    </button>
  );
}
