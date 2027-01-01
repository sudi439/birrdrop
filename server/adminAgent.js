import crypto from "crypto";
import {
  getCategoriesFromDb,
  getStorefrontFiltersFromDb,
  invalidateCatalogCaches,
  loadDb,
  mutateCatalog,
  mutateDb,
  normalizeStorefrontFilter
} from "./db.js";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
function getGeminiModel() {
  return String(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
}
function getGeminiEndpoint() {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(getGeminiModel())}:generateContent`;
}
const ALLOWED_CONFIRM_TOOLS = new Set(["propose_product_update", "propose_filter_pill"]);
const ALLOWED_FILTER_TYPES = new Set(["max_price", "flag", "manual", "category"]);
const ALLOWED_FILTER_FLAGS = new Set(["popular", "in_stock", "auto_delivery", "new"]);
const ACTION_TTL_MS = 30 * 60 * 1000;
const MAX_TOOL_TURNS = 5;

const SYSTEM_INSTRUCTION = `You are the BirrDrop Admin Ops Assistant — a concise, accurate operations copilot for BirrDrop (an Ethiopian digital storefront and Telegram Mini App selling game top-ups, gift cards, and AI subscriptions in ETB via Telebirr and CBE).

Rules:
1. Always call your read-only tools for live store stats, pending deposits, orders, low-stock items, or buyer lookups instead of guessing.
2. Keep replies crisp, structured, and easy to scan in a narrow 400px drawer. Use ETB with comma separators (e.g., 1,250 ETB).
3. HARD FINANCIAL GUARDRAILS: You CANNOT and MUST NEVER approve or reject deposits, credit wallets, issue refunds, or delete products or categories. If asked, briefly explain that those actions must be done manually in the corresponding Admin tab for safety.
4. For allowed catalog/storefront changes (updating a product's ETB price, visibility, or stock; or creating/editing a Storefront Filter Pill), call propose_product_update or propose_filter_pill. Calling those tools ONLY creates a pending proposal — NEVER claim the change is already applied; tell the admin to click Confirm on the card below to apply it.
5. When asked to draft a Telegram promo post, feel free to check live stats or products first if helpful, then output a clean, ready-to-paste Telegram message in plain text.`;

const TOOL_DECLARATIONS = [
  {
    name: "get_store_stats",
    description:
      "Get live store KPIs: today's revenue (ETB), total revenue (ETB), pending deposits count & total ETB, processing/open orders count, active products count, and out-of-stock count.",
    parameters: {
      type: "OBJECT",
      properties: {}
    }
  },
  {
    name: "list_pending_deposits",
    description:
      "List pending wallet deposit requests awaiting manual admin review, including buyer, amount ETB, payment method (Telebirr/CBE), reference, Phase 1 links.et status, duplicate flag, and timestamp.",
    parameters: {
      type: "OBJECT",
      properties: {
        limit: {
          type: "INTEGER",
          description: "Maximum number of pending deposits to return (default 20, max 50)."
        }
      }
    }
  },
  {
    name: "search_orders",
    description:
      "Search and filter customer orders by status (processing, delivered, refunded, or all), buyer handle/name/ID, or minimum age in minutes (e.g. orders stuck > 30 mins).",
    parameters: {
      type: "OBJECT",
      properties: {
        status: {
          type: "STRING",
          description: "Filter bucket: 'processing' (includes pending_approval, Processing, Pending Fulfillment, Manual Review, approved_failed), 'delivered', 'refunded', or 'all'."
        },
        buyer: {
          type: "STRING",
          description: "Optional buyer username, name, or Telegram ID substring."
        },
        minAgeMinutes: {
          type: "NUMBER",
          description: "Optional minimum order age in minutes (e.g. 30 to find orders stuck for more than 30 minutes)."
        },
        limit: {
          type: "INTEGER",
          description: "Max orders to return (default 20, max 50)."
        }
      }
    }
  },
  {
    name: "list_low_stock_products",
    description:
      "List products that are out of stock or at/below a low-stock threshold, including price and category.",
    parameters: {
      type: "OBJECT",
      properties: {
        threshold: {
          type: "INTEGER",
          description: "Stock threshold considered low (default 5)."
        },
        limit: {
          type: "INTEGER",
          description: "Max products to return (default 25, max 60)."
        }
      }
    }
  },
  {
    name: "lookup_buyer",
    description:
      "Look up a buyer by Telegram username, Telegram ID, or name and return their wallet balance, recent deposits, and recent orders.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Buyer @username, Telegram ID, or full/partial name."
        }
      },
      required: ["query"]
    }
  },
  {
    name: "propose_product_update",
    description:
      "PROPOSAL ONLY (does NOT mutate DB): Propose updating a product's ETB price (for a specific package or first package), storefront visibility (visible: true/false), or stock count. Requires explicit admin Confirm click.",
    parameters: {
      type: "OBJECT",
      properties: {
        productQuery: {
          type: "STRING",
          description: "Product ID or exact/partial product name (e.g. 'pubg-uc' or 'PUBG Mobile')."
        },
        packageQuery: {
          type: "STRING",
          description: "Optional package ID or label substring when changing price (e.g. '60 UC'). Defaults to first package if omitted."
        },
        priceEtb: {
          type: "NUMBER",
          description: "Optional new ETB price for the target package."
        },
        visible: {
          type: "BOOLEAN",
          description: "Optional storefront visibility toggle (true = visible, false = hidden)."
        },
        stock: {
          type: "INTEGER",
          description: "Optional new stock count (>= 0, e.g. 0 for Out of Stock or 25 for In Stock)."
        }
      },
      required: ["productQuery"]
    }
  },
  {
    name: "propose_filter_pill",
    description:
      "PROPOSAL ONLY (does NOT mutate DB): Propose creating a new Storefront Filter Pill or editing an existing one (label, type, rule config, visibility). Requires explicit admin Confirm click.",
    parameters: {
      type: "OBJECT",
      properties: {
        action: {
          type: "STRING",
          description: "'create' to add a new filter pill, or 'update' to edit an existing one."
        },
        target: {
          type: "STRING",
          description: "Required when action is 'update': existing pill ID, slug, or label (e.g. 'under-600-etb' or 'Under 600 ETB')."
        },
        label: {
          type: "STRING",
          description: "Pill display label (e.g. 'Under 500 ETB', 'Weekend Deals')."
        },
        slug: {
          type: "STRING",
          description: "Optional URL-safe slug (auto-generated from label if omitted)."
        },
        type: {
          type: "STRING",
          description: "Rule type: 'max_price', 'flag', 'manual', or 'category'."
        },
        maxPrice: {
          type: "NUMBER",
          description: "For type='max_price': maximum starting price in ETB."
        },
        flag: {
          type: "STRING",
          description: "For type='flag': one of 'popular', 'in_stock', 'auto_delivery', 'new'."
        },
        productIds: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "For type='manual': array of product IDs to include."
        },
        categorySlug: {
          type: "STRING",
          description: "For type='category': target category slug or name."
        },
        visible: {
          type: "BOOLEAN",
          description: "Whether the pill is visible on the storefront (default true)."
        }
      },
      required: ["action"]
    }
  }
];

export function isGeminiAgentConfigured() {
  return Boolean((process.env.GEMINI_API_KEY || "").trim());
}

function slugify(value) {
  return (
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "item"
  );
}

function isPendingDepositStatus(status) {
  return status === "pending" || status === "pending_review";
}

function isProcessingOrderStatus(status) {
  return (
    status === "pending_approval" ||
    status === "approved_failed" ||
    status === "Pending Fulfillment" ||
    status === "Processing" ||
    status === "Manual Review"
  );
}

function buyerInfo(db, record) {
  const tid = String(record.telegramId || "");
  const u = (db.users || []).find((x) => String(x.telegramId) === tid);
  const name =
    (u && [u.firstName, u.lastName].filter(Boolean).join(" ")) ||
    record.buyerName ||
    "Buyer";
  const username = String(u?.username ?? record.buyerUsername ?? "").replace(/^@/, "");
  return { telegramId: tid, name, username: username ? `@${username}` : null };
}

function signActionPayload(signingSecret, payload) {
  const canonical = JSON.stringify({
    id: payload.id,
    toolName: payload.toolName,
    args: payload.args,
    expiresAt: payload.expiresAt
  });
  return crypto
    .createHmac("sha256", String(signingSecret || "birrdrop-agent-fallback"))
    .update(canonical)
    .digest("hex");
}

function verifyActionSignature(signingSecret, action) {
  if (!action || typeof action !== "object") return false;
  if (!action.signature || typeof action.signature !== "string") return false;
  const expected = signActionPayload(signingSecret, action);
  const a = Buffer.from(action.signature, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function createSignedProposal({ toolName, summary, details, args, signingSecret }) {
  const id = `act_${crypto.randomBytes(6).toString("hex")}`;
  const expiresAt = Date.now() + ACTION_TTL_MS;
  const base = { id, toolName, summary, details, args, expiresAt };
  return {
    ...base,
    signature: signActionPayload(signingSecret, base)
  };
}

function findProductByQuery(products, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return null;
  const exactId = products.find((p) => String(p.id || "").toLowerCase() === q);
  if (exactId) return exactId;
  const exactName = products.find((p) => String(p.name || "").toLowerCase() === q);
  if (exactName) return exactName;
  const startsWith = products.find((p) => String(p.name || "").toLowerCase().startsWith(q));
  if (startsWith) return startsWith;
  return products.find(
    (p) =>
      String(p.name || "").toLowerCase().includes(q) ||
      String(p.id || "").toLowerCase().includes(q)
  );
}

function findPackageByQuery(packages, query) {
  const list = Array.isArray(packages) ? packages : [];
  if (!list.length) return null;
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list[0];
  return (
    list.find((pkg) => String(pkg.id || "").toLowerCase() === q) ||
    list.find((pkg) => String(pkg.label || "").toLowerCase() === q) ||
    list.find((pkg) => String(pkg.label || "").toLowerCase().includes(q)) ||
    null
  );
}

async function executeReadTool(name, args) {
  const db = await loadDb();

  if (name === "get_store_stats") {
    // Ethiopia is UTC+3; compute "today" in EAT (UTC+3) for natural local ops reporting
    const eatOffsetMs = 3 * 60 * 60 * 1000;
    const nowEat = new Date(Date.now() + eatOffsetMs);
    const todayKey = nowEat.toISOString().slice(0, 10);

    const nonRefunded = (db.orders || []).filter((o) => o.status !== "Refunded");
    const todayOrders = nonRefunded.filter((o) => {
      const ts = new Date(o.createdAt || 0).getTime();
      if (!Number.isFinite(ts) || ts <= 0) return false;
      return new Date(ts + eatOffsetMs).toISOString().slice(0, 10) === todayKey;
    });
    const todayRevenueEtb = todayOrders.reduce((s, o) => s + Number(o.priceEtb || 0), 0);
    const totalRevenueEtb = nonRefunded.reduce((s, o) => s + Number(o.priceEtb || 0), 0);

    const pendingDeposits = (db.deposits || []).filter((d) => isPendingDepositStatus(d.status));
    const pendingDepositsTotalEtb = pendingDeposits.reduce((s, d) => s + Number(d.amount || 0), 0);

    const processingOrders = (db.orders || []).filter((o) => isProcessingOrderStatus(o.status));
    const totalProducts = (db.products || []).length;
    const outOfStockProducts = (db.products || []).filter(
      (p) => (p.stock ?? 0) <= 0 || p.supplierInStock === false
    ).length;
    const activeProducts = Math.max(0, totalProducts - outOfStockProducts);

    return {
      dateEAT: todayKey,
      todayRevenueEtb,
      todayOrdersCount: todayOrders.length,
      totalRevenueEtb,
      totalOrdersCount: (db.orders || []).length,
      pendingDepositsCount: pendingDeposits.length,
      pendingDepositsTotalEtb,
      processingOrdersCount: processingOrders.length,
      activeProductsCount: activeProducts,
      outOfStockProductsCount: outOfStockProducts,
      totalProductsCount: totalProducts,
      totalBuyersCount: (db.users || []).length
    };
  }

  if (name === "list_pending_deposits") {
    const limit = Math.min(50, Math.max(1, Math.floor(Number(args?.limit) || 20)));
    const refCount = new Map();
    for (const d of db.deposits || []) {
      const k = String(d.referenceId || "").trim().toLowerCase();
      if (k) refCount.set(k, (refCount.get(k) || 0) + 1);
    }
    const pending = (db.deposits || [])
      .filter((d) => isPendingDepositStatus(d.status))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, limit)
      .map((d) => ({
        id: d.id,
        buyer: buyerInfo(db, d),
        amountEtb: d.amount,
        method: d.method,
        referenceId: d.referenceId,
        status: d.status,
        phase1Status: d.phase1Passed
          ? "phase1_passed"
          : d.verificationStatus || "needs_review",
        duplicateRef: refCount.get(String(d.referenceId || "").trim().toLowerCase()) > 1,
        hasScreenshot: Boolean(d.receiptProof),
        createdAt: d.createdAt
      }));
    return { count: pending.length, deposits: pending };
  }

  if (name === "search_orders") {
    const statusBucket = String(args?.status || "all").trim().toLowerCase();
    const buyerQ = String(args?.buyer || "").trim().toLowerCase().replace(/^@/, "");
    const minAgeMinutes = Number(args?.minAgeMinutes || 0);
    const limit = Math.min(50, Math.max(1, Math.floor(Number(args?.limit) || 20)));
    const now = Date.now();

    let rows = (db.orders || []).map((o) => {
      const b = buyerInfo(db, o);
      const ageMinutes = Math.max(0, Math.round((now - new Date(o.createdAt || now).getTime()) / 60000));
      return { o, b, ageMinutes };
    });

    if (statusBucket === "processing") {
      rows = rows.filter(({ o }) => isProcessingOrderStatus(o.status));
    } else if (statusBucket === "delivered") {
      rows = rows.filter(({ o }) => o.status === "Delivered");
    } else if (statusBucket === "refunded") {
      rows = rows.filter(({ o }) => o.status === "Refunded");
    }

    if (buyerQ) {
      rows = rows.filter(
        ({ b }) =>
          b.telegramId.toLowerCase().includes(buyerQ) ||
          b.name.toLowerCase().includes(buyerQ) ||
          String(b.username || "").toLowerCase().includes(buyerQ)
      );
    }

    if (Number.isFinite(minAgeMinutes) && minAgeMinutes > 0) {
      rows = rows.filter(({ ageMinutes }) => ageMinutes >= minAgeMinutes);
    }

    rows.sort((a, b) => new Date(b.o.createdAt) - new Date(a.o.createdAt));
    const sliced = rows.slice(0, limit).map(({ o, b, ageMinutes }) => ({
      id: o.id,
      buyer: b,
      productName: o.productName,
      packageLabel: o.packageLabel,
      priceEtb: o.priceEtb,
      status: o.status,
      ageMinutes,
      createdAt: o.createdAt,
      note: o.note || null
    }));

    return { totalMatched: rows.length, returned: sliced.length, orders: sliced };
  }

  if (name === "list_low_stock_products") {
    const threshold = Math.max(0, Math.floor(Number(args?.threshold ?? 5)));
    const limit = Math.min(60, Math.max(1, Math.floor(Number(args?.limit) || 25)));
    const list = (db.products || [])
      .filter((p) => {
        const st = Number(p.stock ?? 0);
        return st <= threshold || p.supplierInStock === false;
      })
      .sort((a, b) => Number(a.stock ?? 0) - Number(b.stock ?? 0))
      .slice(0, limit)
      .map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        stock: Number(p.stock ?? 0),
        visible: p.visible !== false,
        startingPriceEtb: Math.min(...(p.packages || []).map((k) => Number(k.priceEtb || 0)), Infinity)
      }));
    return { threshold, count: list.length, products: list };
  }

  if (name === "lookup_buyer") {
    const q = String(args?.query || "").trim().toLowerCase().replace(/^@/, "");
    if (!q) return { found: false, error: "Provide a username, Telegram ID, or name." };

    const matchedUsers = (db.users || []).filter(
      (u) =>
        String(u.telegramId || "").toLowerCase() === q ||
        String(u.username || "").toLowerCase().replace(/^@/, "") === q ||
        String(u.username || "").toLowerCase().includes(q) ||
        [u.firstName, u.lastName].filter(Boolean).join(" ").toLowerCase().includes(q)
    );

    if (matchedUsers.length === 0) {
      return { found: false, query: args?.query, message: "No buyer matched that query." };
    }

    const u = matchedUsers[0];
    const tid = String(u.telegramId);
    const recentDeposits = (db.deposits || [])
      .filter((d) => String(d.telegramId) === tid)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 8)
      .map((d) => ({
        id: d.id,
        amountEtb: d.amount,
        method: d.method,
        status: d.status,
        referenceId: d.referenceId,
        createdAt: d.createdAt
      }));
    const recentOrders = (db.orders || [])
      .filter((o) => String(o.telegramId) === tid)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 8)
      .map((o) => ({
        id: o.id,
        productName: o.productName,
        packageLabel: o.packageLabel,
        priceEtb: o.priceEtb,
        status: o.status,
        createdAt: o.createdAt
      }));

    return {
      found: true,
      otherMatchesCount: Math.max(0, matchedUsers.length - 1),
      buyer: {
        telegramId: tid,
        name: [u.firstName, u.lastName].filter(Boolean).join(" ") || "Buyer",
        username: u.username ? `@${String(u.username).replace(/^@/, "")}` : null,
        walletBalanceEtb: Number(u.walletBalance || 0)
      },
      recentDeposits,
      recentOrders
    };
  }

  return { error: `Unknown read tool: ${name}` };
}

async function buildWriteProposal(name, args, signingSecret) {
  const db = await loadDb();

  if (name === "propose_product_update") {
    const product = findProductByQuery(db.products || [], args?.productQuery);
    if (!product) {
      return {
        error: `No product found matching "${args?.productQuery || ""}". Try a more specific product name or ID.`
      };
    }

    const hasPrice = args?.priceEtb !== undefined && args?.priceEtb !== null;
    const hasVisible = typeof args?.visible === "boolean";
    const hasStock = args?.stock !== undefined && args?.stock !== null;
    if (!hasPrice && !hasVisible && !hasStock) {
      return { error: "Specify at least one field to update: priceEtb, visible, or stock." };
    }

    const details = [];
    const normalizedArgs = { productId: product.id };

    if (hasPrice) {
      const nextPrice = Math.round(Number(args.priceEtb));
      if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
        return { error: "priceEtb must be a positive number." };
      }
      const pkg = findPackageByQuery(product.packages, args?.packageQuery);
      if (!pkg) {
        return {
          error: `No package matching "${args?.packageQuery || ""}" on "${product.name}". Available packages: ${(product.packages || [])
            .map((k) => `${k.label} (${k.priceEtb} ETB)`)
            .join(", ")}.`
        };
      }
      normalizedArgs.packageId = pkg.id;
      normalizedArgs.priceEtb = nextPrice;
      details.push(
        `Price (${pkg.label}): ${Number(pkg.priceEtb).toLocaleString("en-US")} ETB → ${nextPrice.toLocaleString("en-US")} ETB`
      );
    }

    if (hasVisible) {
      const prevVis = product.visible !== false;
      normalizedArgs.visible = Boolean(args.visible);
      details.push(`Visibility: ${prevVis ? "Visible" : "Hidden"} → ${args.visible ? "Visible" : "Hidden"}`);
    }

    if (hasStock) {
      const nextStock = Math.max(0, Math.floor(Number(args.stock)));
      if (!Number.isFinite(nextStock)) {
        return { error: "stock must be a non-negative integer." };
      }
      normalizedArgs.stock = nextStock;
      details.push(`Stock: ${Number(product.stock ?? 0)} → ${nextStock}`);
    }

    const summary = `Update ${product.name}: ${details.join(" · ")}`;
    const proposal = createSignedProposal({
      toolName: "propose_product_update",
      summary,
      details,
      args: normalizedArgs,
      signingSecret
    });

    return {
      status: "awaiting_admin_confirmation",
      message:
        "Proposal created. Tell the admin to review and click Confirm on the card below to apply this change.",
      proposal
    };
  }

  if (name === "propose_filter_pill") {
    const action = String(args?.action || "create").trim().toLowerCase();
    if (action !== "create" && action !== "update") {
      return { error: "action must be 'create' or 'update'." };
    }

    const existingList = getStorefrontFiltersFromDb(db);
    const categories = getCategoriesFromDb(db);
    let existing = null;

    if (action === "update") {
      const t = String(args?.target || args?.slug || args?.label || "").trim().toLowerCase();
      existing =
        existingList.find((f) => f.id.toLowerCase() === t) ||
        existingList.find((f) => f.slug.toLowerCase() === t) ||
        existingList.find((f) => f.label.toLowerCase() === t) ||
        existingList.find((f) => f.label.toLowerCase().includes(t));
      if (!existing) {
        return {
          error: `Could not find existing filter pill matching "${args?.target || ""}". Current pills: ${existingList
            .map((f) => `${f.label} (${f.slug})`)
            .join(", ")}.`
        };
      }
    }

    const label = String(args?.label ?? existing?.label ?? "").trim().slice(0, 60);
    if (!label) return { error: "Filter pill label is required." };

    const type = String(args?.type ?? existing?.type ?? "max_price").trim();
    if (!ALLOWED_FILTER_TYPES.has(type)) {
      return { error: "type must be max_price, flag, manual, or category." };
    }

    const slug = slugify(String(args?.slug ?? (action === "update" ? existing.slug : "")).trim() || label);
    const visible =
      typeof args?.visible === "boolean"
        ? args.visible
        : existing
        ? existing.visible !== false
        : true;

    const preservedInclude = Array.isArray(existing?.config?.includeProductIds)
      ? existing.config.includeProductIds
      : [];
    const preservedExclude = Array.isArray(existing?.config?.excludeProductIds)
      ? existing.config.excludeProductIds
      : [];

    let config = {};
    let ruleDesc = "";
    if (type === "max_price") {
      const cap = Math.round(Number(args?.maxPrice ?? existing?.config?.maxPrice));
      if (!Number.isFinite(cap) || cap <= 0) {
        return { error: "maxPrice must be a positive ETB amount." };
      }
      config = { maxPrice: cap, includeProductIds: preservedInclude, excludeProductIds: preservedExclude };
      ruleDesc = `Price ≤ ${cap.toLocaleString("en-US")} ETB`;
    } else if (type === "flag") {
      const flag = String(args?.flag ?? existing?.config?.flag ?? "popular").trim().toLowerCase();
      if (!ALLOWED_FILTER_FLAGS.has(flag)) {
        return { error: "flag must be popular, in_stock, auto_delivery, or new." };
      }
      config = { flag, includeProductIds: preservedInclude, excludeProductIds: preservedExclude };
      ruleDesc = `Flag: ${flag}`;
    } else if (type === "manual") {
      const ids = Array.isArray(args?.productIds)
        ? [...new Set(args.productIds.map((x) => String(x || "").trim()).filter(Boolean))]
        : Array.isArray(existing?.config?.productIds)
        ? existing.config.productIds
        : [];
      config = { productIds: ids };
      ruleDesc = `Manual pick (${ids.length} products)`;
    } else if (type === "category") {
      const rawCat = String(
        args?.categorySlug ?? existing?.config?.categorySlug ?? existing?.config?.categoryName ?? ""
      ).trim();
      if (!rawCat) return { error: "categorySlug is required for category filter pills." };
      const matchedCat = categories.find(
        (c) =>
          c.slug.toLowerCase() === rawCat.toLowerCase() ||
          c.name.toLowerCase() === rawCat.toLowerCase()
      );
      config = {
        categorySlug: matchedCat?.slug || slugify(rawCat),
        categoryName: matchedCat?.name || rawCat,
        includeProductIds: preservedInclude,
        excludeProductIds: preservedExclude
      };
      ruleDesc = `Category: ${config.categoryName}`;
    }

    const normalizedArgs = {
      action,
      ...(existing ? { filterId: existing.id } : {}),
      label,
      slug,
      type,
      config,
      visible
    };

    const details = [
      action === "create" ? `New pill: "${label}"` : `Edit pill: "${existing.label}" → "${label}"`,
      `Rule: ${ruleDesc}`,
      `Visibility: ${visible ? "Visible" : "Hidden"}`
    ];
    const summary =
      action === "create"
        ? `Create filter pill "${label}" (${ruleDesc})`
        : `Update filter pill "${existing.label}" → "${label}" (${ruleDesc})`;

    const proposal = createSignedProposal({
      toolName: "propose_filter_pill",
      summary,
      details,
      args: normalizedArgs,
      signingSecret
    });

    return {
      status: "awaiting_admin_confirmation",
      message:
        "Proposal created. Tell the admin to review and click Confirm on the card below to apply this filter pill change.",
      proposal
    };
  }

  return { error: `Write tool "${name}" is not allowed.` };
}

export async function executeConfirmedAgentAction({ pendingAction, signingSecret }) {
  if (!pendingAction || typeof pendingAction !== "object") {
    return { ok: false, status: 400, error: "pendingAction is required." };
  }
  if (!ALLOWED_CONFIRM_TOOLS.has(pendingAction.toolName)) {
    return {
      ok: false,
      status: 403,
      error: "This action is blocked by BirrDrop guardrails and cannot be executed by the assistant."
    };
  }
  if (!verifyActionSignature(signingSecret, pendingAction)) {
    return { ok: false, status: 403, error: "Invalid or tampered action signature." };
  }
  if (!Number.isFinite(Number(pendingAction.expiresAt)) || Date.now() > Number(pendingAction.expiresAt)) {
    return { ok: false, status: 410, error: "This proposal expired. Ask the assistant to propose it again." };
  }

  const args = pendingAction.args || {};

  if (pendingAction.toolName === "propose_product_update") {
    const result = await mutateDb((db) => {
      const idx = (db.products || []).findIndex((p) => p.id === args.productId);
      if (idx === -1) return { save: false, status: 404, error: "Product not found." };

      const prod = db.products[idx];
      if (args.priceEtb !== undefined) {
        const nextPrice = Math.round(Number(args.priceEtb));
        if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
          return { save: false, status: 400, error: "Invalid priceEtb." };
        }
        const pkg = (prod.packages || []).find((k) => k.id === args.packageId) || prod.packages?.[0];
        if (!pkg) return { save: false, status: 404, error: "Target package not found." };
        pkg.priceEtb = nextPrice;
      }
      if (typeof args.visible === "boolean") {
        prod.visible = args.visible;
      }
      if (args.stock !== undefined) {
        const nextStock = Math.max(0, Math.floor(Number(args.stock)));
        prod.stock = nextStock;
      }
      return { save: true, product: prod };
    });

    if (result.error) return { ok: false, status: result.status || 400, error: result.error };
    return {
      ok: true,
      summary: pendingAction.summary || `Updated ${result.product.name}`,
      product: result.product
    };
  }

  if (pendingAction.toolName === "propose_filter_pill") {
    const result = await mutateCatalog((db) => {
      if (!db.settings || typeof db.settings !== "object") db.settings = {};
      const list = getStorefrontFiltersFromDb(db);

      if (args.action === "update" && args.filterId) {
        const idx = list.findIndex((f) => f.id === args.filterId);
        if (idx === -1) return { save: false, status: 404, error: "Filter pill not found." };
        const existing = list[idx];
        const updated = normalizeStorefrontFilter(
          {
            ...existing,
            label: args.label ?? existing.label,
            slug: args.slug ?? existing.slug,
            type: args.type ?? existing.type,
            config: args.config ?? existing.config,
            visible: typeof args.visible === "boolean" ? args.visible : existing.visible,
            id: existing.id,
            sortOrder: existing.sortOrder
          },
          idx
        );
        list[idx] = updated;
        db.settings.storefrontFilters = list;
        return { save: true, filter: updated };
      }

      let slug = slugify(args.slug || args.label);
      if (list.some((f) => f.slug.toLowerCase() === slug.toLowerCase())) {
        slug = `${slug}-${crypto.randomInt(10, 99)}`;
      }
      const nextOrder =
        list.length > 0 ? Math.max(...list.map((f) => Number(f.sortOrder || 0))) + 1 : 0;
      const created = normalizeStorefrontFilter(
        {
          id: `filter-${slug}-${crypto.randomInt(100, 999)}`,
          label: args.label,
          slug,
          type: args.type,
          config: args.config,
          visible: args.visible !== false,
          sortOrder: nextOrder
        },
        nextOrder
      );
      db.settings.storefrontFilters = [...list, created];
      return { save: true, filter: created };
    });

    if (result.error) return { ok: false, status: result.status || 400, error: result.error };
    await invalidateCatalogCaches();
    return {
      ok: true,
      summary: pendingAction.summary || `Saved filter pill "${result.filter.label}"`,
      filter: result.filter
    };
  }

  return { ok: false, status: 403, error: "Action not allowed." };
}

function toGeminiContents(messages) {
  const safe = Array.isArray(messages) ? messages.slice(-20) : [];
  const contents = [];
  for (const m of safe) {
    const text = String(m?.content || "").trim();
    if (!text) continue;
    const role = m?.role === "assistant" || m?.role === "model" ? "model" : "user";
    contents.push({ role, parts: [{ text }] });
  }
  return contents;
}

export async function runAdminAgent({ messages, signingSecret, fetchImpl = fetch }) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      error:
        "GEMINI_API_KEY is not configured on this server. Add GEMINI_API_KEY in server/.env (local) or Vercel Project Settings → Environment Variables and redeploy."
    };
  }

  const contents = toGeminiContents(messages);
  if (contents.length === 0) {
    return { ok: false, configured: true, status: 400, error: "Send a message to the assistant." };
  }

  const toolsUsed = [];
  const pendingActions = [];

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const res = await fetchImpl(getGeminiEndpoint(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_INSTRUCTION }]
        },
        contents,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 1200
        }
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const apiMsg = data?.error?.message || `Gemini API returned HTTP ${res.status}.`;
      return {
        ok: false,
        configured: true,
        status: res.status === 429 ? 429 : 502,
        error: apiMsg
      };
    }

    const candidate = data?.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const fnCalls = parts.filter((p) => p?.functionCall?.name);

    if (fnCalls.length === 0) {
      const replyText = parts
        .map((p) => (typeof p?.text === "string" ? p.text : ""))
        .filter(Boolean)
        .join("\n")
        .trim();
      return {
        ok: true,
        configured: true,
        reply: replyText || "Done.",
        toolsUsed,
        pendingAction: pendingActions.length > 0 ? pendingActions[pendingActions.length - 1] : null,
        pendingActions
      };
    }

    // Append model turn containing function calls
    contents.push({
      role: "model",
      parts
    });

    const responseParts = [];
    for (const part of fnCalls) {
      const { name, args = {} } = part.functionCall;
      toolsUsed.push(name);

      let toolResult;
      if (ALLOWED_CONFIRM_TOOLS.has(name)) {
        const built = await buildWriteProposal(name, args, signingSecret);
        if (built.proposal) {
          pendingActions.push(built.proposal);
          toolResult = {
            status: built.status,
            summary: built.proposal.summary,
            message: built.message
          };
        } else {
          toolResult = { error: built.error };
        }
      } else {
        toolResult = await executeReadTool(name, args);
      }

      responseParts.push({
        functionResponse: {
          name,
          response: { result: toolResult }
        }
      });
    }

    contents.push({
      role: "user",
      parts: responseParts
    });
  }

  return {
    ok: true,
    configured: true,
    reply:
      pendingActions.length > 0
        ? "I prepared the proposed change below. Click Confirm to apply it."
        : "I ran out of tool steps before finishing — please narrow your question and try again.",
    toolsUsed,
    pendingAction: pendingActions.length > 0 ? pendingActions[pendingActions.length - 1] : null,
    pendingActions
  };
}

export function registerAdminAgentRoutes(app, { wrap, requireAdmin, signingSecret }) {
  app.post(
    "/api/admin/agent",
    requireAdmin,
    wrap(async (req, res) => {
      const result = await runAdminAgent({
        messages: req.body?.messages,
        signingSecret
      });
      if (!result.ok && result.configured === false) {
        return res.json(result);
      }
      if (!result.ok) {
        return res.status(result.status || 500).json(result);
      }
      return res.json(result);
    })
  );

  app.post(
    "/api/admin/agent/confirm",
    requireAdmin,
    wrap(async (req, res) => {
      const result = await executeConfirmedAgentAction({
        pendingAction: req.body?.pendingAction,
        signingSecret
      });
      if (!result.ok) {
        return res.status(result.status || 400).json(result);
      }
      return res.json(result);
    })
  );
}
