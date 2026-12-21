import { ArrowLeft, ArrowRight, Star } from "lucide-react";
import { getProductDetails } from "../utils/productDetails.js";
import {
  formatCardDisplay,
  getCardStockState,
  isRecentlyAdded,
  sortOutOfStockLast
} from "../utils/cardFormat.js";
import Art from "./Art.jsx";

// Package shelf supporting both horizontal carousel previews (default `All` overview)
// and full responsive vertical grids (when a filter pill, category, or "See all" is active).
export default function PackageShelf({
  title,
  count = null,
  hint,
  actionLabel = "",
  onAction = null,
  backLabel = "Back",
  onBack = null,
  hideHeader = false,
  layout = "carousel",
  items,
  onSelect
}) {
  if (!items.length) return null;

  const isGrid = layout === "grid";
  const orderedItems = sortOutOfStockLast(items);

  return (
    <section
      className={`shelf ${isGrid ? "shelf-expanded" : ""}`}
      aria-label={title}
      data-testid={`shelf-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      data-layout={isGrid ? "grid" : "carousel"}
    >
      {!hideHeader && (
        <div className="section-head">
          <h2 className="section-head-title">
            <span>{title}</span>
            {typeof count === "number" && (
              <span className="section-head-count">({count})</span>
            )}
          </h2>
          {onBack ? (
            <button
              type="button"
              className="section-head-back"
              onClick={onBack}
              data-testid="shelf-back-btn"
            >
              <ArrowLeft size={13} strokeWidth={2.4} aria-hidden="true" />
              <span>{backLabel}</span>
            </button>
          ) : actionLabel && onAction ? (
            <button type="button" className="section-head-btn" onClick={onAction}>
              {actionLabel}
            </button>
          ) : (
            hint && <span>{hint}</span>
          )}
        </div>
      )}

      <ul className={isGrid ? "shelf-grid" : "shelf-track"}>
        {orderedItems.map(({ product, pkg }) => {
          const display = formatCardDisplay(product, pkg);
          const stockState = getCardStockState(product, pkg);
          const showNew = isRecentlyAdded(product);
          const rating = getProductDetails(product).rating;

          return (
            <li key={`${product.id}:${pkg.id}`}>
              <button
                type="button"
                className={`pkg ${stockState.outOfStock ? "out" : ""}`}
                onClick={() => onSelect(product, pkg.id)}
              >
                <Art
                  product={product}
                  className="pkg-art"
                  durationPill={display.durationPill}
                >
                  {stockState.outOfStock ? (
                    <span className="oos-stamp" data-testid="card-oos-pill">
                      Out of stock
                    </span>
                  ) : stockState.showLowStock ? (
                    <span className="pkg-stock-pill low" data-testid="card-stock-pill">
                      <i className="pkg-stock-dot" aria-hidden="true" />
                      {stockState.badgeText}
                    </span>
                  ) : null}
                </Art>
                <span className="pkg-body">
                  <span className="pkg-head-row">
                    <span className="pkg-name">{display.title}</span>
                    {rating !== null ? (
                      <span className="mini-rating" aria-label={`Rated ${rating.toFixed(1)}`}>
                        <Star size={10} fill="currentColor" strokeWidth={2} aria-hidden="true" />
                        {rating.toFixed(1)}
                      </span>
                    ) : showNew ? (
                      <span className="pkg-new-badge" aria-label="New product" data-testid="card-new-badge">
                        New
                      </span>
                    ) : null}
                  </span>
                  {display.subtitle && (
                    <span className="pkg-product">{display.subtitle}</span>
                  )}
                  <span className="pkg-foot">
                    <span className="pkg-price">
                      <b>{pkg.priceEtb.toLocaleString("en-US")}</b> ETB
                    </span>
                    <span className="buy-arrow" aria-hidden="true">
                      <ArrowRight size={14} strokeWidth={2.5} />
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
