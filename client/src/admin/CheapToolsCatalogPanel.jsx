import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet
} from "lucide-react";
import { adminApi } from "./adminApi.js";

function suggestEtbPrice(usdPrice) {
  const n = Number(usdPrice);
  if (!Number.isFinite(n) || n <= 0) return 250;
  return Math.max(1, Math.ceil(n * 200 * 1.25));
}

export default function CheapToolsCatalogPanel({
  products = [],
  onImportProduct,
  onEditLinkedProduct,
  onBulkImported,
  onFlash,
  onUnauthorized
}) {
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [importingAll, setImportingAll] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [selectedVariantIds, setSelectedVariantIds] = useState(() => new Set());
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const webhookUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/webhooks/cheaptools";
    return `${window.location.origin}/api/webhooks/cheaptools`;
  }, []);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await adminApi.cheaptoolsCatalog();
      setCatalog(res);
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setError(err.message || "Could not load CheapTools catalog.");
      onFlash?.(err.message || "Could not load CheapTools catalog.", true);
    } finally {
      setLoading(false);
    }
  }, [onFlash, onUnauthorized]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const linkedByVariantId = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      const vid = Number(p.cheaptoolsVariantId);
      if (Number.isFinite(vid) && vid > 0) {
        map.set(vid, p);
      }
    }
    return map;
  }, [products]);

  const items = catalog?.products || [];

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (onlyInStock && (!item.in_stock || item.available_count <= 0)) return false;
      if (!q) return true;
      return (
        String(item.variant_id).includes(q) ||
        String(item.productId).includes(q) ||
        String(item.title || "").toLowerCase().includes(q) ||
        String(item.category || "").toLowerCase().includes(q)
      );
    });
  }, [items, query, onlyInStock]);

  const stats = useMemo(() => {
    const inStock = items.filter((i) => i.in_stock && i.available_count > 0).length;
    const outOfStock = items.length - inStock;
    const linked = items.filter((i) => linkedByVariantId.has(i.variant_id)).length;
    const unlinkedTotal = items.filter((i) => !linkedByVariantId.has(i.variant_id)).length;
    return { total: items.length, inStock, outOfStock, linked, unlinkedTotal };
  }, [items, linkedByVariantId]);

  const toggleVariantSelection = (variantId) => {
    setSelectedVariantIds((prev) => {
      const next = new Set(prev);
      if (next.has(variantId)) next.delete(variantId);
      else next.add(variantId);
      return next;
    });
  };

  const allFilteredSelected =
    filteredItems.length > 0 && filteredItems.every((item) => selectedVariantIds.has(item.variant_id));

  const toggleSelectAllFiltered = () => {
    setSelectedVariantIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const item of filteredItems) next.delete(item.variant_id);
      } else {
        for (const item of filteredItems) next.add(item.variant_id);
      }
      return next;
    });
  };

  const handleImportSelected = async () => {
    const ids = [...selectedVariantIds];
    if (ids.length === 0) return;
    if (
      !window.confirm(
        `Import & sync ${ids.length} selected CheapTools ${
          ids.length === 1 ? "item" : "items"
        } into BirrDrop with automatic ETB retail pricing?`
      )
    ) {
      return;
    }
    setImportingAll(true);
    try {
      const res = await adminApi.cheaptoolsImportAvailable({ variantIds: ids });
      onFlash?.(
        `Imported ${res.importedCount} selected items (${res.updatedExisting} updated, ${res.skippedCount} already linked).`
      );
      setSelectedVariantIds(new Set());
      await onBulkImported?.();
      await loadCatalog();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Selected import failed.", true);
    } finally {
      setImportingAll(false);
    }
  };

  const handleImportAllAvailable = async () => {
    if (
      !window.confirm(
        `Import & sync all ${stats.total} Ethiopia-compatible CheapTools subscriptions (${stats.inStock} in stock + ${stats.outOfStock} labeled Out of Stock) into BirrDrop?\nPrices use your saved ETB/USD rate & profit margin and can be edited anytime.`
      )
    ) {
      return;
    }
    setImportingAll(true);
    try {
      const res = await adminApi.cheaptoolsImportAvailable({ includeOutOfStock: true });
      onFlash?.(
        `CheapTools synced: ${res.importedCount} imported (${res.importedOutOfStockCount || 0} Out of Stock), ${res.updatedExisting} updated (${res.skippedCount} already linked).`
      );
      await onBulkImported?.();
      await loadCatalog();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Bulk import failed.", true);
    } finally {
      setImportingAll(false);
    }
  };

  const handleImportClick = (item) => {
    const suggestedEtb = suggestEtbPrice(item.price_usd);
    const warrantyLine =
      item.has_warranty && item.warranty_duration_days > 0
        ? `\n• Warranty: ${item.warranty_duration_days} days included`
        : "";
    onImportProduct?.({
      name: item.title,
      category: "Subscriptions",
      region: item.region || "Global",
      deliveryType: "Instant Code",
      fulfillmentType: "auto_cheaptools",
      cheaptoolsVariantId: item.variant_id,
      cheaptoolsProductId: item.productId,
      hasWarranty: Boolean(item.has_warranty),
      warrantyDurationDays: item.warranty_duration_days || 0,
      stock: item.available_count,
      requiresId: false,
      inputType: "none",
      description:
        (item.description ||
          `${item.title} — instant automated digital delivery straight to your BirrDrop Orders tab.`) +
        warrantyLine,
      packages: [
        {
          id: "",
          label: item.title,
          priceEtb: suggestedEtb,
          wholesaleUsd: item.price_usd,
          tag: "Instant"
        }
      ],
      _cheaptoolsMeta: {
        wholesaleUsd: item.price_usd,
        variantId: item.variant_id,
        suggestedEtb
      }
    });
  };

  const handleCopyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      window.setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      onFlash?.("Copy failed — copy the webhook URL manually.", true);
    }
  };

  return (
    <section className="adm-gemini" data-testid="admin-cheaptools-panel">
      <div className="adm-gemini-head">
        <div>
          <h2>
            <Package size={17} aria-hidden="true" />
            <span>CheapTools Catalog &amp; Importer</span>
            {catalog && !catalog.configured ? (
              <span
                className="tag wait"
                style={{ marginLeft: 8, fontSize: 11 }}
                data-testid="cheaptools-sandbox-fallback-badge"
              >
                Sandbox Catalog Mode (No API Key)
              </span>
            ) : catalog?.sandbox ? (
              <span className="tag wait" style={{ marginLeft: 8, fontSize: 11 }}>
                SANDBOX MODE
              </span>
            ) : null}
          </h2>
          <p className="adm-sub">
            AI &amp; digital subscriptions via{" "}
            <code>
              {catalog && !catalog.configured
                ? "/api/v1/sandbox/products"
                : "CHEAPTOOLS_API_KEY"}
            </code>{" "}
            (server-side only).
            {Number(catalog?.filteredOutCount || 0) > 0 && (
              <> · <strong>{catalog.filteredOutCount}</strong> region-locked non-Ethiopia SKUs auto-filtered.</>
            )}
          </p>
        </div>

        <div className="adm-gemini-actions">
          <button
            type="button"
            className="btn-small"
            disabled={loading || importingAll}
            onClick={loadCatalog}
            data-testid="cheaptools-refresh-btn"
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
            <span>{loading ? "Syncing…" : "Refresh Catalog"}</span>
          </button>
          {selectedVariantIds.size > 0 && (
            <button
              type="button"
              className="btn-small solid"
              disabled={loading || importingAll}
              onClick={handleImportSelected}
              data-testid="cheaptools-import-selected-btn"
            >
              <Download size={13} />
              <span>
                {importingAll
                  ? "Importing…"
                  : `Import Selected (${selectedVariantIds.size})`}
              </span>
            </button>
          )}
          <button
            type="button"
            className={selectedVariantIds.size > 0 ? "btn-small" : "btn-small solid"}
            disabled={loading || importingAll || stats.total <= 0}
            onClick={handleImportAllAvailable}
            data-testid="cheaptools-import-all-btn"
          >
            <Download size={13} />
            <span>
              {importingAll
                ? "Importing…"
                : stats.unlinkedTotal > 0
                ? `Import All (${stats.unlinkedTotal})`
                : `Sync All (${stats.total})`}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div className="adm-gemini-alert warn" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>CheapTools Connection Notice:</strong> {error}
          </div>
        </div>
      )}

      {catalog?.ok && !catalog?.configured && (
        <div className="adm-gemini-alert warn" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>Sandbox Catalog Mode (No API Key):</strong> Automatically fetching Ethiopia-compatible
            products from <code>/api/v1/sandbox/products</code> so you can browse and bulk-import items now.
            Set <code>CHEAPTOOLS_API_KEY</code> in Vercel when ready for live wallet balance &amp; automated purchases.
          </div>
        </div>
      )}

      <div className="adm-gemini-kpis">
        <div
          className={`adm-kpi ${catalog?.configured ? "good" : ""}`}
          data-testid="cheaptools-balance-kpi"
        >
          <span>
            <Wallet size={11} style={{ display: "inline", marginRight: 4 }} aria-hidden="true" />
            CheapTools Wallet {catalog?.sandbox ? "(Sandbox)" : "(USD)"}
          </span>
          <b>
            {catalog?.configured
              ? `$${Number(catalog.wallet_balance_usd ?? catalog.balance ?? 0).toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })} ${catalog.currency || "USD"}`
              : "Key needed"}
          </b>
        </div>
        <div className="adm-kpi">
          <span>Catalog Variants</span>
          <b>{stats.total}</b>
        </div>
        <div className="adm-kpi good">
          <span>In Stock</span>
          <b>{stats.inStock}</b>
        </div>
        <div className="adm-kpi">
          <span>Linked in BirrDrop</span>
          <b>{stats.linked}</b>
        </div>
      </div>

      <div className="adm-gemini-card">
        <div className="adm-fc-copy-row">
          <span className="adm-sub" style={{ whiteSpace: "nowrap" }}>
            Webhook (<code>order.fulfilled</code>):
          </span>
          <code className="adm-fc-url" data-testid="cheaptools-webhook-url">
            {webhookUrl}
          </code>
          <button type="button" className="btn-small" onClick={handleCopyWebhook}>
            {copiedWebhook ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedWebhook ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      <div className="adm-gemini-card">
        <div className="adm-vendor-toolbar">
          <div className="adm-vendor-search">
            <Search size={14} className="adm-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              placeholder="Filter by Variant ID, title, or category…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <label className="adm-check" style={{ paddingBottom: 0 }}>
            <input
              type="checkbox"
              checked={onlyInStock}
              onChange={(e) => setOnlyInStock(e.target.checked)}
            />
            <span>In stock only</span>
          </label>
        </div>

        {loading && !catalog ? (
          <p className="adm-empty">Loading CheapTools catalog…</p>
        ) : filteredItems.length === 0 ? (
          <p className="adm-empty">
            {items.length === 0
              ? "No CheapTools products available right now."
              : "No CheapTools variants match your current filter."}
          </p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table" data-testid="cheaptools-catalog-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all visible CheapTools items"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAllFiltered}
                    />
                  </th>
                  <th>Variant</th>
                  <th>Product Title</th>
                  <th>Warranty</th>
                  <th className="num">Wholesale</th>
                  <th className="num">Suggested ETB</th>
                  <th>Live Stock</th>
                  <th>Store Link</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  const linked = linkedByVariantId.get(item.variant_id);
                  const isOos = !item.in_stock || item.available_count <= 0;
                  const suggested = suggestEtbPrice(item.price_usd);
                  const checked = selectedVariantIds.has(item.variant_id);

                  return (
                    <tr key={item.variant_id} className={linked ? "adm-row-linked" : ""}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${item.title}`}
                          checked={checked}
                          onChange={() => toggleVariantSelection(item.variant_id)}
                        />
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <code style={{ wordBreak: "normal" }}>v#{item.variant_id}</code>
                      </td>
                      <td>
                        <span className="strong">{item.title}</span>
                        {item.category && (
                          <>
                            <br />
                            <span className="adm-sub">
                              {item.category} · {item.region || "Global"}
                            </span>
                          </>
                        )}
                      </td>
                      <td>
                        {item.has_warranty && item.warranty_duration_days > 0 ? (
                          <span className="adm-linked-badge">
                            <ShieldCheck size={12} aria-hidden="true" />
                            <span>{item.warranty_duration_days}d</span>
                          </span>
                        ) : (
                          <span className="adm-sub">None</span>
                        )}
                      </td>
                      <td className="num strong">${Number(item.price_usd || 0).toFixed(2)}</td>
                      <td className="num">{suggested.toLocaleString("en-US")} ETB</td>
                      <td>
                        <span className={`tag ${isOos ? "bad" : item.available_count <= 5 ? "wait" : "good"}`}>
                          {isOos ? "Out of Stock" : `${item.available_count} left`}
                        </span>
                      </td>
                      <td>
                        {linked ? (
                          <span className="adm-linked-badge">
                            <CheckCircle2 size={13} aria-hidden="true" />
                            <span>Linked: {linked.name}</span>
                          </span>
                        ) : (
                          <span className="adm-sub">Not linked</span>
                        )}
                      </td>
                      <td className="adm-actions">
                        {linked ? (
                          <button
                            type="button"
                            className="btn-small"
                            onClick={() => onEditLinkedProduct?.(linked)}
                          >
                            <Edit3 size={12} />
                            <span>Edit Linked</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn-small solid"
                          onClick={() => handleImportClick(item)}
                        >
                          <Download size={12} />
                          <span>Import</span>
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
    </section>
  );
}
