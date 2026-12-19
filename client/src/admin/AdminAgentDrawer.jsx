import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  Loader2,
  RotateCcw,
  Send,
  ShieldAlert,
  X
} from "lucide-react";
import { adminApi } from "./adminApi.js";

const STARTER_PROMPTS = [
  "Today's revenue & pending deposits",
  "Orders stuck in processing",
  "Check low-stock products",
  "Draft a Telegram promo post"
];

const TOOL_LABELS = {
  get_store_stats: "Store stats",
  list_pending_deposits: "Pending deposits",
  search_orders: "Orders search",
  list_low_stock_products: "Low stock",
  lookup_buyer: "Buyer lookup",
  propose_product_update: "Product update proposal",
  propose_filter_pill: "Filter pill proposal"
};

function renderInlineFormatting(line) {
  const parts = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIdx = 0;
  let match;
  let key = 0;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIdx) {
      parts.push(line.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={key++} className="adm-ag-code">
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIdx = match.index + token.length;
  }
  if (lastIdx < line.length) {
    parts.push(line.slice(lastIdx));
  }
  return parts;
}

function FormattedMessage({ text }) {
  const lines = String(text || "").split("\n");
  return (
    <div className="adm-ag-text">
      {lines.map((raw, i) => {
        const trimmed = raw.trim();
        if (!trimmed) return <div key={i} className="adm-ag-gap" />;
        const isBullet = /^[-*•]\s+/.test(trimmed);
        if (isBullet) {
          return (
            <div key={i} className="adm-ag-bullet">
              <span className="adm-ag-dot" aria-hidden="true">
                ·
              </span>
              <span>{renderInlineFormatting(trimmed.replace(/^[-*•]\s+/, ""))}</span>
            </div>
          );
        }
        return (
          <p key={i} className="adm-ag-line">
            {renderInlineFormatting(raw)}
          </p>
        );
      })}
    </div>
  );
}

