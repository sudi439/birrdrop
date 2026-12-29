import { Clock, Headphones, Send, ShieldCheck, Smartphone, Zap } from "lucide-react";
import BrandWordmark from "./BrandWordmark.jsx";
import { openSupportChat, SUPPORT_USERNAME } from "./SupportFab.jsx";

export default function DesktopFooter({ onSelectCategory, onChangeTab }) {
  const goCategory = (catId) => {
    onChangeTab?.("store");
    onSelectCategory?.(catId);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <footer className="desk-footer" aria-label="Store information and footer">
      {/* Minimal Trust & Payment Strip */}
      <div className="desk-trust-bar">
        <div className="desk-trust-item">
          <span className="desk-trust-icon" aria-hidden="true">
            <Smartphone size={17} strokeWidth={2} />
          </span>
          <div>
            <strong>Telebirr</strong>
            <span>Fast local ETB top-ups</span>
          </div>
        </div>

        <div className="desk-trust-item">
          <span className="desk-trust-icon" aria-hidden="true">
            <ShieldCheck size={17} strokeWidth={2} />
          </span>
          <div>
            <strong>UID Verification</strong>
            <span>Check player name before paying</span>
          </div>
        </div>

        <div className="desk-trust-item">
          <span className="desk-trust-icon" aria-hidden="true">
            <Zap size={17} strokeWidth={2} />
          </span>
          <div>
            <strong>Automated Delivery</strong>
            <span>Automated UID &amp; digital codes</span>
          </div>
        </div>

        <div className="desk-trust-item">
          <span className="desk-trust-icon" aria-hidden="true">
            <Headphones size={17} strokeWidth={2} />
          </span>
          <div>
            <strong>Telegram Support</strong>
            <span>Fast help via @{SUPPORT_USERNAME}</span>
          </div>
        </div>
      </div>

      {/* Compact 4-Column Footer */}
      <div className="desk-footer-grid">
        <div className="desk-footer-col desk-footer-brand">
          <BrandWordmark />
          <p>
            Automated game top-ups, global gift cards, AI subscriptions, and streaming plans —
            priced in Ethiopian Birr (ETB) with verified delivery.
          </p>
        </div>

        <div className="desk-footer-col desk-footer-buy">
          <h3>Buy</h3>
          <ul className="desk-footer-buy-list">
            <li>
              <button type="button" onClick={() => goCategory("game-topups")}>
                Game Top-Ups
              </button>
            </li>
            <li>
              <button type="button" onClick={() => goCategory("gift-cards")}>
                Gift Cards
              </button>
            </li>
            <li>
              <button type="button" onClick={() => goCategory("ai-tools")}>
                AI Tools
              </button>
            </li>
            <li>
              <button type="button" onClick={() => goCategory("streaming-music")}>
                Streaming &amp; Music
              </button>
            </li>
            <li>
              <button type="button" onClick={() => goCategory("design-video")}>
                Design &amp; Video
              </button>
            </li>
            <li>
              <button type="button" onClick={() => goCategory("social")}>
                Social
              </button>
            </li>
            <li>
              <button type="button" onClick={() => goCategory("vpn-software")}>
                VPN &amp; Software
              </button>
            </li>
          </ul>
        </div>

        <div className="desk-footer-col">
          <h3>Help &amp; FAQ</h3>
          <ul>
            <li>
              <button type="button" onClick={() => onChangeTab?.("wallet")}>
                Wallet &amp; Deposits
              </button>
            </li>
            <li>
              <button type="button" onClick={() => onChangeTab?.("orders")}>
                Track Your Orders
              </button>
            </li>
            <li>
              <button type="button" onClick={() => onChangeTab?.("account")}>
                How to Buy &amp; Redeem
              </button>
            </li>
            <li>
              <a href="/terms" className="desk-footer-link">
                Terms &amp; Refund Policy
              </a>
            </li>
            <li>
              <a href="/privacy" className="desk-footer-link" data-testid="footer-privacy-link">
                Privacy Policy
              </a>
            </li>
          </ul>
        </div>

        <div className="desk-footer-col">
          <h3>Contact &amp; Telegram</h3>
          <p className="desk-footer-note">
            Need help with an order or deposit? Reach our team directly on Telegram.
          </p>
          <button
            type="button"
            className="desk-footer-tg-btn"
            onClick={() => openSupportChat()}
          >
            <Send size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>Message Support on Telegram</span>
          </button>
          <span className="desk-footer-meta">
            <Clock size={12} aria-hidden="true" />
            <span>@{SUPPORT_USERNAME} • @BirrDropBot • Ethiopia (ETB)</span>
          </span>
        </div>
      </div>

      <div className="desk-footer-bottom">
        <span>© {new Date().getFullYear()} BirrDrop. All rights reserved.</span>
        <span className="desk-footer-legal-links">
          <a href="/privacy">Privacy Policy</a>
          <span>·</span>
          <a href="/terms">Terms</a>
        </span>
      </div>
    </footer>
  );
}
