import test from "node:test";
import assert from "node:assert/strict";
import {
  formatCardDisplay,
  formatOrderDisplayName,
  getCardStockState,
  isRecentlyAdded,
  sortOutOfStockLast
} from "./cardFormat.js";
import {
  buildCategoryRows,
  buildGroupedCatalog,
  buildPopularGroupedShelf,
  classifyProductGroup,
  STOREFRONT_CATEGORIES
} from "./catalogGroups.js";

test("1. Subscriptions: strips NW/FW/CDK/Promo/PIX/WxxD/Slot-, normalizes brands, uses accurate non-Instant delivery labels", () => {
  const cases = [
    {
      product: { name: "Gemini Plus 12m Links", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Gemini Plus 12m Links" }] },
      title: "Gemini Plus",
      subtitle: "1 Year · Redeem Link",
      pill: "1 year"
    },
    {
      product: { name: "CDK Gemini Pro 3M", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "CDK Gemini Pro 3M" }] },
      title: "Gemini Pro",
      subtitle: "3 Months · Redeem Code",
      pill: "3 months"
    },
    {
      product: { name: "ChatGpt Plus 1M Non Warrnaty", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "ChatGpt Plus 1M Non Warrnaty" }] },
      title: "ChatGPT Plus",
      subtitle: "1 Month · Digital Code",
      pill: "1 month"
    },
    {
      product: { name: "100$ API Claude 30D (FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "100$ API Claude 30D (FW)" }] },
      title: "Claude API $100",
      subtitle: "30 Days · API Credit",
      pill: "30 days"
    },
    {
      product: { name: "API CODEX-10M Token-1Day", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "API CODEX-10M Token-1Day" }] },
      title: "OpenAI Codex API (10M Tokens)",
      subtitle: "1 Day · API Key",
      pill: "1 day"
    },
    {
      product: { name: "Capcut Pro 1M(FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Capcut Pro 1M(FW)" }] },
      title: "CapCut Pro",
      subtitle: "1 Month · Digital Code",
      pill: "1 month"
    },
    {
      product: { name: "Surfshark 2 month Coupon", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Surfshark 2 month Coupon" }] },
      title: "Surfshark",
      subtitle: "2 Months · Coupon Code",
      pill: "2 months"
    },
    {
      product: { name: "SurfShark 2M Private Account (FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "SurfShark 2 Month Private Account Full Warrnaty-Unlimited Devices" }] },
      title: "Surfshark",
      subtitle: "2 Months · Private Account",
      pill: "2 months"
    },
    {
      product: { name: "Slot-Microsoft 365 - 1 Year - Full Warranty", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Slot-Microsoft 365 - 1 Year - Full Warranty" }] },
      title: "Microsoft 365",
      subtitle: "1 Year · Account Slot",
      pill: "1 year"
    }
  ];

  for (const tc of cases) {
    const res = formatCardDisplay(tc.product, tc.product.packages[0]);
    assert.equal(res.title, tc.title, `title mismatch for ${tc.product.name}`);
    assert.equal(res.subtitle, tc.subtitle, `subtitle mismatch for ${tc.product.name}`);
    assert.equal(res.durationPill, tc.pill, `pill mismatch for ${tc.product.name}`);
    assert.ok(!/instant/i.test(res.subtitle), `subtitle must not say Instant: ${res.subtitle}`);
  }
});

test("2. Order display name normalizer fixes CapCut, ChatGPT, ExpressVPN, Warrnaty typo", () => {
  assert.equal(formatOrderDisplayName("ChatGpt Plus 1M Non Warrnaty"), "ChatGPT Plus 1M");
  assert.equal(formatOrderDisplayName("Capcut Pro 1M(FW)"), "CapCut Pro 1M");
  assert.equal(formatOrderDisplayName("EXPRESS VPN 1 MONTH"), "ExpressVPN 1 MONTH");
});

test("3. Stock badge rule: show only 1..10, hide > 10, always show Out of stock for 0", () => {
  assert.equal(getCardStockState({ availableStock: 0 }).badgeText, "Out of stock");
  assert.equal(getCardStockState({ availableStock: 5 }).badgeText, "5 left");
  assert.equal(getCardStockState({ availableStock: 10 }).badgeText, "10 left");
  assert.equal(getCardStockState({ availableStock: 11 }).badgeText, null);
});

test("4. New badge rule: show ONLY within last 14 days, hidden when createdAt missing or > 14 days", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(isRecentlyAdded({}, now), false);
  assert.equal(isRecentlyAdded({ createdAt: "2026-12-15T12:00:00Z" }, now), true);
  assert.equal(isRecentlyAdded({ createdAt: "2026-12-06T12:00:00Z" }, now), false);
});

