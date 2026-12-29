import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

/**
 * Reusable Hold-to-Confirm button for sensitive/irreversible actions.
 * - Supports mouse & touch via Pointer Events and keyboard via Enter / Space hold.
 * - Cancels cleanly on early release, pointerleave, pointercancel, or blur.
 * - Fires `onConfirm` at most once per completed hold and prevents duplicate submits.
 * - Flat solid left-to-right progress bar (`#f05232` for primary, neutral monochrome for danger/neutral).
 */
export default function HoldToConfirmButton({
  onConfirm,
  holdDurationMs = 950,
  variant = "primary", // "primary" | "neutral" | "danger"
  label = "Confirm",
  holdLabel = "Hold to confirm",
  loadingLabel = "Working…",
  disabled = false,
  className = "",
  title,
  "data-testid": testId,
  ariaLabel
}) {
  const [phase, setPhase] = useState("idle"); // "idle" | "holding" | "submitting"
  const rafRef = useRef(null);
  const timerRef = useRef(null);
  const startTimeRef = useRef(0);
  const holdingRef = useRef(false);
  const firedRef = useRef(false);
  const mountedRef = useRef(true);
  const fillRef = useRef(null);

  const setFillProgress = useCallback((pct) => {
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, pct))})`;
    }
  }, []);

  const cancelHold = useCallback(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    holdingRef.current = false;
    startTimeRef.current = 0;
    setFillProgress(0);
    setPhase((prev) => (prev === "holding" ? "idle" : prev));
  }, [setFillProgress]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  // Cancel if user releases pointer outside the button
  useEffect(() => {
    if (phase !== "holding") return undefined;
    const onWinUp = () => cancelHold();
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinUp);
    return () => {
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinUp);
    };
  }, [phase, cancelHold]);

  const completeHold = useCallback(async () => {
    if (firedRef.current || disabled) return;
    firedRef.current = true;
    holdingRef.current = false;
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setFillProgress(1);
    setPhase("submitting");
    try {
      await onConfirm?.();
    } finally {
      if (mountedRef.current) {
        setFillProgress(0);
        setPhase("idle");
      }
      firedRef.current = false;
    }
  }, [disabled, onConfirm, setFillProgress]);

  const startHold = useCallback(() => {
    if (disabled || phase === "submitting" || holdingRef.current || firedRef.current) return;
    holdingRef.current = true;
    startTimeRef.current = performance.now();
    setPhase("holding");

    timerRef.current = window.setTimeout(() => {
      if (holdingRef.current) completeHold();
    }, Math.max(0, holdDurationMs));

    const tick = (now) => {
      if (!holdingRef.current) return;
      const elapsed = now - startTimeRef.current;
      const progress = holdDurationMs > 0 ? elapsed / holdDurationMs : 1;
      setFillProgress(progress);
      if (elapsed >= holdDurationMs) {
        completeHold();
        return;
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [disabled, phase, holdDurationMs, setFillProgress, completeHold]);

  const handlePointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    startHold();
  };

  const handleKeyDown = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.repeat) return;
    e.preventDefault();
    startHold();
  };

  const handleKeyUp = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (holdingRef.current) cancelHold();
  };

  const isDisabled = disabled || phase === "submitting";
  const displayText =
    phase === "submitting" ? loadingLabel : phase === "holding" ? holdLabel : label;

  return (
    <button
      type="button"
      className={`htc-btn htc-btn--${variant} ${phase === "holding" ? "is-holding" : ""} ${className}`.trim()}
      disabled={isDisabled}
      title={title || `${label} (hold to confirm)`}
      aria-label={ariaLabel || `${label} — hold to confirm`}
      aria-busy={phase === "submitting" ? "true" : undefined}
      data-testid={testId}
      data-hold-state={phase}
      onPointerDown={handlePointerDown}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={cancelHold}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span ref={fillRef} className="htc-fill" aria-hidden="true" />
      <span className="htc-label">
        {phase === "submitting" && (
          <Loader2 size={12} className="spin" aria-hidden="true" />
        )}
        <span>{displayText}</span>
      </span>
    </button>
  );
}
