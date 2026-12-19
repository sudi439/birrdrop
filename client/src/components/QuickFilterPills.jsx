import { CheckCircle2, Flame, Gamepad2, LayoutGrid, Sparkles, Tag, Zap } from "lucide-react";

function iconForFilter(filter) {
  if (!filter) return Tag;
  if (filter.type === "category") {
    const slug = String(filter.config?.categorySlug || filter.slug || "").toLowerCase();
    if (slug.includes("game")) return Gamepad2;
    if (slug.includes("sub")) return Sparkles;
    return Tag;
  }
  if (filter.type === "max_price") return Tag;
  if (filter.type === "flag") {
    const f = String(filter.config?.flag || "").toLowerCase();
    if (f === "popular") return Flame;
    if (f === "in_stock") return CheckCircle2;
    if (f === "auto_delivery") return Zap;
    if (f === "new") return Sparkles;
  }
  if (filter.type === "manual") {
    const slug = String(filter.slug || filter.label || "").toLowerCase();
    if (slug.includes("uid")) return Zap;
    return Sparkles;
  }
  return Tag;
}

export default function QuickFilterPills({
  filters = [],
  activeFilterId = null,
  isAllActive = true,
  onSelectAll,
  onSelectFilter
}) {
  const visible = (filters || []).filter((f) => f && f.visible !== false);

  return (
    <section className="filters" aria-label="Storefront filters">
      <div className="cats" role="tablist" aria-label="Storefront filters">
        <button
          type="button"
          role="tab"
          aria-selected={isAllActive}
          className={`cat ${isAllActive ? "active" : ""}`}
          onClick={() => onSelectAll?.()}
          data-testid="store-tab-all"
        >
          <LayoutGrid size={14} strokeWidth={2} aria-hidden="true" />
          <span>All</span>
        </button>

        {visible.map((filter) => {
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
      </div>
    </section>
  );
}
