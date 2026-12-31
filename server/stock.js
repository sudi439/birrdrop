/**
 * Single Source of Truth for BirrDrop product & package stock calculation.
 * Shared across GET /api/products, /api/admin/snapshot, /api/admin/summary,
 * checkout validation, and supplier syncs so Storefront, PDP, and Admin
 * always display the exact same live stock numbers.
 */

export const OOS_AUTO_HIDE_MS = 24 * 60 * 60 * 1000; // 24 hours

function parseTimestampMs(ts) {
  if (ts === null || ts === undefined || ts === "") return null;
  if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) return ts;
  const parsed = Date.parse(String(ts));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Out-of-stock timestamp state helper.
 * The 24-hour OOS auto-hide rule is disabled: curated products always remain visible
 * on the storefront with an "Out of Stock" badge until restocked by supplier sync.
 */
export function computeOosGraceState(entity, inStock) {
  if (inStock) {
    return {
      outOfStockSince: null,
      autoHidden: false,
      oosHoursRemaining: null
    };
  }
  const tsRaw = entity?.outOfStockSince ?? null;
  const tsMs = parseTimestampMs(tsRaw);
  return {
    outOfStockSince: tsMs !== null ? (typeof tsRaw === "string" ? tsRaw : new Date(tsMs).toISOString()) : null,
    autoHidden: false,
    oosHoursRemaining: null
  };
}

/**
 * Update `outOfStockSince` on a product and its packages during supplier sync
 * without ever auto-hiding or modifying manual `product.visible`.
 * Clears any legacy `autoHidden: true` flags so OOS items stay visible with an Out of Stock badge.
 */
export function syncOutOfStockTimestamps(product, { inStock, nowMs = Date.now(), db = null } = {}) {
  if (!product || typeof product !== "object") return false;
  const nowIso = new Date(nowMs).toISOString();
  let changed = false;

  const computed = computeProductAvailableStock(product, db);
  const effectiveInStock = typeof inStock === "boolean" ? inStock : computed.inStock;

  // 1. Update per-package OOS timestamps (never auto-hide)
  for (const pkg of product.packages || []) {
    if (!pkg || pkg.active === false) continue;
    const pkgMeta = computed.packageStocks.get(pkg.id);
    const pkgInStock = effectiveInStock
      ? pkgMeta
        ? pkgMeta.inStock
        : pkg.inStock !== false && (pkg.stock === undefined || Number(pkg.stock) > 0)
      : false;

    if (pkg.autoHidden) {
      pkg.autoHidden = false;
      changed = true;
    }
    if (!pkgInStock) {
      if (!pkg.outOfStockSince) {
        pkg.outOfStockSince = nowIso;
        changed = true;
      }
    } else if (pkg.outOfStockSince !== null && pkg.outOfStockSince !== undefined) {
      pkg.outOfStockSince = null;
      changed = true;
    }
  }

  // 2. Update parent product OOS timestamp (NEVER auto-hide or overwrite manual `product.visible`)
  if (product.autoHidden) {
    product.autoHidden = false;
    changed = true;
  }
  if (!effectiveInStock) {
    if (!product.outOfStockSince) {
      product.outOfStockSince = nowIso;
      changed = true;
    }
  } else if (product.outOfStockSince !== null && product.outOfStockSince !== undefined) {
    product.outOfStockSince = null;
    changed = true;
  }

  return changed;
}

export function isLocalGeminiPoolProduct(product) {
  if (!product || typeof product !== "object") return false;
  // CheapTools-fulfilled Gemini CDK items pull stock from CheapTools, NOT db.reseller_cdks
  if (product.fulfillmentType === "auto_cheaptools") return false;
  return (
    product.productType === "gemini-3m" ||
    product.id === "gemini-pro-3m" ||
    product.inputType === "gemini_account"
  );
}

export function getGeminiCdkPoolStock(db) {
  if (!db || typeof db !== "object") return 0;
  if (db.geminiConfig?.simulationMode === true) {
    const sim = Math.floor(Number(db.geminiConfig.simulatedUses ?? 0));
    return Number.isFinite(sim) && sim > 0 ? sim : 0;
  }
  const list = Array.isArray(db.reseller_cdks) ? db.reseller_cdks : [];
  if (list.length > 0) {
    return list
      .filter((c) => c && c.cdk && c.status === "active" && Number(c.remaining_uses || 0) > 0)
      .reduce((sum, c) => sum + Math.max(0, Math.floor(Number(c.remaining_uses) || 0)), 0);
  }
  if (String(process.env.GEMINI_3M_CDK || "").trim()) {
    return 1;
  }
  return 0;
}

