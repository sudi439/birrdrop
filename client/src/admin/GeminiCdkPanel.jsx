import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  FlaskConical,
  GitMerge,
  KeyRound,
  Plus,
  RefreshCw,
  Repeat,
  Scissors,
  Sparkles,
  Trash2
} from "lucide-react";
import { adminApi } from "./adminApi.js";
import { useConfirmDialog } from "./ConfirmDialog.jsx";
import { formatAutoSyncAgo, useAutoSync } from "../utils/useAutoSync.js";

const when = (iso) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      })
    : "—";

export default function GeminiCdkPanel({ onFlash, onUnauthorized, onOrdersSynced }) {
  const { confirm, ConfirmModal } = useConfirmDialog();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncingOrders, setSyncingOrders] = useState(false);
  const [busyAction, setBusyAction] = useState("");

  // Add CDK form
  const [newCdk, setNewCdk] = useState("");
  const [newUses, setNewUses] = useState("");

  // Merge tool
  const [selectedIds, setSelectedIds] = useState([]);
  const [extraMergeKeys, setExtraMergeKeys] = useState("");

  // Split tool
  const [splitCdkId, setSplitCdkId] = useState("");
  const [splitMode, setSplitMode] = useState("quantity"); // "quantity" | "parts"
  const [splitQuantity, setSplitQuantity] = useState("2");
  const [splitParts, setSplitParts] = useState("2, 3");

  const loadStatus = useCallback(
    async (refresh = true, { silent = false } = {}) => {
      if (!silent) setLoading(true);
      try {
        const res = await adminApi.geminiManage(refresh);
        setData(res);
        setSelectedIds((prev) =>
          prev.filter((id) => (res.cdks || []).some((c) => c.id === id))
        );
        setSplitCdkId((prev) => {
          if (prev && (res.cdks || []).some((c) => c.id === prev)) return prev;
          const first = (res.cdks || []).find((c) => c.status === "active") || res.cdks?.[0];
          return first?.id || "";
        });
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        if (!silent) onFlash?.(err.message, true);
        throw err;
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onFlash, onUnauthorized]
  );

  const {
    isSyncing: gemAutoSyncing,
    lastSyncedAt: gemLastSyncedAt,
    syncNow: gemSyncNow,
    error: gemSyncError
  } = useAutoSync(({ silent }) => loadStatus(true, { silent }), 0, { syncOnFocus: false });

  const handleSyncOrders = async () => {
    setSyncingOrders(true);
    try {
      const res = await adminApi.geminiSyncAll();
      onFlash?.(`Synced Gemini batch status (${res.synced || 0} updated).`);
      await loadStatus(true);
      onOrdersSynced?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setSyncingOrders(false);
    }
  };

  const handleAddCdk = async (e) => {
    e.preventDefault();
    const clean = newCdk.trim();
    if (!clean) return;
    setBusyAction("add");
    try {
      const payload = { action: "add", cdk: clean };
      if (newUses.trim()) payload.remaining_uses = Number(newUses);
      const res = await adminApi.geminiAction(payload);
      setNewCdk("");
      setNewUses("");
      onFlash?.(`Added CDK ${res.cdk.masked} (${res.cdk.remaining_uses} uses).`);
      await loadStatus(false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setBusyAction("");
    }
  };

  const handleReplace = async (cdkRecord) => {
    const ok = await confirm({
      title: "Replace CDK?",
      message: `Replace CDK ${cdkRecord.masked} via Reseller API?\nThe old key will be permanently invalidated and swapped for a newly generated key.`,
      confirmLabel: "Replace CDK",
      danger: true
    });
    if (!ok) {
      return;
    }
    setBusyAction(`replace:${cdkRecord.id}`);
    try {
      const res = await adminApi.geminiAction({ action: "replace", cdkId: cdkRecord.id });
      onFlash?.(
        `Replaced CDK -> new key ${res.created.masked} (${res.created.remaining_uses} uses).`
      );
      await loadStatus(false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setBusyAction("");
    }
  };

  const handleRemove = async (cdkRecord) => {
    const ok = await confirm({
      title: "Remove CDK?",
      message: `Remove ${cdkRecord.masked} from the local reseller pool?`,
      confirmLabel: "Remove",
      danger: true
    });
    if (!ok) return;
    setBusyAction(`remove:${cdkRecord.id}`);
    try {
      await adminApi.geminiAction({ action: "remove", cdkId: cdkRecord.id });
      onFlash?.(`Removed ${cdkRecord.masked} from pool.`);
      await loadStatus(false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setBusyAction("");
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleMerge = async (e) => {
    e.preventDefault();
    const extraList = extraMergeKeys
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const totalCount = selectedIds.length + extraList.length;
    if (totalCount < 2 || totalCount > 100) {
      onFlash?.("Select or paste between 2 and 100 CDKs to merge.", true);
      return;
    }
    const ok = await confirm({
      title: "Merge CDKs?",
      message: `Merge ${totalCount} CDKs into a single key?\nAll input keys will be invalidated and replaced in the pool.`,
      confirmLabel: "Merge CDKs",
      danger: true
    });
    if (!ok) {
      return;
    }
    setBusyAction("merge");
    try {
      const res = await adminApi.geminiAction({
        action: "merge",
        cdkIds: selectedIds,
        cdks: extraList
      });
      setSelectedIds([]);
      setExtraMergeKeys("");
      onFlash?.(
        `Merged ${res.mergedCount} keys into ${res.created.masked} (${res.created.remaining_uses} uses).`
      );
      await loadStatus(false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setBusyAction("");
    }
  };

  const handleSplit = async (e) => {
    e.preventDefault();
    if (!splitCdkId) {
      onFlash?.("Choose a CDK from the pool to split.", true);
      return;
    }
    const payload = { action: "split", cdkId: splitCdkId };
    if (splitMode === "quantity") {
      const qty = Math.floor(Number(splitQuantity));
      if (!Number.isFinite(qty) || qty < 2) {
        onFlash?.("Split quantity must be at least 2.", true);
        return;
      }
      payload.quantity = qty;
    } else {
      const parts = splitParts
        .split(/[\s,]+/)
        .map((n) => Math.floor(Number(n)))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (parts.length < 2) {
        onFlash?.("Enter at least 2 positive part sizes (e.g. 2, 3).", true);
        return;
      }
      payload.parts = parts;
    }

    const ok = await confirm({
      title: "Split CDK?",
      message: "Split this CDK into multiple keys?\nThe original CDK will be invalidated and replaced with the newly generated child keys.",
      confirmLabel: "Split CDK",
      danger: true
    });
    if (!ok) {
      return;
    }
    setBusyAction("split");
    try {
      const res = await adminApi.geminiAction(payload);
      onFlash?.(`Split into ${res.created?.length || 0} new keys in the pool.`);
      await loadStatus(false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setBusyAction("");
    }
  };

  const handleSetSimulation = async (updates) => {
    setBusyAction("simulation");
    try {
      const res = await adminApi.geminiAction({
        action: "set_simulation",
        ...updates
      });
      onFlash?.(
        res.simulationMode
          ? `Simulation Mode ON (${res.simulatedUses} test slots · outcome: ${res.simulatedOutcome}).`
          : "Simulation Mode OFF — storefront now uses real upstream maintenance & CDK balances."
      );
      await loadStatus(false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message, true);
    } finally {
      setBusyAction("");
    }
  };

  const cdks = data?.cdks || [];
  const simulationMode = Boolean(data?.simulationMode);
  const simulatedUses = Number(data?.simulatedUses ?? 10);
  const simulatedOutcome = data?.simulatedOutcome === "failed" ? "failed" : "success";
  const maintEnabled = Boolean(
    data?.maintenance && typeof data.maintenance === "object"
      ? data.maintenance.enabled
      : data?.maintenance
  );
  const maintMessage =
    (data?.maintenance && typeof data.maintenance === "object" ? data.maintenance.message : "") ||
    data?.maintenanceMessage ||
    "";
  const queue = data?.queue || {
    pending: 0,
    processing: 0,
    retrying: 0,
    delivered: 0,
    failed: 0,
    cancelled: 0
  };

  return (
    <section className="adm-gemini" data-testid="admin-gemini-panel">
      <div className="adm-gemini-head">
        <div>
          <h2>
            <Sparkles size={17} aria-hidden="true" />
            <span>Gemini Reseller Stock &amp; CDK Tools</span>
          </h2>
          <p className="adm-sub">
            Raw CDKs are stored strictly server-side and masked here. Old keys are auto-purged on Replace, Merge, or Split.
          </p>
        </div>

        <div className="adm-gemini-actions">
          {gemSyncError ? (
            <span className="ops-autosync-pill warn" title={gemSyncError}>
              <span className="ops-autosync-dot" aria-hidden="true" />
              <span>Sync warning · retrying</span>
            </span>
          ) : gemLastSyncedAt ? (
            <span className="ops-autosync-pill">
              <span className="ops-autosync-dot" aria-hidden="true" />
              <span>Auto-synced {formatAutoSyncAgo(gemLastSyncedAt)}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="btn-small"
            disabled={loading || gemAutoSyncing}
            onClick={() => gemSyncNow()}
          >
            <RefreshCw size={13} className={loading || gemAutoSyncing ? "spin" : ""} />
            <span>{loading || gemAutoSyncing ? "Checking…" : "Check Balances"}</span>
          </button>
          <button
            type="button"
            className="btn-small solid"
            disabled={syncingOrders}
            onClick={handleSyncOrders}
          >
            <RefreshCw size={13} className={syncingOrders ? "spin" : ""} />
            <span>{syncingOrders ? "Syncing…" : "Sync Active Queue"}</span>
          </button>
        </div>
      </div>

      {maintEnabled && (
        <div className="adm-gemini-alert warn" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>Reseller API Under Maintenance:</strong>{" "}
            {maintMessage || "Storefront checkout is automatically paused."}
            {simulationMode && " (Bypassed while Simulation Mode is ON)"}
          </div>
        </div>
      )}

      {/* Simulation / Test Mode Panel */}
      <div className={`adm-sim-card ${simulationMode ? "on" : ""}`} data-testid="admin-sim-card">
        <div className="adm-sim-head">
          <div className="adm-sim-title">
            <FlaskConical size={16} aria-hidden="true" />
            <div>
              <strong>Simulation / Test Mode</strong>
              <p className="adm-sub">
                {simulationMode
                  ? "ACTIVE — Gemini Pro 3 Months shows In Stock on the bot and simulates queue → running → completion without calling bullshit.services."
                  : "Turn ON to test full 850 ETB checkout, live queue/ETA, Cancel Order, and auto-refund while upstream is in maintenance or keys are depleted."}
              </p>
            </div>
          </div>

          <button
            type="button"
            className={`btn-small ${simulationMode ? "danger" : "solid"}`}
            disabled={Boolean(busyAction)}
            onClick={() => handleSetSimulation({ enabled: !simulationMode })}
            data-testid="admin-sim-toggle"
          >
            {busyAction === "simulation"
              ? "Saving…"
              : simulationMode
              ? "Turn OFF (Go Live)"
              : "Turn ON Test Mode"}
          </button>
        </div>

        <div className="adm-sim-controls">
          <div className="adm-sim-group">
            <span>Simulated Result (~36s):</span>
            <button
              type="button"
              className={`adm-pill ${simulatedOutcome === "success" ? "on" : ""}`}
              disabled={Boolean(busyAction)}
              onClick={() => handleSetSimulation({ simulatedOutcome: "success" })}
            >
              Success (Delivered)
            </button>
            <button
              type="button"
              className={`adm-pill ${simulatedOutcome === "failed" ? "on" : ""}`}
              disabled={Boolean(busyAction)}
              onClick={() => handleSetSimulation({ simulatedOutcome: "failed" })}
            >
              Fail (wrong_password + Refund)
            </button>
          </div>

          <div className="adm-sim-group">
            <span>
              Test Slots Left: <strong>{simulatedUses}</strong>
            </span>
            <button
              type="button"
              className="btn-small"
              disabled={Boolean(busyAction)}
              onClick={() => handleSetSimulation({ simulatedUses: 10 })}
            >
              Reset to 10
            </button>
          </div>
        </div>
      </div>

      <div className="adm-gemini-kpis">
        <div className={`adm-kpi ${(data?.totalRemainingUses ?? 0) === 0 ? "hot" : "good"}`}>
          <span>Remaining CDK Uses</span>
          <b>{data ? data.totalRemainingUses : "–"}</b>
        </div>
        <div className="adm-kpi">
          <span>API Status</span>
          <b className={maintEnabled ? "txt-warn" : "txt-good"}>
            {!data ? "–" : maintEnabled ? "Maintenance" : data.apiReachable ? "Online" : "Unreachable"}
          </b>
        </div>
        <div className={`adm-kpi ${queue.pending > 0 ? "hot" : ""}`}>
          <span>Pending Queue</span>
          <b>{queue.pending}</b>
        </div>
        <div className={`adm-kpi ${queue.processing > 0 ? "info" : ""}`}>
          <span>Activating</span>
          <b>{queue.processing}</b>
        </div>
        <div className={`adm-kpi ${queue.retrying > 0 ? "hot" : ""}`}>
          <span>Retrying (202/429)</span>
          <b>{queue.retrying}</b>
        </div>
        <div className="adm-kpi">
          <span>Delivered / Failed</span>
          <b>
            {queue.delivered} / {queue.failed}
          </b>
        </div>
      </div>

      {/* CDK Pool Table */}
      <div className="adm-gemini-card">
        <div className="adm-gemini-card-head">
          <h3>
            <KeyRound size={15} aria-hidden="true" />
            <span>CDK Pool ({cdks.length})</span>
          </h3>
          {data?.hasEnvFallback && (
            <span className="tag good">ENV GEMINI_3M_CDK configured</span>
          )}
        </div>

        {cdks.length === 0 ? (
          <p className="adm-empty">
            No CDKs in the reseller pool yet. Add a CDK below or set <code>GEMINI_3M_CDK</code> in Vercel env vars.
          </p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>Merge</th>
                  <th>Key (Masked)</th>
                  <th>Source</th>
                  <th className="num">Uses Left</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {cdks.map((c) => {
                  const checked = selectedIds.includes(c.id);
                  const isInactive = c.status === "inactive";
                  return (
                    <tr key={c.id} className={checked ? "adm-row-hot" : ""}>
                      <td>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isInactive}
                          onChange={() => toggleSelect(c.id)}
                          aria-label={`Select ${c.masked} for merge`}
                        />
                      </td>
                      <td>
                        <code>{c.masked}</code>
                        <div className="adm-sub">{c.id}</div>
                      </td>
                      <td>
                        <span className="adm-sub">{c.source || "pool"}</span>
                      </td>
                      <td className="num strong">{c.remaining_uses}</td>
                      <td>
                        <span className={`tag ${c.status === "active" ? "good" : isInactive ? "wait" : "bad"}`}>
                          {c.status}
                        </span>
                      </td>
                      <td className="adm-sub">{when(c.updated_at)}</td>
                      <td className="adm-actions">
                        {!isInactive && (
                          <button
                            type="button"
                            className="btn-small"
                            disabled={Boolean(busyAction)}
                            onClick={() => handleReplace(c)}
                            title="Replace via POST /cdk/replace"
                          >
                            <Repeat size={12} />
                            <span>{busyAction === `replace:${c.id}` ? "Replacing…" : "Replace"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-small danger"
                          disabled={Boolean(busyAction)}
                          onClick={() => handleRemove(c)}
                          title="Remove from pool"
                        >
                          <Trash2 size={12} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* CDK Action Tools Grid: Add, Merge, Split */}
      <div className="adm-gemini-tools">
        {/* 1. Add CDK */}
        <form className="adm-gemini-card" onSubmit={handleAddCdk}>
          <div className="adm-gemini-card-head">
            <h3>
              <Plus size={15} aria-hidden="true" />
              <span>Add CDK to Pool</span>
            </h3>
          </div>
          <p className="adm-sub">
            Checks live balance via <code>GET /balance</code> and stores the key server-side.
          </p>
          <div className="field">
            <label className="label" htmlFor="adm-add-cdk">
              Reseller CDK
            </label>
            <input
              id="adm-add-cdk"
              type="password"
              autoComplete="off"
              className="input"
              placeholder="Paste reseller CDK…"
              value={newCdk}
              onChange={(e) => setNewCdk(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="adm-add-uses">
              Fallback Uses (optional)
            </label>
            <input
              id="adm-add-uses"
              type="number"
              min="1"
              className="input"
              placeholder="Auto-detected from /balance"
              value={newUses}
              onChange={(e) => setNewUses(e.target.value)}
            />
          </div>
          <button
            type="submit"
            className="btn-small solid adm-tool-btn"
            disabled={Boolean(busyAction) || !newCdk.trim()}
          >
            {busyAction === "add" ? "Validating…" : "Add CDK"}
          </button>
        </form>

        {/* 2. Merge CDKs */}
        <form className="adm-gemini-card" onSubmit={handleMerge}>
          <div className="adm-gemini-card-head">
            <h3>
              <GitMerge size={15} aria-hidden="true" />
              <span>Merge 2–100 CDKs</span>
            </h3>
          </div>
          <p className="adm-sub">
            Select checkboxes above ({selectedIds.length} selected) and/or paste extra CDKs below. Calls{" "}
            <code>POST /cdk/merge</code> and replaces old keys.
          </p>
          <div className="field">
            <label className="label" htmlFor="adm-merge-extra">
              Extra CDKs (one per line, optional)
            </label>
            <textarea
              id="adm-merge-extra"
              rows={3}
              className="input adm-textarea"
              placeholder="Paste additional keys separated by newline or comma…"
              value={extraMergeKeys}
              onChange={(e) => setExtraMergeKeys(e.target.value)}
            />
          </div>
          <button
            type="submit"
            className="btn-small solid adm-tool-btn"
            disabled={Boolean(busyAction)}
          >
            {busyAction === "merge" ? "Merging…" : "Merge Selected Keys"}
          </button>
        </form>

        {/* 3. Split CDK */}
        <form className="adm-gemini-card" onSubmit={handleSplit}>
          <div className="adm-gemini-card-head">
            <h3>
              <Scissors size={15} aria-hidden="true" />
              <span>Split CDK</span>
            </h3>
          </div>
          <p className="adm-sub">
            Calls <code>POST /cdk/split</code> by equal <code>quantity</code> or custom <code>parts</code>, replacing the parent key.
          </p>
          <div className="field">
            <label className="label" htmlFor="adm-split-target">
              Target Pool CDK
            </label>
            <select
              id="adm-split-target"
              className="input"
              value={splitCdkId}
              onChange={(e) => setSplitCdkId(e.target.value)}
            >
              <option value="">Choose a CDK…</option>
              {cdks
                .filter((c) => c.status !== "inactive")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.masked} ({c.remaining_uses} uses)
                  </option>
                ))}
            </select>
          </div>

          <div className="adm-split-mode">
            <button
              type="button"
              className={`adm-pill ${splitMode === "quantity" ? "on" : ""}`}
              onClick={() => setSplitMode("quantity")}
            >
              By Quantity
            </button>
            <button
              type="button"
              className={`adm-pill ${splitMode === "parts" ? "on" : ""}`}
              onClick={() => setSplitMode("parts")}
            >
              By Parts
            </button>
          </div>

          {splitMode === "quantity" ? (
            <div className="field">
              <label className="label" htmlFor="adm-split-qty">
                Quantity (number of child keys)
              </label>
              <input
                id="adm-split-qty"
                type="number"
                min="2"
                className="input"
                value={splitQuantity}
                onChange={(e) => setSplitQuantity(e.target.value)}
              />
            </div>
          ) : (
            <div className="field">
              <label className="label" htmlFor="adm-split-parts">
                Parts (comma-separated uses)
              </label>
              <input
                id="adm-split-parts"
                type="text"
                className="input"
                placeholder="e.g. 2, 3, 5"
                value={splitParts}
                onChange={(e) => setSplitParts(e.target.value)}
              />
            </div>
          )}

          <button
            type="submit"
            className="btn-small solid adm-tool-btn"
            disabled={Boolean(busyAction) || !splitCdkId}
          >
            {busyAction === "split" ? "Splitting…" : "Split CDK"}
          </button>
        </form>
      </div>
      {ConfirmModal}
    </section>
  );
}
