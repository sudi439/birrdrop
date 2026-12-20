import { ArrowRight, Star } from "lucide-react";
import { getProductDetails } from "../utils/productDetails.js";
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

  return (
    <ul className="grid" aria-label="Digital products">
      {products.map((product) => {
        const minPrice = Math.min(...product.packages.map((p) => p.priceEtb));
        const isInstant = product.deliveryType === "Instant Code";
        const stock = Math.max(
          0,
          Math.floor(Number(product.availableStock ?? product.stock ?? 0) || 0)
        );
        const outOfStock = stock <= 0 || product.inStock === false || product.supplierInStock === false;
        const lowStock = !outOfStock && stock <= 5;
        const rating = getProductDetails(product).rating;

        return (
          <li key={product.id}>
            <button
              type="button"
              className={`card ${outOfStock ? "out" : ""}`}
              onClick={() => onSelectProduct(product)}
            >
              <Art product={product} className="card-art" showBadge>
                {outOfStock ? (
                  <span className="oos-stamp">Out of Stock</span>
                ) : (
                  <span className="card-flag">
                    {isInstant && <i className="dot" aria-hidden="true" />}
                    {product.deliveryType}
                  </span>
                )}
              </Art>
              <span className="card-body">
                <span className="card-name">{product.name}</span>
                <span className="card-meta-row">
                  <span className="card-meta">
                    {product.packages.length} {product.packages.length === 1 ? "option" : "options"}
                  </span>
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
                <span className={`card-stock ${outOfStock ? "out" : lowStock ? "low" : ""}`}>
                  {outOfStock ? "Out of stock" : `${stock.toLocaleString("en-US")} left`}
                </span>
                <span className="card-foot">
                  <span className="card-price">
                    from <b>{minPrice.toLocaleString("en-US")}</b> ETB
                  </span>
                  <span className="card-cta" aria-hidden="true">
                    {outOfStock ? "Sold out" : <ArrowRight size={14} strokeWidth={2.5} />}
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
