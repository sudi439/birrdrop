import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Image as ImageIcon,
  Loader2,
  Replace,
  Upload,
  X
} from "lucide-react";
import { copyText } from "../utils/telegram.js";
import { fetchPaymentAccounts } from "../utils/api.js";

const FALLBACK_PAYMENT_ACCOUNTS = {
  Telebirr: {
    label: "Telebirr",
    accountName: "BirrDrop Digital ET",
    accountNumber: "0911 24 88 90"
  },
  CBE: {
    label: "Commercial Bank of Ethiopia",
    accountName: "BirrDrop Digital Trading",
    accountNumber: "1000482910457"
  }
};

const QUICK_AMOUNTS = [200, 500, 1000, 2000];
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Compress large mobile screenshots into a crisp, legible JPEG/WebP data URL
 * so uploads stay fast and well under serverless body limits while preserving text clarity.
 */
function prepareReceiptImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const originalDataUrl = String(reader.result || "");
      const img = new window.Image();
      img.onerror = () => reject(new Error("Invalid image file. Use JPG, PNG, or WebP."));
      img.onload = () => {
        const maxDim = 1400;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }

        // Generate a compact ~140px thumbnail for instant Admin table preview
        let thumbDataUrl = null;
        try {
          const thumbMax = 140;
          const tScale = Math.min(1, thumbMax / Math.max(img.width, img.height));
          const tCanvas = document.createElement("canvas");
          tCanvas.width = Math.max(1, Math.round(img.width * tScale));
          tCanvas.height = Math.max(1, Math.round(img.height * tScale));
          tCanvas.getContext("2d").drawImage(img, 0, 0, tCanvas.width, tCanvas.height);
          thumbDataUrl = tCanvas.toDataURL("image/jpeg", 0.7);
        } catch {
          thumbDataUrl = null;
        }

        // Keep small JPEG/PNG files as-is; convert WebP or oversized images to crisp JPEG
        // (links.et /api/verify-image specifically accepts JPEG or PNG base64).
        if (
          file.size <= 350 * 1024 &&
          (file.type === "image/jpeg" || file.type === "image/png") &&
          width === img.width &&
          height === img.height
        ) {
          resolve({
            dataUrl: originalDataUrl,
            thumbDataUrl,
            fileName: file.name || "receipt.jpg",
            sizeBytes: file.size
          });
          return;
        }

        try {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL("image/jpeg", 0.84);
          resolve({
            dataUrl: compressed,
            thumbDataUrl,
            fileName: file.name || "receipt.jpg",
            sizeBytes: file.size
          });
        } catch {
          resolve({
            dataUrl: originalDataUrl,
            thumbDataUrl,
            fileName: file.name || "receipt.jpg",
            sizeBytes: file.size
          });
        }
      };
      img.src = originalDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function formatFileSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DepositForm({ submitting, onSubmitDeposit }) {
  const [method, setMethod] = useState("Telebirr");
  const [amount, setAmount] = useState("500");
  const [referenceId, setReferenceId] = useState("");
  const [cbeSuffix, setCbeSuffix] = useState("");
  const [receiptFile, setReceiptFile] = useState(null); // { dataUrl, fileName, sizeBytes }
  const [dragOver, setDragOver] = useState(false);
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [statusBanner, setStatusBanner] = useState(null); // { state: 'checking'|'verified'|'pending'|'failed', text }
  const [paymentAccounts, setPaymentAccounts] = useState(FALLBACK_PAYMENT_ACCOUNTS);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const fileInputRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    fetchPaymentAccounts()
      .then((res) => {
        if (cancelled) return;
        const pa = res?.paymentAccounts;
        if (!pa) return;
        setPaymentAccounts({
          Telebirr: {
            label: "Telebirr",
            accountName:
              String(pa.telebirr?.accountName || "").trim() ||
              FALLBACK_PAYMENT_ACCOUNTS.Telebirr.accountName,
            accountNumber:
              String(pa.telebirr?.phoneNumber || "").trim() ||
              FALLBACK_PAYMENT_ACCOUNTS.Telebirr.accountNumber
          },
          CBE: {
            label: "Commercial Bank of Ethiopia",
            accountName:
              String(pa.cbe?.accountName || "").trim() || FALLBACK_PAYMENT_ACCOUNTS.CBE.accountName,
            accountNumber:
              String(pa.cbe?.accountNumber || "").trim() ||
              FALLBACK_PAYMENT_ACCOUNTS.CBE.accountNumber
          }
        });
      })
      .catch(() => {
        // Keep safe fallback defaults if network request fails
      })
      .finally(() => {
        if (!cancelled) setLoadingAccounts(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const account = paymentAccounts[method];

  const handleFileSelected = async (file) => {
    if (!file) return;
    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      setStatusBanner({
        state: "failed",
        text: "Unsupported file type. Please upload a JPG, PNG, or WebP screenshot."
      });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setStatusBanner({
        state: "failed",
        text: "Screenshot is too large. Maximum file size is 5 MB."
      });
      return;
    }

    try {
      const prepared = await prepareReceiptImage(file);
      setReceiptFile(prepared);
      setStatusBanner(null);
    } catch (err) {
      setStatusBanner({ state: "failed", text: err.message });
    }
  };

  // Allow pasting a receipt screenshot directly from clipboard (desktop / mobile)
  useEffect(() => {
    const onPaste = (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleFileSelected(file);
            break;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const handleCopyAccount = async () => {
    const clean = account.accountNumber.replace(/\s+/g, "");
    const ok = await copyText(clean);
    if (ok) {
      setCopiedAccount(true);
      window.setTimeout(() => setCopiedAccount(false), 1800);
    }
  };

  const clearScreenshot = () => {
    setReceiptFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      setStatusBanner({ state: "failed", text: "Enter a valid deposit amount in ETB." });
      return;
    }

    const cleanRef = referenceId.trim();
    if (!cleanRef && !receiptFile) {
      setStatusBanner({
        state: "failed",
        text: "Paste a receipt reference/link or attach a receipt screenshot."
      });
      return;
    }

    setStatusBanner({
      state: "checking",
      text: "Checking receipt (Phase 1)…"
    });

    try {
      const res = await onSubmitDeposit({
        amount: num,
        method,
        referenceId: cleanRef,
        cbeAccountSuffix: method === "CBE" ? cbeSuffix.replace(/\D+/g, "").slice(-8) : "",
        receiptImage: receiptFile
          ? {
              dataUrl: receiptFile.dataUrl,
              thumbDataUrl: receiptFile.thumbDataUrl || null,
              fileName: receiptFile.fileName
            }
          : null
      });

      const vState = res?.verification?.state || "pending_review";
      const vMessage = res?.verification?.message;

      if (vState === "phase1_passed") {
        setStatusBanner({
          state: "passed",
          title: "Passed Phase 1 · Awaiting manual review",
          text: vMessage || "Receipt verified (Phase 1 passed) — awaiting manual approval."
        });
        setReferenceId("");
        setCbeSuffix("");
        clearScreenshot();
      } else if (vState === "config_missing") {
        setStatusBanner({
          state: "pending",
          title: "Saved for manual review · Automated check not configured",
          text:
            res?.warning ||
            vMessage ||
            "Automated verification is not configured on the server. Your deposit is queued for manual review."
        });
        setReferenceId("");
        setCbeSuffix("");
        clearScreenshot();
      } else if (vState === "bank_timeout") {
        setStatusBanner({
          state: "pending",
          title: "Bank timed out · Saved for manual review",
          text: vMessage || "Bank verification timed out — your deposit has been saved for manual review."
        });
        setReferenceId("");
        setCbeSuffix("");
        clearScreenshot();
      } else if (vState === "failed") {
        setStatusBanner({
          state: "failed",
          title: "Verification failed",
          text: vMessage || "Please double-check your receipt reference or link."
        });
      } else {
        setStatusBanner({
          state: "pending",
          title: "Queued for manual review",
          text: vMessage || "Deposit saved for manual review."
        });
        setReferenceId("");
        setCbeSuffix("");
        clearScreenshot();
      }
    } catch (err) {
      setStatusBanner({
        state: "failed",
        title: "Verification failed",
        text: err.message || "Could not verify deposit. Please double-check and try again."
      });
    }
  };

  return (
    <div className="wlt-deposit-stack">
      {/* 2. Payment Method Selector */}
      <div className="wlt-segment" role="tablist" aria-label="Payment method">
        {["Telebirr", "CBE"].map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={method === m}
            className={`wlt-segment-btn ${method === m ? "on" : ""}`}
            onClick={() => {
              setMethod(m);
              setStatusBanner(null);
            }}
            data-testid={`wallet-method-${m.toLowerCase()}`}
          >
            {m}
          </button>
        ))}
      </div>

      {/* 3. Transfer Instructions */}
      <div className="wlt-account-row">
        <div className="wlt-account-meta">
          <span className="wlt-account-kicker">Send to {account.label}</span>
          <span className="wlt-account-num" data-testid="wallet-account-number">
            {loadingAccounts ? "Loading account…" : account.accountNumber}
          </span>
          <span className="wlt-account-name">
            {loadingAccounts ? "Fetching receiving details" : account.accountName}
          </span>
        </div>
        <button
          type="button"
          className="wlt-copy-btn"
          disabled={loadingAccounts}
          onClick={handleCopyAccount}
          data-testid="wallet-copy-account"
        >
          {copiedAccount ? <Check size={13} strokeWidth={2.5} /> : <Copy size={13} strokeWidth={2.2} />}
          <span>{copiedAccount ? "Copied" : "Copy"}</span>
        </button>
      </div>

      <form className="wlt-form" onSubmit={handleSubmit} noValidate>
        {/* 4. Amount Input */}
        <div className="wlt-field">
          <label className="wlt-label" htmlFor="deposit-amount">
            Amount (ETB)
          </label>
          <div className="wlt-quick-amounts" role="group" aria-label="Quick deposit amounts">
            {QUICK_AMOUNTS.map((a) => (
              <button
                key={a}
                type="button"
                className={`wlt-amt-pill ${Number(amount) === a ? "on" : ""}`}
                onClick={() => {
                  setAmount(String(a));
                  setStatusBanner(null);
                }}
              >
                {a.toLocaleString("en-US")} ETB
              </button>
            ))}
          </div>
          <div className="wlt-input-wrap">
            <input
              id="deposit-amount"
              type="number"
              min="10"
              step="1"
              inputMode="numeric"
              className="wlt-input wlt-input-amount"
              placeholder="Enter amount"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setStatusBanner(null);
              }}
              data-testid="wallet-amount-input"
            />
            <span className="wlt-input-unit">ETB</span>
          </div>
        </div>

        {/* 5. Proof of Payment */}
        <div className="wlt-field">
          <label className="wlt-label" htmlFor="deposit-ref">
            {method === "Telebirr"
              ? "Receipt link or transaction reference"
              : "CBE receipt link or FT reference"}
          </label>
          <input
            id="deposit-ref"
            type="text"
            className="wlt-input wlt-input-mono"
            placeholder={
              method === "Telebirr"
                ? "Paste Telebirr receipt URL or ref (e.g. BL84K29Q1X)"
                : "Paste CBE receipt link, v2-... ID, or FT reference"
            }
            value={referenceId}
            onChange={(e) => {
              setReferenceId(e.target.value);
              setStatusBanner(null);
            }}
            data-testid="wallet-reference-input"
          />

          {method === "CBE" && (
            <>
              <input
                id="deposit-cbe-suffix"
                type="text"
                inputMode="numeric"
                maxLength={8}
                className="wlt-input wlt-input-mono wlt-suffix-input"
                placeholder="Optional: last 8 digits of account (if pasting FT only)"
                value={cbeSuffix}
                onChange={(e) => {
                  setCbeSuffix(e.target.value.replace(/\D+/g, "").slice(0, 8));
                  setStatusBanner(null);
                }}
                data-testid="wallet-cbe-suffix-input"
              />
              <p className="wlt-helper">
                CBE screenshots often mask the account suffix — pasting the{" "}
                <strong>CBE receipt link</strong> or <strong>FT reference + last 8 account digits</strong>{" "}
                speeds up Phase 1 verification.
              </p>
            </>
          )}
        </div>

        {/* Screenshot Upload Zone */}
        <div className="wlt-field">
          <div className="wlt-label-row">
            <span className="wlt-label">Receipt screenshot</span>
            <span className="wlt-label-opt">Optional · JPG, PNG, WebP · max 5 MB</span>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="wlt-file-hidden"
            onChange={(e) => handleFileSelected(e.target.files?.[0])}
            data-testid="wallet-screenshot-input"
          />

          {!receiptFile ? (
            <button
              type="button"
              className={`wlt-dropzone ${dragOver ? "over" : ""}`}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                handleFileSelected(e.dataTransfer.files?.[0]);
              }}
              data-testid="wallet-upload-zone"
            >
              <Upload size={16} strokeWidth={2} aria-hidden="true" />
              <span className="wlt-dropzone-title">Upload or paste receipt screenshot</span>
              <span className="wlt-dropzone-sub">Tap to browse or paste from clipboard</span>
            </button>
          ) : (
            <div className="wlt-preview-box" data-testid="wallet-screenshot-preview">
              <img
                src={receiptFile.dataUrl}
                alt="Uploaded payment receipt preview"
                className="wlt-preview-thumb"
              />
              <div className="wlt-preview-meta">
                <span className="wlt-preview-name">
                  <ImageIcon size={12} aria-hidden="true" />
                  <span>{receiptFile.fileName}</span>
                </span>
                <span className="wlt-preview-size">{formatFileSize(receiptFile.sizeBytes)}</span>
                <div className="wlt-preview-actions">
                  <button
                    type="button"
                    className="wlt-mini-btn"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Replace size={12} aria-hidden="true" />
                    <span>Replace</span>
                  </button>
                  <button
                    type="button"
                    className="wlt-mini-btn danger"
                    onClick={clearScreenshot}
                  >
                    <X size={12} aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Inline Verification Status Banner */}
        {statusBanner && (
          <div
            className={`wlt-status-banner ${statusBanner.state}`}
            role={statusBanner.state === "failed" ? "alert" : "status"}
            data-testid="wallet-status-banner"
          >
            {statusBanner.state === "checking" && <Loader2 size={15} className="spin" aria-hidden="true" />}
            {statusBanner.state === "passed" && <CheckCircle2 size={15} aria-hidden="true" />}
            {statusBanner.state === "pending" && <Clock size={15} aria-hidden="true" />}
            {statusBanner.state === "failed" && <AlertCircle size={15} aria-hidden="true" />}
            <div className="wlt-status-copy">
              {statusBanner.title && <strong>{statusBanner.title}</strong>}
              <span>{statusBanner.text}</span>
            </div>
          </div>
        )}

        {/* 6. Primary CTA */}
        <button
          type="submit"
          className="wlt-submit-btn"
          disabled={submitting}
          data-testid="wallet-submit-btn"
        >
          {submitting ? (
            <>
              <Loader2 size={15} className="spin" aria-hidden="true" />
              <span>Checking receipt (Phase 1)…</span>
            </>
          ) : (
            <span>Submit for Verification</span>
          )}
        </button>
      </form>
    </div>
  );
}
