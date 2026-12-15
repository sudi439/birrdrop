import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Gamepad2,
  Gift,
  Link2,
  RefreshCw,
  Search,
  Settings2,
  Wallet,
  Webhook
} from "lucide-react";
import { adminApi } from "./adminApi.js";

function computePreviewEtb(usd, rate, marginPct) {
  const u = Number(usd);
  const r = Number(rate) > 0 ? Number(rate) : 200;
  const m = Number.isFinite(Number(marginPct)) && Number(marginPct) >= 0 ? Number(marginPct) : 25;
  if (!Number.isFinite(u) || u <= 0) return 0;
  return Math.max(1, Math.ceil(u * r * (1 + m / 100)));
}

export default function FazerCardsPanel({
  products = [],
  onImportProduct,
  onProductsChanged,
  onFlash,
  onUnauthorized
}) {
  const [accountInfo, setAccountInfo] = useState(null);
  const [loadingAccount, setLoadingAccount] = useState(true);
  const [accountError, setAccountError] = useState("");

  const [exchangeRateEtb, setExchangeRateEtb] = useState("200");
  const [profitMarginPct, setProfitMarginPct] = useState("25");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const [kind, setKind] = useState("topup");
  const [categories, setCategories] = useState([]);
  const [filteredOutCount, setFilteredOutCount] = useState(0);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [query, setQuery] = useState("");

  const [selectedCategory, setSelectedCategory] = useState(null);
  const [categoryOffers, setCategoryOffers] = useState(null);
  const [loadingOffers, setLoadingOffers] = useState(false);
  const [selectedOfferIds, setSelectedOfferIds] = useState([]);
  const [targetProductId, setTargetProductId] = useState("");
  const [mappingBusy, setMappingBusy] = useState(false);
  const [importingPopular, setImportingPopular] = useState(false);

  const webhookUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/webhooks/fazercards";
    return `${window.location.origin}/api/webhooks/fazercards`;
  }, []);

  const loadAccount = useCallback(async () => {
    setLoadingAccount(true);
    setAccountError("");
    try {
      const res = await adminApi.fazercardsMe();
      setAccountInfo(res);
      if (res.config) {
        setExchangeRateEtb(String(res.config.exchangeRateEtb ?? 200));
        setProfitMarginPct(String(res.config.profitMarginPct ?? 25));
      }
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setAccountError(err.message || "Could not reach FazerCards API.");
    } finally {
      setLoadingAccount(false);
    }
  }, [onUnauthorized]);

  const loadCategories = useCallback(
    async (activeKind = kind, refresh = false) => {
      setLoadingCatalog(true);
      setCatalogError("");
      try {
        const res = await adminApi.fazercardsCatalog({ kind: activeKind, refresh });
        setCategories(res.categories || []);
        setFilteredOutCount(Number(res.filteredOutCount || 0));
        if (res.config) {
          setExchangeRateEtb(String(res.config.exchangeRateEtb ?? 200));
          setProfitMarginPct(String(res.config.profitMarginPct ?? 25));
        }
      } catch (err) {
        if (err.status === 401) {
          onUnauthorized?.();
          return;
        }
        setCatalogError(err.message || "Failed to load FazerCards catalog.");
      } finally {
        setLoadingCatalog(false);
      }
    },
    [kind, onUnauthorized]
  );

  useEffect(() => {
    loadAccount();
  }, [loadAccount]);

  useEffect(() => {
    loadCategories(kind, false);
  }, [kind, loadCategories]);

  const linkedByCategory = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      if (p.fulfillmentType === "auto_fazercards" && p.fazercardsCategoryId) {
        map.set(p.fazercardsCategoryId, p);
      }
    }
    return map;
  }, [products]);

  const linkedProductsCount = useMemo(
    () => products.filter((p) => p.fulfillmentType === "auto_fazercards").length,
    [products]
  );

  const filteredCategories = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = !q
      ? categories
      : categories.filter(
          (c) =>
            String(c.name || "").toLowerCase().includes(q) ||
            String(c.category_id || "").toLowerCase().includes(q)
        );
    // Surface PUBG Mobile & Free Fire near the top when viewing topups with no filter
    if (!q && kind === "topup") {
      return [...list].sort((a, b) => {
        const score = (item) => {
          if (item.category_id === "pubg_mobile_auto") return 0;
          if (/pubg_mobile/.test(item.category_id)) return 1;
          if (/free_fire/.test(item.category_id)) return 2;
          if (/mobile_legends|valorant|roblox/.test(item.category_id)) return 3;
          return 10;
        };
        const diff = score(a) - score(b);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      });
    }
    return list;
  }, [categories, query, kind]);

  const handleOpenCategory = async (cat, forceRefresh = false) => {
    setSelectedCategory(cat);
    setLoadingOffers(true);
    setCategoryOffers(null);
    setSelectedOfferIds([]);
    const alreadyLinked = linkedByCategory.get(cat.category_id);
    setTargetProductId(alreadyLinked?.id || "");
    try {
      const res = await adminApi.fazercardsCatalog({
        kind: cat.kind || kind,
        category_id: cat.category_id,
        refresh: forceRefresh
      });
      setCategoryOffers(res);
      const defaultSelected = (res.offers || []).slice(0, 6).map((o) => o.card_id);
      setSelectedOfferIds(defaultSelected);
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized?.();
        return;
      }
      onFlash?.(err.message || "Could not load offers for this category.", true);
    } finally {
      setLoadingOffers(false);
    }
  };

  const handleSaveConfig = async (recalculatePrices = false) => {
    setSavingConfig(true);
    try {
      const payload = {
        exchangeRateEtb: Number(exchangeRateEtb),
        profitMarginPct: Number(profitMarginPct),
        recalculatePrices
      };
      if (webhookSecret.trim()) {
        payload.webhookSecret = webhookSecret.trim();
      }
      const res = await adminApi.fazercardsSaveConfig(payload);
      setWebhookSecret("");
      onFlash?.(
        recalculatePrices
          ? `Pricing saved (${res.config.exchangeRateEtb} ETB/USD · ${res.config.profitMarginPct}% margin). Repriced ${res.repricedPackages} linked packages.`
          : `Pricing settings saved (${res.config.exchangeRateEtb} ETB/USD · ${res.config.profitMarginPct}% margin).`
      );
      await loadAccount();
      if (recalculatePrices) {
        await onProductsChanged?.();
      }
      if (selectedCategory) {
        handleOpenCategory(selectedCategory, false);
      }
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not save pricing settings.", true);
    } finally {
      setSavingConfig(false);
    }
  };

  const toggleOfferSelection = (cardId) => {
    setSelectedOfferIds((prev) =>
      prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId]
    );
  };

  const handleMapOrImportCategory = async (mapToExisting) => {
    if (!categoryOffers || !selectedCategory) return;
    const chosen = (categoryOffers.offers || []).filter((o) =>
      selectedOfferIds.includes(o.card_id)
    );
    if (chosen.length === 0) {
      onFlash?.("Select at least one offer to import or map.", true);
      return;
    }
    if (mapToExisting && !targetProductId) {
      onFlash?.("Choose an existing BirrDrop product to map to.", true);
      return;
    }
    setMappingBusy(true);
    try {
      const fieldKey = categoryOffers.fields?.[0]?.key || "player_id";
      const res = await adminApi.fazercardsMapProduct({
        productId: mapToExisting ? targetProductId : "",
        category_id: selectedCategory.category_id,
        name: selectedCategory.name,
        kind: categoryOffers.kind || kind,
        fieldKey,
        description: selectedCategory.note || "",
        offers: chosen
      });
      onFlash?.(
        res.mode === "mapped"
          ? `Mapped ${chosen.length} FazerCards offers onto "${res.product.name}".`
          : `Imported "${res.product.name}" with ${chosen.length} FazerCards packages.`
      );
      await onProductsChanged?.();
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Could not map FazerCards product.", true);
    } finally {
      setMappingBusy(false);
    }
  };

  const handleImportSingleOffer = (offer) => {
    if (!selectedCategory) return;
    const activeKind = categoryOffers?.kind || kind;
    const fieldKey = categoryOffers?.fields?.[0]?.key || "player_id";
    const dynamicEtb = computePreviewEtb(offer.price_usd, exchangeRateEtb, profitMarginPct);
    onImportProduct?.({
      name: `${selectedCategory.name} – ${offer.name}`,
      category: activeKind === "topup" ? "Game Currencies" : "Game Passes",
      deliveryType: activeKind === "topup" ? "UID Top-Up" : "Instant Code",
      fulfillmentType: "auto_fazercards",
      fazercardsKind: activeKind,
      fazercardsCategoryId: selectedCategory.category_id,
      fazercardsFieldKey: fieldKey,
      stock: offer.stock ?? 50,
      requiresId: activeKind === "topup",
      inputType: activeKind === "topup" ? "uid" : "none",
      inputLabel: activeKind === "topup" ? "Player ID (UID)" : null,
      inputPlaceholder: activeKind === "topup" ? "e.g. 5123456789" : null,
      description:
        selectedCategory.note ||
        `${selectedCategory.name} (${offer.name}) — automated FazerCards delivery.`,
      packages: [
        {
          id: "",
          label: offer.name,
          priceEtb: dynamicEtb || 250,
          tag: "Auto",
          fazercardsCategoryId: selectedCategory.category_id,
          fazercardsCardId: offer.card_id,
          fazercardsKind: activeKind,
          fazercardsFieldKey: fieldKey,
          wholesaleUsd: offer.price_usd
        }
      ],
      _fazercardsMeta: {
        wholesaleUsd: offer.price_usd,
        suggestedEtb: dynamicEtb,
        categoryId: selectedCategory.category_id,
        cardId: offer.card_id
      }
    });
  };

  const handleImportPopular = async () => {
    if (
      !window.confirm(
        "Import & sync all 25 curated Global & Ethiopia/MENA compatible FazerCards games and gift cards (PUBG Auto, Free Fire MENA & Global Pins, Mobile Legends, Genshin, Xbox Game Pass MENA, Steam Global, Roblox Global, Razer Gold, etc.)?\nRegion-locked non-Ethiopia SKUs are automatically excluded."
      )
    ) {
      return;
    }
    setImportingPopular(true);
    try {
      const res = await adminApi.fazercardsImportPopular();
      onFlash?.(
        `FazerCards sync complete: ${res.importedCount} imported, ${res.updatedCount} updated (${res.skippedCount} skipped).`
      );
      await onProductsChanged?.();
      await loadCategories(kind, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash?.(err.message || "Popular FazerCards import failed.", true);
    } finally {
      setImportingPopular(false);
    }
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

  const liveBalance = Number(accountInfo?.balance ?? 0);
  const lowBalance = accountInfo?.ok && liveBalance < 5;
  const sampleUsdPrice = computePreviewEtb(1, exchangeRateEtb, profitMarginPct);

  return (
    <section className="adm-gemini" data-testid="admin-fazercards-panel">
      <div className="adm-gemini-head">
        <div>
          <h2>
            <Gamepad2 size={17} aria-hidden="true" />
            <span>FazerCards Reseller API v2</span>
          </h2>
          <p className="adm-sub">
            Automated game top-ups (PUBG Mobile Auto, Free Fire) &amp; gift cards via{" "}
            <code>FAZERCARDS_API_KEY</code> (server-side only).
            {filteredOutCount > 0 && (
              <> · <strong>{filteredOutCount}</strong> region-locked non-Ethiopia SKUs auto-filtered.</>
            )}
          </p>
        </div>

        <div className="adm-gemini-actions">
          <button
            type="button"
            className="btn-small"
            disabled={loadingAccount || loadingCatalog || importingPopular}
            onClick={() => {
              loadAccount();
              loadCategories(kind, true);
            }}
            data-testid="fazercards-refresh-btn"
          >
            <RefreshCw size={13} className={loadingAccount || loadingCatalog ? "spin" : ""} />
            <span>{loadingAccount || loadingCatalog ? "Syncing…" : "Refresh Live Data"}</span>
          </button>
          <button
            type="button"
            className="btn-small solid"
            disabled={loadingAccount || loadingCatalog || importingPopular}
            onClick={handleImportPopular}
            data-testid="fazercards-import-popular-btn"
          >
            <Download size={13} />
            <span>
              {importingPopular ? "Importing Catalog…" : "Import Global & MENA (25)"}
            </span>
          </button>
        </div>
      </div>

      {accountError && (
        <div className="adm-gemini-alert warn" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>FazerCards Connection Notice:</strong> {accountError}
          </div>
        </div>
      )}

      {lowBalance && (
        <div className="adm-gemini-alert warn" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>Low FazerCards USDT Balance (${liveBalance.toFixed(2)} USD):</strong> Top up
            your FazerCards reseller wallet via USDT (TRC20/BEP20) or Binance Pay before enabling
            live automated fulfillment.
          </div>
        </div>
      )}

      <div className="adm-gemini-kpis">
        <div
          className={`adm-kpi ${lowBalance ? "hot" : "good"}`}
          data-testid="fazercards-balance-kpi"
        >
          <span>
            <Wallet size={11} style={{ display: "inline", marginRight: 4 }} aria-hidden="true" />
            FazerCards USD Balance
          </span>
          <b>
            {accountInfo?.ok
              ? `$${liveBalance.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4
                })} ${accountInfo.currency || "USD"}`
              : loadingAccount
              ? "…"
              : "—"}
          </b>
        </div>

        <div className="adm-kpi">
          <span>Reseller Account</span>
          <b style={{ fontSize: 15 }}>
            {accountInfo?.account?.login
              ? `${accountInfo.account.login} (${accountInfo.account.plan || "active"})`
              : "—"}
          </b>
        </div>

        <div className="adm-kpi">
          <span>API Orders / Spent</span>
          <b style={{ fontSize: 16 }}>
            {accountInfo?.account?.summary
              ? `${accountInfo.account.summary.totalOrders || 0} · $${Number(
                  accountInfo.account.summary.totalSpent || 0
                ).toFixed(2)}`
              : "—"}
          </b>
        </div>

        <div className="adm-kpi good">
          <span>Linked in BirrDrop</span>
          <b>{linkedProductsCount}</b>
        </div>
      </div>

      {/* Pricing & Webhook Config */}
      <div className="adm-gemini-tools">
        <div className="adm-gemini-card">
          <div className="adm-gemini-card-head">
            <h3>
              <Settings2 size={15} aria-hidden="true" />
              <span>Dynamic ETB Pricing Formula</span>
            </h3>
            <span className="adm-sub">
              Preview: <strong>$1.00 USD → {sampleUsdPrice.toLocaleString("en-US")} ETB</strong>
            </span>
          </div>

          <div className="adm-form-grid" style={{ marginBottom: 0 }}>
            <div className="field">
              <label className="label" htmlFor="fc-rate">
                ETB / USD Exchange Rate
              </label>
              <input
                id="fc-rate"
                type="number"
                min="1"
                step="0.5"
                className="input"
                value={exchangeRateEtb}
                onChange={(e) => setExchangeRateEtb(e.target.value)}
                data-testid="fazercards-rate-input"
              />
            </div>

            <div className="field">
              <label className="label" htmlFor="fc-margin">
                Profit Margin (%)
              </label>
              <input
                id="fc-margin"
                type="number"
                min="0"
                max="500"
                step="1"
                className="input"
                value={profitMarginPct}
                onChange={(e) => setProfitMarginPct(e.target.value)}
                data-testid="fazercards-margin-input"
              />
            </div>
          </div>

          <div className="adm-fc-btn-row">
            <button
              type="button"
              className="btn-small"
              disabled={savingConfig}
              onClick={() => handleSaveConfig(false)}
              data-testid="fazercards-save-config-btn"
            >
              {savingConfig ? "Saving…" : "Save Settings"}
            </button>
            <button
              type="button"
              className="btn-small solid"
              disabled={savingConfig}
              onClick={() => handleSaveConfig(true)}
              data-testid="fazercards-reprice-btn"
            >
              {savingConfig ? "Updating…" : "Save & Recalculate Linked Prices"}
            </button>
          </div>
        </div>

        <div className="adm-gemini-card">
          <div className="adm-gemini-card-head">
            <h3>
              <Webhook size={15} aria-hidden="true" />
              <span>Async Order Webhook</span>
            </h3>
            <span className={`tag ${accountInfo?.config?.hasWebhookSecret ? "good" : "wait"}`}>
              {accountInfo?.config?.hasWebhookSecret ? "HMAC Secret Active" : "Optional Secret"}
            </span>
          </div>

          <div className="field" style={{ marginBottom: 4 }}>
            <label className="label">Webhook Listener Endpoint</label>
            <div className="adm-fc-copy-row">
              <code className="adm-fc-url" data-testid="fazercards-webhook-url">
                {webhookUrl}
              </code>
              <button type="button" className="btn-small" onClick={handleCopyWebhook}>
                {copiedWebhook ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedWebhook ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>

          <div className="field" style={{ marginBottom: 4 }}>
            <label className="label" htmlFor="fc-wh-secret">
              Update Webhook Secret (from FazerCards Settings → Webhook)
            </label>
            <input
              id="fc-wh-secret"
              type="password"
              className="input"
              placeholder={
                accountInfo?.config?.hasWebhookSecret
                  ? "Secret saved — leave blank to keep current"
                  : "Paste HMAC signing secret (optional)"
              }
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
            />
          </div>
          <p className="adm-sub">
            FazerCards sends <code>order.status_changed</code> here; BirrDrop auto-delivers or
            auto-refunds the buyer&apos;s ETB wallet in real time.
          </p>
        </div>
      </div>

      {/* Catalog Browser & Dynamic Mapper */}
      <div className="adm-gemini-card">
        <div className="adm-prostore-toolbar">
          <div className="adm-split-mode" role="tablist" aria-label="FazerCards catalog kind">
            <button
              type="button"
              role="tab"
              aria-selected={kind === "topup"}
              className={`adm-pill ${kind === "topup" ? "on" : ""}`}
              onClick={() => {
                setKind("topup");
                setSelectedCategory(null);
                setCategoryOffers(null);
              }}
              data-testid="fazercards-kind-topup"
            >
              <Gamepad2 size={13} /> Game Top-Ups
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === "gift_card"}
              className={`adm-pill ${kind === "gift_card" ? "on" : ""}`}
              onClick={() => {
                setKind("gift_card");
                setSelectedCategory(null);
                setCategoryOffers(null);
              }}
              data-testid="fazercards-kind-giftcard"
            >
              <Gift size={13} /> Gift Cards
            </button>
          </div>

          <div className="adm-prostore-search">
            <Search size={14} className="adm-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="input"
              placeholder={
                kind === "topup"
                  ? "Search games (e.g. PUBG, Free Fire, Mobile Legends)…"
                  : "Search gift cards (e.g. Steam, Xbox, PSN)…"
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="fazercards-search-input"
            />
          </div>
        </div>

        {catalogError && (
          <p className="note warn" style={{ marginTop: 4 }}>
            {catalogError}
          </p>
        )}

        {/* Selected Category Offers & Mapping Panel */}
        {selectedCategory && (
          <div className="adm-fc-drawer" data-testid="fazercards-offers-drawer">
            <div className="adm-gemini-card-head">
              <div>
                <h3 style={{ marginBottom: 2 }}>
                  {selectedCategory.name}{" "}
                  <code style={{ fontSize: 12, fontWeight: 500 }}>
                    ({selectedCategory.category_id})
                  </code>
                </h3>
                {selectedCategory.note && (
                  <p className="adm-sub" style={{ whiteSpace: "pre-line", marginTop: 2 }}>
                    {selectedCategory.note.split("\n").slice(0, 2).join(" · ")}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="btn-small"
                onClick={() => {
                  setSelectedCategory(null);
                  setCategoryOffers(null);
                }}
              >
                Close
              </button>
            </div>

            {loadingOffers ? (
              <p className="adm-empty">Loading live offers &amp; wholesale prices…</p>
            ) : !categoryOffers?.offers?.length ? (
              <p className="adm-empty">No active offers returned for this category right now.</p>
            ) : (
              <>
                <div className="adm-fc-map-bar">
                  <div className="adm-fc-map-group">
                    <select
                      className="input"
                      value={targetProductId}
                      onChange={(e) => setTargetProductId(e.target.value)}
                      aria-label="Existing BirrDrop product to map"
                    >
                      <option value="">Map to existing BirrDrop product…</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.category})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn-small solid"
                      disabled={mappingBusy || !targetProductId || selectedOfferIds.length === 0}
                      onClick={() => handleMapOrImportCategory(true)}
                      data-testid="fazercards-map-existing-btn"
                    >
                      <Link2 size={12} />
                      <span>
                        {mappingBusy
                          ? "Mapping…"
                          : `Map ${selectedOfferIds.length} Selected`}
                      </span>
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn-small"
                    disabled={mappingBusy || selectedOfferIds.length === 0}
                    onClick={() => handleMapOrImportCategory(false)}
                    data-testid="fazercards-import-new-btn"
                  >
                    <Download size={12} />
                    <span>Import {selectedOfferIds.length} as New Product</span>
                  </button>
                </div>

                <div className="adm-table-wrap">
                  <table className="adm-table" data-testid="fazercards-offers-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }} />
                        <th>Offer / Card ID</th>
                        <th>Package Name</th>
                        <th className="num">Wholesale USD</th>
                        <th className="num">Dynamic ETB</th>
                        {categoryOffers.kind === "gift_card" && <th>Stock</th>}
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {categoryOffers.offers.map((offer) => {
                        const checked = selectedOfferIds.includes(offer.card_id);
                        const dynamicEtb = computePreviewEtb(
                          offer.price_usd,
                          exchangeRateEtb,
                          profitMarginPct
                        );
                        return (
                          <tr key={offer.card_id} className={checked ? "adm-row-linked" : ""}>
                            <td>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleOfferSelection(offer.card_id)}
                                aria-label={`Select ${offer.name}`}
                              />
                            </td>
                            <td>
                              <code>{offer.card_id}</code>
                            </td>
                            <td className="strong">{offer.name}</td>
                            <td className="num">${Number(offer.price_usd || 0).toFixed(4)}</td>
                            <td className="num strong">
                              {dynamicEtb.toLocaleString("en-US")} ETB
                            </td>
                            {categoryOffers.kind === "gift_card" && (
                              <td>
                                <span
                                  className={`tag ${
                                    offer.stock > 0 ? "good" : "bad"
                                  }`}
                                >
                                  {offer.stock > 0 ? `${offer.stock} left` : "Out"}
                                </span>
                              </td>
                            )}
                            <td className="adm-actions">
                              <button
                                type="button"
                                className="btn-small"
                                onClick={() => handleImportSingleOffer(offer)}
                              >
                                <Download size={12} />
                                <span>Single Import</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {loadingCatalog && categories.length === 0 ? (
          <p className="adm-empty">Loading FazerCards categories…</p>
        ) : filteredCategories.length === 0 ? (
          <p className="adm-empty">
            {categories.length === 0
              ? "No FazerCards categories available. Check FAZERCARDS_API_KEY."
              : "No categories match your search."}
          </p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table" data-testid="fazercards-catalog-table">
              <thead>
                <tr>
                  <th>Category ID</th>
                  <th>Game / Digital Service</th>
                  <th>Store Link</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredCategories.slice(0, 80).map((cat) => {
                  const linked = linkedByCategory.get(cat.category_id);
                  const isSelected = selectedCategory?.category_id === cat.category_id;
                  return (
                    <tr
                      key={cat.category_id}
                      className={linked ? "adm-row-linked" : isSelected ? "adm-row-hot" : ""}
                    >
                      <td>
                        <code>{cat.category_id}</code>
                      </td>
                      <td>
                        <span className="strong">{cat.name}</span>
                        {cat.note && (
                          <>
                            <br />
                            <span className="adm-sub">
                              {cat.note.split("\n")[0].slice(0, 90)}
                            </span>
                          </>
                        )}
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
                        <button
                          type="button"
                          className={`btn-small ${isSelected ? "solid" : ""}`}
                          onClick={() => handleOpenCategory(cat)}
                          data-testid={`fazercards-open-${cat.category_id}`}
                        >
                          <span>{isSelected ? "Viewing Offers" : "View Offers & Map"}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredCategories.length > 80 && (
              <p className="adm-sub" style={{ padding: "8px 4px" }}>
                Showing 80 of {filteredCategories.length} categories — use search above to narrow down.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
