import { ArrowLeft, ArrowRight, Star } from "lucide-react";
import { getProductDetails } from "../utils/productDetails.js";
import Art from "./Art.jsx";

function shortLabel(pkgLabel, productName) {
  if (pkgLabel.toLowerCase().startsWith(productName.toLowerCase())) {
    const trimmed = pkgLabel.slice(productName.length).replace(/^[\s–-]+/, "").trim();
    if (trimmed) return trimmed;
  }
  return pkgLabel;
}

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
        {items.map(({ product, pkg }) => {
          const stock = Math.max(
            0,
            Math.floor(Number(product.availableStock ?? product.stock ?? 0) || 0)
          );
          const outOfStock = stock <= 0 || product.inStock === false || product.supplierInStock === false;
          const lowStock = !outOfStock && stock <= 5;
          const rating = getProductDetails(product).rating;
          return (
            <li key={`${product.id}:${pkg.id}`}>
              <button
                type="button"
                className={`pkg ${outOfStock ? "out" : ""}`}
                onClick={() => onSelect(product, pkg.id)}
              >
                <Art product={product} className="pkg-art" showBadge>
                  {outOfStock ? (
                    <span className="oos-stamp">OUT OF STOCK</span>
                  ) : (
                    <span className={`pkg-stock-pill ${lowStock ? "low" : ""}`} data-testid="card-stock-pill">
                      <i className="pkg-stock-dot" aria-hidden="true" />
                      {stock.toLocaleString("en-US")} left
                    </span>
                  )}
                </Art>
                <span className="pkg-body">
                  <span className="pkg-head-row">
                    <span className="pkg-name">{shortLabel(pkg.label, product.name)}</span>
                    {rating !== null ? (
                      <span className="mini-rating" aria-label={`Rated ${rating.toFixed(1)}`}>
                        <Star size={10} fill="currentColor" strokeWidth={2} aria-hidden="true" />
                        {rating.toFixed(1)}
                      </span>
                    ) : (
                      <span className="mini-rating" aria-label="New product">
                        New
                      </span>
                    )}
                  </span>
                  <span className="pkg-product">{product.name}</span>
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
