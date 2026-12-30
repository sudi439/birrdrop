import { useEffect, useMemo, useState } from "react";
import { useConfirmDialog } from "./ConfirmDialog.jsx";
import {
  Ban,
  Check,
  Copy,
  ExternalLink,
  FileDown,
  Image as ImageIcon,
  Loader2,
  Minus,
  Plus,
  Search,
  ShieldCheck,
  X
} from "lucide-react";
import { downloadBuyersReportPdf } from "./exportAdminReportsPdf.js";

const etb = (n) => `${Number(n || 0).toLocaleString("en-US")} ETB`;

const formatDateTime = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
};

const formatShortDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
};

const getDisplayName = (u) =>
  [u?.firstName, u?.lastName].filter(Boolean).join(" ").trim() || u?.username || "Buyer";

const ORDER_STATUS_META = {
  Delivered: { label: "Delivered", tone: "good" },
  Refunded: { label: "Refunded", tone: "bad" },
  Processing: { label: "Processing", tone: "warn" },
  pending_approval: { label: "Processing", tone: "warn" },
  "Pending Fulfillment": { label: "Processing", tone: "warn" },
  approved_failed: { label: "Processing", tone: "bad" },
  "Manual Review": { label: "Processing", tone: "warn" }
};

const DEPOSIT_STATUS_META = {
  approved: { label: "Approved", tone: "good" },
  pending: { label: "Pending", tone: "warn" },
  pending_review: { label: "Pending", tone: "warn" },
  rejected: { label: "Rejected", tone: "bad" }
};

