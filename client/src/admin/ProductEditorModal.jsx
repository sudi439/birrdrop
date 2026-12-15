import { useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import Art from "../components/Art.jsx";

const CATEGORIES = ["Game Currencies", "Game Passes", "Subscriptions"];
const DELIVERY_TYPES = ["UID Top-Up", "Instant Code", "Account Invite", "Account Activation"];

/**
 * Resize and compress a local image file to a lightweight JPEG data URL
 * so it uploads fast and stores cleanly in the product record.
 */
function compressImageFile(file, maxDim = 800, quality = 0.84) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fbf8f1";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        resolve(dataUrl);
      } catch {
        reject(new Error("Could not process that image file."));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not read image. Try a PNG, JPG, or WebP file."));
    };
    img.src = objectUrl;
  });
}

export default function ProductEditorModal({ product, saving, onClose, onSave }) {
  const isEdit = Boolean(product?.id);
  const initialRequiresId = product ? Boolean(product.requiresId ?? product.inputType !== "none") : true;
  const fileInputRef = useRef(null);

  const [name, setName] = useState(product?.name || "");
  const [category, setCategory] = useState(product?.category || "Game Currencies");
  const [deliveryType, setDeliveryType] = useState(product?.deliveryType || "UID Top-Up");
  const [fulfillmentType, setFulfillmentType] = useState(
    product?.fulfillmentType === "auto_prostore" ? "auto_prostore" : "manual"
  );
  const [prostoreProductId, setProstoreProductId] = useState(
    product?.prostoreProductId ? String(product.prostoreProductId) : ""
  );
  const [stock, setStock] = useState(String(product?.stock ?? 10));
  const [description, setDescription] = useState(product?.description || "");
  const [imageUrl, setImageUrl] = useState(product?.imageUrl || "");
  const [processingImage, setProcessingImage] = useState(false);
  const [requiresId, setRequiresId] = useState(initialRequiresId);
  const [inputType, setInputType] = useState(
    product?.inputType === "email" ? "email" : "uid"
  );
  const [inputLabel, setInputLabel] = useState(
    product?.inputLabel || (product?.inputType === "email" ? "Account Email" : "Player ID (UID)")
  );
  const [inputPlaceholder, setInputPlaceholder] = useState(
    product?.inputPlaceholder || (product?.inputType === "email" ? "you@example.com" : "e.g. 5123456789")
  );
  const [packages, setPackages] = useState(() =>
    product?.packages?.length
      ? product.packages.map((pkg) => ({
          id: pkg.id,
          label: pkg.label,
          priceEtb: String(pkg.priceEtb),
          tag: pkg.tag || "Standard"
        }))
      : [{ id: "", label: "Standard", priceEtb: "500", tag: "Popular" }]
  );
  const [error, setError] = useState("");

  const isUploadedDataUrl = imageUrl.startsWith("data:image/");
  const previewProduct = {
    id: product?.id || "new-product",
    name: name.trim() || product?.name || "New",
    imageUrl: imageUrl.trim() || null
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Please choose an image file (PNG, JPG, WebP, or GIF).");
      return;
    }
    setError("");
    setProcessingImage(true);
    try {
      const dataUrl = await compressImageFile(file);
      if (dataUrl.length > 950_000) {
        const smaller = await compressImageFile(file, 640, 0.72);
        setImageUrl(smaller);
      } else {
        setImageUrl(dataUrl);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setProcessingImage(false);
    }
  };

  const handleToggleRequiresId = (checked) => {
    setRequiresId(checked);
    if (!checked) {
      if (deliveryType === "UID Top-Up") setDeliveryType("Instant Code");
    } else {
      const nextType = category === "Subscriptions" ? "email" : "uid";
      setInputType(nextType);
      setInputLabel(nextType === "email" ? "Account Email" : "Player ID (UID)");
      setInputPlaceholder(nextType === "email" ? "you@example.com" : "e.g. 5123456789");
      if (deliveryType === "Instant Code") {
        setDeliveryType(category === "Subscriptions" ? "Account Activation" : "UID Top-Up");
      }
    }
  };

  const handleInputTypeChange = (nextType) => {
    setInputType(nextType);
    if (nextType === "email") {
      if (!inputLabel || inputLabel === "Player ID (UID)") setInputLabel("Account Email");
      if (!inputPlaceholder || inputPlaceholder === "e.g. 5123456789") setInputPlaceholder("you@example.com");
    } else {
      if (!inputLabel || inputLabel === "Account Email") setInputLabel("Player ID (UID)");
      if (!inputPlaceholder || inputPlaceholder === "you@example.com") setInputPlaceholder("e.g. 5123456789");
    }
  };

  const updatePkg = (idx, field, value) => {
    setPackages((prev) => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const addPkg = () => {
    setPackages((prev) => [...prev, { id: "", label: "", priceEtb: "", tag: "Standard" }]);
  };

  const removePkg = (idx) => {
    setPackages((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Enter a product title.");
      return;
    }

    const numericStock = Math.floor(Number(stock));
    if (!Number.isFinite(numericStock) || numericStock < 0) {
      setError("Stock count must be 0 or greater.");
      return;
    }

    let parsedProstoreId = null;
    if (prostoreProductId.trim()) {
      const n = Math.floor(Number(prostoreProductId.trim()));
      if (!Number.isFinite(n) || n <= 0) {
        setError("ProStore Product ID must be a positive number.");
        return;
      }
      parsedProstoreId = n;
    }
    if (fulfillmentType === "auto_prostore" && !parsedProstoreId) {
      setError("Enter a ProStore Product ID when Fulfillment Type is Auto ProStore.");
      return;
    }

    const cleanedPackages = [];
    for (let i = 0; i < packages.length; i++) {
      const row = packages[i];
      const label = row.label.trim();
      const priceEtb = Math.round(Number(row.priceEtb));
      if (!label) {
        setError(`Package #${i + 1} needs a label.`);
        return;
      }
      if (!Number.isFinite(priceEtb) || priceEtb <= 0) {
        setError(`Package "${label}" needs a price greater than 0 ETB.`);
        return;
      }
      cleanedPackages.push({
        ...(row.id ? { id: row.id } : {}),
        label,
        priceEtb,
        tag: row.tag.trim() || "Standard"
      });
    }

    try {
      await onSave({
        name: trimmedName,
        category,
        deliveryType,
        fulfillmentType,
        prostoreProductId: parsedProstoreId,
        stock: numericStock,
        description: description.trim(),
        imageUrl: imageUrl.trim() || null,
        requiresId,
        inputType: requiresId ? inputType : "none",
        inputLabel: requiresId ? inputLabel.trim() : null,
        inputPlaceholder: requiresId ? inputPlaceholder.trim() : null,
        packages: cleanedPackages
      });
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="scrim adm-scrim" role="dialog" aria-modal="true" aria-label={isEdit ? "Edit product" : "New product"}>
      <div className="sheet adm-modal">
        <div className="sheet-head">
          <div className="sheet-title">
            <h2>
              {isEdit
                ? `Edit ${product.name}`
                : product?._prostoreMeta
                ? "Import from ProStore"
                : "New product"}
            </h2>
            <p>
              {product?._prostoreMeta
                ? `Wholesale $${Number(product._prostoreMeta.wholesaleUsd || 0).toFixed(2)} ${
                    product._prostoreMeta.currency
                  } · Suggested ETB price pre-filled below (editable).`
                : "Update product artwork, pricing, available stock, ProStore link, and ID verification settings."}
            </p>
          </div>
          <button type="button" className="close" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="adm-image-box">
            <Art product={previewProduct} className="adm-preview-art" />
            <div className="adm-image-controls">
              <div className="label" style={{ marginBottom: 4 }}>
                Product picture
              </div>
              <div className="adm-image-actions">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="adm-file-hidden"
                  onChange={handleFileChange}
                />
                <button
                  type="button"
                  className="btn-small solid adm-upload-btn"
                  disabled={processingImage}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={13} />
                  {processingImage ? "Processing…" : "Upload image"}
                </button>
                {imageUrl && (
                  <button
                    type="button"
                    className="btn-small"
                    onClick={() => setImageUrl("")}
                  >
                    Reset default
                  </button>
                )}
              </div>

              {isUploadedDataUrl ? (
                <p className="adm-image-hint">
                  Custom image uploaded ({Math.max(1, Math.round((imageUrl.length * 0.75) / 1024))} KB). Click <strong>Save</strong> to apply.
                </p>
              ) : (
                <input
                  id="prod-image-url"
                  type="url"
                  className="input adm-url-input"
                  placeholder="Or paste an image URL (https://...)"
                  aria-label="Product image URL"
                  value={imageUrl}
                  onChange={(e) => {
                    setImageUrl(e.target.value);
                    setError("");
                  }}
                />
              )}
            </div>
          </div>

          <div className="adm-form-grid">
            <div className="field">
              <label className="label" htmlFor="prod-name">
                Product title
              </label>
              <input
                id="prod-name"
                type="text"
                className="input"
                placeholder="e.g. Valorant Points"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="field">
              <label className="label" htmlFor="prod-category">
                Category
              </label>
              <select
                id="prod-category"
                className="input"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="label" htmlFor="prod-delivery">
                Delivery type
              </label>
              <select
                id="prod-delivery"
                className="input"
                value={deliveryType}
                onChange={(e) => setDeliveryType(e.target.value)}
              >
                {DELIVERY_TYPES.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="label" htmlFor="prod-stock">
                Available stock
              </label>
              <input
                id="prod-stock"
                type="number"
                min="0"
                step="1"
                className="input"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="prod-desc">
              Description
            </label>
            <textarea
              id="prod-desc"
              rows={5}
              className="input adm-textarea"
              placeholder="Multi-line product overview, benefits, and activation steps"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="adm-toggle-box">
            <div className="adm-form-grid">
              <div className="field" style={{ marginBottom: 0 }}>
                <label className="label" htmlFor="prod-fulfillment-type">
                  Fulfillment Type
                </label>
                <select
                  id="prod-fulfillment-type"
                  className="input"
                  value={fulfillmentType}
                  onChange={(e) => {
                    const next = e.target.value;
                    setFulfillmentType(next);
                    if (next === "auto_prostore") {
                      setRequiresId(false);
                      setDeliveryType("Instant Code");
                    }
                  }}
                >
                  <option value="manual">Manual / Standard</option>
                  <option value="auto_prostore">Auto ProStore Reseller</option>
                </select>
              </div>

              <div className="field" style={{ marginBottom: 0 }}>
                <label className="label" htmlFor="prod-prostore-id">
                  ProStore Product ID
                </label>
                <input
                  id="prod-prostore-id"
                  type="number"
                  min="1"
                  step="1"
                  className="input"
                  placeholder="e.g. 104"
                  value={prostoreProductId}
                  onChange={(e) => {
                    setProstoreProductId(e.target.value);
                    setError("");
                  }}
                />
              </div>
            </div>
            <small className="adm-sub" style={{ display: "block", marginTop: 8 }}>
              Link a ProStore product ID for automatic live stock sync and instant order fulfillment.
            </small>
          </div>

          <div className="adm-toggle-box">
            <label className="adm-switch">
              <input
                type="checkbox"
                checked={requiresId}
                onChange={(e) => handleToggleRequiresId(e.target.checked)}
              />
              <span>
                <strong>Require Player ID / Account ID verification</strong>
                <small>
                  Buyers must enter and verify their ID before checkout can be completed.
                </small>
              </span>
            </label>

            {requiresId && (
              <div className="adm-form-grid adm-id-fields">
                <div className="field">
                  <label className="label" htmlFor="prod-id-type">
                    ID format
                  </label>
                  <select
                    id="prod-id-type"
                    className="input"
                    value={inputType}
                    onChange={(e) => handleInputTypeChange(e.target.value)}
                  >
                    <option value="uid">Player ID / Account ID</option>
                    <option value="email">Account Email</option>
                  </select>
                </div>

                <div className="field">
                  <label className="label" htmlFor="prod-id-label">
                    Field label
                  </label>
                  <input
                    id="prod-id-label"
                    type="text"
                    className="input"
                    value={inputLabel}
                    onChange={(e) => setInputLabel(e.target.value)}
                  />
                </div>

                <div className="field adm-span-2">
                  <label className="label" htmlFor="prod-id-placeholder">
                    Input placeholder
                  </label>
                  <input
                    id="prod-id-placeholder"
                    type="text"
                    className="input"
                    value={inputPlaceholder}
                    onChange={(e) => setInputPlaceholder(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="adm-pkgs-section">
            <div className="adm-pkgs-head">
              <span className="label" style={{ marginBottom: 0 }}>
                Packages &amp; Pricing (ETB)
              </span>
              <button type="button" className="btn-small" onClick={addPkg}>
                + Add package
              </button>
            </div>

            <div className="adm-pkgs-list">
              {packages.map((row, idx) => (
                <div key={idx} className="adm-pkg-row">
                  <input
                    type="text"
                    className="input"
                    placeholder="Label (e.g. 60 UC)"
                    aria-label={`Package ${idx + 1} label`}
                    value={row.label}
                    onChange={(e) => updatePkg(idx, "label", e.target.value)}
                  />
                  <input
                    type="number"
                    min="1"
                    step="1"
                    className="input"
                    placeholder="Price ETB"
                    aria-label={`Package ${idx + 1} price`}
                    value={row.priceEtb}
                    onChange={(e) => updatePkg(idx, "priceEtb", e.target.value)}
                  />
                  <input
                    type="text"
                    className="input"
                    placeholder="Tag"
                    aria-label={`Package ${idx + 1} tag`}
                    value={row.tag}
                    onChange={(e) => updatePkg(idx, "tag", e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-small"
                    disabled={packages.length <= 1}
                    onClick={() => removePkg(idx)}
                    aria-label={`Remove package ${idx + 1}`}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>

          {error && <p className="note warn">{error}</p>}

          <div className="adm-modal-foot">
            <button type="button" className="btn-small" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-main" disabled={saving || processingImage}>
              {saving ? "Saving…" : isEdit ? "Save changes" : "Create product"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
