import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles
} from "lucide-react";
import { fetchRedeemStatus, submitRedeemRequest } from "../utils/api.js";
import { useTelegram } from "../context/TelegramContext.jsx";
import BrandWordmark from "./BrandWordmark.jsx";

function extractInitialCodeFromUrl() {
  try {
    const searchParams = new URLSearchParams(window.location.search || "");
    const fromSearch = searchParams.get("code");
    if (fromSearch) return fromSearch.trim();
    const hash = window.location.hash || "";
    const qIdx = hash.indexOf("?");
    if (qIdx >= 0) {
      const hashParams = new URLSearchParams(hash.slice(qIdx + 1));
      const fromHash = hashParams.get("code");
      if (fromHash) return fromHash.trim();
    }
  } catch {
    // ignore malformed URL params
  }
  return "";
}

const ACTIVE_STATUSES = new Set(["queued", "pending", "processing", "running"]);

function statusDisplayMeta(status) {
  switch (String(status || "").toLowerCase()) {
    case "completed":
    case "success":
      return { label: "Activated", tone: "ok", step: 3 };
    case "processing":
    case "running":
      return { label: "Activating", tone: "info", step: 2 };
    case "queued":
    case "pending":
      return { label: "In Queue", tone: "wait", step: 2 };
    case "failed":
    case "cancelled":
      return { label: "Failed — Retry Allowed", tone: "bad", step: 2 };
    default:
      return { label: "Ready to Redeem", tone: "ok", step: 1 };
  }
}

