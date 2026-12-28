import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Layers, RefreshCw, Search, ShieldAlert, Zap } from "lucide-react";
import { adminApi } from "./adminApi.js";

const BULK_EPIN_KINDS = [
  { id: "topups", label: "Top-Ups" },
  { id: "giftcards", label: "Gift Cards" },
  { id: "gamekeys", label: "Game Keys" },
  { id: "telegram-stars", label: "Telegram Stars" },
  { id: "telegram-premium", label: "Telegram Premium" }
];

const DEFAULT_CATEGORIES = [
  "Game Currencies",
  "Game Passes",
  "Subscriptions",
  "Games & Passes"
];

function roundNiceEtbPreview(rawEtb) {
  const clean = Math.round(Number(rawEtb || 0) * 1e6) / 1e6;
  if (!Number.isFinite(clean) || clean <= 0) return 0;
  if (clean < 500) return Math.ceil(clean / 10) * 10;
  if (clean < 3000) return Math.ceil(clean / 50) * 50;
  return Math.ceil(clean / 100) * 100;
}

export default function BulkEpinPanel({
  products = [],
  categoriesList = [],
  fazercardsEnabled = false,
  fazercardsEnvLocked = false,
  savingFazerCardsToggle = false,
  onToggleFazerCards,
  onProductsChanged,
  onFlash,
  onUnauthorized
}) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [pingOk, setPingOk] = useState(false);
  const [balanceInfo, setBalanceInfo] = useState({ configured: false, balanceUsd: null, error: null });
  const [syncing, setSyncing] = useState(false);

  const [kind, setKind] = useState("topups");
  const [search, setSearch] = useState("");
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogItems, setCatalogItems] = useState([]);
  const [catalogError, setCatalogError] = useState("");

  const [selectedItem, setSelectedItem] = useState(null);
  const [offersLoading, setOffersLoading] = useState(false);
  const [offers, setOffers] = useState([]);
  const [requiredFields, setRequiredFields] = useState([]);
  const [offersError, setOffersError] = useState("");

  const [selectedOfferIds, setSelectedOfferIds] = useState(new Set());
  const [importCategory, setImportCategory] = useState("Game Currencies");
  const [exchangeRateEtb, setExchangeRateEtb] = useState(200);
  const [profitMarginPct, setProfitMarginPct] = useState(25);
  const [existingProductId, setExistingProductId] = useState("");
  const [importing, setImporting] = useState(false);

  const availableCategories = useMemo(() => {
    const names = (categoriesList || []).map((c) => c?.name).filter(Boolean);
    return Array.from(new Set([...names, ...DEFAULT_CATEGORIES]));
  }, [categoriesList]);

  const linkedProductsCount = useMemo(
    () =>
      (products || []).filter(
        (p) =>
          p &&
          (p.supplier === "bulkepin" ||
            p.fulfillmentType === "auto_bulkepin" ||
            Boolean(p.bulkepinProductKey))
      ).length,
    [products]
  );

  const loadStatus = useCallback(
    async (refreshBalance = false) => {
      setStatusLoading(true);
      try {
        const [pingRes, balRes] = await Promise.all([
          adminApi.bulkepinPing().catch((err) => ({ ok: false, error: err.message, status: err.status })),
          adminApi
            .bulkepinBalance(refreshBalance)
            .catch((err) => ({ ok: false, configured: false, balanceUsd: null, error: err.message, status: err.status }))
        ]);
        if (pingRes?.status === 401 || balRes?.status === 401) {
          onUnauthorized?.();
          return;
        }
        setPingOk(Boolean(pingRes?.ok));
        setBalanceInfo({
          configured: Boolean(balRes?.configured || balRes?.ok),
          balanceUsd: typeof balRes?.balanceUsd === "number" ? balRes.balanceUsd : null,
          error: balRes?.ok ? null : balRes?.error || null
        });
      } finally {
        setStatusLoading(false);
      }
    },
    [onUnauthorized]
  );

  const loadCatalog = useCallback(
    async (targetKind = kind, targetSearch = search) => {
      setCatalogLoading(true);
      setCatalogError("");
      try {
        const res = await adminApi.bulkepinCatalog({ kind: targetKind, search: targetSearch });
        setCatalogItems(Array.isArray(res?.items) ? res.items : []);
        if (res?.pricing?.rate) setExchangeRateEtb(Number(res.pricing.rate));
        if (res?.pricing?.markupValue !== undefined) setProfitMarginPct(Number(res.pricing.markupValue));
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        setCatalogItems([]);
        setCatalogError(err.message || "Could not load Bulk Epin products.");
      } finally {
        setCatalogLoading(false);
      }
    },
    [kind, search, onUnauthorized]
  );

  useEffect(() => {
    loadStatus(false);
  }, [loadStatus]);

  useEffect(() => {
    setSelectedItem(null);
    setOffers([]);
    setRequiredFields([]);
    setSelectedOfferIds(new Set());
    setImportCategory(kind === "topups" ? "Game Currencies" : "Subscriptions");
    loadCatalog(kind, "");
  }, [kind]);

  const handleSelectProduct = async (item) => {
    const id = String(item?.id ?? item?.category_id ?? item?.product_id ?? item?.slug ?? "").trim();
    const name = String(item?.name ?? item?.title ?? id).trim();
    if (!id) return;
    setSelectedItem({ id, name, raw: item });
    setOffersLoading(true);
    setOffersError("");
    setExistingProductId("");
    try {
      const res = await adminApi.bulkepinCatalog({ kind, id });
      const list = Array.isArray(res?.offers) ? res.offers : [];
      setOffers(list);
      setRequiredFields(Array.isArray(res?.fields) ? res.fields : []);
      setSelectedOfferIds(new Set(list.filter((o) => o.inStock !== false).map((o) => o.offer_id)));
      if (res?.pricing?.rate) setExchangeRateEtb(Number(res.pricing.rate));
      if (res?.pricing?.markupValue !== undefined) setProfitMarginPct(Number(res.pricing.markupValue));
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setOffers([]);
      setRequiredFields([]);
      setOffersError(err.message || "Could not load Bulk Epin offers.");
    } finally {
      setOffersLoading(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const res = await adminApi.bulkepinSync({ recalculatePrices: true });
      const msg = `Bulk Epin synced: ${res.syncedProducts || 0} product(s), ${res.updatedPackages || 0} package(s) updated.`;
      onFlash?.(res.warnings?.length ? `${msg} (${res.warnings.length} warning)` : msg);
      await Promise.all([loadStatus(true), onProductsChanged?.()]);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Bulk Epin sync failed.", true);
    } finally {
      setSyncing(false);
    }
  };

  const toggleOffer = (offerId) => {
    setSelectedOfferIds((prev) => {
      const next = new Set(prev);
      if (next.has(offerId)) next.delete(offerId);
      else next.add(offerId);
      return next;
    });
  };

  const handleImport = async () => {
    if (!selectedItem || selectedOfferIds.size === 0) return;
    setImporting(true);
    try {
      const res = await adminApi.bulkepinImport({
        kind,
        productKey: selectedItem.id,
        name: selectedItem.name,
        category: importCategory,
        offerIds: Array.from(selectedOfferIds),
        requiredFields,
        exchangeRateEtb: Number(exchangeRateEtb) || 200,
        profitMarginPct: Number(profitMarginPct) || 25,
        ...(existingProductId ? { existingProductId } : {})
      });
      onFlash?.(
        res.action === "mapped"
          ? `Mapped Bulk Epin offers onto "${res.product?.name}"!`
          : `Imported "${res.product?.name}" (${selectedOfferIds.size} offers) into BirrDrop!`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not import Bulk Epin product.", true);
    } finally {
      setImporting(false);
    }
  };

  const previewEtb = (usd) => {
    const u = Number(usd || 0);
    const rate = Number(exchangeRateEtb) > 0 ? Number(exchangeRateEtb) : 200;
    const margin = Number(profitMarginPct) >= 0 ? Number(profitMarginPct) : 25;
    return roundNiceEtbPreview(u * rate * (1 + margin / 100));
  };

  const panelCardStyle = {
    background: "#16171D",
    border: "1px solid #2A2A32",
    borderRadius: 12,
    padding: 16
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }} data-testid="bulkepin-panel">
      {/* Supplier Controls Header: Balance, Status, Sync Now, FazerCards Shutdown Switch */}
      <div
        style={{
          ...panelCardStyle,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 14
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 12, color: "#9498A8", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Bulk Epin Supplier
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 4 }}>
              <strong style={{ fontSize: 20, color: "#FFFFFF" }}>
                {balanceInfo.balanceUsd !== null
                  ? `$${balanceInfo.balanceUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`
                  : statusLoading
                  ? "Checking…"
                  : "Not connected"}
              </strong>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: "3px 8px",
                  borderRadius: 999,
                  background: pingOk ? "rgba(34, 197, 94, 0.14)" : "rgba(240, 82, 50, 0.14)",
                  color: pingOk ? "#4ADE80" : "#FF6B4A",
                  border: `1px solid ${pingOk ? "rgba(34, 197, 94, 0.35)" : "rgba(240, 82, 50, 0.35)"}`
                }}
              >
                {pingOk ? "CONNECTED" : statusLoading ? "PINGING" : "OFFLINE"}
              </span>
              <span style={{ fontSize: 12, color: "#9498A8" }}>
                {linkedProductsCount} mapped product{linkedProductsCount === 1 ? "" : "s"}
              </span>
            </div>
            {balanceInfo.error && (
              <div style={{ fontSize: 12, color: "#FF6B4A", marginTop: 4 }}>{balanceInfo.error}</div>
            )}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {/* FazerCards ON / OFF Shutdown Switch right in Supplier Controls Header */}
          <button
            type="button"
            role="switch"
            aria-checked={fazercardsEnabled}
            disabled={savingFazerCardsToggle || fazercardsEnvLocked}
            onClick={() => onToggleFazerCards?.()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "8px 12px",
              borderRadius: 8,
              background: fazercardsEnabled ? "rgba(34, 197, 94, 0.1)" : "#121216",
              border: `1px solid ${fazercardsEnabled ? "rgba(34, 197, 94, 0.4)" : "#2A2A32"}`,
              color: "#FFFFFF",
              fontSize: 12,
              fontWeight: 600,
              cursor: fazercardsEnvLocked ? "not-allowed" : "pointer"
            }}
            data-testid="bulkepin-header-fazercards-toggle"
          >
            <ShieldAlert size={14} color={fazercardsEnabled ? "#4ADE80" : "#F05232"} />
            <span>FazerCards:</span>
            <strong style={{ color: fazercardsEnabled ? "#4ADE80" : "#F05232" }}>
              {fazercardsEnvLocked ? "OFF (ENV)" : fazercardsEnabled ? "ON" : "OFF (SHUTDOWN)"}
            </strong>
          </button>

          <button
            type="button"
            className="adm-btn"
            onClick={() => loadStatus(true)}
            disabled={statusLoading}
          >
            <RefreshCw size={14} />
            <span>Refresh Balance</span>
          </button>

          <button
            type="button"
            className="adm-btn primary"
            onClick={handleSyncNow}
            disabled={syncing}
            style={{ background: "#F05232", borderColor: "#F05232", color: "#FFFFFF" }}
            data-testid="bulkepin-sync-now-btn"
          >
            <Zap size={14} />
            <span>{syncing ? "Syncing…" : "Sync Bulk Epin Now"}</span>
          </button>
        </div>
      </div>

      {/* Catalog Browser & Importer */}
      <div style={panelCardStyle}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 14
          }}
        >
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {BULK_EPIN_KINDS.map((k) => {
              const active = kind === k.id;
              return (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setKind(k.id)}
                  style={{
                    padding: "7px 12px",
                    borderRadius: 8,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                    background: active ? "#F05232" : "#121216",
                    color: active ? "#FFFFFF" : "#C4C7D4",
                    border: `1px solid ${active ? "#F05232" : "#2A2A32"}`
                  }}
                >
                  {k.label}
                </button>
              );
            })}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadCatalog(kind, search);
            }}
            style={{ display: "flex", gap: 8, alignItems: "center" }}
          >
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${kind}…`}
              style={{
                background: "#121216",
                border: "1px solid #2A2A32",
                borderRadius: 8,
                padding: "7px 12px",
                color: "#FFFFFF",
                fontSize: 13,
                minWidth: 210
              }}
            />
            <button type="submit" className="adm-btn" disabled={catalogLoading}>
              <Search size={14} />
              <span>{catalogLoading ? "Loading…" : "Search"}</span>
            </button>
          </form>
        </div>

        {catalogError && (
          <div style={{ padding: 10, borderRadius: 8, background: "rgba(240,82,50,0.12)", color: "#FF8A70", fontSize: 13, marginBottom: 12 }}>
            {catalogError}
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "minmax(240px, 1fr) minmax(340px, 1.6fr)", gap: 16 }}>
          {/* Left: Product List */}
          <div
            style={{
              background: "#121216",
              border: "1px solid #2A2A32",
              borderRadius: 10,
              maxHeight: 480,
              overflowY: "auto"
            }}
          >
            {catalogLoading ? (
              <div style={{ padding: 16, fontSize: 13, color: "#9498A8" }}>Loading Bulk Epin {kind}…</div>
            ) : catalogItems.length === 0 ? (
              <div style={{ padding: 16, fontSize: 13, color: "#9498A8" }}>
                No items found. Check BULK_EPIN_API_KEY or try another search.
              </div>
            ) : (
              catalogItems.map((item, idx) => {
                const itemId = String(item?.id ?? item?.category_id ?? item?.product_id ?? item?.slug ?? idx);
                const itemName = String(item?.name ?? item?.title ?? itemId);
                const isSelected = selectedItem?.id === itemId;
                return (
                  <button
                    key={itemId}
                    type="button"
                    onClick={() => handleSelectProduct(item)}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "10px 12px",
                      background: isSelected ? "rgba(240, 82, 50, 0.14)" : "transparent",
                      border: "none",
                      borderBottom: "1px solid #23242C",
                      color: "#FFFFFF",
                      cursor: "pointer",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8
                    }}
                  >
                    <span>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{itemName}</div>
                      <div style={{ fontSize: 11, color: "#8E93A4", marginTop: 2 }}>{itemId}</div>
                    </span>
                    <Layers size={14} color={isSelected ? "#F05232" : "#6B7082"} />
                  </button>
                );
              })
            )}
          </div>

          {/* Right: Live Offers & One-Click Importer */}
          <div
            style={{
              background: "#121216",
              border: "1px solid #2A2A32",
              borderRadius: 10,
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 12
            }}
          >
            {!selectedItem ? (
              <div style={{ fontSize: 13, color: "#9498A8", padding: 12 }}>
                Select a Bulk Epin product on the left to inspect live offers, USD → ETB preview prices, and required checkout fields.
              </div>
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 15, color: "#FFFFFF" }}>{selectedItem.name}</strong>
                    <div style={{ fontSize: 11, color: "#8E93A4" }}>
                      {kind} · Key: <code>{selectedItem.id}</code>
                    </div>
                  </div>
                  {requiredFields.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {requiredFields.map((rf) => (
                        <span
                          key={rf.key}
                          style={{
                            fontSize: 11,
                            padding: "2px 8px",
                            borderRadius: 6,
                            background: "#1C1E26",
                            border: "1px solid #2A2A32",
                            color: "#D0D4E4"
                          }}
                        >
                          field: <b>{rf.key}</b>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Import Controls */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
                  <label style={{ fontSize: 11, color: "#9498A8", display: "flex", flexDirection: "column", gap: 4 }}>
                    Category
                    <select
                      value={importCategory}
                      onChange={(e) => setImportCategory(e.target.value)}
                      style={{ background: "#16171D", border: "1px solid #2A2A32", borderRadius: 6, padding: "6px 8px", color: "#FFF", fontSize: 12 }}
                    >
                      {availableCategories.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label style={{ fontSize: 11, color: "#9498A8", display: "flex", flexDirection: "column", gap: 4 }}>
                    USD → ETB Rate
                    <input
                      type="number"
                      min="1"
                      value={exchangeRateEtb}
                      onChange={(e) => setExchangeRateEtb(e.target.value)}
                      style={{ background: "#16171D", border: "1px solid #2A2A32", borderRadius: 6, padding: "6px 8px", color: "#FFF", fontSize: 12 }}
                    />
                  </label>
                  <label style={{ fontSize: 11, color: "#9498A8", display: "flex", flexDirection: "column", gap: 4 }}>
                    Margin %
                    <input
                      type="number"
                      min="0"
                      value={profitMarginPct}
                      onChange={(e) => setProfitMarginPct(e.target.value)}
                      style={{ background: "#16171D", border: "1px solid #2A2A32", borderRadius: 6, padding: "6px 8px", color: "#FFF", fontSize: 12 }}
                    />
                  </label>
                  <label style={{ fontSize: 11, color: "#9498A8", display: "flex", flexDirection: "column", gap: 4 }}>
                    Map to Existing (Optional)
                    <select
                      value={existingProductId}
                      onChange={(e) => setExistingProductId(e.target.value)}
                      style={{ background: "#16171D", border: "1px solid #2A2A32", borderRadius: 6, padding: "6px 8px", color: "#FFF", fontSize: 12 }}
                    >
                      <option value="">Create / Update New Product</option>
                      {(products || []).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                </div>

                {offersError && (
                  <div style={{ fontSize: 12, color: "#FF8A70" }}>{offersError}</div>
                )}

                {/* Offers List */}
                <div style={{ maxHeight: 260, overflowY: "auto", border: "1px solid #23242C", borderRadius: 8 }}>
                  {offersLoading ? (
                    <div style={{ padding: 12, fontSize: 12, color: "#9498A8" }}>Fetching live offers…</div>
                  ) : offers.length === 0 ? (
                    <div style={{ padding: 12, fontSize: 12, color: "#9498A8" }}>No live offers returned.</div>
                  ) : (
                    offers.map((o) => {
                      const checked = selectedOfferIds.has(o.offer_id);
                      return (
                        <label
                          key={o.offer_id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            padding: "8px 10px",
                            borderBottom: "1px solid #23242C",
                            cursor: "pointer",
                            fontSize: 12
                          }}
                        >
                          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleOffer(o.offer_id)}
                            />
                            <span>
                              <strong style={{ color: "#FFFFFF" }}>{o.name}</strong>
                              <span style={{ color: "#8E93A4", marginLeft: 6 }}>({o.offer_id})</span>
                            </span>
                          </span>
                          <span style={{ display: "flex", alignItems: "center", gap: 10, whiteSpace: "nowrap" }}>
                            <span style={{ color: "#9498A8" }}>${Number(o.price_usd || 0).toFixed(2)}</span>
                            <strong style={{ color: "#F05232" }}>
                              {previewEtb(o.price_usd).toLocaleString("en-US")} ETB
                            </strong>
                            <span style={{ fontSize: 11, color: o.inStock !== false ? "#4ADE80" : "#FF6B4A" }}>
                              {o.inStock !== false ? "In Stock" : "OOS"}
                            </span>
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 12, color: "#9498A8" }}>
                    {selectedOfferIds.size} of {offers.length} offer(s) selected
                  </span>
                  <button
                    type="button"
                    className="adm-btn primary"
                    disabled={importing || selectedOfferIds.size === 0}
                    onClick={handleImport}
                    style={{ background: "#F05232", borderColor: "#F05232", color: "#FFFFFF" }}
                    data-testid="bulkepin-import-btn"
                  >
                    <Check size={14} />
                    <span>
                      {importing
                        ? "Importing…"
                        : existingProductId
                        ? "Map to Selected Product"
                        : "Import / Map to BirrDrop"}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