export default function BuyersHub({
  users = [],
  orders = [],
  deposits = [],
  onAdjustBalance,
  onToggleBlock,
  onViewProof
}) {
  const { confirm, ConfirmModal } = useConfirmDialog();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all"); // all | balance | orders | blocked
  const [sortBy, setSortBy] = useState("spent"); // spent | balance | orders | newest
  const [copiedId, setCopiedId] = useState(null);
  const [selectedUserId, setSelectedUserId] = useState(null);
  const [drawerTab, setDrawerTab] = useState("orders"); // orders | wallet
  const [adjustType, setAdjustType] = useState("credit"); // credit | debit
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustError, setAdjustError] = useState("");
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Close drawer on Escape
  useEffect(() => {
    if (!selectedUserId) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !adjustBusy && !blockBusy) {
        setSelectedUserId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedUserId, adjustBusy, blockBusy]);

  // Reset form state whenever a different buyer is opened
  useEffect(() => {
    setDrawerTab("orders");
    setAdjustType("credit");
    setAdjustAmount("");
    setAdjustNote("");
    setAdjustError("");
  }, [selectedUserId]);

  // Enrich each user from live orders/deposits props so summary/drawer stay 100% synced
  const enrichedUsers = useMemo(() => {
    const ordersByUser = new Map();
    for (const o of orders) {
      const k = String(o.telegramId);
      if (!ordersByUser.has(k)) ordersByUser.set(k, []);
      ordersByUser.get(k).push(o);
    }
    const depositsByUser = new Map();
    for (const d of deposits) {
      const k = String(d.telegramId);
      if (!depositsByUser.has(k)) depositsByUser.set(k, []);
      depositsByUser.get(k).push(d);
    }

    return users.map((u) => {
      const tid = String(u.telegramId);
      const uOrders = ordersByUser.get(tid) || [];
      const uDeposits = depositsByUser.get(tid) || [];
      const deliveredCount =
        typeof u.deliveredOrdersCount === "number"
          ? u.deliveredOrdersCount
          : uOrders.filter((o) => o.status === "Delivered").length;
      const totalOrders = typeof u.ordersCount === "number" ? u.ordersCount : uOrders.length;
      const totalSpent =
        typeof u.totalSpent === "number"
          ? u.totalSpent
          : uOrders
              .filter((o) => o.status !== "Refunded")
              .reduce((s, o) => s + Number(o.priceEtb || 0), 0);
      const totalDeposited =
        typeof u.totalDeposited === "number"
          ? u.totalDeposited
          : uDeposits
              .filter((d) => d.status === "approved")
              .reduce((s, d) => s + Number(d.amount || 0), 0);

      return {
        ...u,
        telegramId: tid,
        displayName: getDisplayName(u),
        walletBalance: Number(u.walletBalance || 0),
        isBlocked: Boolean(u.isBlocked),
        ordersCount: totalOrders,
        deliveredOrdersCount: deliveredCount,
        totalSpent: Number(totalSpent || 0),
        totalDeposited: Number(totalDeposited || 0),
        transactions: Array.isArray(u.transactions) ? u.transactions : [],
        _orders: uOrders,
        _deposits: uDeposits
      };
    });
  }, [users, orders, deposits]);

  // 1. Top Summary Strip metrics
  const summaryStats = useMemo(() => {
    let activeCount = 0;
    let totalLiability = 0;
    let hasBalanceCount = 0;
    let hasOrdersCount = 0;
    let blockedCount = 0;

    for (const u of enrichedUsers) {
      if (u.deliveredOrdersCount >= 1) activeCount++;
      if (u.walletBalance > 0) {
        totalLiability += u.walletBalance;
        hasBalanceCount++;
      }
      if (u.ordersCount > 0) hasOrdersCount++;
      if (u.isBlocked) blockedCount++;
    }

    return {
      totalBuyers: enrichedUsers.length,
      activeBuyers: activeCount,
      totalLiability: Number(totalLiability.toFixed(2)),
      hasBalanceCount,
      hasOrdersCount,
      blockedCount
    };
  }, [enrichedUsers]);

  // 2. Filtered & Sorted Buyer List
  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const cleanHandle = q.replace(/^@/, "");

    const list = enrichedUsers.filter((u) => {
      if (filter === "balance" && u.walletBalance <= 0) return false;
      if (filter === "orders" && u.ordersCount <= 0) return false;
      if (filter === "blocked" && !u.isBlocked) return false;

      if (!q) return true;
      return (
        u.telegramId.toLowerCase().includes(cleanHandle) ||
        String(u.username || "").toLowerCase().includes(cleanHandle) ||
        u.displayName.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === "spent") {
        if (b.totalSpent !== a.totalSpent) return b.totalSpent - a.totalSpent;
        return b.ordersCount - a.ordersCount;
      }
      if (sortBy === "balance") {
        if (b.walletBalance !== a.walletBalance) return b.walletBalance - a.walletBalance;
        return b.totalSpent - a.totalSpent;
      }
      if (sortBy === "orders") {
        if (b.ordersCount !== a.ordersCount) return b.ordersCount - a.ordersCount;
        return b.totalSpent - a.totalSpent;
      }
      // newest
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    });
  }, [enrichedUsers, search, filter, sortBy]);

  const selectedBuyer = useMemo(
    () =>
      selectedUserId
        ? enrichedUsers.find((u) => String(u.telegramId) === String(selectedUserId)) || null
        : null,
    [enrichedUsers, selectedUserId]
  );

  // Combined Deposits + Manual Wallet Adjustments timeline for selected buyer
  const walletHistory = useMemo(() => {
    if (!selectedBuyer) return [];
    const items = [];

    for (const d of selectedBuyer._deposits || []) {
      const meta = DEPOSIT_STATUS_META[d.status] || { label: d.status || "Deposit", tone: "muted" };
      items.push({
        id: `dep:${d.id}`,
        kind: "deposit",
        amount: Number(d.amount || 0),
        sign: "+",
        title: `${d.method || "Telebirr"} Deposit`,
        referenceId: d.referenceId || "",
        note: d.linksEtAudit?.summary || "",
        statusLabel: meta.label,
        statusTone: meta.tone,
        createdAt: d.createdAt,
        rawDeposit: d
      });
    }

    for (const tx of selectedBuyer.transactions || []) {
      const isCredit = tx.type === "credit";
      items.push({
        id: `tx:${tx.id || tx.createdAt}`,
        kind: "adjustment",
        amount: Number(tx.amount || 0),
        sign: isCredit ? "+" : "−",
        title: isCredit ? "Admin Credit" : "Admin Debit",
        referenceId: tx.id || "",
        note: tx.note || (isCredit ? "Manual credit" : "Manual debit"),
        statusLabel: isCredit ? "Credit" : "Debit",
        statusTone: isCredit ? "good" : "bad",
        createdAt: tx.createdAt,
        rawDeposit: null
      });
    }

    return items.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }, [selectedBuyer]);

  const handleCopyId = (e, telegramId) => {
    e.stopPropagation();
    const text = String(telegramId || "");
    if (!text) return;
    try {
      navigator.clipboard?.writeText(text);
    } catch {
      // Ignore clipboard permission errors
    }
    setCopiedId(text);
    window.clearTimeout(window.__admCopyBuyerId);
    window.__admCopyBuyerId = window.setTimeout(() => setCopiedId(null), 1600);
  };

  const handleSubmitBalance = async (e) => {
    e.preventDefault();
    if (!selectedBuyer || adjustBusy || !onAdjustBalance) return;
    const num = Number(adjustAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setAdjustError("Enter a valid positive ETB amount.");
      return;
    }
    if (adjustType === "debit" && num > selectedBuyer.walletBalance) {
      setAdjustError(
        `Cannot debit ${etb(num)} — current balance is ${etb(selectedBuyer.walletBalance)}.`
      );
      return;
    }

    setAdjustError("");
    setAdjustBusy(true);
    try {
      await onAdjustBalance(selectedBuyer, {
        type: adjustType,
        amount: num,
        note: adjustNote.trim()
      });
      setAdjustAmount("");
      setAdjustNote("");
    } catch (err) {
      setAdjustError(err?.message || "Could not adjust balance.");
    } finally {
      setAdjustBusy(false);
    }
  };

  const handleToggleUserBlock = async () => {
    if (!selectedBuyer || blockBusy || !onToggleBlock) return;
    const nextBlocked = !selectedBuyer.isBlocked;
    const confirmMsg = nextBlocked
      ? `Block ${selectedBuyer.displayName} (ID: ${selectedBuyer.telegramId})?\n\nBlocked buyers cannot submit new deposit requests or place orders in the store.`
      : `Unblock ${selectedBuyer.displayName} (ID: ${selectedBuyer.telegramId})?\n\nThey will be able to deposit and place orders again.`;
    const ok = await confirm({
      title: nextBlocked ? "Block buyer?" : "Unblock buyer?",
      message: confirmMsg,
      confirmLabel: nextBlocked ? "Block buyer" : "Unblock buyer",
      danger: nextBlocked
    });
    if (!ok) return;

    setBlockBusy(true);
    try {
      await onToggleBlock(selectedBuyer, nextBlocked);
    } finally {
      setBlockBusy(false);
    }
  };

  const handleExportBuyersPdf = async () => {
    if (exportingPdf || filteredUsers.length === 0) return;
    setExportingPdf(true);
    try {
      const labelMap = {
        all: "All Buyers",
        balance: "Has Balance (> 0 ETB)",
        orders: "Has Orders",
        blocked: "Blocked"
      };
      await downloadBuyersReportPdf({
        buyers: filteredUsers,
        filterLabel: search.trim()
          ? `${labelMap[filter] || filter} · Search "${search.trim()}"`
          : labelMap[filter] || filter
      });
    } catch {
      // Non-fatal
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div className="buy-hub" data-testid="admin-buyers-hub">
      {/* 1. Compact 3-Card Top Summary Strip */}
      <section className="buy-summary-grid" aria-label="Buyer overview metrics">
        <div className="ops-kpi-card" data-testid="buyers-kpi-total">
          <span className="ops-kpi-label">Total Buyers</span>
          <strong className="ops-kpi-value">
            {summaryStats.totalBuyers.toLocaleString("en-US")}
          </strong>
          <span className="ops-kpi-sub">
            {summaryStats.blockedCount > 0
              ? `${summaryStats.blockedCount} blocked`
              : "All accounts active"}
          </span>
        </div>

        <div className="ops-kpi-card" data-testid="buyers-kpi-active">
          <span className="ops-kpi-label">Active Buyers</span>
          <strong className="ops-kpi-value">
            {summaryStats.activeBuyers.toLocaleString("en-US")}
          </strong>
          <span className="ops-kpi-sub">≥ 1 delivered order</span>
        </div>

        <div className="ops-kpi-card" data-testid="buyers-kpi-liability">
          <span className="ops-kpi-label">Total Wallet Liability</span>
          <strong className="ops-kpi-value">{etb(summaryStats.totalLiability)}</strong>
          <span className="ops-kpi-sub">
            {summaryStats.hasBalanceCount} funded {summaryStats.hasBalanceCount === 1 ? "wallet" : "wallets"}
          </span>
        </div>
      </section>

      {/* 2. Search, Filter & Sort Bar */}
      <section className="ops-card buy-controls-card" aria-label="Search and filter buyers">
        <div className="buy-toolbar-top">
          <div className="ops-search-input-wrap buy-search-wrap">
            <Search size={15} className="ops-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="ops-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by Telegram User ID, @username, or display name…"
              data-testid="buyers-search-input"
            />
            {search && (
              <button
                type="button"
                className="ops-search-clear"
                onClick={() => setSearch("")}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <label className="buy-sort-wrap">
            <span>Sort</span>
            <select
              className="buy-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              data-testid="buyers-sort-select"
            >
              <option value="spent">Most Spent</option>
              <option value="balance">Highest Balance</option>
              <option value="orders">Most Orders</option>
              <option value="newest">Newest</option>
            </select>
          </label>

          <button
            type="button"
            className="btn-small adm-export-btn"
            disabled={exportingPdf || filteredUsers.length === 0}
            onClick={handleExportBuyersPdf}
            data-testid="buyers-export-pdf-btn"
          >
            {exportingPdf ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <FileDown size={13} aria-hidden="true" />
            )}
            <span>{exportingPdf ? "Exporting…" : "Export PDF"}</span>
          </button>
        </div>

        <div className="buy-filter-pills" role="group" aria-label="Buyer filters">
          {[
            ["all", "All", summaryStats.totalBuyers],
            ["balance", "Has Balance (> 0 ETB)", summaryStats.hasBalanceCount],
            ["orders", "Has Orders", summaryStats.hasOrdersCount],
            ["blocked", "Blocked", summaryStats.blockedCount]
          ].map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              className={`ops-tab ${filter === key ? "on" : ""}`}
              onClick={() => setFilter(key)}
              data-testid={`buyers-filter-${key}`}
            >
              <span>{label}</span>
              <span className={`ops-tab-count ${key === "blocked" && count > 0 ? "hot" : ""}`}>
                {count}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* 3. Buyer List (Flat cards on mobile / compact rows on desktop) */}
      <section className="ops-card buy-list-card" aria-label="Buyers list">
        <div className="ops-card-head compact">
          <div className="ops-card-title-group">
            <h2>Buyers</h2>
            <p>
              Showing {filteredUsers.length} of {enrichedUsers.length} registered buyers. Click any
              buyer to inspect history or adjust wallet.
            </p>
          </div>
        </div>

        {filteredUsers.length === 0 ? (
          <div className="ops-empty" data-testid="buyers-empty">
            <span>
              {enrichedUsers.length === 0
                ? "No buyers registered yet."
                : "No buyers match your current search or filter."}
            </span>
          </div>
        ) : (
          <>
            <div className="buy-desktop-head" aria-hidden="true">
              <span>Buyer</span>
              <span className="num">Wallet Balance</span>
              <span className="num">Total Spent</span>
              <span className="num">Orders</span>
            </div>

            <div className="buy-list">
              {filteredUsers.map((u) => {
                const isVip = u.deliveredOrdersCount >= 3;
                const isSelected = selectedUserId === u.telegramId;
                return (
                  <div
                    key={u.telegramId}
                    role="button"
                    tabIndex={0}
                    className={`buy-row ${u.isBlocked ? "blocked" : ""} ${isSelected ? "selected" : ""}`}
                    onClick={() => setSelectedUserId(u.telegramId)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedUserId(u.telegramId);
                      }
                    }}
                    data-testid={`buyer-row-${u.telegramId}`}
                  >
                    <div className="buy-identity">
                      <div className="buy-name-line">
                        <strong className="buy-name">{u.displayName}</strong>
                        {u.username && <span className="buy-handle">@{u.username}</span>}
                        {u.isBlocked && (
                          <span className="buy-pill bad" data-testid={`buyer-blocked-badge-${u.telegramId}`}>
                            Blocked
                          </span>
                        )}
                        {isVip && !u.isBlocked && (
                          <span className="buy-pill vip">Repeat Buyer</span>
                        )}
                      </div>
                      <div className="buy-id-line">
                        <span className="ops-muted">ID</span>
                        <code>{u.telegramId}</code>
                        <button
                          type="button"
                          className="buy-copy-btn"
                          onClick={(e) => handleCopyId(e, u.telegramId)}
                          title="Copy Telegram ID"
                          data-testid={`buyer-copy-id-${u.telegramId}`}
                        >
                          {copiedId === u.telegramId ? (
                            <>
                              <Check size={11} aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy size={11} aria-hidden="true" />
                              <span>Copy ID</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="buy-metrics">
                      <div className="buy-metric">
                        <span className="buy-metric-label">Wallet</span>
                        <strong
                          className={`buy-balance ${u.walletBalance > 0 ? "positive" : ""}`}
                          data-testid={`buyer-balance-${u.telegramId}`}
                        >
                          {etb(u.walletBalance)}
                        </strong>
                      </div>
                      <div className="buy-metric">
                        <span className="buy-metric-label">Spent</span>
                        <strong className="buy-num">{etb(u.totalSpent)}</strong>
                      </div>
                      <div className="buy-metric">
                        <span className="buy-metric-label">Orders</span>
                        <strong className="buy-num">{u.ordersCount}</strong>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* 4. Interactive Buyer Detail Drawer */}
      {selectedBuyer && (
        <div
          className="buy-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Buyer details for ${selectedBuyer.displayName}`}
          onClick={() => {
            if (!adjustBusy && !blockBusy) setSelectedUserId(null);
          }}
          data-testid="buyer-detail-drawer"
        >
          <aside className="buy-drawer" onClick={(e) => e.stopPropagation()}>
            {/* Drawer Header */}
            <div className="buy-drawer-head">
              <div className="buy-drawer-title">
                <div className="buy-name-line">
                  <h2>{selectedBuyer.displayName}</h2>
                  {selectedBuyer.isBlocked && <span className="buy-pill bad">Blocked</span>}
                  {selectedBuyer.deliveredOrdersCount >= 3 && !selectedBuyer.isBlocked && (
                    <span className="buy-pill vip">Repeat Buyer</span>
                  )}
                </div>
                <div className="buy-drawer-sub">
                  {selectedBuyer.username && <span>@{selectedBuyer.username} · </span>}
                  <span>ID </span>
                  <code>{selectedBuyer.telegramId}</code>
                  <button
                    type="button"
                    className="buy-copy-btn"
                    onClick={(e) => handleCopyId(e, selectedBuyer.telegramId)}
                  >
                    {copiedId === selectedBuyer.telegramId ? (
                      <>
                        <Check size={11} aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={11} aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <span> · Joined {formatShortDate(selectedBuyer.createdAt)}</span>
                </div>
              </div>
              <div className="buy-drawer-head-actions">
                {selectedBuyer.username && (
                  <a
                    href={`https://t.me/${encodeURIComponent(selectedBuyer.username)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ops-btn ops-btn-sm"
                    data-testid="buyer-message-telegram"
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                    <span>Message on Telegram</span>
                  </a>
                )}
                <button
                  type="button"
                  className="adm-lightbox-close"
                  onClick={() => setSelectedUserId(null)}
                  disabled={adjustBusy || blockBusy}
                  aria-label="Close buyer details"
                  data-testid="buyer-drawer-close"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="buy-drawer-body">
              {/* Quick Stats Row */}
              <div className="buy-drawer-stats">
                <div className="buy-stat-tile">
                  <span>Current Balance</span>
                  <strong
                    className={selectedBuyer.walletBalance > 0 ? "accent" : ""}
                    data-testid="drawer-buyer-balance"
                  >
                    {etb(selectedBuyer.walletBalance)}
                  </strong>
                </div>
                <div className="buy-stat-tile">
                  <span>Total Deposited</span>
                  <strong>{etb(selectedBuyer.totalDeposited)}</strong>
                </div>
                <div className="buy-stat-tile">
                  <span>Total Spent</span>
                  <strong>{etb(selectedBuyer.totalSpent)}</strong>
                </div>
                <div className="buy-stat-tile">
                  <span>Total Orders</span>
                  <strong>{selectedBuyer.ordersCount}</strong>
                </div>
              </div>

              {/* Quick Admin Actions */}
              <div className="buy-actions-grid">
                {/* 1. Adjust Balance Control */}
                <form
                  className="buy-action-box"
                  onSubmit={handleSubmitBalance}
                  data-testid="drawer-adjust-balance-form"
                >
                  <div className="buy-action-head">
                    <h3>Adjust Balance</h3>
                    <div className="ops-seg" role="group" aria-label="Adjustment type">
                      <button
                        type="button"
                        className={`ops-seg-btn ${adjustType === "credit" ? "on" : ""}`}
                        onClick={() => {
                          setAdjustType("credit");
                          setAdjustError("");
                        }}
                        disabled={adjustBusy}
                        data-testid="drawer-adjust-type-credit"
                      >
                        <Plus size={11} aria-hidden="true" /> Credit
                      </button>
                      <button
                        type="button"
                        className={`ops-seg-btn ${adjustType === "debit" ? "on" : ""}`}
                        onClick={() => {
                          setAdjustType("debit");
                          setAdjustError("");
                        }}
                        disabled={adjustBusy}
                        data-testid="drawer-adjust-type-debit"
                      >
                        <Minus size={11} aria-hidden="true" /> Debit
                      </button>
                    </div>
                  </div>

                  <div className="buy-adjust-fields">
                    <input
                      type="number"
                      min="1"
                      step="any"
                      className="buy-input mono"
                      value={adjustAmount}
                      onChange={(e) => {
                        setAdjustAmount(e.target.value);
                        if (adjustError) setAdjustError("");
                      }}
                      placeholder="Amount (ETB)"
                      disabled={adjustBusy}
                      data-testid="drawer-adjust-amount"
                    />
                    <input
                      type="text"
                      maxLength={200}
                      className="buy-input"
                      value={adjustNote}
                      onChange={(e) => setAdjustNote(e.target.value)}
                      placeholder="Short note (e.g. Manual refund or Deposit fix)"
                      disabled={adjustBusy}
                      data-testid="drawer-adjust-note"
                    />
                    <button
                      type="submit"
                      className={`ops-btn ${
                        adjustType === "credit" ? "ops-btn-primary" : "ops-btn-danger"
                      }`}
                      disabled={adjustBusy || !adjustAmount}
                      data-testid="drawer-adjust-submit"
                    >
                      {adjustBusy
                        ? "Saving…"
                        : adjustType === "credit"
                        ? `+ Credit ${adjustAmount ? etb(adjustAmount) : "ETB"}`
                        : `− Debit ${adjustAmount ? etb(adjustAmount) : "ETB"}`}
                    </button>
                  </div>

                  {adjustError && (
                    <div className="adm-reset-error" role="alert" data-testid="drawer-adjust-error">
                      {adjustError}
                    </div>
                  )}
                </form>

                {/* 2. Block / Unblock User Control */}
                <div className={`buy-block-box ${selectedBuyer.isBlocked ? "blocked" : ""}`}>
                  <div>
                    <strong>{selectedBuyer.isBlocked ? "Account Blocked" : "Account Access"}</strong>
                    <p>
                      {selectedBuyer.isBlocked
                        ? "Blocked from submitting new deposit requests and placing orders."
                        : "Allowed to submit deposits and place orders normally."}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={`ops-btn ${
                      selectedBuyer.isBlocked ? "ops-btn-primary" : "ops-btn-ghost-danger"
                    }`}
                    disabled={blockBusy}
                    onClick={handleToggleUserBlock}
                    data-testid="drawer-toggle-block-btn"
                  >
                    {selectedBuyer.isBlocked ? (
                      <>
                        <ShieldCheck size={14} aria-hidden="true" />
                        <span>{blockBusy ? "Updating…" : "Unblock User"}</span>
                      </>
                    ) : (
                      <>
                        <Ban size={14} aria-hidden="true" />
                        <span>{blockBusy ? "Updating…" : "Block User"}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* History Tabs */}
              <div className="buy-history-section">
                <div className="ops-tabs" role="tablist" aria-label="Buyer history">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={drawerTab === "orders"}
                    className={`ops-tab ${drawerTab === "orders" ? "on" : ""}`}
                    onClick={() => setDrawerTab("orders")}
                    data-testid="drawer-tab-orders"
                  >
                    <span>Orders</span>
                    <span className="ops-tab-count">{selectedBuyer._orders.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={drawerTab === "wallet"}
                    className={`ops-tab ${drawerTab === "wallet" ? "on" : ""}`}
                    onClick={() => setDrawerTab("wallet")}
                    data-testid="drawer-tab-wallet"
                  >
                    <span>Deposits &amp; Wallet</span>
                    <span className="ops-tab-count">{walletHistory.length}</span>
                  </button>
                </div>

                {drawerTab === "orders" ? (
                  selectedBuyer._orders.length === 0 ? (
                    <div className="ops-empty">
                      <span>No orders placed by this buyer yet.</span>
                    </div>
                  ) : (
                    <div className="buy-history-list">
                      {selectedBuyer._orders.map((o) => {
                        const meta = ORDER_STATUS_META[o.status] || {
                          label: o.status || "Order",
                          tone: "muted"
                        };
                        const target =
                          o.targetAccount &&
                          o.targetAccount !== "Instant Code" &&
                          o.targetAccount !== "Instant Digital Delivery"
                            ? o.targetAccount
                            : o.customerEmail || "Digital Code";
                        return (
                          <div className="buy-history-row" key={o.id}>
                            <div className="buy-history-main">
                              <div className="buy-history-top">
                                <strong>{o.productName}</strong>
                                <span className={`buy-pill ${meta.tone}`}>{meta.label}</span>
                              </div>
                              <div className="buy-history-meta">
                                <span>
                                  {o.packageLabel ? `${o.packageLabel} · ` : ""}Target:{" "}
                                  <code>{target}</code>
                                </span>
                                <span className="ops-muted">
                                  <code>{o.id}</code> · {formatDateTime(o.createdAt)}
                                </span>
                              </div>
                            </div>
                            <strong className="ops-amount-sm">{etb(o.priceEtb)}</strong>
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : walletHistory.length === 0 ? (
                  <div className="ops-empty">
                    <span>No deposits or wallet adjustments recorded yet.</span>
                  </div>
                ) : (
                  <div className="buy-history-list" data-testid="drawer-wallet-history">
                    {walletHistory.map((item) => {
                      const hasProof = Boolean(
                        item.rawDeposit?.hasReceiptProof || item.rawDeposit?.receiptProof
                      );
                      return (
                        <div className="buy-history-row" key={item.id}>
                          <div className="buy-history-main">
                            <div className="buy-history-top">
                              <strong>{item.title}</strong>
                              <span className={`buy-pill ${item.statusTone}`}>
                                {item.statusLabel}
                              </span>
                            </div>
                            <div className="buy-history-meta">
                              {item.note && <span>{item.note}</span>}
                              <span className="ops-muted">
                                {item.referenceId ? (
                                  <>
                                    Ref: <code>{item.referenceId}</code> ·{" "}
                                  </>
                                ) : null}
                                {formatDateTime(item.createdAt)}
                                {hasProof && (
                                  <>
                                    {" · "}
                                    <button
                                      type="button"
                                      className="ops-link-btn"
                                      onClick={() => onViewProof?.(item.rawDeposit)}
                                    >
                                      <ImageIcon size={11} aria-hidden="true" />
                                      <span>Receipt</span>
                                    </button>
                                  </>
                                )}
                              </span>
                            </div>
                          </div>
                          <strong
                            className={`ops-amount-sm ${
                              item.sign === "−" ? "buy-debit-amt" : "buy-credit-amt"
                            }`}
                          >
                            {item.sign}
                            {etb(item.amount)}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
      {ConfirmModal}
    </div>
  );
}