export default function RedeemPortal() {
  const { tg, hasNativeBackButton } = useTelegram();
  const [code, setCode] = useState(() => extractInitialCodeFromUrl());
  const [checkingCode, setCheckingCode] = useState(false);
  const [codeCheckError, setCodeCheckError] = useState("");
  const [verifiedOrder, setVerifiedOrder] = useState(null);
  const [redemption, setRedemption] = useState(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [verificationMethod, setVerificationMethod] = useState("authenticator");
  const [secretKey, setSecretKey] = useState("");
  const [backupCode1, setBackupCode1] = useState("");
  const [backupCode2, setBackupCode2] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [polling, setPolling] = useState(false);
  const [retryMode, setRetryMode] = useState(false);

  // Enforce BirrDrop dark carbon theme on standalone /redeem page
  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
    document.title = "BirrDrop — Redeem SDK Activation Code";
  }, []);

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

  const checkCodeStatus = useCallback(async (targetCode, { silent = false } = {}) => {
    const clean = String(targetCode || "").trim();
    if (!clean) {
      if (!silent) setCodeCheckError("Enter your SDK Activation Code from your Orders tab.");
      return null;
    }
    if (silent) setPolling(true);
    else {
      setCheckingCode(true);
      setCodeCheckError("");
    }
    try {
      const res = await fetchRedeemStatus(clean);
      if (res?.redemption) {
        setRedemption(res.redemption);
        setVerifiedOrder({
          id: res.redemption.orderId,
          productName: res.redemption.productName,
          packageLabel: res.redemption.packageLabel
        });
        if (res.redemption.status !== "failed") {
          setRetryMode(false);
        }
      } else if (res?.order) {
        setRedemption(null);
        setVerifiedOrder(res.order);
      }
      setCodeCheckError("");
      return res;
    } catch (err) {
      if (!silent) {
        setVerifiedOrder(null);
        setRedemption(null);
        setCodeCheckError(err.message || "Could not verify activation code.");
      }
      return null;
    } finally {
      if (silent) setPolling(false);
      else setCheckingCode(false);
    }
  }, []);

  // Auto-check code if pre-filled via /redeem?code=XXXX
  useEffect(() => {
    const initial = extractInitialCodeFromUrl();
    if (initial) {
      checkCodeStatus(initial);
    }
  }, [checkCodeStatus]);

  // Auto-poll every 12 seconds while activation is queued / pending / running
  const activePollCode =
    redemption && ACTIVE_STATUSES.has(String(redemption.status || "").toLowerCase())
      ? redemption.code || code
      : "";

  useEffect(() => {
    if (!activePollCode) return undefined;
    const timer = window.setInterval(() => {
      checkCodeStatus(activePollCode, { silent: true });
    }, 12000);
    return () => window.clearInterval(timer);
  }, [activePollCode, checkCodeStatus]);

  const formValidation = useMemo(() => {
    if (!code.trim()) {
      return { valid: false, error: "Enter your SDK Activation Code." };
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return { valid: false, error: "Enter a valid Google email address." };
    }
    if (password.length < 4) {
      return { valid: false, error: "Enter your Google account password." };
    }
    if (verificationMethod === "authenticator") {
      const cleanKey = secretKey.replace(/[\s-]+/g, "").toUpperCase();
      if (cleanKey.length < 16 || !/^[A-Z2-7]+=*$/.test(cleanKey)) {
        return {
          valid: false,
          error: "Authenticator Secret Key must be a valid Base32 key (16+ A–Z / 2–7 chars)."
        };
      }
      return { valid: true, error: "" };
    }
    const c1 = backupCode1.replace(/[\s-]+/g, "");
    const c2 = backupCode2.replace(/[\s-]+/g, "");
    if (!/^\d{8}$/.test(c1) || !/^\d{8}$/.test(c2)) {
      return { valid: false, error: "Both backup codes must be exact 8-digit numbers." };
    }
    if (c1 === c2) {
      return { valid: false, error: "Backup Code 1 and Backup Code 2 must be distinct." };
    }
    return { valid: true, error: "" };
  }, [code, email, password, verificationMethod, secretKey, backupCode1, backupCode2]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitError("");

    if (!formValidation.valid) {
      setSubmitError(formValidation.error);
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitRedeemRequest({
        code: code.trim(),
        email: email.trim().toLowerCase(),
        password,
        verification_method: verificationMethod,
        ...(verificationMethod === "authenticator"
          ? { secret_key: secretKey.replace(/[\s-]+/g, "").toUpperCase() }
          : {
              backup_code_1: backupCode1.replace(/[\s-]+/g, ""),
              backup_code_2: backupCode2.replace(/[\s-]+/g, "")
            })
      });
      if (res?.redemption) {
        setRedemption(res.redemption);
        setVerifiedOrder({
          id: res.redemption.orderId,
          productName: res.redemption.productName,
          packageLabel: res.redemption.packageLabel
        });
        setRetryMode(false);
        // Immediately wipe sensitive local form fields from browser memory
        setPassword("");
        setSecretKey("");
        setBackupCode1("");
        setBackupCode2("");
      }
    } catch (err) {
      setSubmitError(err.message || "Could not submit activation request.");
    } finally {
      setSubmitting(false);
    }
  };

  const showStatusPanel = Boolean(redemption && !retryMode);
  const meta = statusDisplayMeta(redemption?.status);

  return (
    <div className="redeem-shell" data-testid="redeem-portal-page">
      <div className="redeem-app">
        <header className="redeem-top">
          {!hasNativeBackButton && (
            <a href="/" className="pdp-back" data-testid="redeem-back-store">
              <ArrowLeft size={15} strokeWidth={2.4} aria-hidden="true" />
              <span>Store</span>
            </a>
          )}
          <BrandWordmark />
          <span className="redeem-secure-pill">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>Encrypted</span>
          </span>
        </header>

        <main className="redeem-body">
          <section className="redeem-hero">
            <span className="redeem-kicker">
              <Sparkles size={13} aria-hidden="true" />
              BirrDrop SDK Redemption Portal
            </span>
            <h1>Activate your subscription</h1>
            <p>
              Enter the SDK Activation Code from your BirrDrop Orders tab along with your Google
              account details to activate your plan securely.
            </p>
          </section>

          {/* Step 1: SDK Code Verification Card */}
          <section className="redeem-card">
            <div className="redeem-card-head">
              <span className="redeem-step-num">1</span>
              <div>
                <h2>SDK Activation Code</h2>
                <p>Paste the code from your Orders tab to check validity or live status.</p>
              </div>
            </div>

            <div className="redeem-code-row">
              <input
                id="redeem-code-input"
                type="text"
                autoComplete="off"
                spellCheck="false"
                className="input mono-input"
                placeholder="e.g. BDSDK-XXXX-XXXX-XXXX"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setCodeCheckError("");
                  setSubmitError("");
                }}
                data-testid="redeem-code-input"
              />
              <button
                type="button"
                className="btn-small pdp-verify-btn"
                disabled={checkingCode || !code.trim()}
                onClick={() => checkCodeStatus(code)}
                data-testid="redeem-check-btn"
              >
                {checkingCode ? (
                  <>
                    <Loader2 size={13} className="spin" />
                    <span>Checking…</span>
                  </>
                ) : (
                  <span>Check Code</span>
                )}
              </button>
            </div>

            {codeCheckError && (
              <p className="note warn" role="alert" data-testid="redeem-code-error">
                {codeCheckError}
              </p>
            )}

            {verifiedOrder && !codeCheckError && (
              <div className="redeem-verified-banner" data-testid="redeem-verified-order">
                <CheckCircle2 size={16} aria-hidden="true" />
                <div>
                  <strong>{verifiedOrder.productName || "Verified SDK Product"}</strong>
                  <span>
                    {verifiedOrder.packageLabel ? `${verifiedOrder.packageLabel} · ` : ""}
                    Order <code>{verifiedOrder.id}</code>
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Live Queue / Activation Status Panel */}
          {showStatusPanel ? (
            <section className="redeem-card redeem-status-card" data-testid="redeem-status-panel">
              <div className="redeem-status-top">
                <div className="redeem-card-head">
                  <span className="redeem-step-num">2</span>
                  <div>
                    <h2>Activation Status</h2>
                    <p>
                      Account: <strong>{redemption.maskedEmail || "Verified Google account"}</strong>
                    </p>
                  </div>
                </div>
                <span className={`redeem-badge ${meta.tone}`} data-testid="redeem-live-status">
                  {meta.label}
                </span>
              </div>

              <div className="redeem-progress" aria-label="Activation progress">
                {["Code Verified", "In Queue / Processing", "Activated"].map((label, idx) => {
                  const n = idx + 1;
                  const done = meta.step > n || (meta.step === 3 && n === 3);
                  const current = meta.step === n && meta.step < 3;
                  return (
                    <div
                      key={label}
                      className={`redeem-prog-step ${done ? "done" : ""} ${current ? "current" : ""}`}
                    >
                      <span className="redeem-prog-dot" />
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>

              {(redemption.queuePosition != null || redemption.etaMinMinutes != null) &&
                ACTIVE_STATUSES.has(String(redemption.status || "").toLowerCase()) && (
                  <div className="redeem-queue-meta">
                    {redemption.queuePosition != null && (
                      <div>
                        <span>Queue position</span>
                        <strong>
                          #{redemption.queuePosition}
                          {redemption.queueTotal ? ` / ${redemption.queueTotal}` : ""}
                        </strong>
                      </div>
                    )}
                    {redemption.etaMinMinutes != null && (
                      <div>
                        <span>Estimated wait</span>
                        <strong>
                          {redemption.etaMinMinutes}–{redemption.etaMaxMinutes || redemption.etaMinMinutes + 5} min
                        </strong>
                      </div>
                    )}
                  </div>
                )}

              {redemption.message && (
                <p
                  className={`note ${
                    redemption.status === "completed"
                      ? "ok"
                      : redemption.status === "failed"
                      ? "warn"
                      : ""
                  }`}
                >
                  {redemption.message}
                </p>
              )}

              {redemption.errorMessage && (
                <div className="note warn" role="alert">
                  <AlertTriangle size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                  <strong>{redemption.errorCode || "Activation issue"}:</strong>{" "}
                  {redemption.errorMessage}
                </div>
              )}

              <div className="redeem-status-meta-row">
                <span className="redeem-meta-chip">
                  <Clock size={12} aria-hidden="true" />
                  <span>
                    Mode:{" "}
                    {redemption.mode === "direct_gemini_api"
                      ? "Automated Reseller API"
                      : "Secure Activation Queue"}
                  </span>
                </span>
                {redemption.credentialsPurged && (
                  <span className="redeem-meta-chip ok" data-testid="redeem-creds-purged">
                    <ShieldCheck size={12} aria-hidden="true" />
                    <span>Credentials permanently deleted</span>
                  </span>
                )}
              </div>

              <div className="redeem-status-actions">
                <button
                  type="button"
                  className="btn-small"
                  disabled={polling}
                  onClick={() => checkCodeStatus(redemption.code || code, { silent: false })}
                  data-testid="redeem-refresh-status-btn"
                >
                  <RefreshCw size={13} className={polling ? "spin" : ""} />
                  <span>{polling ? "Refreshing…" : "Refresh Status"}</span>
                </button>

                {redemption.status === "failed" && (
                  <button
                    type="button"
                    className="btn-small solid"
                    onClick={() => {
                      setRetryMode(true);
                      setSubmitError("");
                    }}
                    data-testid="redeem-retry-btn"
                  >
                    <span>Re-submit Credentials</span>
                  </button>
                )}
              </div>
            </section>
          ) : (
            /* Step 2: Account Credentials Submission Form */
            <form className="redeem-card redeem-form" onSubmit={handleSubmit} data-testid="redeem-submit-form">
              <div className="redeem-card-head">
                <span className="redeem-step-num">2</span>
                <div>
                  <h2>Google Account Details</h2>
                  <p>Used strictly once for activation, then permanently purged.</p>
                </div>
              </div>

              <div className="field">
                <label className="label" htmlFor="redeem-email">
                  Google Email
                </label>
                <input
                  id="redeem-email"
                  type="email"
                  autoComplete="off"
                  className="input"
                  placeholder="yourname@gmail.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setSubmitError("");
                  }}
                  data-testid="redeem-email-input"
                />
              </div>

              <div className="field">
                <label className="label" htmlFor="redeem-password">
                  Google Password
                </label>
                <div className="gemini-pass-wrap">
                  <input
                    id="redeem-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    className="input"
                    placeholder="Enter Google account password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setSubmitError("");
                    }}
                    data-testid="redeem-password-input"
                  />
                  <button
                    type="button"
                    className="gemini-pass-toggle"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div className="field">
                <span className="label">2FA Verification Method</span>
                <div className="gemini-2fa-tabs" role="radiogroup" aria-label="2FA verification method">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={verificationMethod === "authenticator"}
                    className={`gemini-2fa-tab ${verificationMethod === "authenticator" ? "on" : ""}`}
                    onClick={() => {
                      setVerificationMethod("authenticator");
                      setSubmitError("");
                    }}
                    data-testid="redeem-2fa-authenticator"
                  >
                    <KeyRound size={14} aria-hidden="true" />
                    <span>Authenticator Key</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={verificationMethod === "backup_code"}
                    className={`gemini-2fa-tab ${verificationMethod === "backup_code" ? "on" : ""}`}
                    onClick={() => {
                      setVerificationMethod("backup_code");
                      setSubmitError("");
                    }}
                    data-testid="redeem-2fa-backup"
                  >
                    <Lock size={14} aria-hidden="true" />
                    <span>2 Backup Codes</span>
                  </button>
                </div>
              </div>

              {verificationMethod === "authenticator" ? (
                <div className="field">
                  <label className="label" htmlFor="redeem-secret-key">
                    Authenticator Base32 Secret Key
                  </label>
                  <input
                    id="redeem-secret-key"
                    type="text"
                    autoComplete="off"
                    spellCheck="false"
                    className="input mono-input"
                    placeholder="e.g. JBSWY3DPEHPK3PXP"
                    value={secretKey}
                    onChange={(e) => {
                      setSecretKey(e.target.value);
                      setSubmitError("");
                    }}
                    data-testid="redeem-secret-key-input"
                  />
                  <small className="gemini-hint">
                    From Google Security → 2-Step Verification → Authenticator → &ldquo;Can&rsquo;t scan it?&rdquo;
                  </small>
                </div>
              ) : (
                <div className="gemini-backup-grid">
                  <div className="field">
                    <label className="label" htmlFor="redeem-backup-1">
                      Backup Code 1 (8 digits)
                    </label>
                    <input
                      id="redeem-backup-1"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={10}
                      className="input mono-input"
                      placeholder="12345678"
                      value={backupCode1}
                      onChange={(e) => {
                        setBackupCode1(e.target.value.replace(/[^\d\s-]/g, ""));
                        setSubmitError("");
                      }}
                      data-testid="redeem-backup-1-input"
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="redeem-backup-2">
                      Backup Code 2 (8 digits)
                    </label>
                    <input
                      id="redeem-backup-2"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={10}
                      className="input mono-input"
                      placeholder="87654321"
                      value={backupCode2}
                      onChange={(e) => {
                        setBackupCode2(e.target.value.replace(/[^\d\s-]/g, ""));
                        setSubmitError("");
                      }}
                      data-testid="redeem-backup-2-input"
                    />
                  </div>
                </div>
              )}

              <p className="gemini-security-note">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>
                  AES-256-GCM encrypted in transit &amp; storage, and permanently deleted the moment
                  your activation completes or fails.
                </span>
              </p>

              {submitError && (
                <p className="note warn" role="alert" data-testid="redeem-submit-error">
                  {submitError}
                </p>
              )}

              <button
                type="submit"
                className="btn-primary redeem-submit-btn"
                disabled={submitting}
                data-testid="redeem-submit-btn"
              >
                {submitting ? (
                  <>
                    <Loader2 size={15} className="spin" />
                    <span>Submitting activation…</span>
                  </>
                ) : (
                  <span>Submit Activation Request</span>
                )}
              </button>
            </form>
          )}
        </main>
      </div>
    </div>
  );
}
