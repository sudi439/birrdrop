import { memo, useEffect, useMemo, useRef } from "react";
import {
  Flame,
  Folder,
  Gamepad2,
  Gift,
  Globe,
  LayoutGrid,
  Palette,
  Shield,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Tv,
  Users,
  Zap
} from "lucide-react";
import { STOREFRONT_CATEGORIES } from "../utils/catalogGroups.js";

const ICON_BY_KEY = {
  all: LayoutGrid,
  gamepad: Gamepad2,
  "game-topups": Gamepad2,
  gift: Gift,
  "gift-cards": Gift,
  sparkles: Sparkles,
  "ai-tools": Sparkles,
  tv: Tv,
  "streaming-music": Tv,
  palette: Palette,
  "design-video": Palette,
  users: Users,
  social: Users,
  shield: Shield,
  "vpn-software": Shield,
  tag: Tag,
  star: Star,
  zap: Zap,
  flame: Flame,
  globe: Globe,
  folder: Folder,
  "shopping-bag": ShoppingBag,
  sliders: SlidersHorizontal
};

const CategoryCard = memo(function CategoryCard({ chip, active, empty, onSelect }) {
  const Icon = ICON_BY_KEY[chip.icon] || ICON_BY_KEY[chip.id] || LayoutGrid;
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
    </button>
  );
});

const CategoryGrid = memo(function CategoryGrid({
  categories = null,
  topBarFilters = [],
  activeCategoryId = "all",
  counts = {},
  loading = false,
  onSelect
}) {
  const trackRef = useRef(null);

  const chips = useMemo(() => {
    const sourceCats =
      Array.isArray(categories) && categories.length > 0
        ? [...categories]
            .filter((c) => c && c.visible !== false)
            .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
            .map((c) => ({
              id: String(c.slug || c.id || ""),
              label: String(c.shortLabel || c.name || c.label || "").trim(),
              icon: String(c.icon || c.slug || c.id || "folder").trim().toLowerCase()
            }))
            .filter((c) => c.id && c.label)
        : STOREFRONT_CATEGORIES.map((c) => ({
            id: c.id,
            label: c.shortLabel || c.label,
            icon: c.icon || c.id
          }));

    const catIdSet = new Set(sourceCats.map((c) => c.id));
    const filterChips = (Array.isArray(topBarFilters) ? topBarFilters : [])
      .filter((f) => f && f.visible !== false && f.placement === "top_bar")
      .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
      .filter((f) => {
        // Avoid duplicate top-bar pill if a category-type filter points directly to an already-shown category chip
        if (f.type === "category" && f.config?.categorySlug && catIdSet.has(f.config.categorySlug)) {
          return false;
        }
        return true;
      })
      .map((f) => ({
        id: `filter:${f.slug}`,
        label: f.label,
        icon: f.type === "max_price" ? "tag" : f.type === "flag" ? "flame" : "sliders"
      }));

    return [{ id: "all", label: "All", icon: "all" }, ...filterChips, ...sourceCats];
  }, [categories, topBarFilters]);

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
        {chips.map((chip) => {
          const active = activeCategoryId === chip.id;
          const count = chip.id === "all" ? null : counts[chip.id];
          const empty = !loading && chip.id !== "all" && count === 0;
          return (
            <CategoryCard
              key={chip.id}
              chip={chip}
              active={active}
              empty={empty}
              onSelect={onSelect}
            />
          );
        })}
      </div>
    </nav>
  );
});

export default CategoryGrid;
