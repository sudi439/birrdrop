import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Edit3, Package, RefreshCw, Search, Wallet } from "lucide-react";
import { adminApi } from "./adminApi.js";

function suggestEtbPrice(usdPrice) {
  const n = Number(usdPrice);
  if (!Number.isFinite(n) || n <= 0) return 250;
  return Math.ceil(n * 200 * 1.25);
}

function guessCategory(title = "", rawCategory = "") {
  const text = `${title} ${rawCategory}`.toLowerCase();
  if (/uc|diamond|robux|vbuck|valorant|cp|coin|top[- ]?up|pubg|free fire/i.test(text)) {
    return "Game Currencies";
  }
  if (/xbox|psn|playstation|steam|nintendo|gift|card|pass|voucher/i.test(text)) {
    return "Game Passes";
  }
  return "Subscriptions";
}

export default function ProStoreCatalogPanel({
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

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await adminApi.prostoreCatalog();
      setCatalog(res);
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setError(err.message || "Could not load ProStore catalog.");
      onFlash?.(err.message || "Could not load ProStore catalog.", true);
    } finally {
      setLoading(false);
    }
  }, [onFlash, onUnauthorized]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const linkedByProstoreId = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      const pid = Number(p.prostoreProductId);
      if (Number.isFinite(pid) && pid > 0) {
        map.set(pid, p);
      }
    }
    return map;
  }, [products]);

  const items = catalog?.products || [];

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (onlyInStock && (!item.inStock || item.stock <= 0)) return false;
      if (!q) return true;
      return (
        String(item.productId).includes(q) ||
        String(item.title || "").toLowerCase().includes(q) ||
        String(item.category || "").toLowerCase().includes(q)
      );
    });
  }, [items, query, onlyInStock]);

  const stats = useMemo(() => {
    const inStock = items.filter((i) => i.inStock && i.stock > 0).length;
    const linked = items.filter((i) => linkedByProstoreId.has(i.productId)).length;
    const unlinkedInStock = items.filter(
      (i) => i.inStock && i.stock > 0 && !linkedByProstoreId.has(i.productId)
    ).length;
    return { total: items.length, inStock, linked, unlinkedInStock };
  }, [items, linkedByProstoreId]);

  const handleImportAllAvailable = async () => {
    if (stats.unlinkedInStock <= 0) {
      onFlash?.("All available ProStore items are already linked in BirrDrop.");
      return;
    }
    if (
      !window.confirm(
        `Import all ${stats.unlinkedInStock} available in-stock ProStore items into BirrDrop?\nPrices will be auto-calculated as ceil(USD × 200 × 1.25) ETB and can be edited anytime.`
      )
    ) {
      return;
    }
    setImportingAll(true);
    try {
      const res = await adminApi.prostoreImportAvailable();
      onFlash?.(
        `Imported ${res.importedCount} available ProStore items (${res.skippedCount} already linked).`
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
    const suggestedEtb = suggestEtbPrice(item.price);
    onImportProduct?.({
      name: item.title,
      category: guessCategory(item.title, item.category || ""),
      deliveryType: "Instant Code",
      fulfillmentType: "auto_prostore",
      prostoreProductId: item.productId,
      stock: item.stock,
      requiresId: false,
      inputType: "none",
      description:
        item.description ||
        `${item.title} — instant automated delivery straight to your BirrDrop Orders tab.`,
      packages: [
        {
          id: "",
          label: item.title,
          priceEtb: suggestedEtb,
          tag: "Instant"
        }
      ],
      _prostoreMeta: {
        wholesaleUsd: item.price,
        currency: item.currency || catalog?.currency || "USD",
        suggestedEtb
      }
    });
  };

  return (
    <section className="adm-gemini" data-testid="admin-prostore-panel">
      <div className="adm-gemini-head">
        <div>
          <h2>
            <Package size={17} aria-hidden="true" />
            <span>ProStore Catalog &amp; Importer</span>
          </h2>
          <p className="adm-sub">
            Live wholesale inventory from ProStore Reseller API (<code>PROSTORE_API_KEY</code> stays strictly server-side).
            {Number(catalog?.filteredOutCount || 0) > 0 && (
              <> · <strong>{catalog.filteredOutCount}</strong> region-locked non-Ethiopia SKUs auto-filtered.</>
            )}
            {" · "}Webhook: <code>{typeof window !== "undefined" ? `${window.location.origin}/api/webhooks/prostore` : "/api/webhooks/prostore"}</code>
          </p>
        </div>

        <div className="adm-gemini-actions">
          <button
            type="button"
            className="btn-small"
            disabled={loading || importingAll}
            onClick={loadCatalog}
            data-testid="prostore-refresh-btn"
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
            <span>{loading ? "Syncing…" : "Refresh Catalog"}</span>
          </button>
          <button
            type="button"
            className="btn-small solid"
            disabled={loading || importingAll || stats.unlinkedInStock <= 0}
            onClick={handleImportAllAvailable}
            data-testid="prostore-import-all-btn"
          >
            <Download size={13} />
            <span>
              {importingAll
                ? "Importing…"
                : stats.unlinkedInStock > 0
                ? `Import All Available (${stats.unlinkedInStock})`
                : "All Available Imported"}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div className="adm-gemini-alert warn" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>ProStore Connection Notice:</strong> {error}
          </div>
        </div>
      )}

      <div className="adm-gemini-kpis">
        <div className="adm-kpi good" data-testid="prostore-balance-kpi">
          <span>
            <Wallet size={11} style={{ display: "inline", marginRight: 4 }} aria-hidden="true" />
            ProStore Shared Balance
          </span>
          <b>
            {catalog?.ok
              ? `$${Number(catalog.balance || 0).toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })} ${catalog.currency || "USD"}`
              : "—"}
          </b>
        </div>
        <div className="adm-kpi">
          <span>Supplier Products</span>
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
        <div className="adm-prostore-toolbar">
          <div className="adm-prostore-search">
            <Search size={14} className="adm-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              placeholder="Filter by Product ID or title…"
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
          <p className="adm-empty">Loading live ProStore catalog…</p>
        ) : filteredItems.length === 0 ? (
          <p className="adm-empty">
            {items.length === 0
              ? "No ProStore products available. Verify PROSTORE_API_KEY in Vercel environment variables."
              : "No ProStore items match your current filter."}
          </p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table" data-testid="prostore-catalog-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Product Title</th>
                  <th className="num">Wholesale</th>
                  <th className="num">Suggested ETB</th>
                  <th>Live Stock</th>
                  <th>Store Link</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  const linked = linkedByProstoreId.get(item.productId);
                  const isOos = !item.inStock || item.stock <= 0;
                  const suggested = suggestEtbPrice(item.price);

                  return (
                    <tr key={item.productId} className={linked ? "adm-row-linked" : ""}>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <code style={{ wordBreak: "normal" }}>#{item.productId}</code>
                      </td>
                      <td>
                        <span className="strong">{item.title}</span>
                        {item.category && (
                          <>
                            <br />
                            <span className="adm-sub">{item.category}</span>
                          </>
                        )}
                      </td>
                      <td className="num strong">
                        ${Number(item.price || 0).toFixed(2)} {item.currency || "USD"}
                      </td>
                      <td className="num">
                        {suggested.toLocaleString("en-US")} ETB
                      </td>
                      <td>
                        <span className={`tag ${isOos ? "bad" : item.stock <= 5 ? "wait" : "good"}`}>
                          {isOos ? "Out of Stock" : `${item.stock} left`}
                        </span>
                      </td>
                      <td>
                        {linked ? (
                          <span className="adm-linked-badge" data-testid={`prostore-linked-${item.productId}`}>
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
                          data-testid={`prostore-import-${item.productId}`}
                        >
                          <Download size={12} />
                          <span>Import to Store</span>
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
