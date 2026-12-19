import { CheckCircle2, Flame, Sparkles, Tag, X, Zap } from "lucide-react";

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

export default function QuickFilterPills({
  filters = [],
  activeFilterId = null,
  onSelectFilter
}) {
  const visible = (filters || []).filter((f) => f && f.visible !== false);
  if (visible.length === 0) return null;

  return (
    <section className="quick-filters" aria-label="Quick filters">
      <div className="qf-row" role="group" aria-label="Quick filters">
        {visible.map((filter) => {
          const Icon = iconForFilter(filter);
          const active = activeFilterId === filter.id;
          return (
            <button
              key={filter.id}
              type="button"
              aria-pressed={active}
              className={`qf-pill ${active ? "active" : ""}`}
              onClick={() => onSelectFilter?.(filter)}
              data-testid={`store-filter-${filter.slug}`}
            >
              <Icon size={12} strokeWidth={2} aria-hidden="true" />
              <span>{filter.label}</span>
              {active && <X size={11} strokeWidth={2.4} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </section>
  );
}
