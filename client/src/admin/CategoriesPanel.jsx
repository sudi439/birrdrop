import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  FolderKanban,
  Pencil,
  Plus,
  Trash2,
  X
} from "lucide-react";
import { adminApi } from "./adminApi.js";

const ICON_OPTIONS = [
  { value: "gamepad", label: "Gamepad (Games)" },
  { value: "gift", label: "Gift (Gift Cards)" },
  { value: "sparkles", label: "Sparkles (AI Tools)" },
  { value: "tv", label: "TV (Streaming & Music)" },
  { value: "palette", label: "Palette (Design & Video)" },
  { value: "users", label: "Users (Social)" },
  { value: "shield", label: "Shield (VPN & Software)" },
  { value: "tag", label: "Tag (Deals)" },
  { value: "star", label: "Star (Featured)" },
  { value: "zap", label: "Zap (Fast / Utility)" },
  { value: "globe", label: "Globe (Services)" },
  { value: "folder", label: "Folder (Default)" }
];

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
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [newDesc, setNewDesc] = useState("");
  const [newIcon, setNewIcon] = useState("folder");
  const [newVisible, setNewVisible] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [inlineStatus, setInlineStatus] = useState(null); // { ok: boolean, text: string }

  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState({
    name: "",
    slug: "",
    description: "",
    icon: "folder",
    visible: true,
    featured: false
  });

  const showStatus = (text, ok = true) => {
    setInlineStatus({ ok, text });
    onFlash?.(text, !ok);
  };

  // Count how many products belong to each category (matching by exact name or slug, case-insensitive)
  const productCounts = useMemo(() => {
    const byName = new Map();
    const bySlug = new Map();
    for (const p of products) {
      const raw = String(p.category || "").trim();
      const lower = raw.toLowerCase();
      const slug = toSlug(raw);
      if (lower) byName.set(lower, (byName.get(lower) || 0) + 1);
      if (slug) bySlug.set(slug, (bySlug.get(slug) || 0) + 1);
    }
    return { byName, bySlug };
  }, [products]);

  const countFor = (cat) => {
    const nameKey = String(cat.name || "").trim().toLowerCase();
    const slugKey = String(cat.slug || "").trim().toLowerCase();
    const direct = productCounts.byName.get(nameKey);
    if (direct !== undefined) return direct;
    return productCounts.bySlug.get(slugKey) || 0;
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) {
      showStatus("Enter a category name.", false);
      return;
    }
    setCreating(true);
    try {
      const res = await adminApi.createCategory({
        name,
        slug: newSlug.trim() || toSlug(name),
        description: newDesc.trim(),
        icon: newIcon || "folder",
        visible: newVisible
      });
      setNewName("");
      setNewSlug("");
      setSlugTouched(false);
      setNewDesc("");
      setNewIcon("folder");
      setNewVisible(true);
      setShowAddForm(false);
      showStatus(`Category "${res.category?.name || name}" created.`, true);
      await onCategoriesChanged?.(res?.categories, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not create category.", false);
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (cat) => {
    setConfirmDeleteId(null);
    setEditingId(cat.id);
    setEditDraft({
      name: cat.name || "",
      slug: cat.slug || "",
      description: cat.description || "",
      icon: cat.icon || "folder",
      visible: cat.visible !== false,
      featured: Boolean(cat.featured)
    });
  };

  const handleSaveEdit = async (catId) => {
    if (!editDraft.name.trim()) {
      showStatus("Category name cannot be empty.", false);
      return;
    }
    setBusyId(catId);
    try {
      const res = await adminApi.updateCategory(catId, {
        name: editDraft.name.trim(),
        slug: editDraft.slug.trim() || toSlug(editDraft.name),
        description: editDraft.description.trim(),
        icon: editDraft.icon || "folder",
        visible: editDraft.visible,
        featured: editDraft.featured
      });
      setEditingId(null);
      const extra =
        res.renamedProducts > 0
          ? ` (${res.renamedProducts} product${res.renamedProducts === 1 ? "" : "s"} updated)`
          : "";
      showStatus(`Saved "${res.category?.name || editDraft.name}"${extra}.`, true);
      await onCategoriesChanged?.(res?.categories, Boolean(res?.renamedProducts > 0));
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not update category.", false);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVisible = async (cat) => {
    setBusyId(cat.id);
    try {
      const next = cat.visible === false;
      const res = await adminApi.updateCategory(cat.id, { visible: next });
      showStatus(
        `"${cat.name}" is now ${next ? "visible" : "hidden"} on the homepage.`,
        true
      );
      await onCategoriesChanged?.(res?.categories, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not update visibility.", false);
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
      showStatus(`Moved "${moved.name}" ${delta < 0 ? "up" : "down"}.`, true);
      await onCategoriesChanged?.(res?.categories, false);
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not reorder categories.", false);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (cat) => {
    setBusyId(cat.id);
    try {
      const res = await adminApi.deleteCategory(cat.id);
      if (editingId === cat.id) setEditingId(null);
      setConfirmDeleteId(null);
      const reassignedNote =
        res.reassignedCount > 0
          ? ` (${res.reassignedCount} product${res.reassignedCount === 1 ? "" : "s"} safely moved to Uncategorized)`
          : "";
      showStatus(`Deleted category "${cat.name}"${reassignedNote}.`, true);
      await onCategoriesChanged?.(res?.categories, Boolean(res?.reassignedCount > 0));
    } catch (err) {
      if (err.status === 401) onUnauthorized?.();
      else showStatus(err.message || "Could not delete category.", false);
    } finally {
      setBusyId(null);
    }
  };

  const visibleCount = categories.filter((c) => c.visible !== false).length;

  return (
    <div className="adm-cats-wrap" data-testid="admin-categories-panel">
      <section className="adm-card">
        <div className="adm-card-head">
          <div className="adm-panel-head-col">
            <div className="adm-card-title">
              <FolderKanban size={15} className="adm-head-ic" aria-hidden="true" />
              <h2>Homepage Categories</h2>
              <span>
                {visibleCount} visible · {categories.length} total
              </span>
            </div>
            <p className="adm-panel-sub">
              Single source of truth for the top category bar, homepage section order/visibility, and the Product Editor category dropdown.
            </p>
          </div>
          <button
            type="button"
            className={`btn-small ${showAddForm ? "" : "adm-btn-primary"}`}
            onClick={() => setShowAddForm((prev) => !prev)}
            data-testid="cat-toggle-add-btn"
          >
            {showAddForm ? <X size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
            <span>{showAddForm ? "Close" : "Add Category"}</span>
          </button>
        </div>

        {inlineStatus && (
          <div
            className={`adm-inline-status ${inlineStatus.ok ? "ok" : "err"}`}
            role={inlineStatus.ok ? "status" : "alert"}
            data-testid="categories-inline-status"
          >
            <span>{inlineStatus.text}</span>
            <button
              type="button"
              className="adm-inline-dismiss"
              onClick={() => setInlineStatus(null)}
              aria-label="Dismiss status"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {showAddForm && (
          <form className="adm-cat-inline-add" onSubmit={handleCreate} data-testid="cat-create-form">
            <div className="adm-cat-create-grid">
              <label className="adm-pay-field">
                <span>Category Name</span>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewName(val);
                    if (!slugTouched) setNewSlug(toSlug(val));
                  }}
                  placeholder="e.g. Gift Cards"
                  required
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
                  placeholder="Short section subtitle"
                  data-testid="cat-new-desc"
                />
              </label>
              <label className="adm-pay-field">
                <span>Icon</span>
                <select
                  className="adm-cat-select"
                  value={newIcon}
                  onChange={(e) => setNewIcon(e.target.value)}
                  data-testid="cat-new-icon"
                >
                  {ICON_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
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
                <span>Visible on homepage</span>
              </label>
              <button
                type="submit"
                className="btn-small adm-btn-primary"
                disabled={creating}
                data-testid="cat-create-submit"
              >
                <Check size={13} aria-hidden="true" />
                <span>{creating ? "Saving…" : "Save Category"}</span>
              </button>
            </div>
          </form>
        )}

        <div className="adm-table-wrap">
          {categories.length === 0 ? (
            <p className="adm-empty">No categories yet.</p>
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th style={{ width: 88 }}>Order</th>
                  <th>Category</th>
                  <th>Slug</th>
                  <th className="num">Products</th>
                  <th>Visibility</th>
                  <th className="r">Actions</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((cat, idx) => {
                  const isEditing = editingId === cat.id;
                  const busy = busyId === cat.id;
                  const confirming = confirmDeleteId === cat.id;
                  const count = countFor(cat);
                  const directCount = count;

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
                            <select
                              className="adm-inline-input"
                              value={editDraft.icon}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, icon: e.target.value }))
                              }
                              aria-label="Edit category icon"
                            >
                              {ICON_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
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
                        <td className="r">
                          <div className="adm-actions">
                            <button
                              type="button"
                              className="btn-small adm-btn-approve"
                              disabled={busy}
                              onClick={() => handleSaveEdit(cat.id)}
                            >
                              <Check size={12} aria-hidden="true" />
                              <span>Save</span>
                            </button>
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busy}
                              onClick={() => setEditingId(null)}
                            >
                              <X size={12} aria-hidden="true" />
                              <span>Cancel</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr
                      key={cat.id}
                      className={cat.visible === false ? "adm-row-muted" : ""}
                      data-testid={`admin-cat-row-${cat.slug}`}
                    >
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
                        </div>
                      </td>
                      <td>
                        <div className="adm-prod-meta">
                          <span className="adm-prod-name">{cat.name}</span>
                          {cat.description && <span className="adm-sub">{cat.description}</span>}
                        </div>
                      </td>
                      <td>
                        <code className="mono">{cat.slug}</code>
                      </td>
                      <td className="num strong">{count}</td>
                      <td>
                        <button
                          type="button"
                          className={`adm-vis-toggle ${cat.visible !== false ? "on" : "off"}`}
                          disabled={busy}
                          onClick={() => handleToggleVisible(cat)}
                          title="Click to toggle homepage section visibility"
                          data-testid={`cat-toggle-${cat.slug}`}
                        >
                          {cat.visible !== false ? <Eye size={12} /> : <EyeOff size={12} />}
                          <span>{cat.visible !== false ? "Visible" : "Hidden"}</span>
                        </button>
                      </td>
                      <td className="r">
                        {confirming ? (
                          <div className="adm-actions adm-confirm-inline">
                            <span className="adm-confirm-note">
                              {directCount > 0
                                ? `Move ${directCount} to Uncategorized?`
                                : "Delete category?"}
                            </span>
                            <button
                              type="button"
                              className="btn-small adm-btn-danger"
                              disabled={busy}
                              onClick={() => handleDelete(cat)}
                              data-testid={`cat-confirm-del-${cat.slug}`}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="adm-actions">
                            <button
                              type="button"
                              className="btn-small"
                              disabled={busy}
                              onClick={() => startEdit(cat)}
                              data-testid={`cat-edit-${cat.slug}`}
                            >
                              <Pencil size={12} aria-hidden="true" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              className="btn-small adm-btn-reject"
                              disabled={busy}
                              onClick={() => {
                                setEditingId(null);
                                setConfirmDeleteId(cat.id);
                              }}
                              data-testid={`cat-del-${cat.slug}`}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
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
