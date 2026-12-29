import { memo, useEffect, useRef } from "react";
import {
  Gamepad2,
  Gift,
  LayoutGrid,
  Palette,
  Shield,
  Sparkles,
  Tv,
  Users
} from "lucide-react";
import { STOREFRONT_CATEGORIES } from "../utils/catalogGroups.js";

const CATEGORY_ICONS = {
  all: LayoutGrid,
  "game-topups": Gamepad2,
  "gift-cards": Gift,
  "ai-tools": Sparkles,
  "streaming-music": Tv,
  "design-video": Palette,
  social: Users,
  "vpn-software": Shield
};

const CHIPS = [{ id: "all", label: "All" }, ...STOREFRONT_CATEGORIES];

const CategoryCard = memo(function CategoryCard({ chip, active, empty, count, onSelect }) {
  const Icon = CATEGORY_ICONS[chip.id] || LayoutGrid;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      disabled={empty}
      className={`cat-chip ${active ? "active" : ""} ${empty ? "empty" : ""}`}
      onClick={() => onSelect?.(chip.id)}
      data-testid={`store-cat-${chip.id}`}
    >
      <Icon size={14} strokeWidth={2.1} className="cat-chip-icon" aria-hidden="true" />
      <span className="cat-chip-label">{chip.label}</span>
      {active && typeof count === "number" && count > 0 && (
        <span className="cat-chip-count" aria-label={`${count} items`}>
          {count}
        </span>
      )}
    </button>
  );
});

const CategoryGrid = memo(function CategoryGrid({
  activeCategoryId = "all",
  counts = {},
  loading = false,
  onSelect
}) {
  const trackRef = useRef(null);

  // Keep the active chip smoothly visible when switching via Hero CTA or BackButton
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const activeEl = track.querySelector('[aria-selected="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
    }
  }, [activeCategoryId]);

  return (
    <nav
      className="cat-chips-bar"
      aria-label="Browse categories"
      data-testid="category-chips-bar"
    >
      <div
        ref={trackRef}
        className="cat-chips-track"
        role="tablist"
        aria-label="Store categories"
      >
        {CHIPS.map((chip) => {
          const active = activeCategoryId === chip.id;
          const count = chip.id === "all" ? null : counts[chip.id];
          const empty = !loading && chip.id !== "all" && count === 0;
          return (
            <CategoryCard
              key={chip.id}
              chip={chip}
              active={active}
              empty={empty}
              count={count}
              onSelect={onSelect}
            />
          );
        })}
      </div>
    </nav>
  );
});

export default CategoryGrid;
