import { memo } from "react";

/**
 * Flat monochrome skeleton matching `.pkg` storefront card dimensions.
 * Zero layout shift across mobile, tablet, and desktop grids.
 */
export const StoreCardSkeleton = memo(function StoreCardSkeleton() {
  return (
    <div className="pkg pkg-skeleton" data-testid="store-card-skeleton" aria-hidden="true">
      <span className="pkg-art skeleton-block" />
      <span className="pkg-body">
        <span className="skeleton-bar skeleton-name" />
        <span className="skeleton-bar skeleton-sub" />
        <span className="pkg-foot">
          <span className="skeleton-bar skeleton-price" />
          <span className="skeleton-bar skeleton-arrow" />
        </span>
      </span>
    </div>
  );
});

/**
 * Flat monochrome skeleton matching `.od-list-card` / order list row dimensions.
 */
export const OrderRowSkeleton = memo(function OrderRowSkeleton() {
  return (
    <li className="od-row-skeleton" data-testid="order-row-skeleton" aria-hidden="true">
      <span className="od-skel-thumb skeleton-block" />
      <div className="od-skel-main">
        <span className="skeleton-bar od-skel-title" />
        <span className="skeleton-bar od-skel-meta" />
      </div>
      <div className="od-skel-right">
        <span className="skeleton-bar od-skel-price" />
        <span className="skeleton-bar od-skel-pill" />
      </div>
    </li>
  );
});

export const OrderListSkeleton = memo(function OrderListSkeleton({ count = 3 }) {
  return (
    <ul
      className="od-list od-list-skeleton"
      role="status"
      aria-busy="true"
      aria-label="Loading orders"
      data-testid="orders-loading-skeleton"
    >
      {Array.from({ length: count }).map((_, idx) => (
        <OrderRowSkeleton key={idx} />
      ))}
    </ul>
  );
});

/**
 * Flat monochrome skeleton matching `.wlt-balance-card` dimensions.
 */
export const WalletBalanceSkeleton = memo(function WalletBalanceSkeleton() {
  return (
    <section
      className="wlt-card wlt-balance-card wlt-balance-skeleton"
      role="status"
      aria-busy="true"
      aria-label="Loading wallet balance"
      data-testid="wallet-balance-skeleton"
    >
      <span className="skeleton-bar wlt-skel-label" aria-hidden="true" />
      <span className="skeleton-bar wlt-skel-amount" aria-hidden="true" />
    </section>
  );
});