export default function AdminAgentDrawer({
  open,
  configured = true,
  onClose,
  onActionApplied,
  onNotify
}) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [configError, setConfigError] = useState(null);
  const [actionStates, setActionStates] = useState({}); // { [actionId]: { status: 'confirming'|'applied'|'cancelled'|'error', text } }
  const scrollRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, sending, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const sendMessage = async (rawText) => {
    const text = String(rawText ?? input).trim();
    if (!text || sending) return;

    const userMsg = {
      id: `u_${Date.now()}`,
      role: "user",
      content: text
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput("");
    setSending(true);
    setConfigError(null);

    try {
      const apiMessages = nextHistory
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role, content: m.content }));
      const res = await adminApi.agentChat(apiMessages);

      if (res?.configured === false) {
        setConfigError(
          res.error ||
            "GEMINI_API_KEY is not set on this server. Add it in server/.env or Vercel Environment Variables."
        );
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: "system_error",
            content:
              res.error ||
              "GEMINI_API_KEY is not configured on this server yet."
          }
        ]);
        return;
      }

      const actions = Array.isArray(res?.pendingActions) && res.pendingActions.length > 0
        ? res.pendingActions
        : res?.pendingAction
        ? [res.pendingAction]
        : [];

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: "assistant",
          content: res?.reply || "Done.",
          toolsUsed: Array.isArray(res?.toolsUsed) ? [...new Set(res.toolsUsed)] : [],
          pendingActions: actions
        }
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: "system_error",
          content: err?.message || "Could not reach the AI assistant."
        }
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleConfirmAction = async (action) => {
    setActionStates((prev) => ({
      ...prev,
      [action.id]: { status: "confirming", text: "Applying…" }
    }));
    try {
      const res = await adminApi.agentConfirm(action);
      setActionStates((prev) => ({
        ...prev,
        [action.id]: { status: "applied", text: res?.summary || "Applied successfully." }
      }));
      onNotify?.(res?.summary || "Change applied.", false);
      await onActionApplied?.();
    } catch (err) {
      setActionStates((prev) => ({
        ...prev,
        [action.id]: { status: "error", text: err?.message || "Failed to apply change." }
      }));
      onNotify?.(err?.message || "Failed to apply change.", true);
    }
  };

  const handleCancelAction = (action) => {
    setActionStates((prev) => ({
      ...prev,
      [action.id]: { status: "cancelled", text: "Cancelled — no changes made." }
    }));
  };

  const handleClear = () => {
    setMessages([]);
    setActionStates({});
    setConfigError(null);
    inputRef.current?.focus();
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    sendMessage();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  if (!open) return null;

  const isMissingKey = configured === false || Boolean(configError);

  return (
    <div
      className="adm-ag-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      data-testid="admin-agent-drawer-backdrop"
    >
      <aside
        className="adm-ag-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="AI Ops Assistant"
        data-testid="admin-agent-drawer"
      >
        <header className="adm-ag-head">
          <div className="adm-ag-title">
            <Bot size={16} strokeWidth={2} aria-hidden="true" />
            <div>
              <h2>AI Assistant</h2>
              <span>Ops copilot · Gemini 2.5 Flash</span>
            </div>
          </div>
          <div className="adm-ag-head-actions">
            {messages.length > 0 && (
              <button
                type="button"
                className="adm-icon-sq"
                onClick={handleClear}
                title="Clear conversation"
                aria-label="Clear conversation"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <button
              type="button"
              className="adm-icon-sq"
              onClick={onClose}
              title="Close (Esc)"
              aria-label="Close AI Assistant"
              data-testid="admin-agent-close"
            >
              <X size={14} />
            </button>
          </div>
        </header>

        {isMissingKey && (
          <div className="adm-ag-notice" role="status" data-testid="admin-agent-missing-key">
            <AlertTriangle size={14} aria-hidden="true" />
            <div>
              <strong>GEMINI_API_KEY not configured</strong>
              <p>
                {configError ||
                  "Add GEMINI_API_KEY in server/.env or Vercel Environment Variables and redeploy to enable live AI replies."}
              </p>
            </div>
          </div>
        )}

        <div className="adm-ag-body" ref={scrollRef}>
          {messages.length === 0 ? (
            <div className="adm-ag-empty">
              <p className="adm-ag-empty-lead">
                Query live revenue, deposits, orders, stock, or buyers—or ask to draft updates with confirmation.
              </p>
              <div className="adm-ag-prompts" role="group" aria-label="Quick prompts">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="adm-ag-chip"
                    disabled={sending}
                    onClick={() => sendMessage(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
              <div className="adm-ag-guardrail">
                <ShieldAlert size={13} aria-hidden="true" />
                <span>
                  Read-only queries run live. Product &amp; filter edits always ask for confirmation. Deposits, refunds, and deletes stay manual.
                </span>
              </div>
            </div>
          ) : (
            <div className="adm-ag-thread">
              {messages.map((msg) => {
                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="adm-ag-msg user">
                      <div className="adm-ag-bubble user">{msg.content}</div>
                    </div>
                  );
                }

                if (msg.role === "system_error") {
                  return (
                    <div key={msg.id} className="adm-ag-msg err" role="alert">
                      <AlertTriangle size={13} aria-hidden="true" />
                      <span>{msg.content}</span>
                    </div>
                  );
                }

                return (
                  <div key={msg.id} className="adm-ag-msg assistant">
                    {msg.toolsUsed && msg.toolsUsed.length > 0 && (
                      <div className="adm-ag-tools">
                        {msg.toolsUsed.map((t) => (
                          <span key={t} className="adm-ag-tool-tag">
                            {TOOL_LABELS[t] || t}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="adm-ag-bubble assistant">
                      <FormattedMessage text={msg.content} />
                    </div>

                    {Array.isArray(msg.pendingActions) &&
                      msg.pendingActions.map((action) => {
                        const st = actionStates[action.id];
                        const isConfirming = st?.status === "confirming";
                        const isDone = st?.status === "applied" || st?.status === "cancelled";

                        return (
                          <div
                            key={action.id}
                            className="adm-ag-confirm-card"
                            data-testid={`agent-confirm-card-${action.id}`}
                          >
                            <div className="adm-ag-confirm-head">
                              <span className="adm-ag-confirm-kicker">Proposed change</span>
                              <span className="adm-ag-confirm-tool mono">{action.toolName}</span>
                            </div>
                            <p className="adm-ag-confirm-summary">{action.summary}</p>
                            {Array.isArray(action.details) && action.details.length > 0 && (
                              <ul className="adm-ag-confirm-details">
                                {action.details.map((d, idx) => (
                                  <li key={idx}>{d}</li>
                                ))}
                              </ul>
                            )}

                            {st?.status === "applied" ? (
                              <div className="adm-ag-confirm-status ok" role="status">
                                <Check size={13} aria-hidden="true" />
                                <span>{st.text}</span>
                              </div>
                            ) : st?.status === "cancelled" ? (
                              <div className="adm-ag-confirm-status muted">
                                <span>{st.text}</span>
                              </div>
                            ) : (
                              <>
                                {st?.status === "error" && (
                                  <div className="adm-ag-confirm-status err" role="alert">
                                    <span>{st.text}</span>
                                  </div>
                                )}
                                <div className="adm-ag-confirm-actions">
                                  <button
                                    type="button"
                                    className="btn-small adm-btn-primary"
                                    disabled={isConfirming || isDone}
                                    onClick={() => handleConfirmAction(action)}
                                    data-testid="agent-confirm-btn"
                                  >
                                    {isConfirming ? (
                                      <>
                                        <Loader2 size={12} className="spin" aria-hidden="true" />
                                        <span>Applying…</span>
                                      </>
                                    ) : (
                                      <>
                                        <Check size={12} aria-hidden="true" />
                                        <span>Confirm</span>
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-small"
                                    disabled={isConfirming || isDone}
                                    onClick={() => handleCancelAction(action)}
                                    data-testid="agent-cancel-btn"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                  </div>
                );
              })}

              {sending && (
                <div className="adm-ag-msg assistant">
                  <div className="adm-ag-thinking">
                    <Loader2 size={13} className="spin" aria-hidden="true" />
                    <span>Checking store data…</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <form className="adm-ag-foot" onSubmit={handleSubmit}>
          <textarea
            ref={inputRef}
            className="adm-ag-input"
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask about revenue, orders, stock, or propose edits…"
            disabled={sending}
            data-testid="admin-agent-input"
          />
          <button
            type="submit"
            className="adm-ag-send"
            disabled={sending || !input.trim()}
            aria-label="Send message"
            data-testid="admin-agent-send"
          >
            {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
          </button>
        </form>
      </aside>
    </div>
  );
}
