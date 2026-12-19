import {
  CheckCircle2,
  Coins,
  Flame,
  Gamepad2,
  LayoutGrid,
  Sparkles,
  Tag,
  Zap
} from "lucide-react";

const CATEGORY_ICONS = {
  All: LayoutGrid,
  "Games & Passes": Gamepad2,
  "Game Currencies": Coins,
  "Game Passes": Gamepad2,
  Subscriptions: Sparkles
};

function iconForFilter(filter) {
  if (!filter) return Tag;
  if (filter.type === "max_price") return Tag;
  if (filter.type === "flag") {
    const f = String(filter.config?.flag || "").toLowerCase();
    if (f === "popular") return Flame;
    if (f === "in_stock") return CheckCircle2;
    if (f === "auto_delivery") return Zap;
    if (f === "new") return Sparkles;
  }
  if (filter.type === "manual") return Sparkles;
  return Tag;
}

export default function CategoryTabs({
  categories,
  activeCategory,
  onSelectCategory,
  storefrontFilters = [],
  activeFilterId = null,
  onSelectFilter
}) {
  const nonAllCategories = (categories || []).filter((c) => c !== "All");
  const visibleFilters = (storefrontFilters || []).filter((f) => f && f.visible !== false);

  return (
    <section className="filters" aria-label="Storefront filters and categories">
      <div className="cats" role="tablist" aria-label="Storefront filters and categories">
        <button
          type="button"
          role="tab"
          aria-selected={activeCategory === "All" && !activeFilterId}
          className={`cat ${activeCategory === "All" && !activeFilterId ? "active" : ""}`}
          onClick={() => onSelectCategory("All")}
          data-testid="store-tab-all"
        >
          <LayoutGrid size={14} strokeWidth={2} aria-hidden="true" />
          <span>All</span>
        </button>

        {visibleFilters.map((filter) => {
          const Icon = iconForFilter(filter);
          const active = activeFilterId === filter.id;
          return (
            <button
              key={filter.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`cat ${active ? "active" : ""}`}
              onClick={() => onSelectFilter?.(filter)}
              data-testid={`store-filter-${filter.slug}`}
            >
              <Icon size={14} strokeWidth={2} aria-hidden="true" />
              <span>{filter.label}</span>
            </button>
          );
        })}

        {visibleFilters.length > 0 && nonAllCategories.length > 0 && (
          <span className="cats-sep" aria-hidden="true" />
        )}

        {nonAllCategories.map((cat) => {
          const Icon = CATEGORY_ICONS[cat] || Tag;
          const active = !activeFilterId && activeCategory === cat;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={active}
              className={`cat ${active ? "active" : ""}`}
              onClick={() => onSelectCategory(cat)}
              data-testid={`store-cat-${cat}`}
            >
              <Icon size={14} strokeWidth={2} aria-hidden="true" />
              <span>{cat}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
