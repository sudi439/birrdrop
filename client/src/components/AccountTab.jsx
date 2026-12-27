import { useState } from "react";
import { ChevronDown, CircleHelp, Send, ShieldCheck } from "lucide-react";
import { formatEtb } from "../utils/telegram.js";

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
  if (user?.photo_url && !broken) {
    return <img className="me-avatar" src={user.photo_url} alt="" onError={() => setBroken(true)} />;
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

export default function AccountTab({ user, walletBalance, orders, isMockUser = false }) {
  const [open, setOpen] = useState(null);
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "Buyer";
  const toggle = (key) => setOpen((cur) => (cur === key ? null : key));

  return (
    <div className="me-page">
      <div className="page-head">
        <h1>Account</h1>
        <p>Your Telegram profile, quick help and support.</p>
      </div>

      <div className="me-grid">
        <div className="me-col-left">
          <section className="me-card" aria-label="Profile">
            <Avatar user={user} name={name} />
            <div className="me-who">
              <strong className="me-name">{name}</strong>
              <span className="me-handle">
                {user?.username ? `@${user.username}` : "No Telegram username"}
              </span>
              <span className="me-id">
                Telegram ID {user?.id} · {isMockUser ? "Browser preview" : "Telegram verified"}
              </span>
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
                  <strong>Add money.</strong> Open the Wallet tab, send Telebirr or CBE to the account shown, then submit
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
            </Accordion>
          </div>
        </div>
      </div>
    </div>
  );
}
