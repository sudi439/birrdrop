import assert from "node:assert/strict";
import test from "node:test";
import {
  isTruncatedDescription,
  registerCheapToolsRoutes,
  resolveFullCheapToolsDescription
} from "./cheaptools.js";

test("isTruncatedDescription detects empty, ellipsis, title-only, and stub descriptions", () => {
  assert.equal(isTruncatedDescription("", "ChatGPT Plus"), true);
  assert.equal(isTruncatedDescription("   ", "ChatGPT Plus"), true);
  assert.equal(
    isTruncatedDescription("Get full ChatGPT Plus access with instant...", "ChatGPT Plus"),
    true
  );
  assert.equal(
    isTruncatedDescription(
      "Get full ChatGPT Plus access with instant…\n• Warranty: 30 days included",
      "ChatGPT Plus"
    ),
    true
  );
  assert.equal(
    isTruncatedDescription("Gemini Pro — 18 Months", "Gemini Pro — 18 Months"),
    true
  );
  assert.equal(
    isTruncatedDescription("Gemini Pro\n• Warranty: 30 days included", "Gemini Pro — 18 Months"),
    true
  );
  assert.equal(
    isTruncatedDescription(
      "Claude Pro — instant automated digital delivery straight to your BirrDrop Orders tab.",
      "Claude Pro"
    ),
    true
  );
  assert.equal(
    isTruncatedDescription(
      "Private ChatGPT Plus subscription with full GPT-4o access and priority speed.\n• Warranty: 30 days included",
      "ChatGPT Plus — 1 Month"
    ),
    false
  );
});

test("resolveFullCheapToolsDescription fetches full page description by slug, sanitizes branding, and appends warranty", async () => {
  let fetchedSlug = null;
  const res = await resolveFullCheapToolsDescription(
    {
      slug: "chatgpt-plus-1m",
      title: "ChatGPT Plus — 1 Month",
      hasWarranty: true,
      warrantyDurationDays: 30
    },
    {
      fetchCatalog: async () => {
        throw new Error("Should not need catalog when slug/title/warranty already provided");
      },
      fetchFullDescription: async (slug) => {
        fetchedSlug = slug;
        return "<p>Delivered via CheapTools with instant activation.Login on any device.</p>";
      }
    }
  );

  assert.equal(fetchedSlug, "chatgpt-plus-1m");
  assert.equal(res.ok, true);
  assert.equal(res.source, "product_page");
  assert.equal(res.truncated, false);
  assert.equal(res.slug, "chatgpt-plus-1m");
  assert.match(res.description, /by BirrDrop/);
  assert.doesNotMatch(res.description, /CheapTools/i);
  assert.match(res.description, /activation\. Login on any device\./);
  assert.match(res.description, /• Warranty: 30 days included/);
});

