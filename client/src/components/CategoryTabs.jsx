export default function CategoryTabs({
  categories,
  activeCategory,
  onSelectCategory,
  searchQuery,
  onSearchChange
}) {
  return (
    <section className="filters" aria-label="Catalog filters">
      <input
        type="search"
        className="search"
        placeholder="Search PUBG, Netflix, PSN…"
        aria-label="Search products"
        value={searchQuery}
        onChange={(e) => onSearchChange(e.target.value)}
      />

      <div className="cats" role="tablist" aria-label="Product categories">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={activeCategory === cat}
            className={`cat ${activeCategory === cat ? "active" : ""}`}
            onClick={() => onSelectCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>
    </section>
  );
}
