import { useEffect, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import Art from "../components/Art.jsx";
import { detectAutoRedeemUrl, inferDeliveryMode } from "../utils/productDetails.js";
import { adminApi } from "./adminApi.js";

const DEFAULT_CATEGORIES = [
  "Game Top-Ups",
  "Gift Cards",
  "AI Tools",
  "Streaming & Music",
  "Design & Video",
  "Social",
  "VPN & Software"
];
const DELIVERY_TYPE_OPTIONS = [
  { value: "uid_topup", label: "Direct UID Top-Up (uid_topup)" },
  { value: "redeem_code", label: "Digital Redeem Code (redeem_code)" },
  { value: "subscription", label: "Subscription Activation (subscription)" },
  { value: "manual", label: "Manual Delivery (manual)" }
];
const BADGE_PRESETS = ["Popular", "Auto", "New", "Instant", "Top-Up", "Best Value"];
const SPEED_PRESETS = ["Instant", "5–15 mins", "10–30 mins", "Within 1 hour"];
const REGION_PRESETS = ["Global", "MENA", "Ethiopia", "US", "TR", "BH", "BY", "KW"];
const WARRANTY_NOTE_PRESETS = [
  {
    label: "+ NW (No Warranty)",
    text: "Non-Warranty (NW): Delivered with verified working access at delivery time; no replacements after delivery."
  },
  {
    label: "+ FW (Full Warranty)",
    text: "Full Warranty (FW): Covered for the full subscription duration — contact support with your Order ID for a replacement if interrupted."
  }
];
const EDITOR_TABS = [
  { id: "basics", label: "Basics & Pricing" },
  { id: "delivery", label: "Delivery & Redemption" },
  { id: "details", label: "Details & Notes" }
];

function needsFullCheapToolsDescription(text, productName = "") {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return true;
  const withoutWarranty = clean.replace(/\n\s*[•\-*]\s*Warranty:[^\n]*$/i, "").trim();
  if (!withoutWarranty) return true;
  if (/—\s*instant automated digital delivery\b/i.test(withoutWarranty)) return true;
  const normName = String(productName || "").trim().toLowerCase();
  if (normName) {
    const lower = withoutWarranty.toLowerCase();
    if (lower === normName) return true;
    const baseName = normName.split(/\s+[—–-]\s+/)[0].trim();
    if (baseName.length >= 3 && lower === baseName) return true;
  }
  if (/(?:\.{3}|…)\s*$/.test(withoutWarranty)) return true;
  return withoutWarranty.split("\n").some((line) => /[A-Za-z0-9](?:\.{3}|…)\s*$/.test(line.trim()));
}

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

export default function ProductEditorModal({
  product,
  categories = [],
  saving,
  onClose,
  onSave
}) {
  const isEdit = Boolean(product?.id);
  const initialRequiresId = product ? Boolean(product.requiresId ?? product.inputType !== "none") : true;
  const fileInputRef = useRef(null);
  const bannerFileInputRef = useRef(null);

  const categoryOptions = (() => {
    const names = (categories.length ? categories.map((c) => c.name || c) : DEFAULT_CATEGORIES).filter(
      (n) => n && String(n).toLowerCase() !== "all"
    );
    const set = new Set(names);
    if (product?.category && !set.has(product.category)) {
      names.push(product.category);
    }
    return names;
  })();

  const [name, setName] = useState(product?.name || "");
  const [category, setCategory] = useState(product?.category || categoryOptions[0] || "Game Top-Ups");
  const [badge, setBadge] = useState(product?.badge || "");
  const [deliveryType, setDeliveryType] = useState(() =>
    product ? inferDeliveryMode(product) : "uid_topup"
  );
  const [region, setRegion] = useState(product?.region || "");
  const [deliveryTime, setDeliveryTime] = useState(product?.deliveryTime || "");
  const [fulfillmentType, setFulfillmentType] = useState(
    product?.fulfillmentType === "auto_cheaptools"
      ? "auto_cheaptools"
      : product?.fulfillmentType === "auto_fazercards"
      ? "auto_fazercards"
      : product?.fulfillmentType === "auto_bulkepin"
      ? "auto_bulkepin"
      : "manual"
  );
  const [cheaptoolsVariantId, setCheaptoolsVariantId] = useState(
    product?.cheaptoolsVariantId ? String(product.cheaptoolsVariantId) : ""
  );
  const [resolvedCheaptoolsSlug, setResolvedCheaptoolsSlug] = useState(
    String(product?.cheaptoolsSlug || product?._cheaptoolsMeta?.slug || "")
  );
  const [loadingFullDescription, setLoadingFullDescription] = useState(false);
  const descriptionDirtyRef = useRef(false);
  const [fazercardsKind, setFazercardsKind] = useState(
    product?.fazercardsKind === "gift_card" ? "gift_card" : "topup"
  );
  const [fazercardsCategoryId, setFazercardsCategoryId] = useState(
    product?.fazercardsCategoryId || ""
  );
  const [fazercardsFieldKey, setFazercardsFieldKey] = useState(
    product?.fazercardsFieldKey || "player_id"
  );
  const initialStockValue = String(product?.stock ?? 10);
  const [stock, setStock] = useState(initialStockValue);
  const [visible, setVisible] = useState(product?.visible !== false);
  const [featured, setFeatured] = useState(Boolean(product?.featured));
  const [sortOrder, setSortOrder] = useState(
    product?.sortOrder !== undefined && product?.sortOrder !== null ? String(product.sortOrder) : ""
  );
  const [description, setDescription] = useState(product?.description || "");
  const [howItWorksText, setHowItWorksText] = useState(() =>
    Array.isArray(product?.howItWorks) ? product.howItWorks.join("\n") : ""
  );
  const [importantNotes, setImportantNotes] = useState(product?.importantNotes || "");
  const descTextareaRef = useRef(null);
  const howTextareaRef = useRef(null);
  const notesTextareaRef = useRef(null);

  const autoResizeTextarea = (el) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(96, el.scrollHeight)}px`;
  };

  const [redeemUrl, setRedeemUrl] = useState(product?.redeemUrl || "");
  const [imageUrl, setImageUrl] = useState(String(product?.imageUrl || ""));
  const [bannerImage, setBannerImage] = useState(String(product?.bannerImage || ""));
  const [processingImage, setProcessingImage] = useState(false);
  const [processingBanner, setProcessingBanner] = useState(false);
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
    Array.isArray(product?.packages) && product.packages.length
      ? product.packages.filter(Boolean).map((pkg) => ({
          id: pkg.id || "",
          label: String(pkg.label || ""),
          priceEtb: String(pkg.priceEtb ?? 0),
          tag: String(pkg.tag || "Standard"),
          popular: Boolean(pkg.popular || /popular/i.test(String(pkg.tag || ""))),
          active: pkg.active !== false,
          stock:
            pkg.stock !== undefined && pkg.stock !== null && pkg.stock !== ""
              ? Math.max(0, Math.floor(Number(pkg.stock)))
              : null,
          inStock: typeof pkg.inStock === "boolean" ? pkg.inStock : undefined,
          manualOutOfStock: pkg.manualOutOfStock === true,
          outOfStockSince: pkg.outOfStockSince ?? null,
          fazercardsCardId: pkg.fazercardsCardId || pkg.fazercardsOfferId || "",
          wholesaleUsd:
            pkg.wholesaleUsd != null
              ? String(pkg.wholesaleUsd)
              : product?.wholesaleUsd != null && product.packages.length === 1
              ? String(product.wholesaleUsd)
              : ""
        }))
      : [
          {
            id: "",
            label: "Standard",
            priceEtb: "500",
            tag: "Popular",
            popular: true,
            active: true,
            stock: null,
            inStock: undefined,
            manualOutOfStock: false,
            outOfStockSince: null,
            fazercardsCardId: "",
            wholesaleUsd: ""
          }
        ]
  );
  const [activeTab, setActiveTab] = useState("basics");
  const [error, setError] = useState("");
  const [announceToChannel, setAnnounceToChannel] = useState(false);

  useEffect(() => {
    if (activeTab !== "details") return;
    autoResizeTextarea(descTextareaRef.current);
    autoResizeTextarea(howTextareaRef.current);
    autoResizeTextarea(notesTextareaRef.current);
  }, [activeTab, description, howItWorksText, importantNotes]);

  useEffect(() => {
    descriptionDirtyRef.current = false;
    const isCheapTools =
      product?.fulfillmentType === "auto_cheaptools" ||
      Number(product?.cheaptoolsVariantId) > 0 ||
      Boolean(product?._cheaptoolsMeta);
    if (!isCheapTools) {
      setLoadingFullDescription(false);
      return;
    }

    const slug = String(product?.cheaptoolsSlug || product?._cheaptoolsMeta?.slug || "").trim();
    const variantIdRaw = Number(product?.cheaptoolsVariantId || product?._cheaptoolsMeta?.variantId || 0);
    const variantId = Number.isFinite(variantIdRaw) && variantIdRaw > 0 ? Math.floor(variantIdRaw) : null;
    const productIdRaw = Number(product?.cheaptoolsProductId || product?._cheaptoolsMeta?.productId || 0);
    const productId = Number.isFinite(productIdRaw) && productIdRaw > 0 ? Math.floor(productIdRaw) : null;

    if (!slug && !variantId && !productId) {
      setLoadingFullDescription(false);
      return;
    }

    const initialDesc = String(product?.description || "");
    const initialName = String(product?.name || "");
    if (!needsFullCheapToolsDescription(initialDesc, initialName)) {
      setLoadingFullDescription(false);
      return;
    }

    let cancelled = false;
    setLoadingFullDescription(true);

    adminApi
      .cheaptoolsProductDetails({
        id: variantId || slug || productId,
        slug,
        variantId,
        productId,
        title: initialName,
        hasWarranty:
          product?.hasWarranty !== undefined
            ? Boolean(product.hasWarranty)
            : product?._cheaptoolsMeta?.hasWarranty,
        warrantyDurationDays:
          product?.warrantyDurationDays !== undefined
            ? Number(product.warrantyDurationDays)
            : product?._cheaptoolsMeta?.warrantyDurationDays
      })
      .then((res) => {
        if (cancelled) return;
        if (res?.slug) {
          setResolvedCheaptoolsSlug(String(res.slug).trim());
        }
        if (
          !descriptionDirtyRef.current &&
          res?.ok &&
          typeof res.description === "string" &&
          res.description.trim() &&
          (res.source === "product_page" || !res.truncated)
        ) {
          setDescription(res.description);
        }
      })
      .catch(() => {
        // Non-fatal: keep prefilled description; server save path also retries full fetch.
      })
      .finally(() => {
        if (!cancelled) setLoadingFullDescription(false);
      });

    return () => {
      cancelled = true;
    };
  }, [product]);

  const isUploadedDataUrl = String(imageUrl || "").startsWith("data:image/");
  const isBannerDataUrl = String(bannerImage || "").startsWith("data:image/");
  const liveDetectedRedeemUrl =
    detectAutoRedeemUrl({
      ...(product || {}),
      name,
      category,
      deliveryMode: deliveryType,
      deliveryType,
      description,
      howItWorks: howItWorksText
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      importantNotes,
      requiresId,
      inputType: requiresId ? inputType : "none",
      fazercardsKind: fulfillmentType === "auto_fazercards" ? fazercardsKind : null
    }) ||
    product?.detectedRedeemUrl ||
    null;
  const previewProduct = {
    id: product?.id || "new-product",
    name: name.trim() || product?.name || "New",
    imageUrl: imageUrl.trim() || null
  };

  const handleBannerFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Please choose an image file (PNG, JPG, WebP, or GIF).");
      return;
    }
    setError("");
    setProcessingBanner(true);
    try {
      const dataUrl = await compressImageFile(file, 1280, 0.82);
      if (dataUrl.length > 950_000) {
        const smaller = await compressImageFile(file, 960, 0.72);
        setBannerImage(smaller);
      } else {
        setBannerImage(dataUrl);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setProcessingBanner(false);
    }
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
      if (deliveryType === "uid_topup") setDeliveryType("redeem_code");
    } else {
      const isGameUidCat =
        category === "Game Top-Ups" ||
        category === "Game Currencies" ||
        category === "Games & Passes";
      const nextType = isGameUidCat ? "uid" : "email";
      setInputType(nextType);
      setInputLabel(nextType === "email" ? "Account Email" : "Player ID (UID)");
      setInputPlaceholder(nextType === "email" ? "you@example.com" : "e.g. 5123456789");
      if (deliveryType === "redeem_code") {
        setDeliveryType(isGameUidCat ? "uid_topup" : "subscription");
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
    setPackages((prev) => [
      ...prev,
      {
        id: "",
        label: "",
        priceEtb: "",
        tag: "Standard",
        popular: false,
        active: true,
        fazercardsCardId: "",
        wholesaleUsd: ""
      }
    ]);
  };

  const removePkg = (idx) => {
    setPackages((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const trimmedName = name.trim();
    if (!trimmedName) {
      setActiveTab("basics");
      setError("Enter a product title.");
      return;
    }

    const numericStock = Math.floor(Number(stock));
    if (!Number.isFinite(numericStock) || numericStock < 0) {
      setActiveTab("basics");
      setError("Stock count must be 0 or greater.");
      return;
    }

    let parsedCheaptoolsVariant = null;
    if (cheaptoolsVariantId.trim()) {
      const n = Math.floor(Number(cheaptoolsVariantId.trim()));
      if (!Number.isFinite(n) || n <= 0) {
        setActiveTab("delivery");
        setError("CheapTools Variant ID must be a positive number.");
        return;
      }
      parsedCheaptoolsVariant = n;
    }
    if (fulfillmentType === "auto_cheaptools" && !parsedCheaptoolsVariant) {
      setActiveTab("delivery");
      setError("Enter a CheapTools Variant ID when Fulfillment Type is Auto CheapTools.");
      return;
    }
    const cleanFcCategory = fazercardsCategoryId.trim();
    if (fulfillmentType === "auto_fazercards" && !cleanFcCategory) {
      setActiveTab("delivery");
      setError("Enter a FazerCards Category ID (e.g. pubg_mobile_auto) when Fulfillment Type is Auto FazerCards.");
      return;
    }

    const stockWasEdited = String(numericStock) !== String(initialStockValue).trim();
    const preservePkgStocks = isEdit && !stockWasEdited;

    const cleanedPackages = [];
    for (let i = 0; i < packages.length; i++) {
      const row = packages[i];
      const label = row.label.trim();
      const priceEtb = Math.round(Number(row.priceEtb));
      if (!label) {
        setActiveTab("basics");
        setError(`Package #${i + 1} needs a label.`);
        return;
      }
      if (!Number.isFinite(priceEtb) || priceEtb <= 0) {
        setActiveTab("basics");
        setError(`Package "${label}" needs a price greater than 0 ETB.`);
        return;
      }
      const fcCardId = String(row.fazercardsCardId || "").trim();
      const usdVal = Number(row.wholesaleUsd);
      cleanedPackages.push({
        ...(row.id ? { id: row.id } : {}),
        label,
        priceEtb,
        tag: row.tag.trim() || (row.popular ? "Popular" : "Standard"),
        popular: Boolean(row.popular),
        active: row.active !== false,
        ...(preservePkgStocks && row.stock !== null && row.stock !== undefined
          ? { stock: row.stock }
          : {}),
        ...(preservePkgStocks && typeof row.inStock === "boolean" ? { inStock: row.inStock } : {}),
        ...(row.manualOutOfStock ? { manualOutOfStock: true } : {}),
        ...(row.outOfStockSince ? { outOfStockSince: row.outOfStockSince } : {}),
        ...(Number.isFinite(usdVal) && usdVal > 0 ? { wholesaleUsd: usdVal } : {}),
        ...(fulfillmentType === "auto_fazercards"
          ? {
              fazercardsCategoryId: cleanFcCategory,
              fazercardsKind,
              fazercardsFieldKey: fazercardsFieldKey.trim() || "player_id",
              ...(fcCardId ? { fazercardsCardId: fcCardId } : {})
            }
          : {})
      });
    }

    const trimmedRedeemUrl = redeemUrl.trim();
    if (trimmedRedeemUrl && !/^https:\/\//i.test(trimmedRedeemUrl)) {
      setActiveTab("delivery");
      setError("Redemption Website URL must start with https://");
      return;
    }

    const cleanedHowItWorks = howItWorksText
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    try {
      await onSave({
        name: trimmedName,
        category,
        badge: badge.trim() || (deliveryType === "redeem_code" ? "Instant" : "Top-Up"),
        deliveryType,
        deliveryMode: deliveryType,
        region: region.trim(),
        deliveryTime: deliveryTime.trim(),
        howItWorks: cleanedHowItWorks,
        importantNotes: importantNotes.trim(),
        redeemUrl: trimmedRedeemUrl,
        fulfillmentType,
        cheaptoolsVariantId: fulfillmentType === "auto_cheaptools" ? parsedCheaptoolsVariant : null,
        cheaptoolsProductId:
          fulfillmentType === "auto_cheaptools" ? product?.cheaptoolsProductId ?? null : null,
        cheaptoolsSlug:
          fulfillmentType === "auto_cheaptools"
            ? (resolvedCheaptoolsSlug || product?.cheaptoolsSlug || null)
            : null,
        hasWarranty: product?.hasWarranty ?? false,
        warrantyDurationDays: product?.warrantyDurationDays ?? 0,
        fazercardsCategoryId: fulfillmentType === "auto_fazercards" ? cleanFcCategory : null,
        fazercardsKind: fulfillmentType === "auto_fazercards" ? fazercardsKind : null,
        fazercardsFieldKey:
          fulfillmentType === "auto_fazercards" ? fazercardsFieldKey.trim() || "player_id" : null,
        stock: numericStock,
        visible,
        featured,
        sortOrder: sortOrder.trim() === "" ? null : Math.floor(Number(sortOrder)),
        description: description.trim(),
        imageUrl: imageUrl.trim() || null,
        bannerImage: bannerImage.trim() || null,
        requiresId,
        inputType: requiresId ? inputType : "none",
        inputLabel: requiresId ? inputLabel.trim() : null,
        inputPlaceholder: requiresId ? inputPlaceholder.trim() : null,
        packages: cleanedPackages
      }, { announceToChannel });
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
                : product?._cheaptoolsMeta
                ? "Import from CheapTools"
                : product?._fazercardsMeta
                ? "Import from FazerCards"
                : "New product"}
            </h2>
            <p>
              {product?._cheaptoolsMeta
                ? `Wholesale $${Number(product._cheaptoolsMeta.wholesaleUsd || 0).toFixed(2)} USD (Variant #${
                    product._cheaptoolsMeta.variantId
                  }) · Suggested ETB price pre-filled below (editable).`
                : product?._fazercardsMeta
                ? `Wholesale $${Number(product._fazercardsMeta.wholesaleUsd || 0).toFixed(4)} USD (${
                    product._fazercardsMeta.categoryId
                  } / ${product._fazercardsMeta.cardId}) · Dynamic ETB price pre-filled below.`
                : "Update product artwork, pricing, available stock, reseller links, and ID verification settings."}
            </p>
          </div>
          <button type="button" className="close" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="adm-modal-tabs" role="tablist" aria-label="Product editor sections">
          {EDITOR_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              className={`adm-modal-tab ${activeTab === t.id ? "on" : ""}`}
              onClick={() => setActiveTab(t.id)}
              data-testid={`editor-tab-${t.id}`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit}>
          {activeTab === "basics" && (
            <div className="adm-tab-panel" data-testid="editor-panel-basics">
              <div className="adm-image-box" data-testid="editor-image-preview-box">
                <Art product={previewProduct} className="adm-preview-art" />
                <div className="adm-image-controls">
                  <div className="label" style={{ marginBottom: 4 }}>
                    Product image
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
                      className="btn-small adm-upload-btn"
                      disabled={processingImage}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={13} aria-hidden="true" />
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
                      id="prod-image-url-basics"
                      type="text"
                      className="input adm-url-input"
                      placeholder="Image URL (https://... or /images/...)"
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
                    {categoryOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="label" htmlFor="prod-stock">
                    Available stock ({Number(stock) > 0 ? "In Stock" : "Out of Stock"})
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

                <div className="field">
                  <label className="label" htmlFor="prod-badge">
                    Badge / Tag
                  </label>
                  <input
                    id="prod-badge"
                    type="text"
                    list="adm-badge-presets"
                    className="input"
                    placeholder="e.g. Popular, Auto, New"
                    value={badge}
                    onChange={(e) => setBadge(e.target.value)}
                  />
                  <datalist id="adm-badge-presets">
                    {BADGE_PRESETS.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </div>

                <div className="field adm-span-2">
                  <label className="label" htmlFor="prod-sort-order">
                    Sort order (optional)
                  </label>
                  <input
                    id="prod-sort-order"
                    type="number"
                    step="1"
                    className="input"
                    placeholder="Lower shows first (e.g. 1)"
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value)}
                  />
                </div>
              </div>

              <div className="adm-toggle-box adm-store-controls">
                <label className="adm-check-inline">
                  <input
                    type="checkbox"
                    checked={visible}
                    onChange={(e) => setVisible(e.target.checked)}
                  />
                  <span>
                    <strong>Visible in Store</strong> — show on storefront catalog
                  </span>
                </label>
                <label className="adm-check-inline">
                  <input
                    type="checkbox"
                    checked={featured}
                    onChange={(e) => setFeatured(e.target.checked)}
                  />
                  <span>
                    <strong>Featured / Popular</strong> — highlight in storefront shelves
                  </span>
                </label>
              </div>

              <div className="adm-pkgs-section">
                <div className="adm-pkgs-head">
                  <span className="label" style={{ marginBottom: 0 }}>
                    Packages &amp; Pricing (Retail ETB · Internal Source USD)
                  </span>
                  <button type="button" className="btn-small" onClick={addPkg}>
                    + Add package
                  </button>
                </div>

                <div className="adm-pkgs-list">
                  {packages.map((row, idx) => (
                    <div key={idx} className="adm-pkg-card">
                      <div
                        className={
                          fulfillmentType === "auto_fazercards" ? "adm-pkg-row-fc" : "adm-pkg-row-usd"
                        }
                      >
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
                          placeholder="Retail ETB"
                          aria-label={`Package ${idx + 1} price`}
                          value={row.priceEtb}
                          onChange={(e) => updatePkg(idx, "priceEtb", e.target.value)}
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.0001"
                          className="input"
                          placeholder="Source USD"
                          aria-label={`Package ${idx + 1} wholesale USD`}
                          value={row.wholesaleUsd || ""}
                          onChange={(e) => updatePkg(idx, "wholesaleUsd", e.target.value)}
                        />
                        <input
                          type="text"
                          className="input"
                          placeholder="Tag"
                          aria-label={`Package ${idx + 1} tag`}
                          value={row.tag}
                          onChange={(e) => updatePkg(idx, "tag", e.target.value)}
                        />
                        {fulfillmentType === "auto_fazercards" && (
                          <input
                            type="text"
                            className="input"
                            placeholder="card_id (e.g. 60_uc)"
                            aria-label={`Package ${idx + 1} FazerCards card_id`}
                            value={row.fazercardsCardId || ""}
                            onChange={(e) => updatePkg(idx, "fazercardsCardId", e.target.value)}
                          />
                        )}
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
                      <div className="adm-pkg-flags">
                        <label className="adm-check-inline">
                          <input
                            type="checkbox"
                            checked={Boolean(row.popular)}
                            onChange={(e) => updatePkg(idx, "popular", e.target.checked)}
                          />
                          <span>Popular</span>
                        </label>
                        <label className="adm-check-inline">
                          <input
                            type="checkbox"
                            checked={row.active !== false}
                            onChange={(e) => updatePkg(idx, "active", e.target.checked)}
                          />
                          <span>Active</span>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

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
                      type="text"
                      className="input adm-url-input"
                      placeholder="Card thumbnail URL (https://... or /images/...)"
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

              <div className="adm-image-box adm-banner-box">
                <div className="adm-banner-preview">
                  {bannerImage.trim() ? (
                    <img src={bannerImage.trim()} alt="16:9 PDP Banner preview" />
                  ) : (
                    <span>16:9 Banner</span>
                  )}
                </div>
                <div className="adm-image-controls">
                  <div className="label" style={{ marginBottom: 4 }}>
                    16:9 PDP Banner (optional)
                  </div>
                  <div className="adm-image-actions">
                    <input
                      ref={bannerFileInputRef}
                      type="file"
                      accept="image/*"
                      className="adm-file-hidden"
                      onChange={handleBannerFileChange}
                    />
                    <button
                      type="button"
                      className="btn-small adm-upload-btn"
                      disabled={processingBanner}
                      onClick={() => bannerFileInputRef.current?.click()}
                    >
                      <Upload size={13} />
                      {processingBanner ? "Processing…" : "Upload banner"}
                    </button>
                    {bannerImage && (
                      <button
                        type="button"
                        className="btn-small"
                        onClick={() => setBannerImage("")}
                      >
                        Clear banner
                      </button>
                    )}
                  </div>
                  {isBannerDataUrl ? (
                    <p className="adm-image-hint">
                      Custom 16:9 banner uploaded ({Math.max(1, Math.round((bannerImage.length * 0.75) / 1024))} KB).
                    </p>
                  ) : (
                    <input
                      id="prod-banner-url"
                      type="text"
                      className="input adm-url-input"
                      placeholder="Dedicated 16:9 banner URL (https://... or /images/...)"
                      aria-label="PDP Banner URL"
                      value={bannerImage}
                      onChange={(e) => {
                        setBannerImage(e.target.value);
                        setError("");
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "delivery" && (
            <div className="adm-tab-panel" data-testid="editor-panel-delivery">
              <div className="adm-form-grid">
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
                    {DELIVERY_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="label" htmlFor="prod-region">
                    Region
                  </label>
                  <input
                    id="prod-region"
                    type="text"
                    list="adm-region-presets"
                    className="input"
                    placeholder="e.g. Global, MENA, US, TR"
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                  />
                  <datalist id="adm-region-presets">
                    {REGION_PRESETS.map((r) => (
                      <option key={r} value={r} />
                    ))}
                  </datalist>
                </div>

                <div className="field adm-span-2">
                  <label className="label" htmlFor="prod-delivery-time">
                    Estimated speed
                  </label>
                  <input
                    id="prod-delivery-time"
                    type="text"
                    list="adm-speed-presets"
                    className="input"
                    placeholder="e.g. Instant or 5–15 mins"
                    value={deliveryTime}
                    onChange={(e) => setDeliveryTime(e.target.value)}
                  />
                  <datalist id="adm-speed-presets">
                    {SPEED_PRESETS.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="field">
                <label className="label" htmlFor="prod-redeem-url">
                  Redemption Website URL (optional override)
                </label>
                <input
                  id="prod-redeem-url"
                  type="url"
                  className="input"
                  placeholder={liveDetectedRedeemUrl || "https://redeem.serviceactivation.id/"}
                  value={redeemUrl}
                  onChange={(e) => {
                    setRedeemUrl(e.target.value);
                    setError("");
                  }}
                />
                <small className="adm-sub" style={{ display: "block", marginTop: 4 }}>
                  {redeemUrl.trim() ? (
                    <>
                      Manual override active (must start with <code>https://</code>). Clear this field to fall back to{" "}
                      {liveDetectedRedeemUrl ? (
                        <>
                          auto-detected <code>{liveDetectedRedeemUrl}</code>.
                        </>
                      ) : (
                        "no redemption link."
                      )}
                    </>
                  ) : liveDetectedRedeemUrl ? (
                    <>
                      Auto-detected: <code>{liveDetectedRedeemUrl}</code> — leave blank to use automatically, or enter a custom <code>https://</code> URL to override.
                    </>
                  ) : (
                    <>
                      No redemption URL auto-detected for this product. Leave blank for direct top-ups, or enter an <code>https://</code> URL to show a &ldquo;Redeem on Website&rdquo; button on delivered orders.
                    </>
                  )}
                </small>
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
                        if (next === "auto_cheaptools") {
                          setRequiresId(false);
                          setDeliveryType("redeem_code");
                        } else if (next === "auto_fazercards") {
                          const isTopup = fazercardsKind !== "gift_card";
                          setRequiresId(isTopup);
                          setDeliveryType(isTopup ? "uid_topup" : "redeem_code");
                        }
                      }}
                    >
                      <option value="manual">Manual / Standard</option>
                      <option value="auto_cheaptools">Auto CheapTools (AI &amp; Subscriptions)</option>
                      <option value="auto_fazercards">Auto FazerCards (Games &amp; Gift Cards)</option>
                    </select>
                  </div>

                  {fulfillmentType === "auto_cheaptools" ? (
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label className="label" htmlFor="prod-ct-variant">
                        CheapTools Variant ID
                      </label>
                      <input
                        id="prod-ct-variant"
                        type="number"
                        min="1"
                        step="1"
                        className="input"
                        placeholder="e.g. 157"
                        value={cheaptoolsVariantId}
                        onChange={(e) => {
                          setCheaptoolsVariantId(e.target.value);
                          setError("");
                        }}
                      />
                    </div>
                  ) : fulfillmentType === "auto_fazercards" ? (
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label className="label" htmlFor="prod-fc-kind">
                        FazerCards Kind
                      </label>
                      <select
                        id="prod-fc-kind"
                        className="input"
                        value={fazercardsKind}
                        onChange={(e) => {
                          const nextKind = e.target.value;
                          setFazercardsKind(nextKind);
                          setRequiresId(nextKind === "topup");
                          setDeliveryType(nextKind === "topup" ? "uid_topup" : "redeem_code");
                        }}
                      >
                        <option value="topup">Game Top-Up (Player UID)</option>
                        <option value="gift_card">Gift Card (Instant Code)</option>
                      </select>
                    </div>
                  ) : null}
                </div>

                {fulfillmentType === "auto_fazercards" && (
                  <div className="adm-form-grid" style={{ marginTop: 10, marginBottom: 0 }}>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label className="label" htmlFor="prod-fc-cat">
                        FazerCards Category ID
                      </label>
                      <input
                        id="prod-fc-cat"
                        type="text"
                        className="input"
                        placeholder="e.g. pubg_mobile_auto or free_fire_mena"
                        value={fazercardsCategoryId}
                        onChange={(e) => {
                          setFazercardsCategoryId(e.target.value);
                          setError("");
                        }}
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label className="label" htmlFor="prod-fc-field">
                        Target Field Key
                      </label>
                      <input
                        id="prod-fc-field"
                        type="text"
                        className="input"
                        placeholder="player_id"
                        value={fazercardsFieldKey}
                        onChange={(e) => setFazercardsFieldKey(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                <small className="adm-sub" style={{ display: "block", marginTop: 8 }}>
                  {fulfillmentType === "auto_fazercards"
                    ? "Map each package in Basics & Pricing to its FazerCards card_id / offer_id (e.g. 60_uc, 325_uc) for automated fulfillment & auto-refund on error."
                    : "Link a CheapTools or FazerCards product for automated reseller order fulfillment."}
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
            </div>
          )}

          {activeTab === "details" && (
            <div className="adm-tab-panel" data-testid="editor-panel-details">
              <div className="field">
                <div className="adm-desc-label-row">
                  <label className="label" htmlFor="prod-desc" style={{ marginBottom: 0 }}>
                    Description (Product Summary)
                  </label>
                  {loadingFullDescription && (
                    <span
                      className="adm-desc-loading"
                      role="status"
                      aria-live="polite"
                      data-testid="prod-desc-loading"
                    >
                      Loading full description…
                    </span>
                  )}
                </div>
                <textarea
                  ref={descTextareaRef}
                  id="prod-desc"
                  rows={4}
                  className="input adm-textarea adm-textarea-auto"
                  placeholder="Full product overview shown on the Product Detail Page (line breaks and bullets are preserved)"
                  value={description}
                  onChange={(e) => {
                    descriptionDirtyRef.current = true;
                    setDescription(e.target.value);
                    autoResizeTextarea(e.target);
                  }}
                />
              </div>

              <div className="field">
                <label className="label" htmlFor="prod-how-it-works">
                  How It Works (optional — one step per line)
                </label>
                <textarea
                  ref={howTextareaRef}
                  id="prod-how-it-works"
                  rows={4}
                  className="input adm-textarea adm-textarea-auto"
                  placeholder={"Leave blank to auto-generate smart steps for this product type.\nSelect your package above\nEnter your Player ID and verify\nComplete checkout with your ETB wallet"}
                  value={howItWorksText}
                  onChange={(e) => {
                    setHowItWorksText(e.target.value);
                    autoResizeTextarea(e.target);
                  }}
                />
              </div>

              <div className="field">
                <div className="adm-notes-head">
                  <label className="label" htmlFor="prod-important-notes" style={{ marginBottom: 0 }}>
                    Important Notes &amp; Warranty (optional)
                  </label>
                  <div className="adm-notes-presets">
                    {WARRANTY_NOTE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="btn-small adm-note-preset-btn"
                        onClick={() =>
                          setImportantNotes((prev) => {
                            const trimmed = prev.trim();
                            if (trimmed.includes(preset.text)) return prev;
                            return trimmed ? `${trimmed}\n${preset.text}` : preset.text;
                          })
                        }
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  ref={notesTextareaRef}
                  id="prod-important-notes"
                  rows={4}
                  className="input adm-textarea adm-textarea-auto"
                  placeholder="Optional NW / FW warranty, region, or account requirements (one note per line)"
                  value={importantNotes}
                  onChange={(e) => {
                    setImportantNotes(e.target.value);
                    autoResizeTextarea(e.target);
                  }}
                />
              </div>
            </div>
          )}

          {error && <p className="note warn">{error}</p>}

          <div className="adm-modal-foot">
            <label
              className="adm-check"
              style={{ marginRight: "auto", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}
            >
              <input
                type="checkbox"
                checked={announceToChannel}
                onChange={(e) => setAnnounceToChannel(e.target.checked)}
                data-testid="prod-announce-on-save"
              />
              <span>Post to Channel on save</span>
            </label>
            <button type="button" className="btn-small" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn-main"
              disabled={saving || processingImage || processingBanner}
            >
              {saving ? "Saving…" : isEdit ? "Save changes" : "Create product"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
