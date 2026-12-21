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

export default function CategoryGrid({
  activeCategoryId = "all",
  counts = {},
  onSelect
}) {
  const tiles = [
    { id: "all", label: "All", shortLabel: "All" },
    ...STOREFRONT_CATEGORIES
  ];

  return (
    <section className="cat-grid-wrap" aria-label="Browse categories" data-testid="category-grid">
      <div className="cat-grid" role="tablist" aria-label="Store categories">
        {tiles.map((tile) => {
          const Icon = CATEGORY_ICONS[tile.id] || LayoutGrid;
          const active = activeCategoryId === tile.id;
          const count = tile.id === "all" ? null : counts[tile.id];
          const empty = tile.id !== "all" && count === 0;
          return (
            <button
              key={tile.id}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={empty}
              className={`cat-tile ${active ? "active" : ""} ${empty ? "empty" : ""}`}
              onClick={() => onSelect?.(tile.id)}
              data-testid={`store-cat-${tile.id}`}
            >
              <span className="cat-tile-icon" aria-hidden="true">
                <Icon size={16} strokeWidth={2} />
              </span>
              <span className="cat-tile-label">{tile.shortLabel || tile.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