function getInlineCodePoolStock(product) {
  const pool = Array.isArray(product?.codePool)
    ? product.codePool
    : Array.isArray(product?.codes)
    ? product.codes
    : null;
  if (!pool) return null;
  return pool.filter((entry) => {
    if (!entry) return false;
    if (typeof entry === "string") return entry.trim().length > 0;
    if (typeof entry === "object") {
      if (entry.used === true || entry.redeemed === true) return false;
      const st = String(entry.status || "").toLowerCase();
      if (["used", "redeemed", "depleted", "inactive", "revoked"].includes(st)) return false;
      const val = String(entry.code ?? entry.cdk ?? entry.key ?? entry.value ?? "").trim();
      return val.length > 0;
    }
    return false;
  }).length;
}

function hasExplicitPkgStock(pkg) {
  return (
    pkg !== null &&
    typeof pkg === "object" &&
    pkg.stock !== undefined &&
    pkg.stock !== null &&
    pkg.stock !== "" &&
    Number.isFinite(Number(pkg.stock))
  );
}

function isPkgMarkedOos(pkg) {
  if (!pkg || typeof pkg !== "object") return true;
  if (pkg.active === false) return true;
  if (pkg.manualOutOfStock === true) return true;
  if (pkg.inStock === false) return true;
  return /^out\s+of\s+stock$/i.test(String(pkg.tag || "").trim());
}

/**
 * Compute authoritative `availableStock`, `inStock`, `stockSource`, and normalized
 * per-package stock map for a product.
 */
export function computeProductAvailableStock(product, db = null) {
  if (!product || typeof product !== "object") {
    return {
      availableStock: 0,
      inStock: false,
      stockSource: "single",
      packageStocks: new Map()
    };
  }

  const packages = Array.isArray(product.packages) ? product.packages : [];
  const activePkgs = packages.filter((pkg) => pkg && pkg.active !== false);
  const packageStocks = new Map();

  // Manual Admin Out-of-Stock override takes absolute precedence over supplier & local stock
  if (product.manualOutOfStock === true) {
    for (const pkg of packages) {
      if (!pkg) continue;
      packageStocks.set(pkg.id, { stock: 0, inStock: false });
    }
    return {
      availableStock: 0,
      inStock: false,
      stockSource: "manual_oos",
      packageStocks
    };
  }

  // 1. Inline code-pool products (product.codePool / product.codes)
  const inlinePoolCount = getInlineCodePoolStock(product);
  if (inlinePoolCount !== null) {
    const poolStock = Math.max(0, inlinePoolCount);
    let anyActivePkgInStock = packages.length === 0 ? poolStock > 0 : false;
    for (const pkg of packages) {
      if (!pkg) continue;
      const blocked = pkg.active === false || isPkgMarkedOos(pkg);
      const s = blocked ? 0 : poolStock;
      if (s > 0) anyActivePkgInStock = true;
      packageStocks.set(pkg.id, { stock: s, inStock: s > 0 });
    }
    const availableStock = anyActivePkgInStock ? poolStock : 0;
    return {
      availableStock,
      inStock: availableStock > 0,
      stockSource: "code_pool",
      packageStocks
    };
  }

  // 2. Local Gemini CDK pool product (backed by db.reseller_cdks)
  if (isLocalGeminiPoolProduct(product)) {
    const poolStock = db
      ? getGeminiCdkPoolStock(db)
      : Math.max(0, Math.floor(Number(product.stock) || 0));
    let anyActivePkgInStock = packages.length === 0 ? poolStock > 0 : false;
    for (const pkg of packages) {
      if (!pkg) continue;
      const blocked = pkg.active === false || isPkgMarkedOos(pkg);
      const s = blocked ? 0 : poolStock;
      if (s > 0) anyActivePkgInStock = true;
      packageStocks.set(pkg.id, { stock: s, inStock: s > 0 });
    }
    const availableStock = anyActivePkgInStock ? poolStock : 0;
    return {
      availableStock,
      inStock: availableStock > 0,
      stockSource: "gemini_cdk_pool",
      packageStocks
    };
  }

  // Supplier explicitly marked entire product unavailable
  if (product.supplierInStock === false) {
    for (const pkg of packages) {
      if (!pkg) continue;
      packageStocks.set(pkg.id, { stock: 0, inStock: false });
    }
    return {
      availableStock: 0,
      inStock: false,
      stockSource: "supplier_oos",
      packageStocks
    };
  }

  // 3. Single-stock products (no packages array)
  if (packages.length === 0) {
    const base = Math.max(0, Math.floor(Number(product.stock) || 0));
    const isInStock = base > 0 && product.inStock !== false;
    return {
      availableStock: isInStock ? base : 0,
      inStock: isInStock,
      stockSource: "single",
      packageStocks
    };
  }

  // 4. Multi-package or single-package products
  if (activePkgs.length === 0) {
    for (const pkg of packages) {
      if (!pkg) continue;
      packageStocks.set(pkg.id, { stock: 0, inStock: false });
    }
    return {
      availableStock: 0,
      inStock: false,
      stockSource: "packages",
      packageStocks
    };
  }

  const anyExplicit = activePkgs.some((pkg) => hasExplicitPkgStock(pkg));
  if (anyExplicit) {
    let total = 0;
    for (const pkg of packages) {
      if (!pkg) continue;
      if (pkg.active === false || isPkgMarkedOos(pkg)) {
        packageStocks.set(pkg.id, { stock: 0, inStock: false });
        continue;
      }
      const s = hasExplicitPkgStock(pkg) ? Math.max(0, Math.floor(Number(pkg.stock) || 0)) : 0;
      packageStocks.set(pkg.id, { stock: s, inStock: s > 0 });
      total += s;
    }
    return {
      availableStock: total,
      inStock: total > 0,
      stockSource: "packages",
      packageStocks
    };
  }

  // Legacy / shared-stock product where packages don't have independent per-package stock numbers yet
  const baseStock = Math.max(0, Math.floor(Number(product.stock) || 0));
  let anyActiveInStock = false;
  for (const pkg of packages) {
    if (!pkg) continue;
    if (pkg.active === false || isPkgMarkedOos(pkg)) {
      packageStocks.set(pkg.id, { stock: 0, inStock: false });
      continue;
    }
    const s = baseStock;
    if (s > 0) anyActiveInStock = true;
    packageStocks.set(pkg.id, { stock: s, inStock: s > 0 });
  }

  const availableStock = anyActiveInStock ? baseStock : 0;
  return {
    availableStock,
    inStock: availableStock > 0,
    stockSource: "shared_product_stock",
    packageStocks
  };
}

