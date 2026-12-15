import { ArrowRight, Star } from "lucide-react";
import { getProductDetails } from "../utils/productDetails.js";
import Art from "./Art.jsx";

function shortLabel(pkgLabel, productName) {
  if (pkgLabel.toLowerCase().startsWith(productName.toLowerCase())) {
    const trimmed = pkgLabel.slice(productName.length).replace(/^[\s–-]+/, "").trim();
    if (trimmed) return trimmed;
  }
  return pkgLabel;
}

// Horizontal shelf of unified fixed-size package cards. Tapping a card opens
// the product detail view with that package already selected.
export default function PackageShelf({
  title,
  hint,
  actionLabel = "",
  onAction = null,
  items,
  onSelect
}) {
  if (!items.length) return null;

  return (
    <section className="shelf" aria-label={title} data-testid={`shelf-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
      <div className="section-head">
        <h2>{title}</h2>
        {actionLabel && onAction ? (
          <button type="button" className="section-head-btn" onClick={onAction}>
            {actionLabel}
          </button>
        ) : (
          hint && <span>{hint}</span>
        )}
      </div>

      <ul className="shelf-track">
        {items.map(({ product, pkg }) => {
          const stock = Number(product.stock ?? 0);
          const outOfStock = stock <= 0 || product.supplierInStock === false;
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
                      {stock > 999 ? "999+" : stock} left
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
