import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

export function ConfirmDialog({
  open,
  title = "Confirm action",
  message = "",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  requireText = "",
  onConfirm,
  onCancel
}) {
  const [typed, setTyped] = useState("");
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open) {
      setTyped("");
      return undefined;
    }
    const onKeyDown = (e) => {
      if (e.key === "Escape") onCancel?.();
    };
    window.addEventListener("keydown", onKeyDown);
    if (requireText) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, requireText, onCancel]);

  if (!open) return null;

  const canConfirm = !requireText || typed.trim() === requireText;

  return (
    <div
      className="adm-confirm-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="adm-confirm-title"
      data-testid="admin-confirm-modal"
      onClick={onCancel}
    >
      <div className="adm-confirm-card" onClick={(e) => e.stopPropagation()}>
        <div className="adm-confirm-head">
          <h3 id="adm-confirm-title">{title}</h3>
          <button
            type="button"
            className="adm-lightbox-close"
            onClick={onCancel}
            aria-label="Close confirmation"
          >
            <X size={16} />
          </button>
        </div>

        <p className="adm-confirm-msg">{message}</p>

        {requireText && (
          <div className="adm-confirm-input-wrap">
            <label htmlFor="adm-confirm-phrase">
              Type <code>{requireText}</code> to confirm
            </label>
            <input
              ref={inputRef}
              id="adm-confirm-phrase"
              type="text"
              className="input"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={requireText}
              autoComplete="off"
              data-testid="admin-confirm-input"
            />
          </div>
        )}

        <div className="adm-confirm-foot">
          <button
            type="button"
            className="btn-small"
            onClick={onCancel}
            data-testid="admin-confirm-cancel"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn-small ${danger ? "adm-confirm-danger" : "adm-confirm-primary"}`}
            disabled={!canConfirm}
            onClick={() => canConfirm && onConfirm?.()}
            data-testid="admin-confirm-ok"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function useConfirmDialog() {
  const [state, setState] = useState(null);
  const resolverRef = useRef(null);

  const close = useCallback((result) => {
    const fn = resolverRef.current;
    resolverRef.current = null;
    setState(null);
    if (fn) fn(Boolean(result));
  }, []);

  const confirm = useCallback((opts) => {
    const normalized = typeof opts === "string" ? { message: opts } : opts || {};
    return new Promise((resolve) => {
      resolverRef.current = resolve;
      setState(normalized);
    });
  }, []);

  const ConfirmModal = (
    <ConfirmDialog
      open={Boolean(state)}
      title={state?.title || "Confirm action"}
      message={state?.message || ""}
      confirmLabel={state?.confirmLabel || "Confirm"}
      cancelLabel={state?.cancelLabel || "Cancel"}
      danger={Boolean(state?.danger)}
      requireText={state?.requireText || ""}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
    />
  );

  return { confirm, ConfirmModal };
}