/**
 * Return a serialized product object with synchronized `availableStock`, `stock`,
 * `inStock`, `stockSource`, `outOfStockSince`, `autoHidden`, `oosHoursRemaining`,
 * and normalized per-package `stock`, `inStock`, `outOfStockSince`, and `autoHidden`.
 */
export function decorateProductWithStock(
  product,
  db = null,
  { onlyActivePackages = false, hideAutoHiddenPackages = false, nowMs = Date.now() } = {}
) {
  const { availableStock, inStock, stockSource, packageStocks } = computeProductAvailableStock(
    product,
    db
  );

  const rawPkgs = Array.isArray(product.packages) ? product.packages : [];
  const filteredPkgs = onlyActivePackages
    ? rawPkgs.filter((pkg) => pkg && pkg.active !== false)
    : rawPkgs;

  const normalizedPackages = filteredPkgs.map((pkg) => {
    const meta = packageStocks.get(pkg.id) || { stock: 0, inStock: false };
    const pkgGrace = computeOosGraceState(pkg, meta.inStock);
    return {
      ...pkg,
      stock: meta.stock,
      inStock: meta.inStock,
      outOfStock: !meta.inStock,
      outOfStockSince: pkgGrace.outOfStockSince,
      autoHidden: false,
      oosHoursRemaining: null
    };
  });

  const prodGrace = computeOosGraceState(product, inStock);

  return {
    ...product,
    stock: availableStock,
    availableStock,
    inStock,
    outOfStock: !inStock,
    stockSource,
    outOfStockSince: prodGrace.outOfStockSince,
    autoHidden: false,
    oosHoursRemaining: null,
    packages: normalizedPackages
  };
}

/**
 * Apply an Admin top-level stock override cleanly (e.g., from the Admin +/- stepper
 * or Product Editor modal) so package-level stocks stay synchronized with `availableStock`.
 */
