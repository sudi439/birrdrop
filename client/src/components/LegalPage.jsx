import { useEffect } from "react";
import { ArrowLeft, FileText, Send, ShieldCheck } from "lucide-react";
import { useTelegram } from "../context/TelegramContext.jsx";
import BrandWordmark from "./BrandWordmark.jsx";
import { openSupportChat, SUPPORT_TELEGRAM_URL, SUPPORT_USERNAME } from "./SupportFab.jsx";

export default function LegalPage({ mode = "privacy" }) {
  const isTerms = mode === "terms";
  const { tg, hasNativeBackButton } = useTelegram();

  useEffect(() => {
    const backBtn = hasNativeBackButton ? tg?.BackButton : null;
    if (!backBtn) return undefined;
    const goBack = () => {
      if (window.history.length > 1 && document.referrer.startsWith(window.location.origin)) {
        window.history.back();
      } else {
        window.location.assign("/");
      }
    };
    backBtn.show();
    backBtn.onClick(goBack);
    return () => {
      backBtn.offClick(goBack);
      backBtn.hide();
    };
  }, [tg, hasNativeBackButton]);

  return (
    <div className="legal-shell" data-testid={isTerms ? "terms-page" : "privacy-page"}>
      <header className="legal-header">
        <div className="legal-header-inner">
          <a href="/" className="legal-brand-link" aria-label="BirrDrop Home">
            <BrandWordmark />
          </a>
          <div className="legal-header-actions">
            <a
              href={isTerms ? "/privacy" : "/terms"}
              className="legal-nav-link"
            >
              {isTerms ? "Privacy Policy" : "Terms & Refunds"}
            </a>
            {!hasNativeBackButton && (
              <a href="/" className="legal-back-btn" data-testid="legal-back-store">
                <ArrowLeft size={14} strokeWidth={2.2} aria-hidden="true" />
                <span>Back to Store</span>
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="legal-main">
        <article className="legal-card">
          <div className="legal-hero">
            <span className="legal-badge">
              {isTerms ? (
                <FileText size={13} strokeWidth={2.2} aria-hidden="true" />
              ) : (
                <ShieldCheck size={13} strokeWidth={2.2} aria-hidden="true" />
              )}
              <span>{isTerms ? "Terms & Refund Policy" : "Privacy Policy"}</span>
            </span>
            <h1>{isTerms ? "BirrDrop Terms & Refund Policy" : "BirrDrop Privacy Policy"}</h1>
            <p className="legal-meta">
              Effective Date: December 2026 · Applies to BirrDrop Web (birrdrop.com) and
              the @BirrDropBot Telegram Mini App.
            </p>
          </div>

          {isTerms ? (
            <div className="legal-sections">
              <section className="legal-section">
                <h2>1. ETB Wallet Deposits</h2>
                <p>
                  Wallet top-ups are credited in Ethiopian Birr (ETB) after Telebirr payment
                  verification. Deposits that cannot be matched to a valid payment reference or
                  receipt are rejected and not credited. Wallet balances are for purchases inside
                  BirrDrop only.
                </p>
              </section>

              <section className="legal-section">
                <h2>2. Player IDs, Regions &amp; Digital Codes</h2>
                <p>
                  Buyers are responsible for verifying their in-game Player ID, Zone/Server ID,
                  account region (for example, US Account Only gift cards), or email address before
                  checkout. Once a digital top-up or redeem code has been delivered, the order is
                  final and cannot be reversed.
                </p>
              </section>

              <section className="legal-section">
                <h2>3. Automated Refunds</h2>
                <p>
                  If an automated or manual order cannot be fulfilled by our supplier, the full ETB
                  order amount is automatically refunded to your BirrDrop wallet and you will
                  receive a confirmation update in Orders and via @BirrDropBot.
                </p>
              </section>

              <section className="legal-section">
                <h2>4. Support &amp; Disputes</h2>
                <p>
                  If a delivered code does not work or you have an issue with a deposit or order,
                  contact our team on Telegram at{" "}
                  <a href={SUPPORT_TELEGRAM_URL} target="_blank" rel="noopener noreferrer">
                    @{SUPPORT_USERNAME}
                  </a>{" "}
                  with your BirrDrop Order ID.
                </p>
              </section>
            </div>
          ) : (
            <div className="legal-sections">
              <section className="legal-section">
                <h2>1. Information We Collect</h2>
                <ul>
                  <li>
                    <strong>Google Sign-In data:</strong> When you sign in or link an account with
                    Google, we receive your basic profile information — name, email address, profile
                    photo URL, and immutable Google subject identifier (<code>sub</code>).
                  </li>
                  <li>
                    <strong>Telegram account data:</strong> When you use the @BirrDropBot Telegram
                    Mini App or sign in with Telegram on the web, we receive your Telegram numeric
                    user ID, display name, username (if set), and profile photo.
                  </li>
                  <li>
                    <strong>Wallet &amp; order fulfillment records:</strong> We store your ETB
                    wallet balance, Telebirr deposit references or receipt screenshots submitted for
                    verification, and order details required to deliver your purchase (such as your
                    in-game Player ID, Zone/Server ID, or delivery email).
                  </li>
                </ul>
              </section>

              <section className="legal-section">
                <h2>2. How We Use Your Data</h2>
                <ul>
                  <li>
                    <strong>Authentication &amp; account linking:</strong> To verify your identity,
                    maintain secure signed sessions, and optionally link your Telegram and Google
                    logins to the same BirrDrop wallet and order history.
                  </li>
                  <li>
                    <strong>Order delivery &amp; wallet management:</strong> To verify ETB deposits,
                    fulfill game top-ups, gift cards, and subscriptions, and send order completion
                    or refund notifications.
                  </li>
                  <li>
                    <strong>Customer support &amp; fraud prevention:</strong> To investigate failed
                    top-ups, process refunds, and prevent duplicate or unauthorized transactions.
                  </li>
                </ul>
              </section>

              <section className="legal-section">
                <h2>3. Data Sharing &amp; No Resale</h2>
                <p>
                  We do <strong>not</strong> sell your personal data or Google user data, and we do{" "}
                  <strong>not</strong> use Google user data for advertising, profiling, or
                  third-party marketing.
                </p>
                <p>
                  Data is shared strictly with the infrastructure providers (cloud hosting, database,
                  and messaging) and digital fulfillment suppliers necessary to operate BirrDrop and
                  deliver the specific order you place (for example, sending your Player ID to the
                  top-up supplier to credit your game account).
                </p>
              </section>

              <section className="legal-section">
                <h2>4. Data Retention &amp; Deletion Requests</h2>
                <p>
                  We retain account, deposit, and order records for as long as your account is
                  active or as needed to resolve refunds, receipts, and payment disputes.
                </p>
                <p>
                  You may request deletion of your BirrDrop account and associated personal data at
                  any time by contacting our support team via{" "}
                  <a href={SUPPORT_TELEGRAM_URL} target="_blank" rel="noopener noreferrer">
                    @{SUPPORT_USERNAME}
                  </a>{" "}
                  or through <strong>@BirrDropBot</strong> on Telegram.
                </p>
              </section>
            </div>
          )}

          <div className="legal-footer-bar">
            <button
              type="button"
              className="legal-support-btn"
              onClick={() => openSupportChat()}
            >
              <Send size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Contact Support (@{SUPPORT_USERNAME})</span>
            </button>
            <a href="/" className="legal-home-link">
              Return to BirrDrop Store
            </a>
          </div>
        </article>
      </main>
    </div>
  );
}