test("5. Grouped catalog maps all 7 categories, preserves underlying SKUs, computes cheapest in-stock From price, caps Popular at 8 in-stock, and sorts OOS last", () => {
  assert.equal(STOREFRONT_CATEGORIES.length, 7);

  // Verify specific user category placements
  assert.equal(classifyProductGroup({ name: "iLovePdf Premium 1Yr" }).categoryId, "vpn-software");
  assert.equal(classifyProductGroup({ name: "Railway Hobby 12m NW" }).categoryId, "vpn-software");
  assert.equal(classifyProductGroup({ name: "Coursera Premium 12m" }).categoryId, "vpn-software");
  assert.equal(classifyProductGroup({ name: "edX Premium 12Months" }).categoryId, "vpn-software");
  assert.equal(classifyProductGroup({ name: "Blood Strike (MENA)", deliveryType: "UID Top-Up" }).categoryId, "game-topups");
  assert.equal(classifyProductGroup({ name: "Genshin Impact (Global)", deliveryType: "UID Top-Up" }).categoryId, "game-topups");
  assert.equal(classifyProductGroup({ name: "Eleven Labs Creator 1m NW" }).categoryId, "ai-tools");
  assert.equal(classifyProductGroup({ name: "Picsart Pro 6 Months" }).categoryId, "design-video");
  assert.equal(classifyProductGroup({ name: "Figma Pro Education Plan 2 year" }).categoryId, "design-video");
  assert.equal(classifyProductGroup({ name: "Framer Pro 12m NW" }).categoryId, "design-video");
  assert.equal(classifyProductGroup({ name: "PUBG Mobile Gift Code", deliveryType: "Instant Code" }).categoryId, "gift-cards");
  assert.equal(classifyProductGroup({ name: "API CODEX-10M Token-1Day" }).groupKey, "openai-codex-api");
  assert.equal(classifyProductGroup({ name: "Microsoft Office 365 Plus 1 year" }).groupKey, "microsoft-365-soft");
  assert.equal(classifyProductGroup({ name: "Microsoft Windows" }).groupKey, "windows-soft");

  const sampleProducts = [
    {
      id: "pubg-mobile-auto",
      name: "PUBG Mobile (Auto)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 0, // cheapest option is OOS (216 ETB)
      packages: [{ id: "p-auto-1", label: "Weekly Deal Pack 1", priceEtb: 216, stock: 0 }]
    },
    {
      id: "pubg-mobile-manual",
      name: "PUBG Mobile (Manual)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 50,
      packages: [{ id: "p-man-1", label: "325 UC", priceEtb: 1107, stock: 50 }]
    },
    {
      id: "pubg-mobile-reserve",
      name: "PUBG Mobile (Reserve)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 50,
      packages: [{ id: "p-res-1", label: "60 UC", priceEtb: 221, stock: 50 }]
    },
    {
      id: "gemini-plus-12m-links",
      name: "Gemini Plus 12m Links",
      category: "Subscriptions",
      deliveryType: "Instant Code",
      region: "Global",
      availableStock: 100,
      packages: [{ id: "gem-1", label: "Gemini Plus 12m Links", priceEtb: 433, stock: 100 }]
    },
    {
      id: "cdk-gemini-pro-3m",
      name: "CDK Gemini Pro 3M",
      category: "Subscriptions",
      deliveryType: "Instant Code",
      region: "Global",
      availableStock: 16,
      packages: [{ id: "gem-2", label: "CDK Gemini Pro 3M", priceEtb: 620, stock: 16 }]
    },
    {
      id: "valorant-vp-bh",
      name: "Valorant VP (BH Region)",
      category: "Game Passes",
      deliveryType: "Instant Code",
      region: "BH",
      availableStock: 7,
      packages: [{ id: "val-1", label: "1000 VP", priceEtb: 2689, stock: 7 }]
    },
    {
      id: "blood-strike-oos",
      name: "Blood Strike (Global)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 0,
      packages: [{ id: "bs-1", label: "51 BC", priceEtb: 98, stock: 0 }]
    }
  ];

  const groups = buildGroupedCatalog(sampleProducts);
  const pubg = groups.find((g) => g.groupKey === "pubg-mobile-topup");
  assert.ok(pubg);
  assert.equal(pubg.title, "PUBG Mobile");
  // Cheapest IN-STOCK option is 221 ETB (60 UC Reserve), skipping the 216 ETB OOS option!
  assert.equal(pubg.fromPriceEtb, 221);
  assert.equal(pubg.options.length, 3);
  assert.equal(pubg.options[0].productId, "pubg-mobile-reserve");
  assert.equal(pubg.options[0].label, "60 UC · Queued UID Top-Up");
  assert.equal(pubg.options[1].label, "325 UC · Manual UID Top-Up");
  assert.equal(pubg.options[2].outOfStock, true);
  assert.equal(pubg.options[2].label, "Weekly Deal Pack 1 · Standard UID Top-Up");

  const gemini = groups.find((g) => g.groupKey === "gemini-ai");
  assert.ok(gemini);
  assert.equal(gemini.fromPriceEtb, 433);
  assert.equal(gemini.options[0].label, "Plus · 1 Year · Redeem Link");
  assert.equal(gemini.options[1].label, "Pro · 3 Months · Redeem Code");

  const val = groups.find((g) => g.groupKey === "valorant-gift-card");
  assert.equal(val.options[0].label, "1000 VP · Gift Card Code · Bahrain");

  // Popular shelf only contains IN-STOCK groups and caps at 8
  const popular = buildPopularGroupedShelf(groups, 8);
  assert.ok(popular.length <= 8);
  assert.ok(popular.every((g) => !g.allOutOfStock));

  // Category rows sort sold-out Blood Strike AFTER in-stock PUBG Mobile
  const rows = buildCategoryRows(groups);
  const gameRow = rows.find((r) => r.id === "game-topups");
  assert.equal(gameRow.items[0].groupKey, "pubg-mobile-topup");
  assert.equal(gameRow.items[gameRow.items.length - 1].groupKey, "blood-strike-topup");

  // Stable sortOutOfStockLast still works for raw arrays
  assert.deepEqual(
    sortOutOfStockLast([{ id: "a", availableStock: 0 }, { id: "b", availableStock: 5 }]).map((x) => x.id),
    ["b", "a"]
  );
});
