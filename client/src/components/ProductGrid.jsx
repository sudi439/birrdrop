import { ArrowRight } from "lucide-react";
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
        const stock = product.stock ?? 0;
        const outOfStock = stock <= 0;
        const lowStock = stock > 0 && stock <= 5;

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
                <span className="card-meta">
                  {product.packages.length} {product.packages.length === 1 ? "option" : "options"}
                </span>
                <span className={`card-stock ${outOfStock ? "out" : lowStock ? "low" : ""}`}>
                  {outOfStock ? "Out of stock" : `${stock} in stock`}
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
