import { Coins, Gamepad2, LayoutGrid, Sparkles, Tag } from "lucide-react";

const CATEGORY_ICONS = {
  All: LayoutGrid,
  "Games & Passes": Gamepad2,
  "Game Currencies": Coins,
  "Game Passes": Gamepad2,
  Subscriptions: Sparkles
};

export default function CategoryTabs({ categories, activeCategory, onSelectCategory }) {
  return (
    <section className="filters" aria-label="Product categories">
      <div className="cats" role="tablist" aria-label="Product categories">
        {categories.map((cat) => {
          const Icon = CATEGORY_ICONS[cat] || Tag;
          const active = activeCategory === cat;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={active}
              className={`cat ${active ? "active" : ""}`}
              onClick={() => onSelectCategory(cat)}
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