test("resolveFullCheapToolsDescription does not duplicate warranty when already in product page text", async () => {
  const res = await resolveFullCheapToolsDescription(
    {
      slug: "canva-pro-1y",
      title: "Canva Pro — 1 Year",
      hasWarranty: true,
      warrantyDurationDays: 365
    },
    {
      fetchFullDescription: async () =>
        "Full Canva Pro invite sent to your email. Includes 365 days full warranty."
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.source, "product_page");
  const warrantyMatches = res.description.match(/warranty/gi) || [];
  assert.equal(warrantyMatches.length, 1);
});

test("resolveFullCheapToolsDescription resolves missing slug from catalog when given numeric variantId", async () => {
  let catalogCalls = 0;
  let fetchedSlug = null;
  const res = await resolveFullCheapToolsDescription(
    {
      id: "157"
    },
    {
      fetchCatalog: async () => {
        catalogCalls++;
        return {
          status: 200,
          body: {
            ok: true,
            products: [
              {
                variant_id: 157,
                productId: 42,
                slug: "claude-pro-monthly",
                title: "Claude Pro — 1 Month",
                description: "Get Claude Pro access with...",
                has_warranty: true,
                warranty_duration_days: 28
              }
            ]
          }
        };
      },
      fetchFullDescription: async (slug) => {
        fetchedSlug = slug;
        return "Full Claude Pro account with Claude Sonnet and Opus access for 1 month.";
      }
    }
  );

  assert.equal(catalogCalls, 1);
  assert.equal(fetchedSlug, "claude-pro-monthly");
  assert.equal(res.ok, true);
  assert.equal(res.source, "product_page");
  assert.equal(res.slug, "claude-pro-monthly");
  assert.equal(res.variantId, 157);
  assert.equal(res.productId, 42);
  assert.equal(res.truncated, false);
  assert.match(res.description, /Claude Sonnet and Opus/);
  assert.match(res.description, /• Warranty: 28 days included/);
});

test("resolveFullCheapToolsDescription falls back cleanly when upstream page fails", async () => {
  // Case A: catalog description is still truncated -> preserve with truncated: true
  const truncatedFallback = await resolveFullCheapToolsDescription(
    {
      slug: "perplexity-pro",
      title: "Perplexity Pro — 1 Month",
      fallbackDescription: "Unlock Perplexity Pro AI search with...",
      hasWarranty: false,
      warrantyDurationDays: 0
    },
    {
      fetchCatalog: async () => ({ status: 200, body: { ok: true, products: [] } }),
      fetchFullDescription: async () => null
    }
  );
  assert.equal(truncatedFallback.ok, true);
  assert.equal(truncatedFallback.source, "catalog_fallback");
  assert.equal(truncatedFallback.truncated, true);
  assert.equal(truncatedFallback.description, "Unlock Perplexity Pro AI search with...");

  // Case B: fallback is empty or title-only -> structured generated fallback
  const generatedFallback = await resolveFullCheapToolsDescription(
    {
      slug: "gemini-pro-18m",
      title: "Gemini Pro — 18 Months",
      fallbackDescription: "Gemini Pro",
      hasWarranty: true,
      warrantyDurationDays: 14
    },
    {
      fetchCatalog: async () => ({ status: 200, body: { ok: true, products: [] } }),
      fetchFullDescription: async () => {
        throw new Error("Upstream 503");
      }
    }
  );
  assert.equal(generatedFallback.ok, true);
  assert.equal(generatedFallback.source, "generated_fallback");
  assert.equal(generatedFallback.truncated, false);
  assert.match(generatedFallback.description, /Gemini Pro — 18 Months/);
  assert.match(generatedFallback.description, /• Warranty: 14 days included/);

  // Case C: unknown variantId with no match and no title -> 404
  const missing = await resolveFullCheapToolsDescription(
    { id: "999999" },
    {
      fetchCatalog: async () => ({ status: 200, body: { ok: true, products: [] } }),
      fetchFullDescription: async () => null
    }
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
});

test("registerCheapToolsRoutes mounts GET /api/admin/cheaptools/product-details/:id behind requireAdmin", async () => {
  const routes = [];
  const mockApp = {
    get(path, ...handlers) {
      routes.push({ method: "GET", path, handlers });
    },
    post(path, ...handlers) {
      routes.push({ method: "POST", path, handlers });
    }
  };
  const requireAdmin = function requireAdminSentinel(_req, _res, next) {
    next?.();
  };
  registerCheapToolsRoutes(mockApp, {
    wrap: (fn) => fn,
    requireAdmin
  });

  const byIdRoute = routes.find(
    (r) => r.method === "GET" && r.path === "/api/admin/cheaptools/product-details/:id"
  );
  const queryRoute = routes.find(
    (r) => r.method === "GET" && r.path === "/api/admin/cheaptools/product-details"
  );
  assert.ok(byIdRoute, "Expected GET /api/admin/cheaptools/product-details/:id to be registered");
  assert.ok(queryRoute, "Expected GET /api/admin/cheaptools/product-details to be registered");
  assert.equal(byIdRoute.handlers[0], requireAdmin);
  assert.equal(queryRoute.handlers[0], requireAdmin);

  // Verify missing identifier returns 400
  let statusCode = 200;
  let jsonBody = null;
  const mockRes = {
    setHeader() {},
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      jsonBody = body;
      return this;
    }
  };
  await queryRoute.handlers[1]({ params: {}, query: {} }, mockRes);
  assert.equal(statusCode, 400);
  assert.equal(jsonBody?.ok, false);
});
