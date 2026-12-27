import { memo } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  formatCardDisplay,
  getCardStockState,
  isRecentlyAdded,
  sortOutOfStockLast
} from "../utils/cardFormat.js";
import { sortGroupsOutOfStockLast } from "../utils/catalogGroups.js";
import Art from "./Art.jsx";

const GroupedProductCard = memo(function GroupedProductCard({ group, priority, onSelect }) {
  const outOfStock = group.allOutOfStock;
  const showLowStock = !outOfStock && group.totalStock > 0 && group.totalStock <= 10;
  const stockText = showLowStock
    ? `${group.totalStock.toLocaleString("en-US")} left`
    : null;
  const subtitle =
    group.optionCount > 1
      ? `${group.optionCount} options`
      : group.options[0]?.delivery || "";

  return (
    <li>
      <button
        type="button"
        className={`pkg ${outOfStock ? "out" : ""}`}
        onClick={() => onSelect(group)}
        data-testid={`group-card-${group.groupKey}`}
      >
        <Art
          product={group.representativeProduct}
          className="pkg-art"
          durationPill={group.durationPill}
          priority={priority}
        >
          {outOfStock ? (
            <span className="oos-stamp" data-testid="card-oos-pill">
              Out of stock
            </span>
          ) : showLowStock ? (
            <span className="pkg-stock-pill low" data-testid="card-stock-pill">
              <i className="pkg-stock-dot" aria-hidden="true" />
              {stockText}
            </span>
          ) : null}
        </Art>
        <span className="pkg-body">
          <span className="pkg-head-row">
            <span className="pkg-name">{group.title}</span>
            {group.isNew ? (
              <span
                className="pkg-new-badge"
                aria-label="New product"
                data-testid="card-new-badge"
              >
                New
              </span>
            ) : null}
          </span>
          {subtitle && <span className="pkg-product">{subtitle}</span>}
          <span className="pkg-foot">
            <span className="pkg-price">
              <span className="pkg-from">From</span>{" "}
              <b>{group.fromPriceEtb.toLocaleString("en-US")}</b> ETB
            </span>
            <span className="buy-arrow" aria-hidden="true">
              <ArrowRight size={14} strokeWidth={2.5} />
            </span>
          </span>
          {!outOfStock && (
            <span className="pkg-hover-cta" aria-hidden="true">
              <span>{group.optionCount > 1 ? "View options" : "Buy now"}</span>
              <ArrowRight size={13} strokeWidth={2.5} />
            </span>
          )}
        </span>
      </button>
    </li>
  );
});

const SinglePackageCard = memo(function SinglePackageCard({ product, pkg, priority, onSelect }) {
  const display = formatCardDisplay(product, pkg);
  const stockState = getCardStockState(product, pkg);
  const showNew = isRecentlyAdded(product);

  return (
    <li>
      <button
        type="button"
        className={`pkg ${stockState.outOfStock ? "out" : ""}`}
        onClick={() => onSelect(product, pkg.id)}
      >
        <Art
          product={product}
          className="pkg-art"
          durationPill={display.durationPill}
          priority={priority}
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
            {showNew ? (
              <span
                className="pkg-new-badge"
                aria-label="New product"
                data-testid="card-new-badge"
              >
                New
              </span>
            ) : null}
          </span>
          {display.subtitle && <span className="pkg-product">{display.subtitle}</span>}
          <span className="pkg-foot">
            <span className="pkg-price">
              <b>{pkg.priceEtb.toLocaleString("en-US")}</b> ETB
            </span>
            <span className="buy-arrow" aria-hidden="true">
              <ArrowRight size={14} strokeWidth={2.5} />
            </span>
          </span>
          {!stockState.outOfStock && (
            <span className="pkg-hover-cta" aria-hidden="true">
              <span>Buy now</span>
              <ArrowRight size={13} strokeWidth={2.5} />
            </span>
          )}
        </span>
      </button>
    </li>
  );
});

export const ShelfSkeleton = memo(function ShelfSkeleton({
  title = "",
  layout = "carousel",
  count = 5
}) {
  const isGrid = layout === "grid";
  return (
    <section
      className={`shelf shelf-skeleton ${isGrid ? "shelf-expanded" : ""}`}
      aria-busy="true"
      aria-label={title ? `Loading ${title}` : "Loading catalog"}
    >
      <div className="section-head">
        <div className="skeleton-bar skeleton-title" aria-hidden="true" />
      </div>
      <ul className={isGrid ? "shelf-grid" : "shelf-track"} aria-hidden="true">
        {Array.from({ length: count }).map((_, idx) => (
          <li key={idx}>
            <div className="pkg pkg-skeleton">
              <span className="pkg-art skeleton-shimmer" />
              <span className="pkg-body">
                <span className="skeleton-bar skeleton-name" />
                <span className="skeleton-bar skeleton-sub" />
                <span className="skeleton-bar skeleton-price" />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
});

// Package/Service shelf supporting both horizontal carousel rows (Home overview)
// and full responsive 2-column vertical grids (Category view, "See all", or Search).
const PackageShelf = memo(function PackageShelf({
  title,
  count = null,
  hint,
  actionLabel = "",
  onAction = null,
  backLabel = "Back",
  onBack = null,
  hideBackButton = false,
  hideHeader = false,
  layout = "carousel",
  eagerCount = 0,
  items,
  onSelect
}) {
  if (!items.length) return null;

  const isGrid = layout === "grid";
  const isGroupedList = Boolean(items[0] && "groupKey" in items[0]);
  const orderedItems = isGroupedList
    ? sortGroupsOutOfStockLast(items)
    : sortOutOfStockLast(items);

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
          {onBack && !hideBackButton ? (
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
        {isGroupedList
          ? orderedItems.map((group, idx) => (
              <GroupedProductCard
                key={group.groupKey}
                group={group}
                priority={idx < eagerCount}
                onSelect={onSelect}
              />
            ))
          : orderedItems.map(({ product, pkg }, idx) => (
              <SinglePackageCard
                key={`${product.id}:${pkg.id}`}
                product={product}
                pkg={pkg}
                priority={idx < eagerCount}
                onSelect={onSelect}
              />
            ))}
      </ul>
    </section>
  );
});

export default PackageShelf;
