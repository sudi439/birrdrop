import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, Plus, X } from "lucide-react";
import { adminApi } from "./adminApi.js";

function toSlug(val) {
  return String(val || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

export default function CategoriesPanel({
  categories = [],
  products = [],
  onCategoriesChanged,
  onFlash,
  onUnauthorized
}) {
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [newDesc, setNewDesc] = useState("");
  const [newVisible, setNewVisible] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState({
    name: "",
    slug: "",
    description: "",
    visible: true,
    featured: false
  });

  // Count how many products belong to each category name (case-insensitive)
  const productCounts = useMemo(() => {
    const map = new Map();
    for (const p of products) {
      const k = String(p.category || "").trim().toLowerCase();
      map.set(k, (map.get(k) || 0) + 1);
    }
    return map;
  }, [products]);

  const countFor = (cat) => {
    const k = String(cat.name || "").trim().toLowerCase();
    if (k === "games & passes") {
      return (
        (productCounts.get("games & passes") || 0) +
        (productCounts.get("game currencies") || 0) +
        (productCounts.get("game passes") || 0)
      );
    }
    return productCounts.get(k) || 0;
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) {
      onFlash("Enter a category name.", true);
      return;
    }
    setCreating(true);
    try {
      const res = await adminApi.createCategory({
        name,
        slug: newSlug.trim() || toSlug(name),
        description: newDesc.trim(),
        visible: newVisible
      });
      setNewName("");
      setNewSlug("");
      setSlugTouched(false);
      setNewDesc("");
      setNewVisible(true);
      onFlash(`Category "${res.category?.name || name}" created.`);
      await onCategoriesChanged?.(res?.categories, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash(err.message || "Could not create category.", true);
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (cat) => {
    setEditingId(cat.id);
    setEditDraft({
      name: cat.name || "",
      slug: cat.slug || "",
      description: cat.description || "",
      visible: cat.visible !== false,
      featured: Boolean(cat.featured)
    });
  };

  const handleSaveEdit = async (catId) => {
    if (!editDraft.name.trim()) {
      onFlash("Category name cannot be empty.", true);
      return;
    }
    setBusyId(catId);
    try {
      const res = await adminApi.updateCategory(catId, {
        name: editDraft.name.trim(),
        slug: editDraft.slug.trim() || toSlug(editDraft.name),
        description: editDraft.description.trim(),
        visible: editDraft.visible,
        featured: editDraft.featured
      });
      setEditingId(null);
      const extra =
        res.renamedProducts > 0 ? ` (${res.renamedProducts} product${res.renamedProducts === 1 ? "" : "s"} updated)` : "";
      onFlash(`Saved "${res.category?.name || editDraft.name}"${extra}.`);
      await onCategoriesChanged?.(res?.categories, Boolean(res?.renamedProducts > 0));
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash(err.message || "Could not update category.", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVisible = async (cat) => {
    setBusyId(cat.id);
    try {
      const next = cat.visible === false;
      const res = await adminApi.updateCategory(cat.id, { visible: next });
      onFlash(`"${cat.name}" is now ${next ? "visible" : "hidden"} in store.`);
      await onCategoriesChanged?.(res?.categories, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash(err.message || "Could not update visibility.", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleMove = async (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= categories.length) return;
    const next = [...categories];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setBusyId(moved.id);
    try {
      const res = await adminApi.reorderCategories(next.map((c) => c.id));
      onFlash(`Moved "${moved.name}" ${delta < 0 ? "up" : "down"}.`);
      await onCategoriesChanged?.(res?.categories, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash(err.message || "Could not reorder categories.", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (cat) => {
    const directCount = productCounts.get(String(cat.name || "").trim().toLowerCase()) || 0;
    const msg =
      directCount > 0
        ? `Delete category "${cat.name}"?\n\n${directCount} product${
            directCount === 1 ? "" : "s"
          } will be reassigned to "Uncategorized" (no products will be deleted).`
        : `Delete category "${cat.name}"?`;
    if (!window.confirm(msg)) return;

    setBusyId(cat.id);
    try {
      const res = await adminApi.deleteCategory(cat.id);
      if (editingId === cat.id) setEditingId(null);
      const reassignedNote =
        res.reassignedCount > 0
          ? ` (${res.reassignedCount} product${res.reassignedCount === 1 ? "" : "s"} moved to Uncategorized)`
          : "";
      onFlash(`Deleted "${cat.name}"${reassignedNote}.`);
      await onCategoriesChanged?.(res?.categories, Boolean(res?.reassignedCount > 0));
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else onFlash(err.message || "Could not delete category.", true);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="adm-cats-wrap" data-testid="admin-categories-panel">
      {/* Add Category Card */}
      <section className="adm-card adm-cat-create-card">
        <div className="adm-card-head">
          <div className="adm-card-title">
            <h2>Add category</h2>
            <span>Appears in storefront tabs when visible</span>
          </div>
        </div>
        <form className="adm-cat-create-form" onSubmit={handleCreate}>
          <div className="adm-cat-create-grid">
            <label className="adm-pay-field">
              <span>Name</span>
              <input
                type="text"
                value={newName}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewName(val);
                  if (!slugTouched) setNewSlug(toSlug(val));
                }}
                placeholder="e.g. Gift Cards"
                data-testid="cat-new-name"
              />
            </label>
            <label className="adm-pay-field">
              <span>Slug</span>
              <input
                type="text"
                className="mono"
                value={newSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setNewSlug(toSlug(e.target.value));
                }}
                placeholder="gift-cards"
                data-testid="cat-new-slug"
              />
            </label>
            <label className="adm-pay-field">
              <span>Description (optional)</span>
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Short category subtitle"
                data-testid="cat-new-desc"
              />
            </label>
          </div>
          <div className="adm-cat-create-foot">
            <label className="adm-check-inline">
              <input
                type="checkbox"
                checked={newVisible}
                onChange={(e) => setNewVisible(e.target.checked)}
                data-testid="cat-new-visible"
              />
              <span>Visible in store</span>
            </label>
            <button
              type="submit"
              className="btn-small adm-btn-primary"
              disabled={creating}
              data-testid="cat-create-submit"
            >
              <Plus size={13} aria-hidden="true" />
              <span>{creating ? "Adding…" : "Add Category"}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Categories Table Card */}
      <section className="adm-card">
        <div className="adm-card-head">
          <div className="adm-card-title">
            <h2>Storefront categories</h2>
            <span>
              {categories.length} total · {categories.filter((c) => c.visible !== false).length} visible
            </span>
          </div>
        </div>

        <div className="adm-table-wrap">
          {categories.length === 0 ? (
            <p className="adm-empty">No categories yet.</p>
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Category</th>
                  <th>Slug</th>
                  <th className="num">Products</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {categories.map((cat, idx) => {
                  const isEditing = editingId === cat.id;
                  const busy = busyId === cat.id;
                  const count = countFor(cat);

                  if (isEditing) {
                    return (
                      <tr key={cat.id} className="adm-cat-edit-row">
                        <td className="adm-cell-when">#{idx + 1}</td>
                        <td colSpan={4}>
                          <div className="adm-cat-edit-grid">
                            <input
                              type="text"
                              className="adm-inline-input"
                              value={editDraft.name}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, name: e.target.value }))
                              }
                              placeholder="Category name"
                              aria-label="Edit category name"
                            />
                            <input
                              type="text"
                              className="adm-inline-input mono"
                              value={editDraft.slug}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, slug: toSlug(e.target.value) }))
                              }
                              placeholder="slug"
                              aria-label="Edit category slug"
                            />
                            <input
                              type="text"
                              className="adm-inline-input"
                              value={editDraft.description}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, description: e.target.value }))
                              }
                              placeholder="Description"
                              aria-label="Edit category description"
                            />
                            <div className="adm-cat-edit-checks">
                              <label className="adm-check-inline">
                                <input
                                  type="checkbox"
                                  checked={editDraft.visible}
                                  onChange={(e) =>
                                    setEditDraft((prev) => ({ ...prev, visible: e.target.checked }))
                                  }
                                />
                                <span>Visible</span>
                              </label>
                              <label className="adm-check-inline">
                                <input
                                  type="checkbox"
                                  checked={editDraft.featured}
                                  onChange={(e) =>
                                    setEditDraft((prev) => ({ ...prev, featured: e.target.checked }))
                                  }
                                />
                                <span>Featured</span>
                              </label>
                            </div>
                          </div>
                        </td>
                        <td className="adm-actions">
                          <button
                            type="button"
                            className="btn-small adm-btn-approve"
                            disabled={busy}
                            onClick={() => handleSaveEdit(cat.id)}
                          >
                            <Check size={13} aria-hidden="true" />
                            <span>Save</span>
                          </button>
                          <button
                            type="button"
                            className="btn-small"
                            disabled={busy}
                            onClick={() => setEditingId(null)}
                          >
                            <X size={13} aria-hidden="true" />
                            <span>Cancel</span>
                          </button>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={cat.id} data-testid={`admin-cat-row-${cat.slug}`}>
                      <td>
                        <div className="adm-order-btns">
                          <button
                            type="button"
                            className="adm-icon-sq"
                            disabled={busy || idx === 0}
                            onClick={() => handleMove(idx, -1)}
                            aria-label={`Move ${cat.name} up`}
                            title="Move up"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="adm-icon-sq"
                            disabled={busy || idx === categories.length - 1}
                            onClick={() => handleMove(idx, 1)}
                            aria-label={`Move ${cat.name} down`}
                            title="Move down"
                          >
                            <ArrowDown size={12} />
                          </button>
                          <span className="adm-order-num">#{idx + 1}</span>
                        </div>
                      </td>
                      <td>
                        <div className="adm-prod-meta">
                          <span className="adm-prod-name">{cat.name}</span>
                          {cat.description && <span className="adm-sub">{cat.description}</span>}
                        </div>
                      </td>
                      <td>
                        <code>{cat.slug}</code>
                      </td>
                      <td className="num strong">{count}</td>
                      <td>
                        <button
                          type="button"
                          className={`adm-vis-toggle ${cat.visible !== false ? "on" : "off"}`}
                          disabled={busy}
                          onClick={() => handleToggleVisible(cat)}
                          title="Click to toggle storefront visibility"
                          data-testid={`cat-toggle-${cat.slug}`}
                        >
                          {cat.visible !== false ? "Visible" : "Hidden"}
                        </button>
                      </td>
                      <td className="adm-actions">
                        <button
                          type="button"
                          className="btn-small"
                          disabled={busy}
                          onClick={() => startEdit(cat)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn-small adm-btn-reject"
                          disabled={busy}
                          onClick={() => handleDelete(cat)}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