export function applyProductStockOverride(product, nextStock) {
  const target = Math.max(0, Math.floor(Number(nextStock) || 0));
  product.stock = target;
  if (product.supplierInStock === false && target > 0) {
    product.supplierInStock = true;
  }

  const packages = Array.isArray(product.packages) ? product.packages : [];
  const activePkgs = packages.filter((pkg) => pkg && pkg.active !== false);
  if (!activePkgs.length) {
    syncOutOfStockTimestamps(product, { inStock: target > 0 });
    return;
  }

  const anyExplicit = activePkgs.some((pkg) => hasExplicitPkgStock(pkg));
  if (!anyExplicit) {
    if (target > 0) {
      for (const pkg of activePkgs) {
        if (pkg.inStock === false) pkg.inStock = true;
        if (/^out\s+of\s+stock$/i.test(String(pkg.tag || "").trim())) {
          pkg.tag = "Standard";
        }
      }
    }
    syncOutOfStockTimestamps(product, { inStock: target > 0 });
    return;
  }

  if (target === 0) {
    for (const pkg of activePkgs) {
      pkg.stock = 0;
      pkg.inStock = false;
    }
    syncOutOfStockTimestamps(product, { inStock: false });
    return;
  }

  const currentTotal = activePkgs.reduce(
    (sum, pkg) =>
      sum + (isPkgMarkedOos(pkg) ? 0 : Math.max(0, Math.floor(Number(pkg.stock) || 0))),
    0
  );
  let delta = target - currentTotal;

  if (delta > 0) {
    const first = activePkgs[0];
    const prev = hasExplicitPkgStock(first) ? Math.max(0, Math.floor(Number(first.stock) || 0)) : 0;
    first.stock = prev + delta;
    first.inStock = true;
    if (/^out\s+of\s+stock$/i.test(String(first.tag || "").trim())) {
      first.tag = "Standard";
    }
  } else if (delta < 0) {
    let toRemove = -delta;
    for (const pkg of activePkgs) {
      if (toRemove <= 0) break;
      const cur = hasExplicitPkgStock(pkg) ? Math.max(0, Math.floor(Number(pkg.stock) || 0)) : 0;
      if (cur <= 0) continue;
      const take = Math.min(cur, toRemove);
      pkg.stock = cur - take;
      pkg.inStock = pkg.stock > 0;
      toRemove -= take;
    }
  }
  syncOutOfStockTimestamps(product, { inStock: target > 0 });
}

/**
 * Decrement stock atomically on order creation (supports both per-package and shared stock).
 */
export function decrementProductStockOnOrder(product, pkg, db = null) {
  if (!product) return 0;
  if (pkg && hasExplicitPkgStock(pkg)) {
    pkg.stock = Math.max(0, Math.floor(Number(pkg.stock) || 0) - 1);
    pkg.inStock = pkg.stock > 0;
    const after = computeProductAvailableStock(product, db);
    product.stock = after.availableStock;
    syncOutOfStockTimestamps(product, { inStock: after.inStock, db });
    return after.availableStock;
  }
  product.stock = Math.max(0, Math.floor(Number(product.stock) || 0) - 1);
  const after = computeProductAvailableStock(product, db);
  syncOutOfStockTimestamps(product, { inStock: after.inStock, db });
  return after.availableStock;
}

/**
 * Restore stock atomically on order refund/cancellation.
 */
export function restoreProductStockOnRefund(product, packageId, db = null) {
  if (!product) return 0;
  const pkg = packageId
    ? (product.packages || []).find((p) => String(p.id) === String(packageId))
    : null;
  if (pkg && hasExplicitPkgStock(pkg)) {
    pkg.stock = Math.max(0, Math.floor(Number(pkg.stock) || 0)) + 1;
    pkg.inStock = true;
    if (/^out\s+of\s+stock$/i.test(String(pkg.tag || "").trim())) {
      pkg.tag = "Standard";
    }
    const after = computeProductAvailableStock(product, db);
    product.stock = after.availableStock;
    syncOutOfStockTimestamps(product, { inStock: after.inStock, db });
    return after.availableStock;
  }
  product.stock = Math.max(0, Math.floor(Number(product.stock) || 0)) + 1;
  const after = computeProductAvailableStock(product, db);
  syncOutOfStockTimestamps(product, { inStock: after.inStock, db });
  return after.availableStock;
}
