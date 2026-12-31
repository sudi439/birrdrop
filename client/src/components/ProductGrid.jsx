import { ArrowRight } from "lucide-react";
import {
  formatCardDisplay,
  getCardStockState,
  isRecentlyAdded,
  sortOutOfStockLast
} from "../utils/cardFormat.js";
import Art from "./Art.jsx";

export default function ProductGrid({ products, loading, onSelectProduct }) {
  if (loading) {
    return <p className="empty">Loading catalog…</p>;
  }

  if (!products.length) {
    return (
      <div className="empty">
        <strong>Nothing found</strong>
        Try a different word or switch category.
      </div>
    );
  }

  const orderedProducts = sortOutOfStockLast(products);

  return (
    <ul className="grid" aria-label="Digital products">
      {orderedProducts.map((product, idx) => {
        const minPrice = Math.min(...product.packages.map((p) => p.priceEtb));
        const display = formatCardDisplay(product);
        const stockState = getCardStockState(product);
        const showNew = isRecentlyAdded(product);

        return (
          <li key={product.id}>
            <button
              type="button"
              className={`card ${stockState.outOfStock ? "out" : ""}`}
              onClick={() => onSelectProduct(product)}
            >
              <Art
                product={product}
                className="card-art"
                durationPill={display.durationPill}
                priority={idx < 6}
              >
                {stockState.outOfStock ? (
                  <span className="oos-stamp" data-testid="card-oos-pill">
                    Out of Stock
                  </span>
                ) : stockState.showLowStock ? (
                  <span className="pkg-stock-pill low" data-testid="card-stock-pill">
                    <i className="pkg-stock-dot" aria-hidden="true" />
                    {stockState.badgeText}
                  </span>
                ) : null}
              </Art>
              <span className="card-body">
                <span className="pkg-head-row">
                  <span className="card-name">{display.title}</span>
                  {showNew ? (
                    <span className="pkg-new-badge" aria-label="New product" data-testid="card-new-badge">
                      New
                    </span>
                  ) : null}
                </span>
                {display.subtitle && (
                  <span className="card-meta">{display.subtitle}</span>
                )}
                <span className="card-foot">
                  <span className="card-price">
                    from <b>{minPrice.toLocaleString("en-US")}</b> ETB
                  </span>
                  <span className="card-cta" aria-hidden="true">
                    {stockState.outOfStock ? "Out of Stock" : <ArrowRight size={14} strokeWidth={2.5} />}
                  </span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
