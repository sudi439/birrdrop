import { memo, useEffect, useState } from "react";
import { brandFor } from "../utils/brand.js";

// Minimal geometric icon per product so buyers recognize the brand at a glance.
function BrandGlyph({ id }) {
  switch (id) {
    case "pubg-uc":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="8" cy="8" r="5" />
          <path d="M8 1.5v2.5M8 12v2.5M1.5 8H4M12 8h2.5" />
        </svg>
      );
    case "ff-diamonds":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true">
          <path d="M8 1.5 13.5 6 8 14.5 2.5 6 8 1.5Z" />
        </svg>
      );
    case "xbox-gpu":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <path d="M4.5 4.8 11.5 11.2M11.5 4.8 4.5 11.2" />
        </svg>
      );
    case "psn-10":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true">
          <path d="M3 10.5c0-1.6 1.2-3 2.8-3h4.4c1.6 0 2.8 1.4 2.8 3 0 1.4-1 2.2-2.1 2.2-.8 0-1.4-.4-1.9-1H7c-.5.6-1.1 1-1.9 1-1.1 0-2.1-.8-2.1-2.2Z" />
          <path d="M8 3.5v4" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case "steam-10":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="10.5" cy="5.5" r="2.8" />
          <circle cx="5" cy="11" r="2.2" />
          <path d="M6.8 9.4 8.7 7.3" />
        </svg>
      );
    case "canva-pro":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M12.2 4.8a5 5 0 1 0 0 6.4" strokeLinecap="round" />
        </svg>
      );
    case "chatgpt-plus":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true">
          <path d="M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4 8 1.5Z" />
        </svg>
      );
    case "netflix-4k":
      return (
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true">
          <path d="M4.5 2.5 13 8l-8.5 5.5v-11Z" />
        </svg>
      );
    default:
      return null;
  }
}

// Product artwork on its brand colour. Falls back to the coloured mark if the
// image file is missing.
const Art = memo(function Art({
  product,
  className = "",
  showBadge = false,
  durationPill = null,
  priority = false,
  width = 320,
  height = 240,
  children
}) {
  const brand = brandFor(product);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [brand.image]);

  return (
    <span
      className={`art ${brand.isBrandLogo ? "art-logo" : ""} ${className}`}
      data-brand-badge={brand.badge || ""}
      style={{ background: brand.bg, color: brand.fg }}
    >
      {!brand.image || failed ? (
        <b className="art-mark" aria-hidden="true">
          {brand.mark}
        </b>
      ) : (
        <img
          src={brand.image}
          alt=""
          width={width}
          height={height}
          className={brand.isBrandLogo ? "art-logo-img" : undefined}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : undefined}
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}
      {durationPill ? (
        <span className="duration-pill" data-testid="card-duration-pill">
          {durationPill}
        </span>
      ) : (
        showBadge &&
        brand.badge && (
          <span className="brand-pill">
            <BrandGlyph id={product.id} />
            <span>{brand.badge}</span>
          </span>
        )
      )}
      {children}
    </span>
  );
});

export default Art;
