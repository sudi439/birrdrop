import { useCallback, useEffect, useRef, useState } from "react";

export function formatAutoSyncAgo(dateOrIso, nowMs = Date.now()) {
  if (!dateOrIso) return "Pending";
  const ts = dateOrIso instanceof Date ? dateOrIso.getTime() : Date.parse(String(dateOrIso));
  if (!Number.isFinite(ts)) return "Pending";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 15) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

/**
 * Reusable rate-limit-safe auto-sync hook:
 * - Runs automatically on mount
 * - Polls gently at `intervalMs` ONLY while the tab is actively visible (`!document.hidden`)
 * - Immediately triggers a single refresh on tab focus (`visibilitychange`) or reconnect (`online`)
 * - Never overwrites good data on error; exposes `{ isSyncing, lastSyncedAt, syncNow, error }`
 */
export function useAutoSync(
  fetchFn,
  intervalMs = 60_000,
  { enabled = true, runOnMount = true, minFocusGapMs = 30_000, syncOnFocus = true } = {}
) {
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [error, setError] = useState(null);

  const fnRef = useRef(fetchFn);
  fnRef.current = fetchFn;

  const inFlightRef = useRef(false);
  const lastStartedMsRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const execute = useCallback(async ({ reason = "manual", silent = false } = {}) => {
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    lastStartedMsRef.current = Date.now();
    if (mountedRef.current) setIsSyncing(true);

    try {
      const result = await fnRef.current({ reason, silent });
      if (mountedRef.current) {
        setLastSyncedAt(new Date());
        setError(null);
      }
      return result;
    } catch (err) {
      if (mountedRef.current) {
        setError(err?.message || "Sync failed");
      }
      return null;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setIsSyncing(false);
    }
  }, []);

  const syncNow = useCallback(
    (opts = {}) => execute({ reason: "manual", silent: false, ...opts }),
    [execute]
  );

  useEffect(() => {
    if (!enabled) return undefined;

    if (runOnMount) {
      execute({ reason: "mount", silent: false });
    }

    const numericInterval = Number(intervalMs);
    const shouldPoll = Number.isFinite(numericInterval) && numericInterval > 0;
    const timer = shouldPoll
      ? window.setInterval(() => {
          if (!document.hidden && document.visibilityState === "visible") {
            execute({ reason: "interval", silent: true });
          }
        }, Math.max(10_000, numericInterval))
      : null;

    const onVisibility = () => {
      if (!syncOnFocus) return;
      if (!document.hidden && document.visibilityState === "visible") {
        if (Date.now() - lastStartedMsRef.current >= minFocusGapMs) {
          execute({ reason: "focus", silent: true });
        }
      }
    };

    const onOnline = () => {
      if (!syncOnFocus) return;
      if (!document.hidden && document.visibilityState === "visible") {
        if (Date.now() - lastStartedMsRef.current >= minFocusGapMs) {
          execute({ reason: "online", silent: true });
        }
      }
    };

    if (syncOnFocus) {
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("online", onOnline);
    }

    return () => {
      if (timer) window.clearInterval(timer);
      if (syncOnFocus) {
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("online", onOnline);
      }
    };
  }, [enabled, intervalMs, runOnMount, minFocusGapMs, syncOnFocus, execute]);

  return {
    isSyncing,
    lastSyncedAt,
    syncNow,
    error
  };
}
